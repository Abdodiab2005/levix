import { EventEmitter } from "node:events";
import {
  cleanMessage,
  decodeMessageNode,
  generateWAMessage,
  makeEventBuffer,
  proto,
} from "@whiskeysockets/baileys";
import { equal, finish, ok, require, section, useTempDataDir } from "./harness.mjs";

useTempDataDir("levix-reaction-wire");
const { default: processMessage } = await import(
  new URL("./Utils/process-message.js", import.meta.resolve("@whiskeysockets/baileys"))
);
const store = require("./src/db/store.cjs");
const { db } = require("./src/db/db.cjs");
const statusLog = require("./src/automation/status.cjs");
const settings = require("./src/config/settings.cjs");
const { ReconnectWindow } = await import("../src/core/reconnectWindow.js");
const { setupEventListeners } = await import("../src/core/events.js");
const { withOutboundSavers } = await import("../src/core/socket.js");
const { createReactionAutomation } = await import("../src/automation/engine.js");
const { loadCommands } = await import("../src/handlers/command.handler.js");
const { timing } = await import("../src/utils/sendBotMessage.esm.js");
timing.sleep = async () => {};
await require("./src/utils/permissions.cjs").primePermissions();
await loadCommands();
settings.set("bot_language", "en");
store.setReactionAutomationEnabled(true);

const me = { id: "201000000099:2@s.whatsapp.net", lid: "999999999:2@lid" };
const peer = "201000000011@s.whatsapp.net";
const lid = "888888888@lid";
const group = "120363700000001@g.us";
const quiet = { debug() {}, trace() {}, warn() {} };
const roundTrip = (msg) => proto.Message.decode(proto.Message.encode(msg).finish());
let time = 1_800_000_000_000;
let seq = 0;

function stanza(attrs, message) {
  const node = { tag: "message", attrs: { id: `M${++seq}`, t: String(time / 1000), ...attrs } };
  const msg = decodeMessageNode(node, me.id, me.lid).fullMessage;
  msg.message = roundTrip(message);
  cleanMessage(msg, me.id, me.lid);
  return msg;
}

function fixture(recovery) {
  const ev = makeEventBuffer(quiet);
  const sent = [];
  const sock = withOutboundSavers({
    ev,
    ws: new EventEmitter(),
    user: me,
    groupMetadata: async () => ({
      id: group,
      announce: false,
      participants: [
        { id: me.lid, phoneNumber: me.id },
        { id: lid, phoneNumber: peer },
      ],
    }),
    async sendPresenceUpdate() {},
    async sendMessage(jid, content, options) {
      const msg = await generateWAMessage(jid, content, { userJid: me.id, ...options });
      sent.push({ jid, message: roundTrip(msg.message), id: msg.key.id });
      return msg;
    },
  });
  const engine = createReactionAutomation(sock, { now: () => time, recovery });
  const dispose = setupEventListeners(sock, { automation: engine, recovery });
  ev.emit("connection.update", { connection: "open" });
  return {
    sock,
    sent,
    engine,
    async receive(msg, type = "notify") {
      ev.buffer();
      ev.emit("messages.upsert", { messages: [msg], type });
      await processMessage(msg, { ev, creds: { me }, upsertType: type });
      ev.flush();
      await engine.settled();
    },
    close() {
      dispose();
      engine.close();
      ev.destroy();
    },
  };
}

