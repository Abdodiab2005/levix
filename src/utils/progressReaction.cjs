// Transient reactions only. No message text is kept here.
const { accountEpoch } = require("../db/store.cjs");
const { canonicalJid } = require("../messaging/router.cjs");
const logger = require("./logger.cjs");

const PHASES = Object.freeze({
  thinking: "🧠",
  calculating: "🧮",
  searching: "🔍",
  transcribing: "🎙️",
  converting: "🔄",
  downloading: "⬇️",
  translating: "🌐",
  shortening: "🔗",
  membership: "👥",
  speaking: "🔊",
});
const LIMITS = Object.freeze({
  gap: 1000,
  window: 60000,
  perChat: 30,
  targets: 256,
  watchdog: 300000,
  deadline: 5000,
  ackTtl: 120000, // Baileys retains acknowledgements for twice its default query timeout.
});
const owners = new Map();
const chats = new Map();
const targetSends = new Map();
const acceptedSends = new Map();
const LIVE = Symbol.for("levix.socketLive");
const READY = Symbol.for("levix.runtimeReady");
const defaultClock = {
  now: () => Date.now(),
  setTimeout: (fn, ms) => setTimeout(fn, ms),
  clearTimeout: (id) => clearTimeout(id),
};
const validId = /^[A-Za-z0-9_-]{1,128}$/;

function alive(sock) {
  try {
    const live = sock?.[LIVE];
    return sock?.[READY] !== false && (typeof live !== "function" || live());
  } catch {
    return false;
  }
}
function target(jid, msg) {
  const key = msg?.key;
  const chat = canonicalJid(jid);
  if (
    msg?.reactionTriggered ||
    !chat ||
    canonicalJid(key?.remoteJid) !== chat ||
    typeof key?.id !== "string" ||
    !validId.test(key.id) ||
    typeof key.fromMe !== "boolean"
  )
    return null;
  return { chat, key: { ...key }, slot: JSON.stringify([chat, key.id, key.fromMe]) };
}
function permitted(chat, now) {
  for (const [name, times] of chats) {
    while (times.length && times[0] <= now - LIMITS.window) times.shift();
    if (!times.length) chats.delete(name);
  }
  let times = chats.get(chat);
  if (!times) {
    if (chats.size >= LIMITS.targets) return false;
    times = [];
    chats.set(chat, times);
  }
  if (times.length >= LIMITS.perChat) return false;
  times.push(now);
  return true;
}
function release(op) {
  op.clock.clearTimeout(op.timer);
  if (owners.get(op.slot) === op) owners.delete(op.slot);
}
function wait(clock, ms) {
  return new Promise((resolve) => clock.setTimeout(resolve, ms));
}

function forgetSend(id) {
  const entry = acceptedSends.get(id);
  if (!entry) return;
  acceptedSends.delete(id);
  if (entry.timer != null) entry.clock.clearTimeout(entry.timer);
}

function trackSend(id, clock, action) {
  forgetSend(id);
  const tracked = { action, clock, pending: true, rejected: false };
  acceptedSends.set(id, tracked);
  return tracked;
}

function settleSend(id, tracked) {
  // An acknowledgement may have removed the entry during relay.
  if (acceptedSends.get(id) !== tracked) return;
  const { clock } = tracked;
  tracked.pending = false;
  tracked.expiresAt = clock.now() + LIMITS.ackTtl;
  tracked.timer = clock.setTimeout(() => acceptedSends.delete(id), LIMITS.ackTtl);
  tracked.timer?.unref?.();
  // Keep settled entries in settlement order for eviction.
  acceptedSends.delete(id);
  acceptedSends.set(id, tracked);
}

// For regular chats Baileys 7.2 emits messages.update for a rejection,
// but a successful server acknowledgement is only on the socket.
function observeAck(attrs) {
  if (!attrs?.id || attrs.error || attrs.edit) return;
  const tracked = acceptedSends.get(attrs.id);
  if (!tracked || tracked.rejected) return;
  forgetSend(attrs.id);
  logger.debugOnly.debug({ action: tracked.action }, "[Progress reaction] server acknowledged");
}

