// Recovery of messages across WhatsApp reconnects (src/core/reconnectWindow.js
// and the messages.upsert wiring in src/core/events.js).
//
// Fake sockets only. Stanzas are built with Baileys' own decoder, delivered on
// a fake ws emitter, and their upserts on Baileys' event buffer. Classification
// reads the real clock, so every timestamp here is a whole second near now.

import { EventEmitter } from "node:events";
import {
  cleanMessage,
  decodeMessageNode,
  generateWAMessage,
  makeEventBuffer,
  proto,
} from "@whiskeysockets/baileys";
import { equal, finish, ok, require, section, useTempDataDir } from "./harness.mjs";

useTempDataDir("levix-reconnect-recovery");
const { default: processMessage } = await import(
  new URL("./Utils/process-message.js", import.meta.resolve("@whiskeysockets/baileys"))
);
const store = require("./src/db/store.cjs");
const settings = require("./src/config/settings.cjs");
const logger = require("./src/utils/logger.cjs");
const { ReconnectWindow, CLAIM_LIMIT, OFFLINE_LIMIT } = await import(
  "../src/core/reconnectWindow.js"
);
const { setupEventListeners, HOLD_LIMIT, HOLD_BYTES } = await import("../src/core/events.js");
const { withOutboundSavers } = await import("../src/core/socket.js");
const { createReactionAutomation } = await import("../src/automation/engine.js");
const { loadCommands } = await import("../src/handlers/command.handler.js");
const { timing } = await import("../src/utils/sendBotMessage.esm.js");
const { WhatsAppSession } = await import("../src/core/session.js");
const { MAX_WINDOW_MS } = require("./src/automation/limits.cjs");
timing.sleep = async () => {};
await require("./src/utils/permissions.cjs").primePermissions();
await loadCommands();
settings.set("bot_language", "en");

const READY = Symbol.for("levix.runtimeReady");
const me = { id: "201000000099:2@s.whatsapp.net", lid: "999999999:2@lid" };
const peer = "201000000011@s.whatsapp.net";
const quiet = { debug() {}, trace() {}, warn() {} };
const roundTrip = (msg) => proto.Message.decode(proto.Message.encode(msg).finish());
const tick = () => new Promise((resolve) => setImmediate(resolve));
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const second = () => Math.floor(Date.now() / 1000) * 1000;
let time = second();
let seq = 0;

function stanza(message, { at = time, from = peer, id = `RC${++seq}` } = {}) {
  const node = { tag: "message", attrs: { id, from, t: String(at / 1000) } };
  const msg = decodeMessageNode(node, me.id, me.lid).fullMessage;
  msg.message = roundTrip(message);
  cleanMessage(msg, me.id, me.lid);
  return msg;
}

// Warnings by kind, for the rate-limit checks.
const warnings = [];
const realWarn = logger.warn.bind(logger);
logger.warn = (detail, ...rest) => {
  if (detail && typeof detail === "object" && detail.kind) warnings.push(detail.kind);
  return realWarn(detail, ...rest);
};