async function exercise({
  chat,
  wireChat,
  scope,
  alt,
  participant,
  text = "❤️",
  expect = true,
  own = false,
  member = false,
  role = "owner",
  replay = false,
  command = "ping",
  trigger = "❤️",
  allowOthers = false,
  skew = 0,
  ingress = true,
  rawSender = me.lid,
  rawRecipient = wireChat,
  // Since Baileys 7.4 the decoded key names the recipient's number from this
  // attribute. Leave it out to exercise the raw envelope alone.
  decodedAlt = alt,
  rawAlt = alt,
  rawPeerAlt,
  reason,
  code,
  transitions = ["add", "change", "remove"],
  originalTypes = ["text"],
  senderIds = [],
  folded = false,
  reactionChat = wireChat,
  beforeReaction,
  previous,
}) {
  time += 61_000;
  db.exec("DELETE FROM reaction_rules");
  store.saveReactionRule({
    id: "rule",
    ...(scope || { chatJid: chat }),
    priority: 0,
    definition: {
      version: 2,
      emoji: trigger,
      transitions,
      originalTypes,
      senders: { role, ids: senderIds },
      command: { name: command, args: [] },
      destination: { mode: "same_chat" },
      allowOthersOnLinkedMessages: allowOthers,
    },
  });
  store.setReactionRuleEnabled("rule", true, time);
  const f = fixture();
  try {
    time += 2000;
    const original = stanza(
      chat === group
        ? own
          ? { from: group, participant: me.lid }
          : { from: group, participant: lid, participant_pn: peer }
        : own
          ? {
              from: me.lid,
              recipient: wireChat,
              sender_pn: me.id,
              ...(decodedAlt ? { recipient_pn: decodedAlt } : {}),
            }
          : { from: wireChat, sender_pn: alt },
      command === "stt"
        ? {
            audioMessage: {
              ptt: true,
              mimetype: "audio/ogg; codecs=opus",
              seconds: 4,
              fileLength: 4500,
              directPath: "/synthetic",
              mediaKey: Buffer.alloc(32),
              waveform: Buffer.alloc(64),
            },
          }
        : { conversation: "test" },
    );
    original.messageTimestamp += skew;
    if (ingress)
      f.sock.ws.emit("CB:message", {
        attrs: {
          id: original.key.id,
          ...(own && chat !== group
            ? { from: rawSender, recipient: rawRecipient, recipient_pn: rawAlt, peer_recipient_pn: rawPeerAlt }
            : {}),
        },
      });
    if (!folded) await f.receive(original);
    if (beforeReaction) await beforeReaction(f, original);
    time += 2000;
    const reaction = stanza(
      chat === group
        ? member
          ? { from: group, participant: lid, participant_pn: peer }
          : { from: group, participant: me.lid, participant_pn: me.id }
        : member
          ? { from: reactionChat }
          : { from: me.lid, recipient: wireChat, sender_pn: me.id },
      {
        reactionMessage: {
          key: {
            remoteJid: member ? me.id : wireChat,
            fromMe: member ? !own : own,
            id: original.key.id,
            participant,
          },
          text,
          senderTimestampMs: time,
        },
      },
    );
    if (folded) {
      f.sock.ev.buffer();
      f.sock.ev.emit("messages.upsert", { messages: [original], type: "notify" });
    }
    if (previous) {
      const first = stanza(
        { from: reactionChat },
        {
          reactionMessage: {
            key: { remoteJid: me.id, fromMe: true, id: original.key.id },
            text: previous,
            senderTimestampMs: time - 500,
          },
        },
      );
      await f.receive(first);
    }
    await f.receive(reaction, replay ? "append" : "notify");

    equal("reply count", f.sent.length, expect ? 1 : 0);
    if (reason) equal("specific refusal", statusLog.latest()?.reason, reason);
    if (code) equal("visible outcome", statusLog.latest()?.code, code);
    if (expect) {
      equal("command delivered", f.engine.stats().lastCode, "DELIVERED");
      equal("source address retained", f.sent[0]?.jid, wireChat);
      const reply = f.sent[0]?.message.extendedTextMessage;
      equal("quotes original", reply?.contextInfo?.stanzaId, original.key.id);
      if (command === "ping") ok("ping result", reply?.text?.startsWith("Pong!"));
      else if (command === "stt") ok("transcript", reply?.text?.includes("fixture transcript"));
      else ok("help result", reply?.text?.includes("ping"));
      await f.receive(reaction);
      equal("duplicate does not send twice", f.sent.length, 1);
    }
  } finally {
    f.close();
  }
}

