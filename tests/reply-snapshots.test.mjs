// Records what a command's reply looks like when it reaches WhatsApp: the quote,
// the edit in place, the typing indicator and the pauses. v6 moves this into one
// send function (docs/plans/v6/A1-PLAN.md, step 1), and it must not change then.
//
// After an approved change:
//   UPDATE_BEHAVIOR_MATRIX=1 node tests/reply-snapshots.test.mjs

import { readFileSync, writeFileSync } from "node:fs";
import { equal, finish, ok, require, section, useTempDataDir } from "./harness.mjs";

useTempDataDir("levix-reply-snapshots");
const settings = require("./src/config/settings.cjs");
const store = require("./src/db/store.cjs");
const { primePermissions } = require("./src/utils/permissions.cjs");
const { sendBotMessage, timing } = await import("../src/utils/sendBotMessage.esm.js");
const { executeCommandInvocation, getLoadedCommands, handleCommand, loadCommands } = await import(
  "../src/handlers/command.handler.js"
);

const FIXTURE = new URL("./fixtures/reply-snapshots.json", import.meta.url);
settings.set("bot_language", "en");
// Equal limits make the pause between two messages a fixed number.
settings.set("bot_min_delay_ms", 1000);
settings.set("bot_max_delay_ms", 1000);
await primePermissions();
await loadCommands();

const BOT = "201070000099@s.whatsapp.net";
const PERSON = "201070000001@s.whatsapp.net";
const OTHER = "201070000005@s.whatsapp.net";

let log = [];
let chatNumber = 0;
let sequence = 0;
let failEdits = false;
timing.sleep = async (ms) => {
  // The typing time is random, and the gap subtracts real elapsed time.
  log.push(ms > 0 ? "pause" : "no pause");
};
const sock = {
  user: { id: BOT },
  async groupMetadata(id) {
    return {
      id,
      announce: false,
      participants: [{ id: BOT, admin: "admin" }, { id: PERSON }],
    };
  },
  async sendPresenceUpdate(state) {
    log.push(state);
  },
  async sendMessage(jid, content, options = {}) {
    const { edit, delete: removed, react, ...rest } = content;
    const target = edit || removed || react?.key;
    log.push({
      to: names.get(jid) || jid,
      content: Object.keys(rest).sort().join(" ") || (react ? "react" : "delete"),
      ...(typeof content.text === "string" ? { text: content.text } : {}),
      ...(edit ? { edits: names.get(edit.id) || "own message" } : {}),
      ...(target && !edit ? { target: names.get(target.id) || "own message" } : {}),
      quotes: options.quoted ? names.get(options.quoted.key?.id) || "other message" : "nothing",
    });
    if (edit && failEdits) throw new Error("edit refused");
    return { key: { remoteJid: jid, id: `sent-${++sequence}`, fromMe: true } };
  },
};
const names = new Map([[OTHER, "another chat"]]);

function message({ inGroup, fromMe }) {
  const jid = inGroup
    ? `1203637000001${++chatNumber}@g.us`
    : `2010700001${100 + ++chatNumber}@s.whatsapp.net`;
  const id = `in-${++sequence}`;
  names.set(jid, "source chat");
  names.set(id, "the command");
  return {
    key: { remoteJid: jid, id, fromMe, ...(inGroup ? { participant: fromMe ? BOT : PERSON } : {}) },
    messageTimestamp: 1_800_000_000,
    message: { conversation: "!command" },
  };
}

const image = Buffer.from("isolated-image");
const replies = {
  "one text": async (s, m) => {
    await s.sendMessage(m.key.remoteJid, { text: "one" });
  },
  "two texts": async (s, m) => {
    await s.sendMessage(m.key.remoteJid, { text: "one" });
    await s.sendMessage(m.key.remoteJid, { text: "two" });
  },
  "text that quotes the command": async (s, m) => {
    await s.sendMessage(m.key.remoteJid, { text: "one" }, { quoted: m });
  },
  "image with a caption": async (s, m) => {
    await s.sendMessage(m.key.remoteJid, { image, caption: "one" });
  },
  "react to the command": async (s, m) => {
    await s.sendMessage(m.key.remoteJid, { react: { text: "ok", key: m.key } });
  },
  "edit and delete its own message": async (s, m) => {
    await s.sendMessage(m.key.remoteJid, { image });
    const own = await s.sendMessage(m.key.remoteJid, { image });
    await s.sendMessage(m.key.remoteJid, { text: "new", edit: own.key });
    await s.sendMessage(m.key.remoteJid, { delete: own.key });
  },
  "send to another chat": async (s) => {
    await s.sendMessage(OTHER, { text: "one" });
  },
  "sendBotMessage helper": async (s, m) => {
    await sendBotMessage(s, m.key.remoteJid, { text: "one" }, { replyTo: m });
    await sendBotMessage(s, m.key.remoteJid, { text: "two" }, { replyTo: m });
  },
};

const commands = getLoadedCommands();
// `digit` edits the command message in place. `ping` is on the dispatcher's list that never does.
const EDITS = "digit";
const PLAIN = "ping";
ok(`${EDITS} is loaded`, commands.has(EDITS));

async function record(run) {
  log = [];
  await run();
  return log;
}

const actual = {};
section("recorded replies");
for (const [reply, body] of Object.entries(replies)) {
  for (const name of [PLAIN, EDITS]) {
    const command = commands.get(name);
    command.execute = (s, m) => body(s, m);
    for (const inGroup of [false, true]) {
      for (const fromMe of [false, true]) {
        const where = `${inGroup ? "group" : "private"}, ${fromMe ? "linked account" : "someone else"}`;
        const msg = message({ inGroup, fromMe });
        actual[`${reply} > ${name === EDITS ? "edits in place" : "plain"} > ${where}`] =
          await record(() => handleCommand(sock, msg, `!${name}`));
      }
    }
  }
  const command = commands.get(PLAIN);
  const msg = message({ inGroup: true, fromMe: false });
  actual[`${reply} > reaction`] = await record(async () => {
    const result = await executeCommandInvocation(sock, {
      command,
      msg,
      args: [],
      body: "",
      isGroup: true,
      accountEpoch: store.accountEpoch(),
      options: { source: "reaction", senderJid: PERSON, requester: { jid: PERSON } },
    });
    log.push(result.reason);
  });
}

section("an edit that WhatsApp refuses becomes a normal reply");
failEdits = true;
commands.get(EDITS).execute = (s, m) => replies["one text"](s, m);
actual["refused edit"] = await record(() =>
  handleCommand(sock, message({ inGroup: false, fromMe: true }), `!${EDITS}`),
);
failEdits = false;

if (process.env.UPDATE_BEHAVIOR_MATRIX === "1") {
  writeFileSync(FIXTURE, `${JSON.stringify(actual, null, 2)}\n`);
}
const expected = JSON.parse(readFileSync(FIXTURE, "utf8"));
section("replies match the recording");
for (const name of new Set([...Object.keys(expected), ...Object.keys(actual)])) {
  equal(name, JSON.stringify(actual[name]), JSON.stringify(expected[name]));
}

finish();
