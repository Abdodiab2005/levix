import { createRequire } from "module";
import { createReactionAutomation } from "../automation/engine.js";
import { REACTION_LIMITS } from "../automation/reactions.js";
import { executeCommandInvocation } from "../handlers/command.handler.js";
import {
  handleGroupJoinRequests,
  handleGroupParticipantsUpdate,
} from "../handlers/group.handler.js";
import { handleIncomingMessage } from "../handlers/message.handler.js";
import {
  accountEpoch,
  applyContactRecord,
  storeLidPnMappings,
  upsertGroupDirectory,
} from "../utils/storage.esm.js";
import { offlineDeliveries } from "./reconnectWindow.js";
import { cleanOwnerName, updateOwnerDisplayName } from "./connection.js";

const require = createRequire(import.meta.url);
const logger = require("../utils/logger.cjs");
const store = require("../db/store.cjs");
const {
  markRosterChanged,
  mergePartialGroupMetadata,
  storeUnsolicitedFullRoster,
} = require("../utils/groupMetadataCache.cjs");

const OWNER_NAME_BUFFER_TIMEOUT_MS = 30_000;
const OWNER_NAME_BUFFER_POLL_MS = 100;

/**
 * Wire one socket up.
 *
 * `connection.update` is handed straight to the session manager
 * (src/core/session.js) — it owns the state machine and the retry schedule, so
 * nothing here decides whether to reconnect.
 *
 * @param {object} sock
 * @param {object} handlers
 * @param {() => Promise<void>} handlers.saveCreds
 * @param {(update: object) => void} handlers.onConnectionUpdate
 * @param {(response: object) => void} [handlers.onHandshakeRejected]
 */