function fixture(recovery, { ready } = {}) {
  const ev = makeEventBuffer(quiet);
  const sent = [];
  const sock = withOutboundSavers({
    ev,
    ws: new EventEmitter(),
    user: me,
    groupMetadata: async () => ({ id: "x@g.us", participants: [] }),
    async sendPresenceUpdate() {},
    async sendMessage(jid, content, options) {
      const msg = await generateWAMessage(jid, content, { userJid: me.id, ...options });
      sent.push({ jid, message: roundTrip(msg.message), id: msg.key.id });
      return msg;
    },
  });
  if (ready !== undefined) sock[READY] = ready;
  const engine = createReactionAutomation(sock, { now: () => time, recovery });
  const dispose = setupEventListeners(sock, { automation: engine, recovery });
  const batches = [];
  ev.on("messages.upsert", (m) => batches.push(`${m.type}:${m.messages.map((x) => x.key.id).join(",")}`));
  ev.emit("connection.update", { connection: "open" });
  const note = (msg, { offline = false, attrs = {}, bytes = 0 } = {}) =>
    sock.ws.emit("CB:message", {
      tag: "message",
      ...(bytes ? { content: [{ tag: "enc", attrs: {}, content: Buffer.alloc(bytes) }] } : {}),
      attrs: {
        id: msg.key.id,
        from: peer,
        t: String(Number(msg.messageTimestamp)),
        ...(offline ? { offline: "1" } : {}),
        ...attrs,
      },
    });
  return {
    sock,
    sent,
    engine,
    note,
    ev,
    batches,
    held: () => dispose.held(),
    upsert(messages, type = "notify", extra = {}) {
      ev.emit("messages.upsert", { messages, type, ...extra });
    },
    // Deliver through Baileys' buffer and processor, as the wire tests do.
    async receive(msg, type) {
      ev.buffer();
      ev.emit("messages.upsert", { messages: [msg], type });
      await processMessage(msg, { ev, creds: { me }, upsertType: type });
      ev.flush();
      await engine.settled();
    },
    async settle() {
      for (let i = 0; i < 40; i++) await tick();
      await engine.settled();
      for (let i = 0; i < 10; i++) await tick();
    },
    close() {
      dispose();
      engine.close();
      ev.destroy();
    },
  };
}

// The first open fixes the account's boundary; the next socket resumes it.
function resumed(recovery, options) {
  time = second() - 120_000;
  fixture(recovery).close();
  time = second();
  return fixture(recovery, options);
}

const ping = (at = second() - 60_000) => stanza({ conversation: "!ping" }, { at });

store.setReactionAutomationEnabled(false);

section("A decryption resend runs its command once");
{
  const recovery = new ReconnectWindow();
  time = second();
  const f = fixture(recovery);
  try {
    const msg = ping(second());
    f.note(msg);
    f.upsert([{ key: msg.key, messageTimestamp: msg.messageTimestamp, messageStubType: 2 }]);
    await f.settle();
    equal("the undecryptable stub runs nothing", f.sent.length, 0);
    f.upsert([msg], "notify", { requestId: "pdo-1" });
    await f.settle();
    equal("the phone resend runs the command", f.sent.length, 1);
    equal("the reply stays in the source chat", f.sent[0]?.jid, peer);
    f.upsert([msg], "notify", { requestId: "pdo-2" });
    await f.settle();
    equal("a second resend does not run again", f.sent.length, 1);
    f.note(msg);
    f.upsert([msg]);
    await f.settle();
    equal("a late live copy after the resend does not run again", f.sent.length, 1);

    const livedFirst = ping(second());
    f.note(livedFirst);
    f.upsert([livedFirst]);
    await f.settle();
    equal("a live command runs", f.sent.length, 2);
    f.upsert([livedFirst], "notify", { requestId: "pdo-3" });
    await f.settle();
    equal("a resend of a message that already ran is ignored", f.sent.length, 2);

    const unseen = ping(second());
    f.upsert([unseen], "notify", { requestId: "pdo-4" });
    await f.settle();
    equal("a resend for a stanza this socket never saw runs nothing", f.sent.length, 2);
  } finally {
    f.close();
    recovery.clear();
  }

  // Without a recovery window (direct callers), a resend routes as before.
  time = second();
  const plain = fixture(undefined);
  try {
    plain.upsert([ping(second())], "notify", { requestId: "pdo-5" });
    await plain.settle();
    equal("without recovery a resend still routes", plain.sent.length, 1);
  } finally {
    plain.close();
  }
}

section("A resend of an offline stanza needs offline verification");
{
  const recovery = new ReconnectWindow();
  time = second();
  const first = fixture(recovery);
  try {
    const msg = ping();
    first.note(msg, { offline: true });
    first.upsert([msg], "notify", { requestId: "pdo-6" });
    await first.settle();
    equal("first socket: an offline resend does not run", first.sent.length, 0);
  } finally {
    first.close();
    recovery.clear();
  }
  const f = resumed(recovery);
  try {
    const msg = ping();
    f.note(msg, { offline: true });
    f.upsert([{ key: msg.key, messageTimestamp: msg.messageTimestamp, messageStubType: 2 }], "append");
    f.upsert([msg], "notify", { requestId: "pdo-7" });
    await f.settle();
    equal("resumed socket: a verified offline resend runs", f.sent.length, 1);
    f.upsert([msg], "notify", { requestId: "pdo-8" });
    f.note(msg);
    f.upsert([msg]);
    await f.settle();
    equal("later copies of it never run", f.sent.length, 1);
  } finally {
    f.close();
    recovery.clear();
  }
}