section("Peer adds a heart to their own fresh message with linked messages disabled");
const heart = {
  chat: peer,
  wireChat: lid,
  alt: peer,
  scope: { scope: "all" },
  member: true,
  role: "any",
  transitions: ["add"],
};
await exercise(heart);
await exercise({ ...heart, folded: true, text: "❤" });
await exercise({ ...heart, chat: group, wireChat: group });
await exercise({ ...heart, previous: "👍", expect: false, reason: "transition_change" });
await exercise({ ...heart, previous: "👍", transitions: ["change"] });
await exercise({ ...heart, role: "owner", expect: false, reason: "sender" });
await exercise({ ...heart, own: true, expect: false, reason: "linked_messages" });
await exercise({ ...heart, own: true, allowOthers: true });
await exercise({ ...heart, senderIds: [peer], expect: false, reason: "sender" });
section("Friend reacts to their own voice note");
settings.set("ai_stt_enabled", true);
settings.set("ai_stt_provider", "gemini");
settings.set("gemini_api_key", "isolated-test-key");
require("./src/utils/geminiMedia.cjs").downloadMedia = async () => Buffer.from("OggS-synthetic");
require("./src/commands/stt.cjs").transcribe = async () => "fixture transcript";
const voice = {
  chat: peer,
  wireChat: lid,
  alt: peer,
  scope: { scope: "all" },
  member: true,
  role: "any",
  text: "👍",
  trigger: "👍",
  command: "stt",
  originalTypes: ["voice"],
};
await exercise(voice);
await exercise({ ...voice, folded: true });
await exercise({ ...voice, chat: group, wireChat: group, participant: lid });

section("All four author and reactor pairings on a live global rule");
for (const own of [false, true]) {
  for (const member of [false, true]) {
    for (const [trigger, command] of [
      ["👍", "help"],
      ["❤️", "ping"],
    ]) {
      await exercise({
        chat: peer,
        wireChat: lid,
        alt: peer,
        scope: { scope: "all" },
        own,
        member,
        role: "any",
        allowOthers: true,
        trigger,
        text: trigger,
        command,
      });
    }
  }
}
section("Only a matching linked phone envelope can establish a recipient pair");
for (const envelope of [
  // Baileys 7.4 may leave the decoded key without an alternate.
  { decodedAlt: null, expect: true },
  { rawSender: peer },
  { rawAlt: null },
  { rawAlt: "201333333333@s.whatsapp.net" },
  { rawPeerAlt: "201333333333@s.whatsapp.net" },
  { ingress: false },
  { rawRecipient: "55555555@lid" },
  { alt: undefined },
  { alt: me.id },
]) {
  await exercise({
    chat: peer,
    wireChat: lid,
    alt: peer,
    scope: { scope: "all" },
    own: true,
    member: true,
    role: "any",
    allowOthers: true,
    expect: false,
    ...envelope,
  });
}
section("Small clock skew between a live WhatsApp stanza and Android");
await exercise({
  chat: peer,
  wireChat: peer,
  scope: { scope: "all" },
  trigger: "👍",
  text: "👍",
  command: "help",
  skew: 1,
});
await exercise({
  chat: peer,
  wireChat: peer,
  skew: 1,
  ingress: false,
  expect: false,
  reason: "clock_unverified",
});
await exercise({
  chat: peer,
  wireChat: peer,
  skew: -4,
  expect: false,
  reason: "before_connection",
});
await exercise({ chat: peer, wireChat: peer, member: true, expect: false, reason: "sender" });
await exercise({
  chat: peer,
  wireChat: peer,
  member: true,
  own: true,
  role: "any",
  expect: false,
  reason: "linked_messages",
});
await exercise({ chat: peer, wireChat: peer, text: "👍", expect: false, reason: "emoji" });

