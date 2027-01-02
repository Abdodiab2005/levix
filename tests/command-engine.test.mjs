// Phase 05: parser v2, the permission matrix, and unknown-command behaviour.
// No WhatsApp connection and no network.

import { join } from "node:path";
import { equal, finish, ok, ROOT, require, section, useTempDataDir } from "./harness.mjs";

useTempDataDir("levix-command-engine");

const settings = require("./src/config/settings.cjs");
settings.set("bot_min_delay_ms", 0);
settings.set("bot_max_delay_ms", 0);
settings.set("bot_language", "en");

const { timing } = await import(join(ROOT, "src/utils/sendBotMessage.esm.js"));
timing.sleep = async () => {};

const parser = require("./src/messaging/parser.cjs");
const { parseCommandText, isCommandName } = parser;
const { evaluatePermissionLevel } = require("./src/utils/permissionLevel.cjs");
const { actorFromMessage } = require("./src/capabilities/actors.cjs");
const { authorize } = require("./src/capabilities/authorize.cjs");
const group = require("./src/commands/group.cjs");

section("parser v2");

{
  const parsed = parseCommandText("!group\nkick @user");
  equal("newline separates the sub-command", parsed.kind, "command");
  equal("name", parsed.name, "group");
  equal("args", parsed.args.join(" "), "kick @user");
}

{
  const parsed = parseCommandText("!GROUP\n\nKICK @user");
  equal("casing and blank lines", parsed.name, "group");
  equal("subcommand casing is kept in the argument", parsed.args[0], "KICK");
}

{
  equal("leading space is not a command", parseCommandText(" !ping").kind, "not-command");
  equal("a fence is not a command", parseCommandText("```\n!ping").kind, "not-command");
  equal("a url is not a command", parseCommandText("!http://evil.example/x").kind, "not-command");
  equal("equals alias is a name", isCommandName("="), true);
  const memory = parseCommandText("!memory add\nline one\nline two");
  equal("multiline remainder keeps the paragraph", memory.rawRemainder, "add\nline one\nline two");
  equal(
    "mention stays an argument",
    parseCommandText("!kick @201234567890").args[0],
    "@201234567890",
  );
  equal(
    "repeated spaces collapse in the token list",
    parseCommandText("!ping   hello").args[0],
    "hello",
  );
  equal("update is parsed for a later phase", parseCommandText("!update").name, "update");
  equal("bare prefix is empty", parseCommandText("!").kind, "empty");
  equal("bidi in the name is not a command", parseCommandText("!pin\u202eg").kind, "not-command");
}

{
  const samples = [
    "!http://evil",
    "!../../etc/passwd",
    "!\n",
    "!```kick",
    "hello !ping",
    "!group kick @user",
  ];
  ok(
    "adversarial samples do not throw",
    samples.every((sample) => {
      const parsed = parseCommandText(sample);
      return parsed.kind === "not-command" || parsed.kind === "empty" || parsed.kind === "command";
    }),
  );
}