export function setupEventListeners(
  sock,
  {
    saveCreds,
    onConnectionUpdate,
    onHandshakeRejected,
    isLiveSocket,
    automation: suppliedAutomation,
    recovery,
  } = {},
) {
  // One disposer removes exactly the callbacks this call registered. Baileys
  // also listens on creds.update and lid-mapping.update, so this must not use
  // removeAllListeners by event name. A callback already queued by contained()
  // sees `disposed` and returns without calling its handler.
  let disposed = false;
  const isLive = () => {
    if (disposed) return false;
    if (typeof isLiveSocket === "function") return isLiveSocket();
    return true;
  };
  // A supplied engine must use the same generation predicate as the listener.
  const automation = suppliedAutomation || createReactionAutomation(sock, {
    dispatch: executeCommandInvocation,
    recovery,
    isLiveSocket: isLive,
  });
  automation.setIsLiveSocket?.(isLive);
  const reactions = automation.intake;
  const offline = recovery && offlineDeliveries(sock, recovery);
  const ownerNames = observeOwnerNames(sock, isLive);
  const rawUpdates = observeRawUpdates(sock, isLive);
  const bindings = [];
  const listen = (emitter, event, fn) => {
    if (!emitter || typeof emitter.on !== "function") return;
    emitter.on(event, fn);
    bindings.push([emitter, event, fn]);
  };
  // Async listeners go through this. A bare `async` listener hands its
  // promise to Baileys' emitter, which drops it — so one rejection anywhere in
  // the message pipeline becomes an unhandledRejection, and src/index.js turns
  // that into a process exit. A group lookup failing mid-disconnect is exactly
  // the case the reconnect ladder exists to survive, so it must not be fatal.
  const contained = (label, handler) => (...args) => {
    Promise.resolve()
      .then(() => {
        if (disposed) return;
        return handler(...args);
      })
      .catch((err) => logger.error({ err }, `[Events] ${label} handler failed`));
  };
  // Intake is synchronous and bounded; do not queue a payload-capturing
  // microtask per reaction in a storm. Keep existing async routing contained.
  const intake = (label, handler) => (...args) => {
    try {
      if (!isLive()) {
        if (!disposed && label === "messages.reaction" && Array.isArray(args[0])) {
          for (const entry of args[0].slice(0, REACTION_LIMITS.maxBatch))
            reactions.recordDrop?.(entry, "REACTION_STALE_GENERATION");
        }
        return;
      }
      return handler(...args);
    } catch {
      reactions.close(true);
      logger.warn({ event: label }, "[Events] reaction intake failed; paused until reconnect");
    }
  };
  const connectionUpdate = contained("connection.update", (update) => onConnectionUpdate?.(update));

  listen(sock.ev, "connection.update", (update) => {
    if (update?.connection === "open") reactions.open();
    if (update?.connection === "close") {
      rawUpdates.close();
      ownerNames.close();
      reactions.close();
    }
    connectionUpdate(update);
  });

  // Stanza dispatch precedes decryption and the buffered upsert.
  listen(sock.ws, "CB:message", (node) => {
    try {
      if (!isLive()) return;
      if (node?.attrs?.offline) return offline?.note(node);
      reactions.noteArrival?.(node?.attrs?.id, node?.attrs);
    } catch {}
  });

  listen(sock.ws, "CB:ack,class:message", (node) => {
    try {
      if (isLive()) require("../utils/progressReaction.cjs").observeAck(node?.attrs);
    } catch {}
  });

  // A handshake the server answered with an HTTP status instead of an upgrade.
  //
  // This has to be listened for or the connection hangs silently forever: ws
  // only calls abortHandshake() when NOTHING is listening for
  // 'unexpected-response' (ws/lib/websocket.js:928), and Baileys' own
  // WebSocketClient registers a re-emitting listener for it — which satisfies
  // that guard and then does nothing with the event. A proxy answering 407
  // therefore produced no error, no close and no connection.update at all: the
  // session simply sat in `starting` until somebody noticed.
  listen(
    sock.ws,
    "unexpected-response",
    contained("unexpected-response", (_request, response) => {
      onHandshakeRejected?.(response);
    }),
  );

  // Save credentials
  if (saveCreds) listen(sock.ev, "creds.update", saveCreds);

  // Address-book names (`name`) and push names (`notify`) from the linked phone.
  // No history sync — these events are the live contact list WhatsApp already
  // pushes. persist `name` as saved_name; never treat `notify` as a saved name.
  const persistContacts = (contacts) => {
    const list = Array.isArray(contacts) ? contacts : contacts ? [contacts] : [];
    for (const contact of list) applyContactRecord(contact);
  };
  listen(sock.ev, "contacts.upsert", contained("contacts.upsert", persistContacts));
  listen(sock.ev, "contacts.update", contained("contacts.update", persistContacts));

  // V7: LID mapping updates
  listen(sock.ev, "lid-mapping.update", (updates) => {
    const mappings = store.lidMappingsFromUpdate(updates);
    logger.info(`[LID] Received ${mappings.length} LID mapping updates`);
    if (mappings.length > 0) storeLidPnMappings(mappings);
  });

  // Group metadata updates. A participants array is a full roster (Baileys
  // emits that from its groups dirty refresh). The request that produced it
  // started at an unknown time, so it is stored only when this group had no
  // roster event in the last 10 minutes. A newer event makes it a refresh
  // hint. Anything else is a partial patch: merge it, keep the remaining
  // TTL, and never invent an entry.
  listen(sock.ev, "groups.upsert", (updates) => {
    for (const group of updates || []) {
      if (!group?.id) continue;
      const stored = storeUnsolicitedFullRoster(sock, group.id, group);
      if (!stored) continue;
      logger.info("[Cache] Caching group metadata");
      logger.debugOnly.info({ group: group.id }, "[Cache] Caching group metadata");
      upsertGroupDirectory(group.id, {
        subject: stored.subject || null,
        participantCount: stored.participants?.length ?? null,
      });
    }
  });

  listen(sock.ev, "groups.update", (updates) => {
    for (const group of updates || []) if (group?.id) automation.cancelChat(group.id);
    for (const group of updates || []) {
      if (!group?.id) continue;
      if (Array.isArray(group.participants)) {
        const stored = storeUnsolicitedFullRoster(sock, group.id, group);
        if (!stored) continue;
        upsertGroupDirectory(group.id, {
          subject: stored.subject || null,
          participantCount: stored.participants?.length ?? null,
        });
        continue;
      }
      const next = mergePartialGroupMetadata(group.id, group) || group;
      upsertGroupDirectory(group.id, {
        subject: next.subject || null,
        participantCount: next.participants?.length ?? null,
      });
    }
  });

  // Incoming messages
  const route = contained("messages.upsert", (payload) => handleIncomingMessage(sock, payload));
  const observe = intake("messages.upsert", (payload, recovered) =>
    reactions.observeUpsert(payload, recovered),
  );
  listen(sock.ev, "messages.upsert", (m) => {
    if (!isLive() || m?.requestId) return;
    if (!offline || !Array.isArray(m?.messages) || !["append", "notify"].includes(m.type)) {
      observe(m);
      route(m);
      return;
    }
    const accepted = [];
    const replay = [];
    const recovered = new Set();
    const oversized = m.messages.length > REACTION_LIMITS.maxBatch;
    if (oversized) observe(m); // Preserve the intake's fail-closed overflow handling.
    for (const msg of m.messages) {
      const type = offline.classify(msg, m.type, reactions.ttlMs);
      if (type === "append") {
        if (!oversized) replay.push(msg);
        continue;
      }
      if (type === "offline") recovered.add(msg);
      accepted.push(msg);
    }
    if (replay.length) observe({ type: "append", messages: replay });
    if (!accepted.length) return;
    const payload = { type: "notify", messages: accepted };
    if (!oversized) observe(payload, recovered);
    route(payload);
  });

  listen(
    sock.ev,
    "messages.reaction",
    intake("messages.reaction", (entries) => reactions.observeReactions(entries)),
  );
  listen(
    sock.ev,
    "messages.update",
    intake("messages.update", (entries) => reactions.observeUpdates(entries)),
  );
  listen(
    sock.ev,
    "messages.delete",
    intake("messages.delete", (payload) => reactions.observeDeletes(payload)),
  );

  // Group participant updates. Mark the roster stale in this turn, before the
  // contained handler's microtask and before any await. Every action (add,
  // remove, promote, demote, modify, leave) can change who must receive a
  // sender key, so pending reaction work for the group is cancelled here.
  // cancelChat leaves a kick receipt running when this update is only the
  // removal that kick already started. The receipt reads the live roster
  // again before it is sent.
  listen(sock.ev, "group-participants.update", (update) => {
    markRosterChanged(sock, update?.id);
    if (update?.id) automation.cancelChat(update.id, update);
    contained(
      "group-participants.update",
      (payload) => handleGroupParticipantsUpdate(sock, payload),
    )(update);
  });

  // Group join requests
  listen(
    sock.ev,
    "group-requests.update",
    contained("group-requests.update", (events) => handleGroupJoinRequests(sock, events)),
  );

  return () => {
    disposed = true;
    rawUpdates.close();
    ownerNames.close();
    for (const [emitter, event, fn] of bindings) {
      try {
        emitter.off?.(event, fn);
      } catch {}
    }
    bindings.length = 0;
  };
}