section("Visible intake and matching reasons");
for (const refusal of [
  { skew: 31, code: "REACTION_ORIGINAL_UNAVAILABLE" },
  { replay: true, code: "REACTION_NOT_LIVE" },
  { transitions: ["remove"], reason: "transition" },
  { originalTypes: ["image"], reason: "message_type" },
]) {
  await exercise({ chat: peer, wireChat: peer, expect: false, ...refusal });
}
section("Global and selected sources use the real event pipeline");
await exercise({ chat: peer, wireChat: peer, scope: { scope: "all" } });
await exercise({ chat: group, wireChat: group, participant: peer, scope: { scope: "all" } });
const chosen = { scope: "selected", chatJids: [group, peer] };
await exercise({ chat: peer, wireChat: lid, alt: peer, scope: chosen });
await exercise({ chat: group, wireChat: group, participant: peer, scope: chosen });
await exercise({
  chat: peer,
  wireChat: peer,
  expect: false,
  scope: { scope: "selected", chatJids: [group, "201000000055@s.whatsapp.net"] },
});

section("Direct control");
await exercise({ chat: peer, wireChat: peer });
section("A rule configured by phone sees a LID-addressed message");
await exercise({ chat: peer, wireChat: lid, alt: peer });
section("The peer can react without repeating the original's alternate address");
await exercise({ chat: peer, wireChat: lid, alt: peer, member: true, role: "any" });
section("A chat alias does not make the peer the owner");
await exercise({ chat: peer, wireChat: lid, alt: peer, member: true, expect: false });
section("No action on an offline replay");
await exercise({ chat: peer, wireChat: lid, alt: peer, replay: true, expect: false });
section("A conflicting directory mapping blocks the pair");
store.storeLidPnMapping(lid, "201000000044@s.whatsapp.net");
await exercise({ chat: peer, wireChat: lid, alt: peer, expect: false });
db.exec("DELETE FROM lid_mapping");
section("Group target names the verified phone alias of the original author");
await exercise({ chat: group, wireChat: group, participant: peer });
section("The phone reacts to its own group message with no alternate participant");
await exercise({ chat: group, wireChat: group, own: true });
section("A foreign participant cannot claim the linked message");
await exercise({ chat: group, wireChat: group, own: true, participant: peer, expect: false });
section("An unrelated group author is refused");
await exercise({
  chat: group,
  wireChat: group,
  participant: "201000000022@s.whatsapp.net",
  expect: false,
});
section("Heart reaction without the emoji presentation selector");
await exercise({ chat: peer, wireChat: peer, text: "❤" });
section("A different emoji is not a match");
await exercise({ chat: peer, wireChat: peer, text: "🧡", expect: false });

section("Signal store mappings must agree in both directions");
{
  const { useDatabaseAuthState } = await import("../src/auth/use-database-auth-state.js");
  const { state } = await useDatabaseAuthState();
  const { LIDMappingStore } = await import(
    new URL("./Signal/lid-mapping.js", import.meta.resolve("@whiskeysockets/baileys"))
  );
  const mappings = new LIDMappingStore({ ...state.keys, transaction: (fn) => fn() }, quiet);
  await exercise({
    ...heart,
    wireChat: peer,
    alt: undefined,
    reactionChat: lid,
    beforeReaction: () => mappings.storeLIDPNMappings([{ lid, pn: peer }]),
  });
  await exercise({ ...heart, senderIds: [peer] });
  await exercise({
    ...heart,
    wireChat: peer,
    alt: undefined,
    reactionChat: lid,
    expect: false,
    beforeReaction: (f, original) =>
      f.sock.ev.emit("messages.delete", { keys: [{ ...original.key, remoteJid: lid }] }),
  });
  store.storeLidPnMapping("66666666@lid", peer);
  await exercise({ ...heart, senderIds: [peer], expect: false, reason: "sender" });
  db.exec("DELETE FROM lid_mapping");
  await exercise({ ...voice, senderIds: [peer] });
  await exercise({
    ...heart,
    senderIds: ["201000000077@s.whatsapp.net"],
    expect: false,
    reason: "sender",
  });
  await exercise({ ...heart, senderIds: [peer], role: "owner", expect: false, reason: "sender" });
  await exercise({ chat: peer, wireChat: lid });
  await exercise({ chat: peer, wireChat: lid, own: true });
  await exercise({ chat: lid, wireChat: peer });
  await mappings.storeLIDPNMappings([{ lid: "77777777@lid", pn: peer }]);
  await exercise({ ...heart, senderIds: [peer], expect: false, reason: "sender" });
  await exercise({ chat: peer, wireChat: lid, expect: false });
}

