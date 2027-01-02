// Records who can run what, through every door, across commands, `!group`,
// reactions and AI tools (docs/plans/v6/A1-PLAN.md, step 1 & step 5).
//
// The expected answers live in fixtures/behavior-matrix.json. A change there is
// a change of permissions and needs the owner's approval. After approval:
//
//   UPDATE_BEHAVIOR_MATRIX=1 node tests/behavior-matrix.test.mjs
//
// Approved step 5 cell moves in fixtures/behavior-matrix.json:
//   - A0-1: owner (and linked) may run `userAdminRequired` commands without
//     being a group admin across typed commands and reactions (including kick
//     when the linked account is a group admin; `botAdminRequired` still refuses
//     when the linked account is not a group admin).
//   - A0-2: `!group <sub>` enforces `sub.chat`, refusing all 25 `chat: "group"`
//     sub-commands in private chat with the group-only message. `group:deletenote`
//     keeps `chat: "all"` and does not widen `!group deletenote` to botAdmin in
//     private chat.
//   - A0-5: typed and `!group` commands from non-group-admins (`member`,
//     `botAdmin`, `owner`) are ignored (`silent`) in admins-only groups;
//     reactions report structured `adminsOnly` (replacing `groupPermission`).
//   - A0-6: `group:note` defaults to `MEMBERS` across typed, `!group` and
//     reaction doors.

import { readFileSync, writeFileSync } from "node:fs";
import { equal, finish, ok, require, section, useTempDataDir } from "./harness.mjs";

useTempDataDir("levix-behavior-matrix");
const settings = require("./src/config/settings.cjs");
const runtime = require("./src/config/runtime-config.cjs");
const store = require("./src/db/store.cjs");
const cache = require("./src/utils/groupMetadataCache.cjs");
const { primePermissions } = require("./src/utils/permissions.cjs");
const perms = await import("../src/utils/permissions.esm.js");
const { timing } = await import("../src/utils/sendBotMessage.esm.js");
const { resolveCaller, authorize } = require("./src/services/aiToolAuth.cjs");
const { TOOLS } = require("./src/services/aiTools.cjs");
const { classify } = require("./src/automation/commandEligibility.cjs");
const { executeCommandInvocation, getLoadedCommands, handleCommand, loadCommands } = await import(
  "../src/handlers/command.handler.js"
);

const FIXTURE = new URL("./fixtures/behavior-matrix.json", import.meta.url);
const UPDATE = process.env.UPDATE_BEHAVIOR_MATRIX === "1";

settings.set("bot_language", "en");
timing.sleep = async () => {};
await primePermissions();
await loadCommands();

const BOT = "201070000099@s.whatsapp.net";
const SENDERS = {
  member: "201070000001@s.whatsapp.net",
  groupAdmin: "201070000002@s.whatsapp.net",
  botAdmin: "201070000003@s.whatsapp.net",
  owner: "201070000004@s.whatsapp.net",
  linked: BOT,
};
perms.grantRole(SENDERS.botAdmin, "admin");
perms.grantRole(SENDERS.owner, "owner");

const CHATS = {
  group: { jid: "120363700000001@g.us", announce: false, botAdmin: true },
  adminsOnly: { jid: "120363700000002@g.us", announce: true, botAdmin: true },
  botNotAdmin: { jid: "120363700000003@g.us", announce: false, botAdmin: false },
  private: { jid: null },
};

const sent = [];
const sock = {
  user: { id: BOT },
  async groupMetadata(jid) {
    const chat = Object.values(CHATS).find((entry) => entry.jid === jid);
    return {
      id: jid,
      subject: "Test",
      announce: chat.announce,
      participants: Object.entries(SENDERS).map(([role, id]) => ({
        id,
        admin: role === "groupAdmin" || (role === "linked" && chat.botAdmin) ? "admin" : null,
      })),
    };
  },
  async sendPresenceUpdate() {},
  async sendMessage(jid, content) {
    sent.push(content);
    return { key: { remoteJid: jid, id: `sent-${sent.length}` } };
  },
};

let sequence = 0;
function message(chat, role, body) {
  const inGroup = Boolean(chat.jid);
  const fromMe = role === "linked";
  return {
    key: {
      remoteJid: chat.jid || (fromMe ? "201070000050@s.whatsapp.net" : SENDERS[role]),
      id: `in-${++sequence}`,
      fromMe,
      ...(inGroup ? { participant: SENDERS[role] } : {}),
    },
    messageTimestamp: 1_800_000_000,
    message: { conversation: body },
  };
}

// The bodies are replaced by a recorder. Only the doors in front of them run.
const commands = [...new Set(getLoadedCommands().values())];
const router = commands.find((command) => command.name === "group");
let ran = null;
for (const command of commands) {
  if (command === router) continue;
  command.execute = async () => {
    ran = command.name;
  };
}

/** "runs", or the refusal text the person sees, or "silent". */
async function outcome(command, run) {
  ran = null;
  sent.length = 0;
  const result = await run();
  if (ran) return ran === command.name ? "runs" : `ran ${ran}`;
  if (result?.reason) return result.reason;
  return sent.map((content) => content.text).join(" / ") || "silent";
}