section("Offline commands across reconnects run once");
{
  const recovery = new ReconnectWindow();
  let f = resumed(recovery);
  try {
    const msg = ping();
    f.note(msg, { offline: true });
    f.upsert([msg], "append");
    await f.settle();
    equal("a verified offline command runs after a reconnect", f.sent.length, 1);
    f.note(msg, { offline: true });
    f.upsert([msg], "append");
    await f.settle();
    equal("a repeat on the same socket does not run", f.sent.length, 1);
    f.close();
    f = fixture(recovery);
    f.note(msg, { offline: true });
    f.upsert([msg], "append");
    await f.settle();
    equal("a redelivery on the next socket does not run", f.sent.length, 0);

    const live = ping(second());
    f.note(live);
    f.upsert([live]);
    await f.settle();
    equal("a live command runs", f.sent.length, 1);
    f.close();
    f = fixture(recovery);
    f.note(live, { offline: true });
    f.upsert([live], "append");
    await f.settle();
    equal("its offline redelivery after a reconnect does not run", f.sent.length, 0);

    const own = ping();
    f.note(own, { offline: true, attrs: { from: me.id, recipient: peer } });
    f.upsert([own], "append");
    const early = ping(second() - 10 * 60_000);
    f.note(early, { offline: true });
    f.upsert([early], "append");
    const unproven = ping();
    f.upsert([unproven], "append");
    await f.settle();
    equal("own echoes, pre-boundary and unproven appends do not run", f.sent.length, 0);
  } finally {
    f.close();
    recovery.clear();
  }
}

section("Mixed notify and append batches are classified per message");
{
  const recovery = new ReconnectWindow();
  const f = resumed(recovery);
  try {
    const live = ping(second());
    const stale = ping(second() - 10 * 60_000);
    f.note(live);
    f.note(stale, { offline: true });
    f.upsert([stale, live], "notify");
    await f.settle();
    equal("a notify batch runs only its live message", f.sent.length, 1);

    const verified = ping();
    const stray = ping(second());
    f.note(verified, { offline: true });
    f.upsert([verified, stray], "append");
    await f.settle();
    equal("an append batch runs only its verified offline message", f.sent.length, 2);
  } finally {
    f.close();
    recovery.clear();
  }
}

section("Unreadable, invalid and untracked offline stanzas fail closed");
{
  const recovery = new ReconnectWindow();
  let f = resumed(recovery);
  try {
    const garbled = ping();
    f.note(garbled, { offline: true, attrs: { from: "not-a-jid" } });
    f.upsert([garbled], "notify");
    await f.settle();
    equal("an offline stanza that cannot be decoded never runs", f.sent.length, 0);

    f.sock.ws.emit("CB:message", { tag: "message", attrs: { id: "x".repeat(200), offline: "1" } });
    const hidden = ping();
    f.upsert([hidden], "notify");
    const live = ping(second());
    f.note(live);
    f.upsert([live], "notify");
    await f.settle();
    equal("after an invalid offline id, only messages with a live stanza run", f.sent.length, 1);
    equal("the live one ran", f.sent[0]?.jid, peer);
    f.close();

    f = fixture(recovery);
    for (let i = 0; i < OFFLINE_LIMIT; i++)
      f.sock.ws.emit("CB:message", {
        tag: "message",
        attrs: { id: `FILL${i}`, from: peer, offline: "1", t: String(second() / 1000) },
      });
    const overflow = ping();
    f.note(overflow, { offline: true });
    f.upsert([overflow], "notify");
    await f.settle();
    equal("an offline stanza past the tracking limit never runs", f.sent.length, 0);
    const after = ping(second());
    f.note(after);
    f.upsert([after], "notify");
    await f.settle();
    equal("live traffic keeps running after the limit", f.sent.length, 1);
    equal(
      "the lost evidence is reported once",
      warnings.filter((kind) => kind === "offline_untracked").length,
      1,
    );
  } finally {
    f.close();
    recovery.clear();
  }
}

