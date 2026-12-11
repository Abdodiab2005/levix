// Transient reactions only. No message text is kept here.
const { canonicalJid } = require("../messaging/router.cjs");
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
});
const owners = new Map();
const chats = new Map();
const targetSends = new Map();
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
async function wire(op, emoji) {
  let cache, resetLinkedReactionSlot;
  try {
    [cache, { resetLinkedReactionSlot }] = await Promise.all([
      import("./recentMessageCache.esm.js"),
      import("../automation/reactions.js"),
    ]);
  } catch {
    return false;
  }
  const { outboundIdsSaturated, outboundIdCapacityAvailable } = cache;
  if (
    owners.get(op.slot) !== op ||
    !alive(op.sock) ||
    outboundIdsSaturated() ||
    !outboundIdCapacityAvailable()
  )
    return false;
  const previous = targetSends.get(op.slot);
  const delay = previous == null ? 0 : LIMITS.gap - (op.clock.now() - previous);
  if (delay > 0) await wait(op.clock, delay);
  if (
    owners.get(op.slot) !== op ||
    !alive(op.sock) ||
    outboundIdsSaturated() ||
    !outboundIdCapacityAvailable() ||
    !permitted(op.chat, op.clock.now())
  )
    return false;
  for (const [slot, time] of targetSends)
    if (time <= op.clock.now() - LIMITS.gap) targetSends.delete(slot);
  if (!targetSends.has(op.slot) && targetSends.size >= LIMITS.targets) return false;
  targetSends.set(op.slot, op.clock.now());
  op.lastSend = op.clock.now();
  try {
    // The production wrapper assigns and remembers the outbound ID before relay.
    const sent = await op.sock.sendMessage(
      op.chat,
      { react: { text: emoji, key: op.key } },
      { quoted: null, progressReaction: true },
    );
    if (sent?.refused) return false;
    // A simultaneous phone reaction can race this reset; WhatsApp exposes no ordering token.
    try {
      resetLinkedReactionSlot(op.sock, op.key);
    } catch {}
    return true;
  } catch {
    return false;
  }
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
    if (!(await wire(op, PHASES[phase]))) {
      if (!op.phase || !alive(op.sock)) release(op);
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
    return wire(op, "");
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
  if (!Object.hasOwn(PHASES, phase) || !alive(sock)) return null;
  const address = target(jid, msg);
  if (!address || owners.has(address.slot) || owners.size >= LIMITS.targets) return null;
  let cache;
  try {
    cache = await import("./recentMessageCache.esm.js");
  } catch {
    return null;
  }
  const { outboundIdsSaturated, outboundIdCapacityAvailable } = cache;
  if (
    outboundIdsSaturated() ||
    !outboundIdCapacityAvailable() ||
    !alive(sock) ||
    owners.has(address.slot) ||
    owners.size >= LIMITS.targets
  )
    return null;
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
  return op;
}
module.exports = { PHASES, LIMITS, begin, request, end };
