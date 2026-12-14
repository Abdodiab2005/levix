// One per WhatsAppSession. Keep only sanitized originals and bounded delivery
// IDs across sockets. A socket's callbacks, jobs and ingress evidence die with it.
import { createRequire } from "node:module";
import * as baileys from "@whiskeysockets/baileys";
import { isOutboundId } from "../utils/recentMessageCache.esm.js";

const require = createRequire(import.meta.url);
const store = require("../db/store.cjs");
const logger = require("../utils/logger.cjs");
const { MAX_WINDOW_MS } = require("../automation/limits.cjs");

// Delivery IDs claimed for routing, across the sockets of one account.
export const CLAIM_LIMIT = 10_000;
// Per socket: offline stanzas with their metadata, and live stanza IDs that
// have not reached their upsert yet.
export const OFFLINE_LIMIT = 5000;
export const LIVE_LIMIT = 5000;
// A server timestamp can run ahead of the local receive time.
const SKEW_MS = 30_000;
const WARN_INTERVAL_MS = 10 * 60_000;

const idOf = (value) =>
  typeof value === "string" && value.length > 0 && value.length <= 128 ? value : null;

export class ReconnectWindow {
  #account;
  #epoch;
  #timer;
  #unsubscribe;
  // id -> { exclusive, receivedAt, expires }, in receive order.
  #seen = new Map();
  // Receive time of the newest claim evicted for capacity. An older offline
  // delivery may already have run live and is refused.
  #evictedThrough = Number.NEGATIVE_INFINITY;
  #warned = new Map();
  #originals = new Map();
  since = Infinity;
  resumed = false;