section("A classification error drops one message, not the socket");
{
  const recovery = new ReconnectWindow();
  const f = resumed(recovery);
  try {
    const bad = ping();
    f.note(bad, { offline: true });
    Object.defineProperty(bad, "messageTimestamp", {
      get() {
        throw new Error("broken");
      },
    });
    const live = ping(second());
    f.note(live);
    f.upsert([bad, live], "notify");
    await f.settle();
    equal("the live message in the same batch still runs", f.sent.length, 1);
    ok("the error is reported", warnings.includes("classify_failed"));
  } finally {
    f.close();
    recovery.clear();
  }
}

section("Claim capacity degrades by age and keeps replay protection");
{
  const recovery = new ReconnectWindow();
  const sock = { user: me };
  const start = second();
  recovery.open(sock, start - 1000);
  const before = warnings.length;
  for (let i = 0; i < CLAIM_LIMIT; i++) recovery.claim(`L${i}`, "live", start + i);
  equal("the table fills to its limit", recovery.stats().claims, CLAIM_LIMIT);
  ok("every message under the limit is provable", recovery.provable(start - 500));
  let admitted = 0;
  for (let i = 0; i < 2 * CLAIM_LIMIT; i++)
    if (recovery.claim(`B${i}`, "live", start + CLAIM_LIMIT + i)) admitted++;
  equal("live claims are never refused for capacity", admitted, 2 * CLAIM_LIMIT);
  equal("memory stays at the limit", recovery.stats().claims, CLAIM_LIMIT);
  const evicted = start + CLAIM_LIMIT + CLAIM_LIMIT - 1;
  ok("an offline delivery older than the evicted history is refused", !recovery.provable(evicted));
  ok("a newer offline delivery stays recoverable", recovery.provable(evicted + 31_000));
  ok("a retained id still blocks an offline replay", !recovery.claim(`B${2 * CLAIM_LIMIT - 1}`, "offline", start + 3 * CLAIM_LIMIT));
  equal(
    "saturation is reported once per interval",
    warnings.slice(before).filter((kind) => kind === "claims_full").length,
    1,
  );
  recovery.clear();
  ok("clearing forgets the evicted boundary", recovery.provable(start));
}

section("Claims expire with the largest window");
{
  const recovery = new ReconnectWindow();
  const sock = { user: me };
  const start = second();
  recovery.open(sock, start);
  recovery.claim("E1", "live", start);
  ok("a replay inside the window is refused", !recovery.claim("E1", "offline", start + 1000));
  recovery.claim("E2", "live", start);
  ok("an expired claim no longer blocks", recovery.claim("E2", "offline", start + MAX_WINDOW_MS + 31_000));
  equal("expired claims are pruned", recovery.stats().claims, 1);
  recovery.clear();
}

section("Recovered commands wait for runtime readiness");
{
  const recovery = new ReconnectWindow();
  let f = resumed(recovery, { ready: false });
  try {
    const msg = ping();
    f.note(msg, { offline: true });
    f.upsert([msg], "append");
    const live = ping(second());
    f.note(live);
    f.upsert([live]);
    await f.settle();
    equal("nothing runs before the barrier", f.sent.length, 0);
    f.sock[READY] = true;
    await sleep(400);
    await f.settle();
    equal("the held recovered command runs once ready", f.sent.length, 1);
    f.close();

    f = fixture(recovery, { ready: false });
    const held = ping(second() - 30_000);
    f.note(held, { offline: true });
    f.upsert([held], "append");
    await f.settle();
    store.advanceAccountEpoch();
    f.sock[READY] = true;
    await sleep(400);
    await f.settle();
    equal("an account change discards held messages", f.sent.length, 0);
  } finally {
    f.close();
    recovery.clear();
  }

  const again = new ReconnectWindow();
  f = resumed(again, { ready: false });
  try {
    const msg = ping();
    f.note(msg, { offline: true });
    f.upsert([msg], "append");
    await f.settle();
    f.close();
    f = fixture(again, { ready: true });
    f.note(msg, { offline: true });
    f.upsert([msg], "append");
    await f.settle();
    equal("a held message lost with its socket cannot run on the next one", f.sent.length, 0);
  } finally {
    f.close();
    again.clear();
  }
}