const LEVELS = {
  autodelete: "OWNER_ONLY",
  autoschedule: "OWNER_ONLY",
  blacklist: "ADMINS_OWNER",
  block: "OWNER_ONLY",
  calc: "MEMBERS",
  debt: "MEMBERS",
  deleteschedule: "ADMINS_OWNER",
  digit: "MEMBERS",
  gemini: "MEMBERS",
  group: "ADMINS_OWNER",
  "group:add": "ADMINS_OWNER",
  // !all and !tagadmins are admin-only: mass-mentioning everyone is a
  // moderation action, not a member privilege (security audit F-b52041bd16).
  "group:all": "ADMINS_ONLY",
  "group:antiforward": "ADMINS_ONLY",
  "group:antilink": "ADMINS_ONLY",
  "group:antispam": "ADMINS_OWNER",
  "group:approveall": "ADMINS_OWNER",
  "group:clearwarns": "ADMINS_ONLY",
  "group:deletenote": "ADMINS_OWNER",
  "group:demote": "ADMINS_OWNER",
  "group:flagged": "ADMINS_OWNER",
  "group:kick": "ADMINS_OWNER",
  "group:media": "ADMINS_ONLY",
  "group:members": "MEMBERS",
  "group:note": "ADMINS_OWNER",
  "group:policy": "ADMINS_ONLY",
  "group:promote": "ADMINS_OWNER",
  "group:removeall": "OWNER_ONLY",
  "group:rules": "MEMBERS",
  "group:save": "ADMINS_OWNER",
  "group:setname": "ADMINS_OWNER",
  "group:setpp": "ADMINS_OWNER",
  "group:setrules": "ADMINS_ONLY",
  "group:setwarn": "ADMINS_ONLY",
  "group:tagadmins": "ADMINS_ONLY",
  "group:warn": "ADMINS_ONLY",
  "group:warns": "ADMINS_OWNER",
  "group:welcome": "ADMINS_OWNER",
  help: "MEMBERS",
  lang: "MEMBERS",
  listschedules: "ADMINS_OWNER",
  loop: "MEMBERS",
  md: "MEMBERS",
  memory: "MEMBERS",
  mod: "ADMINS_OWNER",
  notes: "MEMBERS",
  pack: "MEMBERS",
  packs: "MEMBERS",
  perm: "OWNER_ONLY",
  pdf: "MEMBERS",
  ping: "MEMBERS",
  poll: "MEMBERS",
  prayer: "MEMBERS",
  qr: "MEMBERS",
  rand: "MEMBERS",
  restart: "OWNER_ONLY",
  schedule: "ADMINS_OWNER",
  score: "MEMBERS",
  send: "MEMBERS",
  setprefix: "OWNER_ONLY",
  shortlink: "MEMBERS",
  status: "OWNER_ONLY",
  sticker: "MEMBERS",
  stickers: "MEMBERS",
  stopbot: "OWNER_ONLY",
  stt: "MEMBERS",
  todo: "MEMBERS",
  toimage: "MEMBERS",
  translate: "MEMBERS",
  tts: "MEMBERS",
  unblock: "OWNER_ONLY",
  update: "OWNER_ONLY",
  weather: "MEMBERS",
};

section("permission matrix");

{
  const { loadCommands, getCommandCatalog, getAliasIndex } = await import(
    join(ROOT, "src/handlers/command.handler.js")
  );
  await loadCommands();
  const catalog = getCommandCatalog();
  equal("command catalog includes PDF merge", catalog.length, 72);
  const live = Object.fromEntries(catalog.map((command) => [command.key, command.permission]));
  for (const [key, level] of Object.entries(LEVELS)) {
    equal(key, live[key], level);
  }
  equal(
    "no extra command",
    Object.keys(live).sort().join(","),
    Object.keys(LEVELS).sort().join(","),
  );
  equal("status stays owner only", live.status, "OWNER_ONLY");
  equal("block alias does not replace the block command", getAliasIndex().get("block"), undefined);

  const store = require("./src/db/store.cjs");
  const permSync = require("./src/utils/permissions.cjs");
  await permSync.primePermissions();
  const perms = await import("../src/utils/permissions.esm.js");
  const botId = "201070000099@s.whatsapp.net";
  const memberId = "201070000001@s.whatsapp.net";
  const botAdminId = "201070000003@s.whatsapp.net";
  const ownerId = "201070000004@s.whatsapp.net";
  const testGroup = "120363000000000099@g.us";
  perms.grantRole(botAdminId, "admin");
  perms.grantRole(ownerId, "owner");
  const authSock = { user: { id: botId } };
  const roster = {
    id: testGroup,
    announce: false,
    participants: [
      { id: botId, admin: "admin" },
      { id: memberId, admin: null },
      { id: botAdminId, admin: null },
      { id: ownerId, admin: null },
    ],
  };
  const checkGroup = (sub, jid, chat = testGroup, opts = {}) => {
    const isGroup = chat.endsWith("@g.us");
    const actor = actorFromMessage(
      { key: { remoteJid: chat, id: "m", fromMe: false, ...(isGroup ? { participant: jid } : {}) } },
      authSock,
    );
    try {
      authorize(
        {
          permissionKey: `group:${sub}`,
          chat: opts.chat || "group",
          userAdminRequired: opts.userAdminRequired ?? true,
          botAdminRequired: opts.botAdminRequired ?? false,
        },
        {
          actor,
          chat,
          sourceChat: chat,
          source: "group",
          sock: authSock,
          accountEpoch: store.accountEpoch(),
          authMetadata: isGroup ? roster : null,
        },
        { effect: true, privateBotAdmin: false },
      );
      return { ok: true };
    } catch (error) {
      return { ok: false, reason: error.reason };
    }
  };
  equal("a member cannot kick", checkGroup("kick", memberId).ok, false);
  equal("a member cannot configure anti-forward", checkGroup("antiforward", memberId).ok, false);
  equal("a bot admin who is not a group admin cannot kick", checkGroup("kick", botAdminId).reason, "admin");
  equal("an owner who is not a group admin cannot kick", checkGroup("kick", ownerId).reason, "admin");
  equal(
    "a private chat refuses group-only kick with scope (A0-2)",
    checkGroup("kick", ownerId, ownerId).reason,
    "scope",
  );
  equal(
    "group:deletenote in private does not widen to bot admin",
    checkGroup("deletenote", botAdminId, botAdminId, { chat: "all" }).reason,
    "permission",
  );
  ok(
    "direct kick uses the same level",
    evaluatePermissionLevel("ADMINS_OWNER", {
      isGroup: true,
      isOwner: false,
      isBotAdmin: true,
      isSenderAdmin: true,
    }).hasPermission,
  );
}