function observeUpdates(updates) {
  try {
    if (!Array.isArray(updates)) return;
    for (let i = 0; i < Math.min(updates.length, 100); i++) {
      const entry = updates[i];
      if (entry?.key?.fromMe !== true) continue;
      const id = entry.key.id;
      const tracked = acceptedSends.get(id);
      if (!tracked || tracked.rejected) continue;
      if (!tracked.pending && tracked.expiresAt <= tracked.clock.now()) {
        forgetSend(id);
        continue;
      }

      // Baileys WAMessageStatus: ERROR = 0, SERVER_ACK = 2.
      const status = entry.update?.status;
      if (!Number.isFinite(status) || (status !== 0 && status < 2)) continue;
      if (status !== 0) {
        forgetSend(id);
        continue;
      }
      tracked.rejected = true;
      if (!tracked.pending) forgetSend(id);
      const params = entry.update.messageStubParameters;
      const code = Array.isArray(params) ? params[0] : undefined;
      const validCode =
        typeof code === "string" && code.length > 0 && code.length <= 5 && !/\D/.test(code);
      logger.warn(
        { reason: "server_rejected", action: tracked.action, ...(validCode ? { code } : {}) },
        "[Progress reaction] server rejected send",
      );
    }
  } catch {}
}

function skippedSend(reason, phase) {
  logger.debug({ reason, phase: phase ?? "clear" }, "[Progress reaction] send skipped");
  return reason;
}

function wireBlock(op, cache) {
  if (owners.get(op.slot) !== op) return "superseded";
  if (!alive(op.sock)) return "socket_unavailable";
  if (cache.outboundIdsSaturated() || !cache.outboundIdCapacityAvailable()) {
    return "outbound_ids_full";
  }
  return null;
}

