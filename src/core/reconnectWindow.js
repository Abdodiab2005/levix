// One per WhatsAppSession. Keep only sanitized originals and bounded delivery
// IDs across sockets. A socket's callbacks, jobs and ingress evidence die with it.
import { createRequire } from "node:module";
import * as baileys from "@whiskeysockets/baileys";
import { isOutboundId } from "../utils/recentMessageCache.esm.js";

const require = createRequire(import.meta.url);
const store = require("../db/store.cjs");
const { MAX_WINDOW_MS } = require("../automation/limits.cjs");

export class ReconnectWindow {
  #account;
  #epoch;
  #timer;
  #unsubscribe;
  #seen = new Map();
  #overflowUntil = 0;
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

  // Never evict an unexpired claim to make room for a later replay.
  claim(id, offline, time) {
    this.#prune(time);
    const previous = this.#seen.get(id);
    if (previous) return !offline && !previous.offline;
    if (this.#seen.size >= 10_000) {
      this.#overflowUntil = time + MAX_WINDOW_MS;
      return !offline;
    }
    if (offline && time < this.#overflowUntil) return false;
    this.#seen.set(id, { offline, expires: time + MAX_WINDOW_MS + 30_000 });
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

  clear() {
    clearInterval(this.#timer);
    this.#unsubscribe?.();
    this.#unsubscribe = undefined;
    this.#account = undefined;
    this.since = Infinity;
    this.resumed = false;
    this.#originals.clear();
    this.#seen.clear();
    this.#overflowUntil = 0;
  }
}

// Baileys also uses append for local echoes, history and requested resends.
// Only a matching offline server stanza on this socket proves delivery.
// A buffered batch can inherit its first item's type, so classify per message.
export function offlineDeliveries(sock, recovery) {
  const stamps = new Map();
  const validId = (id) => typeof id === "string" && /^[A-Za-z0-9_-]{1,128}$/.test(id);
  return {
    note(node) {
      const { id, t } = node.attrs;
      if (!validId(id) || stamps.size >= 2000) return;
      const { key } = baileys.decodeMessageNode(node, sock.user.id, sock.user.lid).fullMessage;
      stamps.set(id, {
        chat: baileys.jidNormalizedUser(key.remoteJid),
        participant: baileys.jidNormalizedUser(key.participant),
        own: key.fromMe,
        timestamp: Number(t) * 1000,
      });
    },
    classify(msg, type, ttlMs) {
      const key = msg?.key;
      const id = key?.id;
      if (!validId(id)) return type;
      const stamp = stamps.get(id);
      const time = Date.now();
      if (!recovery.current(sock)) return stamp ? "append" : type;
      if (!stamp) {
        if (
          type === "notify" &&
          msg.message &&
          msg.messageStubType == null &&
          !recovery.claim(id, false, time)
        )
          return "append";
        return type;
      }
      stamps.delete(id);
      if (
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
        stamp.timestamp !== Number(msg.messageTimestamp) * 1000 ||
        stamp.chat !== key.remoteJid ||
        stamp.participant !== baileys.jidNormalizedUser(key.participant) ||
        !/^(?:\d+@(s\.whatsapp\.net|lid)|\d+(?:-\d+)?@g\.us)$/.test(stamp.chat) ||
        !recovery.claim(id, true, time)
      )
        return "append";
      return "offline";
    },
  };
}
