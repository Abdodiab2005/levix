// Transient reactions only. No message text is kept here.
const { sanitizeText } = require("../diagnostics/sanitize.cjs");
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
  entry.op.clock.clearTimeout(entry.timer);
}

function trackSend(id, op, action) {
  forgetSend(id);
  if (acceptedSends.size >= LIMITS.targets * 4) {
    forgetSend(acceptedSends.keys().next().value);
  }
  const expiresAt = op.clock.now() + LIMITS.ackTtl;
  const timer = op.clock.setTimeout(() => acceptedSends.delete(id), LIMITS.ackTtl);
  timer?.unref?.();
  acceptedSends.set(id, { op, action, expiresAt, timer });
}

function observeUpdates(updates) {
  try {
    if (!Array.isArray(updates)) return;
    for (let i = 0; i < Math.min(updates.length, 100); i++) {
      const entry = updates[i];
      if (entry?.key?.fromMe !== true) continue;
      const id = entry.key.id;
      const tracked = acceptedSends.get(id);
      if (!tracked) continue;
      if (tracked.expiresAt <= tracked.op.clock.now()) {
        forgetSend(id);
        continue;
      }

      // Baileys WAMessageStatus: ERROR = 0, SERVER_ACK = 2.
      const status = entry.update?.status;
      if (!Number.isFinite(status) || (status !== 0 && status < 2)) continue;
      forgetSend(id);
      if (status !== 0) continue;
      tracked.op.serverRejected = true;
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

// A null result means the write was accepted by sendMessage. WhatsApp may
// still reject it in a subsequent messages.update event.
async function wire(op, phase) {
  let cache, resetLinkedReactionSlot;
  try {
    [cache, { resetLinkedReactionSlot }] = await Promise.all([
      import("./recentMessageCache.esm.js"),
      import("../automation/reactions.js"),
    ]);
  } catch {
    return skippedSend("module_unavailable", phase);
  }
  const beforeWait = wireBlock(op, cache);
  if (beforeWait) return skippedSend(beforeWait, phase);
  const previous = targetSends.get(op.slot);
  const delay = previous == null ? 0 : LIMITS.gap - (op.clock.now() - previous);
  if (delay > 0) await wait(op.clock, delay);
  const afterWait = wireBlock(op, cache);
  if (afterWait) return skippedSend(afterWait, phase);
  if (!permitted(op.chat, op.clock.now())) return skippedSend("rate_limited", phase);
  for (const [slot, time] of targetSends)
    if (time <= op.clock.now() - LIMITS.gap) targetSends.delete(slot);
  if (!targetSends.has(op.slot) && targetSends.size >= LIMITS.targets) {
    return skippedSend("target_capacity", phase);
  }
  targetSends.set(op.slot, op.clock.now());
  op.lastSend = op.clock.now();
  const emoji = phase === null ? "" : PHASES[phase];
  let sent;
  try {
    // The production wrapper assigns and remembers the outbound ID before relay.
    sent = await op.sock.sendMessage(
      op.chat,
      { react: { text: emoji, key: op.key } },
      { quoted: null, progressReaction: true },
    );
  } catch (err) {
    const message = typeof err === "string" ? err : err?.message;
    const detail =
      typeof message === "string"
        ? sanitizeText(
            (emoji ? message.replaceAll(emoji, "<reaction>") : message)
              .replaceAll(op.key.id, "<id>")
              .replace(/\b3EB0[0-9a-f]{18}\b/gi, "<id>")
              .replace(/\+?\d{6,}/g, "<number>"),
            200,
          )
        : "";
    const statusCode = err?.output?.statusCode;
    logger.warn(
      {
        reason: "send_failed",
        phase: phase ?? "clear",
        detail,
        ...(Number.isInteger(statusCode) && statusCode >= 0 && statusCode <= 99999
          ? { statusCode }
          : {}),
      },
      "[Progress reaction] send failed",
    );
    return "send_failed";
  }
  if (sent?.refused) return skippedSend("refused", phase);
  const id = sent?.key?.id;
  if (typeof id === "string" && validId.test(id)) trackSend(id, op, phase === null ? "clear" : "set");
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
    const last = targetSends.get(op.slot);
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
  return op.running.then(() => true);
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
  if (!address) return null;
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
module.exports = { PHASES, LIMITS, begin, request, end, observeUpdates };