section("dispatcher");

{
  const { handleCommand } = await import(join(ROOT, "src/handlers/command.handler.js"));
  const GROUP = "120363000000000001@g.us";
  const ADMIN = "201111111111@s.whatsapp.net";
  const BOT = "201999999999@s.whatsapp.net";

  function sock() {
    const sent = [];
    return {
      sent,
      user: { id: BOT },
      async sendMessage(jid, content) {
        sent.push({ jid, content });
        return { key: { id: `m${sent.length}`, remoteJid: jid } };
      },
      async sendPresenceUpdate() {},
      async groupMetadata(jid) {
        return {
          id: jid,
          announce: false,
          participants: [
            { id: ADMIN, admin: "admin" },
            { id: BOT, admin: null },
          ],
        };
      },
    };
  }

  function message(text, { fromMe = false, participant = ADMIN } = {}) {
    return {
      key: { remoteJid: GROUP, fromMe, id: "in", participant },
      message: { conversation: text },
    };
  }

  {
    const fake = sock();
    const handled = await handleCommand(fake, message("!nope"), "!nope");
    equal("unknown command is handled", handled, true);
    ok(
      "unknown command explains itself",
      /Unknown command `nope`/.test(fake.sent[0]?.content?.text || ""),
    );
    ok("the example uses the prefix", /!help/.test(fake.sent[0]?.content?.text || ""));
    equal("the reply stays in the group", fake.sent[0]?.jid, GROUP);
  }

  {
    const fake = sock();
    const handled = await handleCommand(
      fake,
      message("!http://evil.example"),
      "!http://evil.example",
    );
    equal("a url after the prefix is not a command", handled, false);
    equal("and nothing is sent", fake.sent.length, 0);
  }

  {
    const fake = sock();
    await handleCommand(fake, message("!group\nkick"), "!group\nkick");
    ok(
      "newline group kick is the kick command",
      fake.sent.some(
        (row) => /member|هدف|target|@/i.test(row.content?.text || "") || row.content?.text,
      ),
    );
    equal(
      "it did not leave the group",
      fake.sent.every((row) => row.jid === GROUP),
      true,
    );
  }

  {
    const store = require("./src/db/store.cjs");
    equal("parseCommandTextV1 is not exported", parser.parseCommandTextV1, undefined);
    ok("command_parser is not in SETTING_KEYS", !settings.SETTING_KEYS.includes("command_parser"));
    let getErr = "";
    try {
      settings.get("command_parser");
    } catch (error) {
      getErr = error.message;
    }
    ok("settings.get refuses command_parser", getErr.includes("Unknown setting"));
    let setErr = "";
    try {
      settings.set("command_parser", "v1");
    } catch (error) {
      setErr = error.message;
    }
    ok("settings.set refuses command_parser", setErr.includes("Unknown setting"));

    // An existing install may still have setting:command_parser="v1" in SQLite.
    store.saveBotSetting("setting:command_parser", "v1");
    try {
      const described = settings.describe();
      ok(
        "settings.describe succeeds and omits command_parser",
        !described.some((entry) => entry.key === "command_parser"),
      );
      {
        const fake = sock();
        const handled = await handleCommand(fake, message("!nope"), "!nope");
        equal("legacy v1 row still answers unknown command with v2", handled, true);
        ok(
          "legacy v1 row sends unknown-command help",
          /Unknown command `nope`/.test(fake.sent[0]?.content?.text || ""),
        );
      }
      {
        const fake = sock();
        const handled = await handleCommand(
          fake,
          message("!http://evil.example"),
          "!http://evil.example",
        );
        equal("legacy v1 row still ignores url after prefix", handled, false);
        equal("legacy v1 row sends nothing for url", fake.sent.length, 0);
      }
      {
        const fake = sock();
        await handleCommand(fake, message("!group\nkick"), "!group\nkick");
        ok(
          "legacy v1 row still parses newline sub-command with v2",
          fake.sent.some((row) => row.content?.text),
        );
      }
    } finally {
      store.deleteBotSetting("setting:command_parser");
    }
  }

  {
    const fake = sock();
    await handleCommand(fake, message("!block"), "!block");
    ok(
      "block is the owner command, not the blacklist alias",
      /owner/i.test(fake.sent[0]?.content?.text || ""),
    );
  }
}