  open(sock, time) {
    const account = baileys.jidNormalizedUser(sock.user?.id);
    const epoch = store.accountEpoch();
    if (!account || this.#account !== account || this.#epoch !== epoch) {
      this.clear();
      if (!account) return new Map();
      this.#account = account;
      this.#epoch = epoch;
      this.since = time;
      this.#unsubscribe = store.subscribeReactionChanges((change) => {
        if (change.account) this.clear();
        else if (
          change.type === "rule" ||
          change.key === "reaction:enabled" ||
          change.key === "reaction:window"
        )
          this.#originals.clear();
      });
    } else {
      this.resumed = true;
    }
    clearInterval(this.#timer);
    this.#prune(time);
    const originals = this.#originals;
    this.#originals = new Map();
    return originals;
  }

  current(sock) {
    return (
      !!this.#account &&
      this.#epoch === store.accountEpoch() &&
      this.#account === baileys.jidNormalizedUser(sock.user?.id)
    );
  }

  #prune(time) {
    for (const [id, { expires }] of this.#seen) {
      if (expires > time) break;
      this.#seen.delete(id);
    }
  }

  // Rate-limited diagnostics. Never includes IDs, JIDs or content.
  warn(kind, detail, time = Date.now()) {
    const last = this.#warned.get(kind);
    if (last !== undefined && time - last < WARN_INTERVAL_MS) return;
    this.#warned.set(kind, time);
    logger.warn({ kind, ...detail }, "[Reconnect] offline recovery limited");
  }

  // Whether every earlier claim that could match this server timestamp is
  // still held. Capacity eviction moves this boundary forward.
  provable(timestampMs) {
    return timestampMs > this.#evictedThrough + SKEW_MS;
  }

  /**
   * Claim one delivery ID for routing. `live` repeats keep today's live
   * behavior. An `offline` delivery or a decryption `resend` runs at most once
   * and never after any other delivery of the same ID. A full table evicts the
   * oldest claim and refuses offline deliveries older than it.
   */
  claim(id, kind, time) {
    this.#prune(time);
    const previous = this.#seen.get(id);
    if (previous) return kind === "live" && !previous.exclusive;
    if (this.#seen.size >= CLAIM_LIMIT) {
      const [oldest, entry] = this.#seen.entries().next().value;
      this.#seen.delete(oldest);
      this.#evictedThrough = Math.max(this.#evictedThrough, entry.receivedAt);
      this.warn("claims_full", {
        limit: CLAIM_LIMIT,
        recoverableMs: Math.max(0, time - this.#evictedThrough - SKEW_MS),
      }, time);
    }
    this.#seen.set(id, {
      exclusive: kind !== "live",
      receivedAt: time,
      expires: time + MAX_WINDOW_MS + SKEW_MS,
    });
    return true;
  }

  park(originals, now) {
    this.#originals = originals;
    clearInterval(this.#timer);
    if (!originals.size && !this.#seen.size) return;
    // The intake's own sweep stops on close. Expire private data even if
    // every retry fails. This timer never references the old socket.
    this.#timer = setInterval(() => {
      const time = now();
      for (const [key, entry] of this.#originals)
        if (entry.expiresAt <= time) this.#originals.delete(key);
      this.#prune(time);
      if (!this.#originals.size && !this.#seen.size) clearInterval(this.#timer);
    }, 60_000);
    this.#timer.unref?.();
  }

  stats() {
    return { originals: this.#originals.size, claims: this.#seen.size };
  }

  clear() {
    clearInterval(this.#timer);
    this.#unsubscribe?.();
    this.#unsubscribe = undefined;
    this.#account = undefined;
    this.since = Infinity;
    this.resumed = false;
    this.#originals.clear();
    this.#seen.clear();
    this.#evictedThrough = Number.NEGATIVE_INFINITY;
  }
}

// Baileys also uses append for local echoes, history and requested resends,
// and a buffered batch can carry another item's type. Classify each message by
// the stanza evidence this socket saw, not by the batch label:
// - "notify": a live delivery, routed as today.
// - "offline": an offline delivery that passed every recovery check.
// - "append": anything unproven. No command, moderation or reaction runs.
export function offlineDeliveries(sock, recovery, { now = Date.now } = {}) {
  const offline = new Map(); // id -> metadata, or null when it could not be read
  const live = new Map(); // id -> true, oldest first
  let untracked = false;
  function lose(reason) {
    untracked = true;
    recovery.warn("offline_untracked", { reason, limit: OFFLINE_LIMIT });
  }
  function verify(id, stamp, msg, ttlMs, time) {
    const key = msg.key;
    if (
      !stamp ||
      !recovery.resumed ||
      stamp.own ||
      key.fromMe !== false ||
      isOutboundId(id) ||
      !msg.message ||
      msg.messageStubType != null ||
      !Number.isSafeInteger(stamp.timestamp) ||
      stamp.timestamp <= recovery.since ||
      stamp.timestamp <= time - ttlMs ||
      stamp.timestamp > time ||
      stamp.timestamp !== baileys.toNumber(msg.messageTimestamp) * 1000 ||
      stamp.chat !== key.remoteJid ||
      stamp.participant !== baileys.jidNormalizedUser(key.participant) ||
      !/^(?:\d+@(s\.whatsapp\.net|lid)|\d+(?:-\d+)?@g\.us)$/.test(stamp.chat)
    )
      return "append";
    if (!recovery.provable(stamp.timestamp)) {
      recovery.warn("offline_unprovable", { reason: "claims_evicted" }, time);
      return "append";
    }
    return recovery.claim(id, "offline", time) ? "offline" : "append";
  }
  return {
    get untracked() {
      return untracked;
    },
    isOffline(id) {
      return offline.has(id);
    },
    // Encrypted payload bytes of an offline stanza, 0 when unknown.
    sizeOf(id) {
      return offline.get(id)?.size ?? 0;
    },
    note(node) {
      const attrs = node?.attrs;
      if (!attrs) return;
      const id = idOf(attrs.id);
      if (!attrs.offline) {
        if (!id) return;
        live.delete(id);
        live.set(id, true);
        if (live.size > LIVE_LIMIT) live.delete(live.keys().next().value);
        return;
      }
      if (!id) return lose("invalid_id");
      if (offline.has(id)) return;
      if (offline.size >= OFFLINE_LIMIT) return lose("capacity");
      // Record the evidence first. A stanza that cannot be read stays offline
      // and fails verification.
      offline.set(id, null);
      const { key } = baileys.decodeMessageNode(node, sock.user.id, sock.user.lid).fullMessage;
      let size = 0;
      if (Array.isArray(node.content))
        for (const child of node.content)
          if ((child?.tag === "enc" || child?.tag === "plaintext") && child.content?.length)
            size += child.content.length;
      offline.set(id, {
        size,
        chat: baileys.jidNormalizedUser(key.remoteJid),
        participant: baileys.jidNormalizedUser(key.participant),
        own: key.fromMe,
        timestamp: Number(attrs.t) * 1000,
      });
    },
    classify(msg, type, ttlMs, { resend = false } = {}) {
      const id = idOf(msg?.key?.id);
      if (!id) return resend || untracked ? "append" : type;
      const time = now();
      const known = offline.has(id);
      if (!recovery.current(sock)) return known || resend ? "append" : type;
      if (known) return verify(id, offline.get(id), msg, ttlMs, time);
      if (resend) {
        // The phone answers a resend request this socket made for a stanza it
        // saw live. Anything else is unproven.
        if (!live.has(id)) return "append";
        if (!msg.message || msg.messageStubType != null) return "append";
        return recovery.claim(id, "resend", time) ? "notify" : "append";
      }
      if (type !== "notify") return type;
      // An offline stanza this socket could not record may hide in a notify
      // batch. Then only a message with its own live stanza is live.
      if (untracked && !live.has(id)) return "append";
      if (msg.message && msg.messageStubType == null && !recovery.claim(id, "live", time))
        return "append";
      return "notify";
    },
  };
}