section("Baileys' event buffer never mixes a live message into an append batch");
{
  const recovery = new ReconnectWindow();
  const f = resumed(recovery);
  try {
    const offline = ping();
    const live = ping(second());
    const late = ping();
    f.note(offline, { offline: true });
    f.note(live);
    f.note(late, { offline: true });
    f.batches.length = 0;
    f.ev.buffer();
    f.ev.emit("messages.upsert", { messages: [offline], type: "append" });
    f.ev.emit("messages.upsert", { messages: [live], type: "notify" });
    f.ev.emit("messages.upsert", { messages: [late], type: "append" });
    f.ev.flush();
    await f.settle();
    equal(
      "the buffer splits batches at each type change",
      f.batches.join(" "),
      `append:${offline.key.id} notify:${live.key.id} append:${late.key.id}`,
    );
    equal("the live message and both verified offline messages run", f.sent.length, 3);
  } finally {
    f.close();
    recovery.clear();
  }
}

section("The readiness hold is bounded by messages and stanza bytes");
{
  const recovery = new ReconnectWindow();
  let f = resumed(recovery, { ready: false });
  try {
    const live = ping(second());
    const kept = ping();
    f.note(live);
    f.note(kept, { offline: true });
    f.upsert([kept, live], "notify");
    equal("only the recovered message is held", f.held().messages, 1);
    const react = () => {
      const reaction = ping();
      f.note(reaction, { offline: true });
      f.sock.ev.emit("messages.reaction", [
        { key: kept.key, reaction: { key: { ...reaction.key }, text: "👍" } },
      ]);
    };
    react();
    equal("a held reaction entry counts as one item", f.held().messages, 2);

    const many = Array.from({ length: HOLD_LIMIT }, () => ping());
    for (const msg of many) f.note(msg, { offline: true });
    // Batches stay under the reaction intake's own 100-item limit.
    for (let i = 0; i < many.length; i += 50) f.upsert(many.slice(i, i + 50), "append");
    equal("messages past the limit are dropped", f.held().messages, HOLD_LIMIT);
    const items = f.held().items;
    react();
    equal("a reaction past the limit is dropped", f.held().items, items);
    equal("the total stays at the limit", f.held().messages, HOLD_LIMIT);
    f.close();

    f = fixture(recovery, { ready: false });
    const fit = HOLD_BYTES / (1024 * 1024);
    const big = Array.from({ length: fit + 1 }, () => ping());
    for (const msg of big) f.note(msg, { offline: true, bytes: 1024 * 1024 });
    for (let i = 0; i < big.length; i += 50) f.upsert(big.slice(i, i + 50), "append");
    equal("the byte budget stops at its limit", f.held().bytes, HOLD_BYTES);
    equal("1 MiB messages fill the budget exactly", f.held().messages, fit);
  } finally {
    f.close();
    recovery.clear();
  }
}

section("A message the hold refuses is not retained by the held callback");
{
  const v8 = await import("node:v8");
  const vm = await import("node:vm");
  v8.setFlagsFromString("--expose-gc");
  const gc = vm.runInNewContext("gc");
  const recovery = new ReconnectWindow();
  const f = resumed(recovery, { ready: false });
  let refused;
  try {
    const filler = Array.from({ length: HOLD_LIMIT - 1 }, () => ping());
    for (const msg of filler) f.note(msg, { offline: true });
    for (let i = 0; i < filler.length; i += 50) f.upsert(filler.slice(i, i + 50), "append");
    (() => {
      const pair = [ping(), ping()];
      for (const msg of pair) f.note(msg, { offline: true });
      refused = new WeakRef(pair[1]);
      f.upsert(pair, "append");
    })();
    equal("the hold admits up to its limit", f.held().messages, HOLD_LIMIT);
    for (let i = 0; i < 3; i++) {
      await tick();
      gc();
    }
    equal("the refused message was collected while the hold is active", refused.deref(), undefined);
    equal("the admitted messages are still held", f.held().messages, HOLD_LIMIT);
  } finally {
    f.close();
    recovery.clear();
  }
}