section("an epoch move during metadata skips execute");

{
  const { handleCommand } = await import(join(ROOT, "src/handlers/command.handler.js"));
  const store = require("./src/db/store.cjs");
  const ping = require("./src/commands/ping.cjs");
  const rules = require("./src/commands/group/rules.cjs");
  const realPing = ping.execute;
  const realRules = rules.execute;
  let pingRuns = 0;
  let ruleRuns = 0;
  ping.execute = async () => {
    pingRuns += 1;
  };
  rules.execute = async () => {
    ruleRuns += 1;
  };

  async function untilCalled(flag, label) {
    const started = Date.now();
    while (!flag()) {
      if (Date.now() - started > 1000) throw new Error(label);
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
  }

  try {
    const groupId = "120363-epoch-dispatch@g.us";
    let releaseMeta;
    let asked = false;
    const sock = {
      sent: [],
      user: { id: "201111111111:1@s.whatsapp.net" },
      async sendMessage(_jid, content) {
        this.sent.push(content);
        return { key: { id: "out" } };
      },
      groupMetadata() {
        asked = true;
        return new Promise((resolve) => {
          releaseMeta = () =>
            resolve({
              id: groupId,
              subject: "Epoch",
              participants: [{ id: "201111111111@s.whatsapp.net", admin: "admin" }],
            });
        });
      },
    };
    const pending = handleCommand(
      sock,
      {
        key: {
          remoteJid: groupId,
          fromMe: true,
          id: "ping-epoch",
          participant: "201111111111@s.whatsapp.net",
        },
        message: { conversation: "!ping" },
      },
      "!ping",
    );
    await untilCalled(() => asked, "dispatcher did not await metadata");
    store.advanceAccountEpoch();
    releaseMeta();
    await pending;
    equal("dispatcher skips execute when the epoch moves", pingRuns, 0);
    equal("dispatcher sends nothing for that skip", sock.sent.length, 0);

    const nestedId = "120363-epoch-nested@g.us";
    let releaseNested;
    let nestedAsked = false;
    const nestedSock = {
      sent: [],
      async sendMessage(_jid, content) {
        this.sent.push(content);
        return { key: { id: "out" } };
      },
      groupMetadata() {
        nestedAsked = true;
        return new Promise((resolve) => {
          releaseNested = () =>
            resolve({
              id: nestedId,
              subject: "Epoch",
              participants: [{ id: "201111111111@s.whatsapp.net", admin: "admin" }],
            });
        });
      },
    };
    const entry = store.accountEpoch();
    const nestedPending = group.execute(
      nestedSock,
      {
        key: {
          remoteJid: nestedId,
          fromMe: true,
          id: "rules-epoch",
          participant: "201111111111@s.whatsapp.net",
        },
        message: { conversation: "!group rules" },
      },
      ["rules"],
      "!group rules",
      null,
      { accountEpoch: entry },
    );
    await untilCalled(() => nestedAsked, "nested dispatch did not await metadata");
    store.advanceAccountEpoch();
    releaseNested();
    await nestedPending;
    equal("nested dispatch skips the sub-command when the epoch moves", ruleRuns, 0);
    equal("nested dispatch sends nothing for that skip", nestedSock.sent.length, 0);
  } finally {
    ping.execute = realPing;
    rules.execute = realRules;
  }
}

section("a command failure never puts a secret in the chat (F-7dc7ed18cc)");

{
  const { handleCommand } = await import(join(ROOT, "src/handlers/command.handler.js"));
  const ping = require("./src/commands/ping.cjs");
  const realPing = ping.execute;
  const GROUP = "120363000000000002@g.us";
  const MEMBER = "202222222222@s.whatsapp.net";

  // A provider SDK exception can echo the API key back in its message; the
  // failure reply is user-visible chat, so it must pass through the same
  // redaction the error logs get.
  settings.set("gemini_api_key", "sk-live-super-secret-value");
  ping.execute = async () => {
    throw new Error("upstream rejected the key sk-live-super-secret-value");
  };

  try {
    const sent = [];
    const fake = {
      sent,
      user: { id: "201111111111:1@s.whatsapp.net" },
      async sendMessage(jid, content) {
        sent.push({ jid, content });
        return { key: { id: "out", remoteJid: jid } };
      },
      async sendPresenceUpdate() {},
      async groupMetadata(jid) {
        return {
          id: jid,
          announce: false,
          participants: [
            { id: "201111111111@s.whatsapp.net", admin: null },
            { id: MEMBER, admin: null },
          ],
        };
      },
    };
    const msg = {
      key: { remoteJid: GROUP, fromMe: false, id: "in", participant: MEMBER },
      message: { conversation: "!ping" },
    };
    // handleCommand rethrows after replying; the reply is what we assert.
    await handleCommand(fake, msg, "!ping").catch(() => {});
    const text = sent.map((entry) => entry.content?.text || "").join("\n");
    ok("the failure is reported", text.includes("The command failed"));
    ok("the secret does not reach the chat", !text.includes("sk-live-super-secret-value"));
    ok("the redaction marker shows instead", text.includes("[redacted]"));

    // `!group <sub>` answers failures itself, so it needs the same redaction.
    const rules = require("./src/commands/group/rules.cjs");
    const realRules = rules.execute;
    rules.execute = async () => {
      throw new Error("upstream rejected the key sk-live-super-secret-value");
    };
    try {
      sent.length = 0;
      const nested = {
        key: { ...msg.key, id: "in-nested" },
        message: { conversation: "!group rules" },
      };
      await handleCommand(fake, nested, "!group rules").catch(() => {});
      const reply = sent.map((entry) => entry.content?.text || "").join("\n");
      ok("a !group failure is reported", reply.includes("upstream rejected the key"));
      ok("…without the secret", !reply.includes("sk-live-super-secret-value"));
      ok("…and with the redaction marker", reply.includes("[redacted]"));
    } finally {
      rules.execute = realRules;
    }
  } finally {
    ping.execute = realPing;
    settings.set("gemini_api_key", "");
  }
}

finish();