// Baileys can fold an acknowledgement into an upsert without emitting an update on flush.
function observeRawUpdates(sock, isLive) {
  const ev = sock.ev;
  const emit = ev.emit;
  let closed = false;
  const observe = function (event, ...args) {
    try {
      if (!closed && event === "messages.update" && isLive())
        require("../utils/progressReaction.cjs").observeUpdates(args[0]);
    } catch {}
    return emit.call(this, event, ...args);
  };
  ev.emit = observe;

  return {
    close() {
      closed = true;
      if (ev.emit === observe) ev.emit = emit;
    },
  };
}

// Baileys rc14 emits an offline own message as append, then synchronously
// emits the same pushName in creds.update. An app-state rename uses the same
// creds payload. Observe the pair at emission: the buffer delays upserts and
// can merge or delete them entirely. Forward every event unchanged.
function observeOwnerNames(sock, isLive) {
  const ev = sock.ev;
  const emit = ev.emit;
  let lastCredsName = cleanOwnerName(sock.authState?.creds?.me?.name);
  let precedingReplay = null;
  let pending = null;
  let timer;
  let closed = false;

  const cancel = () => {
    clearTimeout(timer);
    timer = undefined;
    pending = null;
  };
  const isBuffering = () => ev.isBuffering?.() === true;
  const persist = ({ name, id, epoch }) => {
    if (closed || !isLive() || sock.user?.id !== id || accountEpoch() !== epoch) return;
    try {
      updateOwnerDisplayName(sock, name);
    } catch (err) {
      logger.warn({ err }, "[User Metadata] owner display name update failed");
    }
  };
  const settle = () => {
    if (!pending) return;
    const remaining = pending.deadline - performance.now();
    if (closed || !isLive() || remaining <= 0) {
      cancel();
      return;
    }
    if (isBuffering()) {
      timer ??= setTimeout(() => {
        timer = undefined;
        settle();
      }, Math.min(remaining, OWNER_NAME_BUFFER_POLL_MS));
      timer.unref?.();
      return;
    }
    const candidate = pending;
    cancel();
    persist(candidate);
  };
  const submit = (name, id, fromCreds) => {
    const epoch = accountEpoch();
    if (!isBuffering() && !fromCreds) {
      cancel();
      persist({ name, id, epoch });
      return;
    }
    const deadline = pending?.deadline ?? performance.now() + OWNER_NAME_BUFFER_TIMEOUT_MS;
    if (!pending) queueMicrotask(settle);
    pending = { name, id, epoch, fromCreds, deadline };
  };

  const observe = function (event, ...args) {
    const previousReplay = precedingReplay;
    precedingReplay = null;
    if (!closed && (event === "messages.upsert" || event === "creds.update") && isLive()) {
      const [payload] = args;
      const id = sock.user?.id;
      if (id && event === "messages.upsert" && Array.isArray(payload?.messages)) {
        const own = payload.messages.find(
          (msg) => msg?.key?.fromMe && cleanOwnerName(msg.pushName),
        );
        const name = cleanOwnerName(own?.pushName);
        if (name && payload.type === "append") {
          const replay = { name, id };
          precedingReplay = replay;
          queueMicrotask(() => {
            if (precedingReplay === replay) precedingReplay = null;
          });
          // Also drop a matching candidate if an append is already queued
          // behind it in this buffer.
          if (pending?.fromCreds && pending.name === name && pending.id === id) cancel();
        } else if (name && payload.type === "notify") {
          submit(name, id, false);
        }
      }
      if (id && event === "creds.update" && payload?.me?.id === id) {
        const name = cleanOwnerName(payload.me.name);
        if (name && name !== lastCredsName) {
          lastCredsName = name;
          if (previousReplay?.name !== name || previousReplay.id !== id) submit(name, id, true);
        }
      }
    }
    return emit.call(this, event, ...args);
  };
  ev.emit = observe;

  return {
    close() {
      closed = true;
      precedingReplay = null;
      cancel();
      if (ev.emit === observe) ev.emit = emit;
    },
  };
}