section("Reactions across socket generations on the same account");
{
  const recovery = new ReconnectWindow();
  time += 61_000;
  db.exec("DELETE FROM reaction_rules");
  store.saveReactionRule({
    id: "resume",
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
  store.setReactionRuleEnabled("resume", true, time);
  let f = fixture(recovery);
  try {
    time += 2000;
    const original = stanza({ from: peer }, { conversation: "test" });
    await f.receive(original);
    const size = f.engine.intake.stats().bytes;
    ok("captured original", size > 0);
    for (let i = 0; i < 1000; i++) {
      f.close();
      f = fixture(recovery);
    }
    equal("one original after 1000 reconnects", f.engine.intake.stats().items, 1);
    equal("no growth in retained bytes", f.engine.intake.stats().bytes, size);
    time += 2000;
    const reaction = stanza(
      { from: peer },
      {
        reactionMessage: {
          key: { remoteJid: me.id, fromMe: true, id: original.key.id },
          text: "👍",
          senderTimestampMs: time,
        },
      },
    );
    await f.receive(reaction);
    equal("new socket delivers one reply", f.sent.length, 1);
    equal(
      "reply quotes the pre-reconnect original",
      f.sent[0]?.message.extendedTextMessage?.contextInfo?.stanzaId,
      original.key.id,
    );
    f.close();
    f = fixture(recovery);
    await f.receive(reaction);
    equal("reconnect cannot execute twice", f.sent.length, 0);
    f.sock.ev.emit("messages.delete", { keys: [original.key] });
    equal("delete invalidates retained original", f.engine.intake.stats().items, 0);
  } finally {
    f.close();
    recovery.clear();
  }
}

section("No persistent identities learned from reaction stanzas");
equal("no mapping rows", db.prepare("SELECT count(*) n FROM lid_mapping").get().n, 0);

section("Progress reaction on a private message and its clear");
{
  const f = fixture();
  try {
    const target = stanza({ from: lid, sender_pn: peer }, { conversation: "test" });
    const { createStatus } = require("./src/utils/statusMessage.cjs");
    const status = await createStatus(f.sock, lid, "working", {
      phase: "thinking",
      replyTo: target,
    });
    await status.finish("done");
    equal("set, clear, and final result", f.sent.length, 3);
    for (const [i, text] of ["🧠", ""].entries()) {
      const reaction = f.sent[i]?.message.reactionMessage;
      equal("reaction text", reaction?.text, text);
      const id = f.sent[i]?.id;
      for (const attrs of [{ id: "other" }, { id, error: "479" }, { id }, { id }])
        f.sock.ws.emit("CB:ack,class:message", { attrs });
      equal("targets original", reaction?.key.id, target.key.id);
      equal("no empty participant encoded in a DM", reaction?.key.participant, null);
    }
    const log = require("./src/diagnostics/debugLog.cjs").readDebugTail();
    const acks = log
      .split("\n")
      .map((line) => JSON.parse(line))
      .filter((row) => row.msg === "[Progress reaction] server acknowledged");
    equal(
      "one positive acknowledgement per send",
      acks.map((row) => row.action).join(","),
      "set,clear",
    );
    ok(
      "no stanza ids in acknowledgements",
      f.sent.every(({ id }) => !JSON.stringify(acks).includes(id)),
    );
    equal("original key unchanged", target.key.participant, "");
  } finally {
    f.close();
  }
}
section("Presentation changes preserve reaction state without a second trigger");
{
  function claim(emoji) {
    time += 1000;
    return store.claimReactionEvent(
      {
        eventKey: `selector-${time}`,
        slotKeys: ["selector"],
        timestampMs: time,
        emoji,
        expiresAt: time + 60_000,
      },
      time,
      true,
    );
  }
  equal("heart added", claim("❤️")?.type, "add");
  equal("plain heart is the same reaction", claim("❤"), null);
  const removed = claim("");
  equal("removing the plain heart clears the slot", removed?.type, "remove");
  equal("the last wire spelling is preserved", removed?.previousEmoji, "❤");
  equal("thumbs up added", claim("👍")?.type, "add");
  equal("skin tones remain distinct", claim("👍🏽")?.type, "change");
}
section("Only verified inbound offline deliveries are eligible on resume");
{
  const recovery = new ReconnectWindow();
  const second = Math.floor(Date.now() / 1000) * 1000;
  time = second - 50 * 60_000;
  db.exec("DELETE FROM reaction_rules; DELETE FROM reaction_budgets");
  store.setReactionWindow(60);
  store.saveReactionRule({
    id: "offline",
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
  store.setReactionRuleEnabled("offline", true, time);
  let f = fixture(recovery);
  function stamp(msg, attrs = {}) {
    f.sock.ws.emit("CB:message", {
      tag: "message",
      attrs: {
        id: msg.key.id,
        from: peer,
        offline: "1",
        t: String(msg.messageTimestamp),
        ...attrs,
      },
    });
  }
  try {
    time += 2000;
    const live = stanza({ from: peer }, { conversation: "live" });
    await f.receive(live);
    f.close();
    time = second - 40 * 60_000;
    const original = stanza({ from: peer }, { conversation: "offline" });
    const history = stanza({ from: peer }, { conversation: "history" });
    time += 2000;
    const reaction = stanza(
      { from: peer },
      {
        reactionMessage: {
          key: { remoteJid: me.id, fromMe: true, id: original.key.id },
          text: "👍",
          senderTimestampMs: time,
        },
      },
    );
    time = second;
    f = fixture(recovery);
    equal(
      "60-minute window retains a 49-minute-old live original",
      f.engine.intake.stats().items,
      1,
    );
    await f.receive(history, "append");
    stamp(history, { from: lid });
    await f.receive(history, "append");
    stamp(history, { t: "0" });
    await f.receive(history, "append");
    const own = stanza({ from: me.id, recipient: peer }, { conversation: "!ping" });
    stamp(own, { from: me.id, recipient: peer });
    await f.receive(own, "append");
    equal("unproven, mismatched and own append rejected", f.engine.intake.stats().items, 1);
    stamp(original);
    await f.receive(original, "append");
    equal("verified offline original accepted", f.engine.intake.stats().items, 2);
    stamp(reaction);
    await f.receive(reaction, "append");
    equal("verified offline reaction executes", f.sent.length, 1);
    equal("action delivered", f.engine.stats().lastCode, "DELIVERED");
    store.setReactionWindow(5);
    equal("changing duration clears retained originals", f.engine.intake.stats().items, 0);
    stamp(history);
    await f.receive(history, "append");
    equal("outside new window", f.engine.intake.stats().items, 0);
    store.setReactionAutomationEnabled(false);
    time -= 30_000;
    const command = stanza({ from: peer }, { conversation: "!ping" });
    time = second;
    stamp(command);
    await f.receive(command, "append");
    stamp(command);
    await f.receive(command, "append");
    await f.receive(command, "notify");
    for (let i = 0; i < 10; i++) await new Promise((resolve) => setImmediate(resolve));
    equal("normal command runs once with automation off", f.sent.length, 2);
    equal("command sent to source chat", f.sent[1]?.jid, peer);
    store.setReactionAutomationEnabled(true);
    time += 2000;
    await f.receive(stanza({ from: peer }, { conversation: "fresh" }));
    f.close();
    store.advanceAccountEpoch();
    f = fixture(recovery);
    equal("account epoch change wipes originals", f.engine.intake.stats().items, 0);
    equal("new account cannot accept backlog", recovery.resumed, false);
  } finally {
    f.close();
    recovery.clear();
  }
}
finish();