// A rejection observed before sendMessage resolves fails the write. A later
// rejection is logged by observeUpdates.
async function wire(op, phase) {
  let cache, resetLinkedReactionSlot, generateMessageIDV2;
  try {
    [cache, { resetLinkedReactionSlot }, { generateMessageIDV2 }] = await Promise.all([
      import("./recentMessageCache.esm.js"),
      import("../automation/reactions.js"),
      import("@whiskeysockets/baileys"),
    ]);
  } catch {
    return skippedSend("module_unavailable", phase);
  }
  const beforeWait = wireBlock(op, cache);
  if (beforeWait) return skippedSend(beforeWait, phase);
  const previous = op.lastSend ?? targetSends.get(op.slot);
  const delay = previous == null ? 0 : LIMITS.gap - (op.clock.now() - previous);
  if (delay > 0) await wait(op.clock, delay);
  const afterWait = wireBlock(op, cache);
  if (afterWait) return skippedSend(afterWait, phase);
  let evictId;
  if (acceptedSends.size >= LIMITS.targets * 4) {
    for (const [id, entry] of acceptedSends) {
      if (!entry.pending) {
        evictId = id;
        break;
      }
    }
    if (evictId === undefined) return skippedSend("ack_capacity", phase);
  }
  if (!permitted(op.chat, op.clock.now())) return skippedSend("rate_limited", phase);
  for (const [slot, time] of targetSends)
    if (time <= op.clock.now() - LIMITS.gap) targetSends.delete(slot);
  if (!targetSends.has(op.slot) && targetSends.size >= LIMITS.targets) {
    return skippedSend("target_capacity", phase);
  }
  op.lastSend = op.clock.now();
  targetSends.set(op.slot, op.lastSend);
  const emoji = phase === null ? "" : PHASES[phase];
  const epoch = accountEpoch();
  let id, tracked;
  let sent;
  try {
    id = generateMessageIDV2(op.sock.user?.id);
    if (evictId !== undefined) forgetSend(evictId);
    // The rejection can arrive during relay, before sendMessage resolves.
    tracked = trackSend(id, op.clock, phase === null ? "clear" : "set");
    sent = await op.sock.sendMessage(
      op.chat,
      { react: { text: emoji, key: op.key } },
      { quoted: null, progressReaction: true, messageId: id },
    );
  } catch (err) {
    if (tracked) forgetSend(id);
    const errorName = err?.name;
    const statusCode = [err?.output?.statusCode, err?.statusCode].find(
      (value) => Number.isInteger(value) && value >= 0 && value <= 99999,
    );
    const code = err?.code;
    logger.warn(
      {
        reason: "send_failed",
        phase: phase ?? "clear",
        ...(typeof errorName === "string" && /^[A-Za-z]{1,40}$/.test(errorName)
          ? { errorName }
          : {}),
        ...(statusCode !== undefined ? { statusCode } : {}),
        ...(typeof code === "string" && /^[A-Z0-9_]{1,40}$/.test(code) ? { code } : {}),
      },
      "[Progress reaction] send failed",
    );
    return "send_failed";
  }
  if (sent?.refused) {
    forgetSend(id);
    return skippedSend("refused", phase);
  }
  if (tracked.rejected) {
    forgetSend(id);
    return skippedSend("server_rejected", phase);
  }
  if (!alive(op.sock) || accountEpoch() !== epoch) {
    forgetSend(id);
    logger.debug({ reason: "stale_after_send" }, "[Progress reaction] send bookkeeping skipped");
    return null;
  }
  // Preparing and relaying the set can take longer than the gap. Start the
  // display interval when the send finishes, including for an immediate clear.
  op.lastSend = op.clock.now();
  settleSend(id, tracked);
  logger.debugOnly.debug({ action: tracked.action }, "[Progress reaction] relayed");
  // A simultaneous phone reaction can race this reset; WhatsApp exposes no ordering token.
  try {
    resetLinkedReactionSlot(op.sock, op.key);
  } catch {}
  return null;
}
async function pump(op) {
  while (!op.terminal && owners.get(op.slot) === op && op.pending) {
    if (op.pending === op.phase) {
      op.pending = null;
      continue;
    }
    const last = op.lastSend ?? targetSends.get(op.slot);
    const delay = last == null ? 0 : LIMITS.gap - (op.clock.now() - last);
    if (delay > 0) await wait(op.clock, delay);
    if (op.terminal || owners.get(op.slot) !== op) break;
    const phase = op.pending;
    op.pending = null;
    if (phase === op.phase) continue;
    if (await wire(op, phase)) {
      if (!alive(op.sock)) release(op);
      break;
    }
    op.phase = phase;
  }
}
function request(op, phase) {
  if (!op || op.terminal || owners.get(op.slot) !== op || !Object.hasOwn(PHASES, phase))
    return Promise.resolve(false);
  op.pending = phase;
  if (!op.running) {
    op.running = pump(op).finally(() => {
      op.running = null;
      if (op.pending && !op.terminal && owners.get(op.slot) === op) void request(op, op.pending);
    });
  }
  return op.running.then(() => op.phase === phase);
}
async function end(op) {
  if (!op || op.terminal || owners.get(op.slot) !== op) return false;
  op.terminal = true;
  op.pending = null;
  op.clock.clearTimeout(op.timer);
  let deadline;
  const timeout = new Promise((resolve) => {
    deadline = op.clock.setTimeout(() => resolve(false), LIMITS.deadline);
  });
  const clear = (async () => {
    if (op.running) await op.running;
    if (!op.phase || owners.get(op.slot) !== op) return false;
    return (await wire(op, null)) === null;
  })();
  try {
    return await Promise.race([clear, timeout]);
  } catch {
    return false;
  } finally {
    op.clock.clearTimeout(deadline);
    // A stale or unavailable socket cannot clear the old reaction. It may remain visible.
    // A send already handed to the transport cannot be retracted after the deadline.
    release(op);
  }
}
async function begin(sock, jid, msg, phase, clock = defaultClock) {
  if (!Object.hasOwn(PHASES, phase)) return null;
  const omit = (reason) => {
    skippedSend(reason, phase);
    return null;
  };
  if (!alive(sock)) return omit("socket_unavailable");
  const address = target(jid, msg);
  if (!address) return omit("invalid_target");
  if (owners.has(address.slot)) return omit("superseded");
  if (owners.size >= LIMITS.targets) return omit("target_capacity");
  let cache;
  try {
    cache = await import("./recentMessageCache.esm.js");
  } catch {
    return omit("module_unavailable");
  }
  const { outboundIdsSaturated, outboundIdCapacityAvailable } = cache;
  if (outboundIdsSaturated() || !outboundIdCapacityAvailable()) return omit("outbound_ids_full");
  if (!alive(sock)) return omit("socket_unavailable");
  if (owners.has(address.slot)) return omit("superseded");
  if (owners.size >= LIMITS.targets) return omit("target_capacity");
  const op = {
    ...address,
    sock,
    clock,
    phase: null,
    pending: null,
    running: null,
    terminal: false,
    lastSend: null,
  };
  owners.set(op.slot, op);
  op.timer = clock.setTimeout(() => {
    void end(op);
  }, LIMITS.watchdog);
  op.timer?.unref?.();
  await request(op, phase);
  if (op.phase) return op;
  release(op);
  return null;
}
module.exports = { PHASES, LIMITS, begin, request, end, observeUpdates, observeAck };
