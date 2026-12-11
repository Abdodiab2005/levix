import { mock } from "node:test";
import { cleanMessage, makeEventBuffer } from "@whiskeysockets/baileys";
import { equal, finish, require, section, useTempDataDir } from "./harness.mjs";

useTempDataDir("levix-reaction-baileys-shapes");
const store = require("./src/db/store.cjs");
const { db } = require("./src/db/db.cjs");
const logger = require("./src/utils/logger.cjs");
const status = require("./src/automation/status.cjs");
const { createReactionIntake } = await import("../src/automation/reactions.js");
const { createReactionAutomation } = await import("../src/automation/engine.js");
const { setupEventListeners } = await import("../src/core/events.js");
const { loadCommands } = await import("../src/handlers/command.handler.js");

const bot = "201070000099@s.whatsapp.net";
const botLid = "123456799@lid";
const peer = "201070000011@s.whatsapp.net";
const lid = "123456789@lid";
const otherPeer = "201070000012@s.whatsapp.net";
const otherLid = "123456790@lid";
const timingChat = "201070000013@s.whatsapp.net";
const second = 1_800_000_000_000;
let sequence = 0;

function socket() {
  return {
    ev: makeEventBuffer({ debug() {}, trace() {}, warn() {} }),
    user: { id: bot, lid: botLid },
    sendMessage() {
      throw new Error("unexpected WhatsApp send");
    },
  };
}

function original(chat, sentAt, alt) {
  const message = {
    key: { remoteJid: chat, remoteJidAlt: alt, fromMe: false, id: `3EB0ORIGINAL${++sequence}` },
    message: { conversation: "isolated fixture" },
    messageTimestamp: sentAt / 1000,
  };
  cleanMessage(message, bot, botLid);
  return message;
}

const notify = (message) => ({ type: "notify", messages: [message] });

function deliverOriginal(ev, message) {
  ev.buffer();
  ev.emit("messages.upsert", notify(message));
  ev.flush();
}

function deliverReaction(
  ev,
  message,
  at,
  {
    chat = message.key.remoteJid,
    alt = message.key.remoteJidAlt,
    id = `3EB0REACTION${++sequence}`,
    targetId = message.key.id,
    fromMe = false,
    participant,
    text = "😀",
  } = {},
) {
  const stanza = {
    key: { remoteJid: chat, remoteJidAlt: alt, id, fromMe: false },
    messageTimestamp: Math.floor(at / 1000),
    message: {
      reactionMessage: {
        // The target starts in the sender's perspective. Baileys rewrites it.
        key: { remoteJid: bot, fromMe: !fromMe, id: targetId, participant },
        text,
        senderTimestampMs: at,
      },
    },
  };
  cleanMessage(stanza, bot, botLid);
  const content = stanza.message;
  const reaction = { ...content.reactionMessage, key: stanza.key };
  const key = content.reactionMessage.key;
  ev.buffer();
  ev.emit("messages.upsert", notify(stanza));
  ev.emit("messages.reaction", [{ reaction, key }]);
  ev.flush();
  return { reaction, key };
}

