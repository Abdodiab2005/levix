import { EventEmitter } from "node:events";
import { mock } from "node:test";
import { cleanMessage, decodeMessageNode, makeEventBuffer } from "@whiskeysockets/baileys";
import { equal, finish, require, section, useTempDataDir } from "./harness.mjs";

useTempDataDir("levix-reaction-baileys-shapes");
const store = require("./src/db/store.cjs");
const { db } = require("./src/db/db.cjs");
const logger = require("./src/utils/logger.cjs");
const status = require("./src/automation/status.cjs");
const { attachReactionIntake, REACTION_LIMITS, resetLinkedReactionSlot } = await import(
  "../src/automation/reactions.js"
);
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
const timingLid = "123456791@lid";
const second = 1_800_000_000_000;
let sequence = 0;

function socket() {
  return {
    ev: makeEventBuffer({ debug() {}, trace() {}, warn() {} }),
    ws: new EventEmitter(),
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

function phoneDm(chat, id, timestamp, addressing = { sender_pn: bot }) {
  const node = {
    tag: "message",
    attrs: {
      from: botLid.replace("@", ":2@"),
      recipient: chat,
      ...addressing,
      id,
      t: String(timestamp),
    },
  };
  return { node, message: decodeMessageNode(node, bot, botLid).fullMessage };
}

const notify = (message) => ({ type: "notify", messages: [message] });

function deliverOriginal(ev, message, type = "notify") {
  ev.buffer();
  ev.emit("messages.upsert", { type, messages: [message] });
  ev.flush();
}

function ingress(sock, message, attrs) {
  sock.ws.emit("CB:message", {
    tag: "message",
    attrs: {
      id: message.key.id,
      from: message.key.remoteJid,
      t: String(message.messageTimestamp),
      ...attrs,
    },
  });
}

function deliverStanza(sock, message, attrs) {
  ingress(sock, message, attrs);
  deliverOriginal(sock.ev, message, attrs?.offline ? "append" : "notify");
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
    actorFromMe = false,
    participant,
    text = "😀",
  } = {},
) {
  const timestamp = Math.floor(at / 1000);
  const stanza = actorFromMe
    ? phoneDm(chat, id, timestamp).message
    : {
        key: { remoteJid: chat, remoteJidAlt: alt, id, fromMe: false },
        messageTimestamp: timestamp,
      };
  stanza.message = {
    reactionMessage: {
      // The target starts in the sender's perspective. Baileys rewrites it.
      key: {
        remoteJid: actorFromMe ? chat : bot,
        fromMe: actorFromMe ? fromMe : !fromMe,
        id: targetId,
        participant,
      },
      text,
      senderTimestampMs: at,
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
store.setReactionAutomationEnabled(true);
{
  const enable = db.prepare("INSERT INTO reaction_rules (id, chat_jid, enabled) VALUES (?, ?, 1)");
  const lidMappings = db.prepare("SELECT COUNT(*) AS count FROM lid_mapping");
  enable.run("lid-intake", lid);
  enable.run("pn-intake", peer);
  enable.run("other-lid-intake", otherLid);
  let clock = second - 1000;
  const sock = socket();
  const { ev } = sock;
  const originalEmit = ev.emit;
  const transitions = [];
  const intake = attachReactionIntake(sock, {
    now: () => clock,
    onTransition: (event) => transitions.push(event),
  });
  const dispose = setupEventListeners(sock, { automation: { intake } });
  try {
    ev.emit("connection.update", { connection: "open" });
    clock = second + 700;
    const message = original(lid, second, peer);
    deliverStanza(sock, message);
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
    const pairLogs = mock.method(logger, "debug", () => {});
    try {
      deliverReaction(ev, message, ++clock, { alt: otherPeer });
      equal("the stanza's conflicting PN is rejected", transitions.length, beforeRejects);
      const log = pairLogs.mock.calls.find(
        ({ arguments: [fields] }) => fields?.reason === "pair_conflict",
      );
      equal(
        "pair conflict logs only the reason",
        JSON.stringify(log?.arguments),
        JSON.stringify([{ reason: "pair_conflict" }, "[Reactions] reaction refused"]),
      );
    } finally {
      pairLogs.mock.restore();
    }
    deliverReaction(ev, message, ++clock, { chat: otherLid, alt: otherPeer });
    equal(
      "the same original id in another LID chat is rejected",
      transitions.length,
      beforeRejects,
    );
    deliverReaction(ev, message, ++clock, { fromMe: true });
    equal(
      "the same original id with fromMe flipped is rejected",
      transitions.length,
      beforeRejects,
    );
    deliverReaction(ev, message, ++clock, { targetId: "UNKNOWN" });
    equal("a different original id cannot use the cached pair", transitions.length, beforeRejects);
    deliverReaction(ev, message, ++clock, { participant: otherPeer });
    equal(
      "a stated participant outside the verified pair is rejected",
      transitions.length,
      beforeRejects,
    );

    const pnReaction = deliverReaction(ev, message, ++clock, {
      chat: peer,
      alt: null,
      participant: lid,
    });
    equal(
      "the PN half finds the original and its LID author",
      transitions.length,
      beforeRejects + 1,
    );
    equal("the PN-addressed target reuses the same slot", transitions.at(-1)?.type, "add");
    deliverReaction(ev, message, ++clock, { id: pnReaction.reaction.key.id, text: "👍" });
    equal(
      "the same transport id under the LID is a duplicate",
      transitions.length,
      beforeRejects + 1,
    );
    deliverReaction(ev, message, ++clock);
    equal(
      "a new transport id with the same slot and emoji is a duplicate",
      transitions.length,
      beforeRejects + 1,
    );

    deliverOriginal(ev, original(lid, second));
    equal(
      "a separate unmapped LID original without an alt is still refused",
      intake.stats().items,
      1,
    );

    ev.emit("messages.delete", { keys: [{ ...message.key, remoteJid: peer }] });
    deliverOriginal(ev, message);
    equal(
      "a PN-addressed delete invalidates the cached LID original and its replay",
      intake.stats().items,
      0,
    );

    const conflicted = original(lid, second, peer);
    deliverStanza(sock, conflicted);
    const conflictingRedelivery = original(lid, second, otherPeer);
    conflictingRedelivery.key.id = conflicted.key.id;
    deliverStanza(sock, conflictingRedelivery);
    equal(
      "a conflicting redelivery drops the cached original and is not cached",
      intake.stats().items,
      0,
    );
    deliverStanza(sock, conflictingRedelivery);
    equal("the same conflicting redelivery is still refused", intake.stats().items, 0);
    enable.run("other-pn-intake", otherPeer);
    for (const address of [peer, otherPeer]) {
      const retry = original(address, second);
      retry.key.id = conflicted.key.id;
      deliverStanza(sock, retry);
      equal("the conflicting original is invalidated under either PN", intake.stats().items, 0);
    }

    const paired = original(lid, second, peer);
    deliverStanza(sock, paired);
    const beforePhoneReaction = transitions.length;
    const phoneReaction = deliverReaction(ev, paired, ++clock, { actorFromMe: true });
    equal("linked reaction keeps the peer LID", phoneReaction.reaction.key.remoteJid, lid);
    equal("linked reaction remains fromMe", phoneReaction.reaction.key.fromMe, true);
    equal(
      "Baileys 7.4 never treats sender_pn as the DM recipient on a linked reaction",
      phoneReaction.reaction.key.remoteJidAlt,
      undefined,
    );
    equal(
      "the linked phone reaction produces one transition",
      transitions.length,
      beforePhoneReaction + 1,
    );
    const linkedSlots = transitions.at(-1)?.slotKeys;
    equal(
      "a linked DM claim covers both chats, authors and linked actor JIDs",
      linkedSlots?.length,
      8,
    );
    const alias = db.prepare("SELECT state_key FROM reaction_slot_aliases WHERE slot_key = ?");
    const groupKeys = new Set(linkedSlots?.map((key) => alias.get(key)?.state_key));
    equal("every linked alias shares one state key", groupKeys.size, 1);
    const [stateKey] = groupKeys;
    equal(
      "every linked alias is written",
      linkedSlots?.filter((key) => alias.get(key)?.state_key === stateKey).length,
      8,
    );
    const pnOnly = original(peer, second);
    pnOnly.key.id = paired.key.id;
    resetLinkedReactionSlot(sock, pnOnly.key);
    equal(
      "a reset through the PN-only key clears the shared state",
      db.prepare("SELECT 1 FROM reaction_state WHERE slot_key = ?").get(stateKey),
      undefined,
    );

    deliverReaction(ev, paired, ++clock);
    const fullClaim = transitions.length;
    equal("the first peer claim uses the full pair", transitions.at(-1)?.slotKeys.length, 8);
    intake.resetLookup();
    deliverStanza(sock, pnOnly);
    deliverReaction(ev, pnOnly, ++clock);
    equal(
      "a new transport id through the PN-only alias is a duplicate",
      transitions.length,
      fullClaim,
    );

    const { node, message: phoneOriginal } = phoneDm(
      lid,
      `3EB0PHONEORIGINAL${++sequence}`,
      Math.floor(clock / 1000),
    );
    phoneOriginal.message = { conversation: "from the linked phone" };
    cleanMessage(phoneOriginal, bot, botLid);
    deliverStanza(sock, phoneOriginal, node.attrs);
    equal("linked original keeps the peer LID", phoneOriginal.key.remoteJid, lid);
    equal("linked original remains fromMe", phoneOriginal.key.fromMe, true);
    equal(
      "Baileys 7.4 never treats sender_pn as the DM recipient on a linked original",
      phoneOriginal.key.remoteJidAlt,
      undefined,
    );
    equal(
      "the linked phone's original is cached without a counterpart",
      intake.linkedSlotTarget(phoneOriginal.key, [bot, botLid])?.remoteJidAlt,
      null,
    );
    deliverReaction(ev, phoneOriginal, ++clock, { alt: peer, fromMe: true });
    equal("the peer reacts to the linked phone's original", transitions.length, fullClaim + 1);

    const legacy = phoneDm(lid, `3EB0LEGACY${++sequence}`, Math.floor(clock / 1000));
    // Before 7.4 an outbound DM could carry our own phone number here.
    legacy.message.key.remoteJidAlt = bot;
    legacy.message.message = { conversation: "legacy linked phone" };
    deliverStanza(sock, legacy.message, legacy.node.attrs);
    equal(
      "a legacy linked sender PN is still ignored as a peer alias",
      intake.linkedSlotTarget(legacy.message.key, [bot, botLid])?.remoteJidAlt,
      null,
    );

    const { node: recipientNode, message: recipientOriginal } = phoneDm(
      lid,
      `3EB0PHONEORIGINAL${++sequence}`,
      Math.floor(clock / 1000),
      { sender_pn: bot, peer_recipient_pn: peer },
    );
    recipientOriginal.message = { conversation: "from the linked phone with a peer alt" };
    cleanMessage(recipientOriginal, bot, botLid);
    deliverStanza(sock, recipientOriginal, recipientNode.attrs);
    equal(
      "Baileys decodes the recipient's PN as the alt",
      recipientOriginal.key.remoteJidAlt,
      peer,
    );
    equal(
      "the linked original keeps the recipient PN as its counterpart",
      intake.linkedSlotTarget(recipientOriginal.key, [bot, botLid])?.remoteJidAlt,
      peer,
    );
    deliverReaction(ev, recipientOriginal, ++clock, { chat: peer, alt: null, fromMe: true });
    equal("a PN-only peer reaction matches the linked original", transitions.length, fullClaim + 2);
    equal("alias validation and invalidation leave lid_mapping empty", lidMappings.get().count, 0);
    ev.emit("connection.update", { connection: "close" });
    equal("socket close restores the original emitter", ev.emit, originalEmit);
  } finally {
    dispose();
    equal("disposal removes the stanza listener", sock.ws.listenerCount("CB:message"), 0);
    intake.close();
  }
}

section("B4 · stanza ingress orders same-second activation");
await loadCommands();
store.setReactionAutomationEnabled(true);
const ruleId = "arrival-rule";
let fixtureCount = 0;

async function withEngine(
  run,
  { transitions = ["add"], openAt = -2000, chat = timingChat, deferOpen = false } = {},
) {
  const base = second + ++fixtureCount * 60_000;
  let clock = base + Math.min(-2000, openAt);
  store.saveReactionRule({
    id: ruleId,
    chatJid: chat,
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
  const open = () => {
    clock = base + openAt;
    ev.emit("connection.update", { connection: "open" });
  };
  try {
    if (!deferOpen) open();
    await run({
      sock,
      engine,
      actions,
      open,
      target: (sentOffset = 0, alt) => original(chat, base + sentOffset, alt),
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

const arrivalRetention = REACTION_LIMITS.ttlMs + REACTION_LIMITS.futureSkewMs;
const cases = [
  { label: "same-second ingress after activation delivers", outcome: "DELIVERED" },
  {
    label: "pre-activation ingress with an upsert after activation is refused",
    earlyIngress: true,
    outcome: "NO_MATCH",
    reason: "arrival_before_activation",
  },
  {
    label: "pre-activation ingress is refused when the stanza timestamp is in the next second",
    earlyIngress: true,
    sentOffset: 1000,
    outcome: "NO_MATCH",
    reason: "arrival_before_activation",
  },
  {
    label: "pre-open ingress is refused when the stanza timestamp is after activation",
    preOpenIngress: true,
    openAt: 250,
    sentOffset: 1000,
    outcome: "NO_MATCH",
    reason: "arrival_before_activation",
  },
  {
    label: "a pre-activation upsert flushed after activation is refused",
    earlyIngress: true,
    bufferedEarly: true,
    outcome: "NO_MATCH",
    reason: "arrival_before_activation",
  },
  {
    label: "a LID redelivery preserves the earlier PN ingress stamp",
    earlyIngress: true,
    earlyChat: timingChat,
    chat: timingLid,
    outcome: "NO_MATCH",
    reason: "arrival_before_activation",
  },
  {
    label: "a PN redelivery preserves the earlier LID ingress stamp",
    earlyIngress: true,
    earlyChat: timingLid,
    outcome: "NO_MATCH",
    reason: "arrival_before_activation",
  },
  {
    label: "offline ingress leaves the first live delivery after activation eligible",
    offlineEarly: true,
    outcome: "DELIVERED",
  },
  {
    label: "same-second original without an ingress stamp is refused",
    unstamped: true,
    outcome: "NO_MATCH",
    reason: "arrival_unknown",
  },
  {
    label: "ingress capacity overflow makes a same-second original unknown",
    overflow: true,
    unstamped: true,
    outcome: "NO_MATCH",
    reason: "arrival_unknown",
  },
  {
    label: "overflow preserves proof of early ingress despite a later stanza timestamp",
    overflow: true,
    earlyIngress: true,
    sentOffset: 1000,
    outcome: "NO_MATCH",
    reason: "arrival_before_activation",
  },
  {
    label: "overflow before a same-second stamp makes it ambiguous",
    overflowBeforeStamp: true,
    openAt: -arrivalRetention,
    outcome: "NO_MATCH",
    reason: "arrival_ambiguous",
  },
  {
    label: "a same-second stamp after activation still delivers after unrelated overflow",
    overflow: true,
    outcome: "DELIVERED",
  },
  { label: "an original in the next second delivers", sentOffset: 1000, outcome: "DELIVERED" },
  {
    label: "an unstamped original in the next second delivers",
    sentOffset: 1000,
    unstamped: true,
    outcome: "DELIVERED",
  },
  {
    label: "an original in the previous second is refused",
    sentOffset: -1000,
    outcome: "NO_MATCH",
  },
  {
    label: "a same-second arrival cannot prove the original followed socket open",
    openAt: 100,
    outcome: "NO_MATCH",
  },
];

const debug = mock.method(logger, "debug", () => {});
try {
  for (const test of cases) {
    debug.mock.resetCalls();
    await withEngine(
      async ({ sock, engine, actions, target, at, enable, open }) => {
        const { ev } = sock;
        const message = target(test.sentOffset, test.earlyChat);
        const earlyIngress = test.earlyIngress || test.preOpenIngress;
        const fillArrivalMap = () => {
          for (let i = 0; i < REACTION_LIMITS.maxItems * 4; i++)
            ingress(sock, message, { id: `unrelated-${i}` });
        };
        if (test.overflowBeforeStamp) {
          at(500 - arrivalRetention);
          fillArrivalMap();
          at(200);
          ingress(sock, message, { id: "unrelated-overflow" });
        }
        if (earlyIngress) {
          at(200);
          ingress(sock, message, { from: test.earlyChat ?? message.key.remoteJid });
        }
        if (test.preOpenIngress) open();
        if (test.offlineEarly) {
          at(200);
          deliverStanza(sock, structuredClone(message), { offline: "1" });
        }
        if (test.bufferedEarly) {
          ev.buffer();
          ev.emit("messages.upsert", notify(message));
        }
        enable();
        const arrivalOffset = (test.sentOffset === 1000 ? 1000 : 0) + 700;
        at(arrivalOffset);
        if (test.overflow) {
          if (!earlyIngress && !test.unstamped) {
            ingress(sock, message);
            at(arrivalOffset + 1);
          }
          fillArrivalMap();
          if (test.unstamped) ingress(sock, message);
        }
        if (test.bufferedEarly) ev.flush();
        else if ((earlyIngress && !test.earlyChat) || test.unstamped || test.overflow)
          deliverOriginal(ev, message);
        else deliverStanza(sock, message);
        equal(`${test.label} · original is cached`, engine.intake.stats().items, 1);
        deliverReaction(ev, message, at(arrivalOffset + 2000));
        await engine.settled();
        equal(test.label, engine.stats().lastCode, test.outcome);
        equal(
          `${test.label} · dispatch count`,
          actions.length,
          test.outcome === "DELIVERED" ? 1 : 0,
        );
        if (test.reason) {
          equal(
            "rule status reports the liveness refusal",
            status.get(ruleId)?.lastCode,
            "REACTION_NOT_LIVE",
          );
          const evidence = debug.mock.calls.find(
            ({ arguments: args }) => args[0]?.reason === test.reason,
          );
          equal(
            "debug evidence contains only rule id and reason",
            JSON.stringify(evidence?.arguments[0]),
            JSON.stringify({ ruleId, reason: test.reason }),
          );
        }
      },
      { openAt: test.openAt, chat: test.chat, deferOpen: test.preOpenIngress },
    );
  }

  await withEngine(
    async ({ sock, engine, actions, target, at, enable }) => {
      enable();
      at(700);
      const message = target();
      deliverStanza(sock, message);
      deliverReaction(sock.ev, message, at(2700));
      await engine.settled();
      equal(
        "add sets the slot and is excluded by the remove-only rule",
        engine.stats().lastCode,
        "NO_MATCH",
      );
      deliverReaction(sock.ev, message, at(2800), { text: "" });
      await engine.settled();
      equal(
        "remove matches the previous emoji through the engine",
        engine.stats().lastCode,
        "DELIVERED",
      );
      equal("the remove-only rule dispatches exactly once", actions.length, 1);
    },
    { transitions: ["remove"] },
  );
} finally {
  debug.mock.restore();
}

section("B5 · a progress reset clears the shared state of every verified alias");
{
  const resetState = () =>
    db.exec(
      "DELETE FROM reaction_events; DELETE FROM reaction_state; DELETE FROM reaction_slot_aliases",
    );
  const stateRows = () => db.prepare("SELECT COUNT(*) AS n FROM reaction_state").get().n;
  const aliasRows = () => db.prepare("SELECT COUNT(*) AS n FROM reaction_slot_aliases").get().n;

  await withEngine(
    async ({ sock, engine, actions, target, at, enable }) => {
      resetState();
      enable();
      at(1500);
      const message = target(1000, peer);
      deliverStanza(sock, message);
      equal("the LID DM original is cached", engine.intake.stats().items, 1);
      deliverReaction(sock.ev, message, at(2000), { actorFromMe: true });
      await engine.settled();
      equal("the add is excluded by the remove-only rule", engine.stats().lastCode, "NO_MATCH");
      equal("the linked claim stores one shared state", stateRows(), 1);
      equal(
        "the shared state holds the emoji",
        db.prepare("SELECT emoji FROM reaction_state").get().emoji,
        "😀",
      );
      const aliases = aliasRows();
      equal("the linked claim records every verified alias", aliases, 8);

      engine.intake.resetLookup();
      resetLinkedReactionSlot(sock, { remoteJid: peer, id: message.key.id, fromMe: false });
      equal("the progress reset clears the shared state", stateRows(), 0);
      equal("the progress reset keeps alias membership", aliasRows(), aliases);

      deliverStanza(sock, message);
      equal("the original is cached again", engine.intake.stats().items, 1);
      deliverReaction(sock.ev, message, at(3000), { actorFromMe: true, text: "" });
      await engine.settled();
      equal(
        "no stale emoji survives to match the remove rule",
        engine.stats().lastCode,
        "NO_MATCH",
      );
      equal("the remove dispatches nothing", actions.length, 0);
      equal(
        "only the empty remove state remains",
        db.prepare("SELECT emoji FROM reaction_state").get()?.emoji,
        "",
      );
    },
    { transitions: ["remove"], chat: lid },
  );

  await withEngine(
    async ({ sock, engine, actions, target, at, enable }) => {
      resetState();
      enable();
      at(1500);
      const message = target(1000, peer);
      deliverStanza(sock, message);
      deliverReaction(sock.ev, message, at(2000), { actorFromMe: true });
      await engine.settled();
      equal("the control add is also excluded", engine.stats().lastCode, "NO_MATCH");
      engine.intake.resetLookup();
      deliverStanza(sock, message);
      deliverReaction(sock.ev, message, at(3000), { actorFromMe: true, text: "" });
      await engine.settled();
      equal(
        "without the progress reset the previous emoji still matches",
        engine.stats().lastCode,
        "DELIVERED",
      );
      equal("the remove rule dispatches exactly once", actions.length, 1);
    },
    { transitions: ["remove"], chat: lid },
  );

  await withEngine(
    async ({ sock, engine, target, at, enable }) => {
      resetState();
      enable();
      at(1500);
      const message = target(1000, peer);
      deliverStanza(sock, message);
      deliverReaction(sock.ev, message, at(2000), { actorFromMe: true });
      await engine.settled();
      equal("the linked claim stores the linked state", stateRows(), 1);
      deliverReaction(sock.ev, message, at(2500));
      await engine.settled();
      equal("the peer reaction stores its own state", stateRows(), 2);
      engine.intake.resetLookup();
      resetLinkedReactionSlot(sock, { remoteJid: peer, id: message.key.id, fromMe: false });
      equal("the reset leaves the peer reactor's state", stateRows(), 1);
      equal(
        "the surviving state is the peer's",
        db.prepare("SELECT emoji FROM reaction_state").get()?.emoji,
        "😀",
      );
    },
    { transitions: ["remove"], chat: lid },
  );
}

finish();