section("Held messages are checked against the current window before running");
{
  const recovery = new ReconnectWindow();
  store.setReactionWindow(30);
  // The account's first open precedes every message below.
  time = second() - 20 * 60_000;
  fixture(recovery).close();
  time = second();
  const f = fixture(recovery, { ready: false });
  try {
    const shrunk = ping(second() - 6 * 60_000);
    f.note(shrunk, { offline: true });
    f.upsert([shrunk], "append");
    store.setReactionWindow(5);
    const aging = ping(second() - 5 * 60_000 + 1000);
    f.note(aging, { offline: true });
    f.upsert([aging], "append");
    equal("both are held", f.held().messages, 2);
    await sleep(1500);
    f.sock[READY] = true;
    await sleep(400);
    await f.settle();
    equal("a shrunk window and an aged-out message both stop them", f.sent.length, 0);
    const fresh = ping(second() - 60_000);
    f.note(fresh, { offline: true });
    f.upsert([fresh], "append");
    await f.settle();
    equal("a current message still runs", f.sent.length, 1);
  } finally {
    f.close();
    recovery.clear();
    store.setReactionWindow(30);
  }
}

section("Recovered reactions wait for runtime readiness");
{
  const recovery = new ReconnectWindow();
  store.setReactionAutomationEnabled(true);
  store.setReactionWindow(30);
  store.saveReactionRule({
    id: "recover-ready",
    chatJid: peer,
    priority: 0,
    definition: {
      version: 2,
      emoji: "👍",
      transitions: ["add"],
      originalTypes: ["text"],
      senders: { role: "any", ids: [] },
      command: { name: "ping", args: [] },
      destination: { mode: "same_chat" },
    },
  });
  time = second() - 120_000;
  store.setReactionRuleEnabled("recover-ready", true, time - 1000);
  const f = resumed(recovery, { ready: false });
  try {
    const original = stanza({ conversation: "offline original" }, { at: second() - 50_000 });
    const reaction = stanza({
      reactionMessage: {
        key: { remoteJid: me.id, fromMe: true, id: original.key.id },
        text: "👍",
        senderTimestampMs: second() - 40_000,
      },
    }, { at: second() - 40_000 });
    f.note(original, { offline: true });
    await f.receive(original, "append");
    f.note(reaction, { offline: true });
    await f.receive(reaction, "append");
    equal("no action before the barrier", f.sent.length, 0);
    f.sock[READY] = true;
    await sleep(400);
    await f.settle();
    equal("the held reaction runs its action once ready", f.sent.length, 1);
  } finally {
    f.close();
    recovery.clear();
    store.deleteReactionRule("recover-ready");
    store.setReactionAutomationEnabled(false);
  }
}

section("Recovery state is stable across repeated reconnects");
{
  const recovery = new ReconnectWindow();
  let f = resumed(recovery);
  const msg = ping();
  try {
    for (let i = 0; i < 300; i++) {
      f.note(msg, { offline: true });
      f.upsert([msg], "append");
      f.close();
      f = fixture(recovery);
    }
    await f.settle();
    equal("one claim after 300 reconnects", recovery.stats().claims, 1);
  } finally {
    f.close();
    recovery.clear();
  }
  equal("clear releases every claim", recovery.stats().claims, 0);
}