section("B2 · a verified DM pair survives Baileys target cleanup");
{
  const enable = db.prepare("INSERT INTO reaction_rules (id, chat_jid, enabled) VALUES (?, ?, 1)");
  const lidMappings = db.prepare("SELECT COUNT(*) AS count FROM lid_mapping");
  enable.run("lid-intake", lid);
  enable.run("other-lid-intake", otherLid);
  let clock = second - 1000;
  const sock = socket();
  const { ev } = sock;
  const originalEmit = ev.emit;
  const transitions = [];
  const intake = createReactionIntake(sock, {
    now: () => clock,
    onTransition: (event) => transitions.push(event),
  });
  const dispose = setupEventListeners(sock, { automation: { intake } });
  try {
    ev.emit("connection.update", { connection: "open" });
    clock = second + 700;
    const message = original(lid, second, peer);
    deliverOriginal(ev, message);
    equal("LID original with a verified PN alt is cached", intake.stats().items, 1);

    clock += 2000;
    const added = deliverReaction(ev, message, clock);
    equal("Baileys leaves the DM target participant empty", added.key.participant, "");
    equal("Baileys leaves the alt on the reaction stanza only", added.key.remoteJidAlt, undefined);
    equal("the stanza names the verified PN", added.reaction.key.remoteJidAlt, peer);
    equal("the cleaned reaction produces exactly one transition", transitions.length, 1);
    equal("the first reaction adds the emoji", transitions.at(-1)?.type, "add");
    equal("the pair is never written to lid_mapping", lidMappings.get().count, 0);

    deliverReaction(ev, message, ++clock, { text: "" });
    equal("empty text removes the emoji for the same reactor", transitions.at(-1)?.type, "remove");
    equal("removal carries the previous emoji", transitions.at(-1)?.previousEmoji, "😀");

    const beforeRejects = transitions.length;
    deliverReaction(ev, message, ++clock, { chat: otherLid, alt: otherPeer });
    equal("the same original id in another LID chat is rejected", transitions.length, beforeRejects);
    deliverReaction(ev, message, ++clock, { fromMe: true });
    equal("the same original id with fromMe flipped is rejected", transitions.length, beforeRejects);
    deliverReaction(ev, message, ++clock, { targetId: "UNKNOWN" });
    equal("a different original id cannot use the cached pair", transitions.length, beforeRejects);
    deliverReaction(ev, message, ++clock, { participant: otherPeer });
    equal("a stated participant outside the verified pair is rejected", transitions.length, beforeRejects);

    const pnReaction = deliverReaction(ev, message, ++clock, { chat: peer, alt: null, participant: lid });
    equal("the PN half finds the original and its LID author", transitions.length, beforeRejects + 1);
    equal("the PN-addressed target reuses the same slot", transitions.at(-1)?.type, "add");
    deliverReaction(ev, message, ++clock, { id: pnReaction.reaction.key.id, text: "👍" });
    equal("the same transport id under the LID is a duplicate", transitions.length, beforeRejects + 1);
    deliverReaction(ev, message, ++clock);
    equal("a new transport id with the same slot and emoji is a duplicate", transitions.length, beforeRejects + 1);

    deliverOriginal(ev, original(lid, second));
    equal("a separate unmapped LID original without an alt is still refused", intake.stats().items, 1);

    ev.emit("messages.delete", { keys: [{ ...message.key, remoteJid: peer }] });
    deliverOriginal(ev, message);
    equal("a PN-addressed delete invalidates the cached LID original and its replay", intake.stats().items, 0);
    equal("alias validation and invalidation leave lid_mapping empty", lidMappings.get().count, 0);
    ev.emit("connection.update", { connection: "close" });
    equal("socket close restores the original emitter", ev.emit, originalEmit);
  } finally {
    dispose();
    intake.close();
  }
}

section("B4 · arrival at Baileys emission orders same-second activation");
await loadCommands();
store.setReactionAutomationEnabled(true);
const ruleId = "arrival-rule";
let fixtureCount = 0;

async function withEngine(run, { transitions = ["add"], openAt = -2000 } = {}) {
  const base = second + ++fixtureCount * 60_000;
  let clock = base + openAt;
  store.saveReactionRule({
    id: ruleId,
    chatJid: timingChat,
    definition: {
      version: 1,
      emoji: "😀",
      transitions,
      originalTypes: ["text"],
      senders: { role: "any", ids: [] },
      action: "ping",
      destination: { mode: "same_chat" },
    },
  });
  const sock = socket();
  const { ev } = sock;
  const originalEmit = ev.emit;
  const actions = [];
  const engine = createReactionAutomation(sock, {
    now: () => clock,
    dispatch: async (_sock, invocation) => {
      if (invocation.options.preflight) return { status: "ready" };
      actions.push(invocation.command.name);
      return { status: "executed" };
    },
  });
  const dispose = setupEventListeners(sock, { automation: engine });
  ev.emit("connection.update", { connection: "open" });
  try {
    await run({
      ev,
      engine,
      actions,
      target: (sentOffset = 0) => original(timingChat, base + sentOffset),
      at(offset) {
        clock = base + offset;
        return clock;
      },
      enable() {
        clock = base + 300;
        store.setReactionRuleEnabled(ruleId, true, clock);
      },
    });
  } finally {
    dispose();
    engine.close();
    await engine.settled();
    equal("listener disposal restores the original emitter", ev.emit, originalEmit);
  }
}