const doors = {
  typed: (command, chat, role) => {
    const body = `${runtime.getPrefix()}${command.name}`;
    return () => handleCommand(sock, message(chat, role, body), body).then(() => null);
  },
  group: (command, chat, role) => {
    const body = `${runtime.getPrefix()}group ${command.name}`;
    return () => handleCommand(sock, message(chat, role, body), body).then(() => null);
  },
  reaction: (command, chat, role) => () => {
    const msg = message(chat, role, "original");
    return executeCommandInvocation(sock, {
      command,
      msg,
      args: [],
      body: "",
      isGroup: Boolean(chat.jid),
      accountEpoch: store.accountEpoch(),
      options: { source: "reaction", senderJid: SENDERS[role], requester: { jid: SENDERS[role] } },
    });
  },
};

const isGroupCommand = (command) => command.__category === "group";
const label = (command) => (isGroupCommand(command) ? `group:${command.name}` : command.name);
const subjects = commands
  .filter((command) => command !== router)
  .sort((a, b) => (label(a) < label(b) ? -1 : 1));
const doorsOf = (command) => [
  "typed",
  ...(isGroupCommand(command) ? ["group"] : []),
  ...(classify(label(command)).mode !== "unsupported" ? ["reaction"] : []),
];

/** Groups the senders by what happened: { runs: "owner linked", "...refusal...": "member" }. */
async function byOutcome(run) {
  const groups = {};
  for (const role of Object.keys(SENDERS)) {
    const result = await run(role);
    groups[result] = groups[result] ? `${groups[result]} ${role}` : role;
  }
  return groups;
}

const actual = { commands: {}, aiTools: {} };

section("every command, door, chat and sender");
for (const command of subjects) {
  const row = {};
  for (const door of doorsOf(command)) {
    row[door] = {};
    for (const [chatName, chat] of Object.entries(CHATS)) {
      row[door][chatName] = await byOutcome((role) =>
        outcome(command, doors[door](command, chat, role)),
      );
    }
  }
  actual.commands[label(command)] = row;
}

section("every AI tool, chat and sender");
for (const [name, tool] of Object.entries(TOOLS)) {
  actual.aiTools[name] = {};
  for (const [chatName, chat] of Object.entries(CHATS)) {
    actual.aiTools[name][chatName] = await byOutcome(async (role) => {
      const msg = message(chat, role, "hello");
      const metadata = chat.jid
        ? await cache.resolveGroupMetadata(sock, chat.jid, { fresh: true })
        : null;
      const caller = await resolveCaller({ msg, sock, groupMetadata: metadata });
      const access = typeof tool.access === "function" ? tool.access({}) : tool.access;
      const verdict = authorize(access || null, caller);
      return verdict.allowed ? "runs" : verdict.error;
    });
  }
}

/** One check for each sender, named by its full path. */
function cells(tree, path = []) {
  return Object.entries(tree).flatMap(([key, value]) =>
    typeof value === "string"
      ? value.split(" ").map((role) => [[...path, role].join(" > "), key])
      : cells(value, [...path, key]),
  );
}

if (UPDATE) {
  writeFileSync(FIXTURE, `${JSON.stringify(actual, null, 2)}\n`);
  console.log(`  wrote ${cells(actual).length} cells`);
}
const expected = JSON.parse(readFileSync(FIXTURE, "utf8"));
const expectedCells = new Map(cells(expected));
for (const [cell, value] of cells(actual)) {
  equal(cell, value, expectedCells.get(cell));
  expectedCells.delete(cell);
}
for (const cell of expectedCells.keys()) ok(`${cell} still exists`, false, "missing");

section("a disabled command is refused at every door");
for (const command of subjects) {
  runtime.setDisabledCommands([command.name]);
  for (const door of doorsOf(command)) {
    const result = await outcome(command, doors[door](command, CHATS.group, "linked"));
    ok(`${label(command)} > ${door}`, result !== "runs", result);
  }
}
runtime.setDisabledCommands([]);

section("opening a command to members keeps its own admin check");
for (const command of subjects.filter((entry) => entry.userAdminRequired)) {
  runtime.setPermission(label(command), "MEMBERS");
  for (const door of doorsOf(command)) {
    const member = await outcome(command, doors[door](command, CHATS.group, "member"));
    ok(`${label(command)} > ${door} > member`, member !== "runs", member);
    const admin = await outcome(command, doors[door](command, CHATS.group, "groupAdmin"));
    equal(`${label(command)} > ${door} > groupAdmin`, admin, "runs");
  }
}

section("work from an earlier account never runs");
for (const command of subjects) {
  ran = null;
  const body = `${runtime.getPrefix()}${command.name}`;
  await handleCommand(sock, message(CHATS.group, "linked", body), body, store.accountEpoch() - 1);
  equal(`${label(command)} > typed`, ran, null);
}

finish();