section("Session lifecycle clears or keeps recovery as documented");
{
  const silent = { info() {}, warn() {}, error() {}, debug() {}, trace() {} };
  const make = () => {
    const sockets = [];
    let recovery;
    const session = new WhatsAppSession({
      createSocket: async () => {
        const sock = {
          user: null,
          ev: new EventEmitter(),
          async end() {},
          async logout() {},
        };
        sockets.push(sock);
        return { sock, saveCreds: async () => {}, fence: () => {}, isPaired: true };
      },
      attachListeners: (sock, options) => {
        sock.updates = options.onConnectionUpdate;
        recovery = options.recovery;
      },
      onOpen: async () => {},
      emit: () => {},
      checkConsent: () => ({ ok: true }),
      log: silent,
      isLinked: () => true,
      clearDirectory: () => {},
    });
    const open = async () => {
      const sock = sockets.at(-1);
      sock.user = { id: me.id };
      await sock.updates({ connection: "open" });
      recovery.open(sock, second());
    };
    return { session, open, recovery: () => recovery, sockets };
  };
  const held = (h) => h.recovery().since !== Infinity;

  let h = make();
  await h.session.start();
  await h.open();
  ok("an open socket holds recovery", held(h));
  await h.session.reconnect({ reason: "network" });
  ok("a reconnect keeps it", held(h));
  await h.sockets.at(-1).updates({
    connection: "close",
    lastDisconnect: { error: { message: "x", output: { statusCode: 428 } }, date: new Date() },
  });
  ok("a recoverable close keeps it", held(h));
  await h.session.stop();
  ok("a manual stop clears it", !held(h));

  h = make();
  await h.session.start();
  await h.open();
  await h.session.reconnect({ reason: "restore-activation" });
  ok("a backup activation clears it", !held(h));

  h = make();
  await h.session.start();
  await h.open();
  await h.sockets.at(-1).updates({
    connection: "close",
    lastDisconnect: { error: { message: "x", output: { statusCode: 401 } }, date: new Date() },
  });
  await tick();
  ok("a logged-out close clears it", !held(h));

  h = make();
  await h.session.start();
  await h.open();
  await h.session.logout().catch(() => {});
  ok("logout clears it", !held(h));
  await h.session.stop();

  const r = new ReconnectWindow();
  r.open({ user: me }, second());
  r.park(new Map([["k", { expiresAt: second() + 60_000 }]]), Date.now);
  store.setReactionWindow(10);
  equal("a window change drops parked originals", r.stats().originals, 0);
  r.park(new Map([["k", { expiresAt: second() + 60_000 }]]), Date.now);
  store.advanceAccountEpoch();
  ok("an account change ends the old account's recovery", !r.current({ user: me }));
  equal("the next open hands over nothing", r.open({ user: me }, second()).size, 0);
  ok("and starts a new boundary", !r.resumed);
  r.clear();
  store.setReactionWindow(30);
}

section("Owner and admin policy notifications");
{
  const changes = [];
  const unsubscribe = store.subscribeReactionChanges((change) => {
    if (change.type === "policy" && !change.key) changes.push(change);
  });
  const count = (fn) => {
    const before = changes.length;
    fn();
    return changes.length - before;
  };
  const pn = "201555000001@s.whatsapp.net";
  const lid = "555000001@lid";
  store.storeLidPnMapping(lid, pn);
  equal("a PN owner grant notifies", count(() => store.saveUserMetadata({ jid: pn, isOwner: true })), 1);
  equal("an unchanged refresh does not", count(() => store.saveUserMetadata({ jid: pn, isOwner: true })), 0);
  equal(
    "a message metadata save never notifies",
    count(() => store.saveUserMetadata({ jid: lid, displayName: "Member" })),
    0,
  );
  equal("a grant on the mapped LID row notifies", count(() => store.saveUserMetadata({ jid: lid, isAdmin: true })), 1);
  equal("revoking admin through the PN covers the LID row", count(() => store.saveUserMetadata({ jid: pn, isAdmin: false })), 1);
  equal("the LID grant is gone", store.verifiedUserRoles([lid]).isBotAdmin, false);
  equal("a repeated revocation does not notify", count(() => store.saveUserMetadata({ jid: pn, isAdmin: false })), 0);
  equal("revoking the owner notifies", count(() => store.saveUserMetadata({ jid: pn, isOwner: false })), 1);
  unsubscribe();
}

finish();