const cases = [
  { label: "same-second emission after activation delivers", outcome: "DELIVERED" },
  {
    label: "pre-activation emission flushed after activation is refused",
    emittedEarly: true,
    outcome: "NO_MATCH",
    reason: "arrival_before_activation",
  },
  {
    label: "redelivery after activation preserves the earlier emission stamp",
    emittedEarly: true,
    redeliver: true,
    outcome: "NO_MATCH",
    reason: "arrival_before_activation",
  },
  {
    label: "same-second original without an emission stamp is refused",
    unstamped: true,
    outcome: "NO_MATCH",
    reason: "arrival_unknown",
  },
  { label: "an original in the next second delivers", sentOffset: 1000, outcome: "DELIVERED" },
  { label: "an original in the previous second is refused", sentOffset: -1000, outcome: "NO_MATCH" },
  { label: "a same-second arrival cannot prove the original followed socket open", openAt: 100, outcome: "NO_MATCH" },
];

const debug = mock.method(logger, "debug", () => {});
try {
  for (const test of cases) {
    debug.mock.resetCalls();
    await withEngine(async ({ ev, engine, actions, target, at, enable }) => {
      const message = target(test.sentOffset);
      if (test.emittedEarly) {
        at(200);
        ev.buffer();
        ev.emit("messages.upsert", notify(message));
      }
      enable();
      const arrivalOffset = (test.sentOffset === 1000 ? 1000 : 0) + 700;
      at(arrivalOffset);
      if (test.redeliver) ev.emit("messages.upsert", notify(structuredClone(message)));
      if (test.emittedEarly) ev.flush();
      else if (test.unstamped) engine.intake.observeUpsert(notify(message));
      else deliverOriginal(ev, message);
      equal(`${test.label} · original is cached`, engine.intake.stats().items, 1);
      deliverReaction(ev, message, at(arrivalOffset + 2000));
      await engine.settled();
      equal(test.label, engine.stats().lastCode, test.outcome);
      equal(`${test.label} · dispatch count`, actions.length, test.outcome === "DELIVERED" ? 1 : 0);
      if (test.reason) {
        equal("rule status reports the liveness refusal", status.get(ruleId)?.lastCode, "REACTION_NOT_LIVE");
        const evidence = debug.mock.calls.find(({ arguments: args }) => args[0]?.reason === test.reason);
        equal("debug evidence contains only rule id and reason", JSON.stringify(evidence?.arguments[0]),
          JSON.stringify({ ruleId, reason: test.reason }));
      }
    }, { openAt: test.openAt });
  }

  await withEngine(async ({ ev, engine, actions, target, at, enable }) => {
    enable();
    at(700);
    const message = target();
    deliverOriginal(ev, message);
    deliverReaction(ev, message, at(2700));
    await engine.settled();
    equal("add sets the slot and is excluded by the remove-only rule", engine.stats().lastCode, "NO_MATCH");
    deliverReaction(ev, message, at(2800), { text: "" });
    await engine.settled();
    equal("remove matches the previous emoji through the engine", engine.stats().lastCode, "DELIVERED");
    equal("the remove-only rule dispatches exactly once", actions.length, 1);
  }, { transitions: ["remove"] });
} finally {
  debug.mock.restore();
}

finish();
