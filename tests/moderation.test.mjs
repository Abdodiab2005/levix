// Group moderation pipeline: identity-stable warnings, roster kicks, bot-admin
// gating, rule notices, and the shared Active-moderation summary.

import { readFileSync } from "node:fs";
import { equal, finish, ok, require, section, throws, useTempDataDir } from "./harness.mjs";

useTempDataDir("levix-moderation");

const store = require("./src/db/store.cjs");
const permissions = require("./src/utils/permissions.cjs");
await permissions.primePermissions();

const groupMetadataCache = require("./src/utils/groupMetadataCache.cjs");
const { t, withLang } = require("./src/utils/i18n.cjs");
const {
  buildModerationSummary,
  buildModerationSummaryBoth,
  warnConfigOf,
  featureActionOf,
  policyFromFeatureAction,
} = require("./src/utils/moderationSummary.cjs");
const antilinkCommand = require("./src/commands/group/antilink.cjs");
const { handleAntiLink } = antilinkCommand;
const mediaCommand = require("./src/commands/group/media.cjs");
const { handleMediaControl } = mediaCommand;
const modCommand = require("./src/commands/mod.cjs");
const { handleForbiddenWords } = modCommand;
const kickCommand = require("./src/commands/group/kick.cjs");
const warnCommand = require("./src/commands/group/warn.cjs");
const rulesCommand = require("./src/commands/group/rules.cjs");
const promoteCommand = require("./src/commands/group/promote.cjs");
const demoteCommand = require("./src/commands/group/demote.cjs");
const setwarnCommand = require("./src/commands/group/setwarn.cjs");
const flaggedCommand = require("./src/commands/group/flagged.cjs");
const clearwarnsCommand = require("./src/commands/group/clearwarns.cjs");
const antispamCommand = require("./src/commands/group/antispam.cjs");
const { handleAntiSpam } = await import("../src/middleware/antispam.middleware.js");
const { handleGroupParticipantsUpdate } = await import("../src/handlers/group.handler.js");

const BOT_PN = "209999999999@s.whatsapp.net";
const BOT_LID = "999@lid";
const USER_PN = "201333333333@s.whatsapp.net";
const USER_LID = "333@lid";
const ADMIN_PN = "201111111111@s.whatsapp.net";
const ADMIN_LID = "111@lid";
const OTHER_PN = "201222222222@s.whatsapp.net";
const OTHER_LID = "222@lid";

store.storeLidPnMapping(USER_LID, USER_PN);
store.storeLidPnMapping(BOT_LID, BOT_PN);
store.storeLidPnMapping(ADMIN_LID, ADMIN_PN);
store.storeLidPnMapping(OTHER_LID, OTHER_PN);

function memberRoster(botAdmin = true) {
  return {
    subject: "Moderation group",
    participants: [
      { id: USER_LID, phoneNumber: USER_PN, admin: null },
      { id: ADMIN_LID, phoneNumber: ADMIN_PN, admin: "admin" },
      { id: BOT_LID, phoneNumber: BOT_PN, admin: botAdmin ? "admin" : null },
    ],
  };
}

function makeSock({ botAdmin = true, metadata, user } = {}) {
  const sent = [];
  const kicks = [];
  const meta = metadata || memberRoster(botAdmin);
  const sock = {
    user: user || { id: `${BOT_PN.split("@")[0]}:12@s.whatsapp.net`, lid: `${BOT_LID.split("@")[0]}:12@lid` },
    sent,
    kicks,
    async sendMessage(_jid, payload) {
      sent.push(payload);
      return { key: { id: `out-${sent.length}` } };
    },
    async groupParticipantsUpdate(_jid, users, action) {
      kicks.push({ users: [...users], action });
    },
    async groupMetadata() {
      return meta;
    },
  };
  return { sock, meta, sent, kicks };
}

function groupMsg(groupId, { text, image, participant = USER_LID, participantAlt = USER_PN } = {}) {
  const message = image
    ? { imageMessage: { caption: text || "" } }
    : { conversation: text || "hello" };
  return {
    key: {
      remoteJid: groupId,
      participant,
      participantAlt,
      fromMe: false,
    },
    message,
    pushName: "Member",
  };
}

function cache(groupId, meta) {
  groupMetadataCache.setCached(groupId, meta);
}

function texts(sent) {
  return sent.filter((payload) => typeof payload.text === "string").map((payload) => payload.text);
}

function hasDelete(sent) {
  return sent.some((payload) => payload.delete);
}

function mentionsOf(sent) {
  return sent.flatMap((payload) => payload.mentions || []);
}

function commandMsg(groupId, { participant = ADMIN_LID, mentioned } = {}) {
  return {
    key: { remoteJid: groupId, participant, fromMe: false },
    message: mentioned
      ? { extendedTextMessage: { contextInfo: { mentionedJid: mentioned } } }
      : { conversation: "cmd" },
    pushName: "Admin",
  };
}

section("summary builder");
{
  const both = buildModerationSummaryBoth({
    antilink: { enabled: true, mode: "ALL" },
    antispam: { enabled: true, time_window: 10, message_count: 5, action: "WARN" },
    media_control: { enabled: true, blocked_types: ["image", "sticker"] },
    warn_system: { max_warnings: 3, action: "KICK" },
    moderation: { forbiddenWords: { enabled: true, list: ["x", "y"] } },
  });
  ok("English names anti-link and its action", both.en.includes("Anti-link") && both.en.includes("delete and warn"));
  ok("English names anti-spam", both.en.includes("Anti-spam") && both.en.includes("warn"));
  ok("English names media", both.en.includes("photos") && both.en.includes("stickers"));
  ok("English names forbidden-word count", both.en.includes("Forbidden words: 2"));
  ok("English names warn limit and kick", both.en.includes("Warn limit: 3") && both.en.includes("remove the member"));
  ok("Arabic block is Arabic", /[\u0621-\u064A]/.test(both.ar) && both.ar.includes("الإشراف المفعّل"));
  ok("Arabic has no English feature labels", !both.ar.includes("Anti-link") && !both.ar.includes("Warn limit"));
  const unset = buildModerationSummary({}, "en");
  ok(
    "unset warn action is shown as kick at the default limit",
    unset.includes("Warn limit: 3") && unset.includes("remove the member"),
  );
  ok(
    "unset membership says leaving clears warnings",
    unset.includes("Leaving or being removed clears warnings."),
  );
  const keptSummary = buildModerationSummary({ moderationPolicy: { membership: "keep" } }, "en");
  ok(
    "explicit keep says leaving keeps warnings",
    keptSummary.includes("Leaving or being removed keeps warnings."),
  );
  equal("unset warnConfigOf action is KICK", warnConfigOf({}).action, "KICK");
  equal("unset warnConfigOf max stays 3", warnConfigOf({}).max_warnings, 3);
  const noneSummary = buildModerationSummary({ warn_system: { max_warnings: 4, action: "NONE" } }, "en");
  ok(
    "explicit NONE is shown as flag for admin review",
    noneSummary.includes("Warn limit: 4") && noneSummary.includes("flag for admin review"),
  );
  equal("explicit NONE reads as FLAG", warnConfigOf({ warn_system: { action: "NONE" } }).action, "FLAG");
  equal("explicit FLAG is kept", warnConfigOf({ warn_system: { action: "FLAG" } }).action, "FLAG");
  const flagSummary = buildModerationSummary(
    {
      antilink: { enabled: true, mode: "ALL", action: "DELETE" },
      antispam: { enabled: true, action: "KICK", time_window: 8, message_count: 4 },
      media_control: { enabled: true, blocked_types: ["image"], action: "KICK" },
      moderation: { forbiddenWords: { enabled: true, list: ["x"], action: "DELETE" } },
      warn_system: { max_warnings: 5, action: "FLAG" },
    },
    "en",
  );
  ok("summary names anti-link delete only", flagSummary.includes("Action: delete only"));
  ok("summary names anti-spam kick", flagSummary.includes("Action: remove the member"));
  ok("summary names media delete-and-remove", flagSummary.includes("Action: delete and remove the member"));
  ok("summary names warn-limit flag", flagSummary.includes("flag for admin review"));
  equal("unset antilink action is WARN", featureActionOf({}, "antilink"), "WARN");
  equal("unset antispam action is WARN", featureActionOf({}, "antispam"), "WARN");
  equal("DELETE policy does not warn", policyFromFeatureAction("DELETE").recordWarning, false);
  equal("WARN policy records a warning", policyFromFeatureAction("WARN").recordWarning, true);
  equal("KICK policy kicks immediately", policyFromFeatureAction("KICK").kickImmediately, true);
}

section("!kick uses the roster id, not the mention form");
{
  const groupId = "120363-kick@g.us";
  const { sock, meta, kicks } = makeSock();
  cache(groupId, meta);
  await kickCommand.execute(
    sock,
    {
      key: { remoteJid: groupId, participant: "201111111111@s.whatsapp.net" },
      message: { extendedTextMessage: { contextInfo: { mentionedJid: [USER_PN] } } },
      pushName: "Admin",
    },
    ["@member", "spam"],
    "",
    meta,
  );
  equal("kick is sent", kicks.length, 1);
  equal("kick JID is the roster LID", kicks[0].users[0], USER_LID);
}

section("!promote and !demote use the roster id, not the mention form");
{
  const groupId = "120363-promote@g.us";
  const { sock, meta, kicks } = makeSock();
  cache(groupId, meta);
  const mention = {
    key: { remoteJid: groupId, participant: "201111111111@s.whatsapp.net" },
    message: { extendedTextMessage: { contextInfo: { mentionedJid: [USER_PN] } } },
    pushName: "Admin",
  };
  await promoteCommand.execute(sock, mention, ["@member"], "", meta);
  equal("promote is sent", kicks.length, 1);
  equal("promote JID is the roster LID", kicks[0].users[0], USER_LID);
  equal("action is promote", kicks[0].action, "promote");

  kicks.length = 0;
  const adminMeta = {
    subject: "Moderation group",
    participants: [
      { id: USER_LID, phoneNumber: USER_PN, admin: "admin" },
      { id: BOT_LID, phoneNumber: BOT_PN, admin: "admin" },
    ],
  };
  cache(groupId, adminMeta);
  await demoteCommand.execute(sock, mention, ["@member"], "", adminMeta);
  equal("demote is sent", kicks.length, 1);
  equal("demote JID is the roster LID", kicks[0].users[0], USER_LID);
  equal("action is demote", kicks[0].action, "demote");

  kicks.length = 0;
  await promoteCommand.execute(sock, mention, ["@member"], "", adminMeta);
  equal("already-admin promote is skipped across LID/PN", kicks.length, 0);
}

section("!warn counts LID and PN as one person, then kicks on the roster id");
{
  const groupId = "120363-warn@g.us";
  const { sock, meta, kicks, sent } = makeSock();
  cache(groupId, meta);
  store.saveGroupSettings(groupId, { warn_system: { max_warnings: 2, action: "KICK" } });
  await withLang("en", () =>
    warnCommand.execute(
      sock,
      {
        key: { remoteJid: groupId, participant: BOT_PN },
        message: { extendedTextMessage: { contextInfo: { mentionedJid: [USER_LID] } } },
      },
      ["@u", "first"],
      "",
      meta,
    ),
  );
  equal("first warn stored under either form", store.getUserWarnings(groupId, USER_PN).length, 1);
  equal("no kick yet", kicks.length, 0);
  await withLang("en", () =>
    warnCommand.execute(
      sock,
      {
        key: { remoteJid: groupId, participant: BOT_PN },
        message: { extendedTextMessage: { contextInfo: { mentionedJid: [USER_PN] } } },
      },
      ["@u", "second"],
      "",
      meta,
    ),
  );
  equal("second warn via PN reaches the limit", kicks.length, 1);
  equal("auto-kick uses roster LID", kicks[0].users[0], USER_LID);
  equal("warnings cleared after kick", store.getUserWarnings(groupId, USER_LID).length, 0);
  ok(
    "warn notice includes count",
    texts(sent).some((text) => text.includes("Warnings: 2/2")),
  );
}

section("anti-link deletes, warns, and kicks at the group limit");
{
  const groupId = "120363-link@g.us";
  const { sock, meta, kicks, sent } = makeSock();
  cache(groupId, meta);
  store.saveGroupSettings(groupId, {
    antilink: { enabled: true, mode: "ALL", allowed_domains: [], blocked_domains: [] },
    warn_system: { max_warnings: 2, action: "KICK" },
  });
  const msg = groupMsg(groupId, { text: "see https://spam.example/now" });
  ok("first link is acted on", await withLang("en", () => handleAntiLink(sock, msg)));
  ok("message is deleted", hasDelete(sent));
  ok(
    "notice names the link rule",
    texts(sent).some((text) => text.includes("Links are not allowed in this group.")),
  );
  ok("notice shows 1/2", texts(sent).some((text) => text.includes("Warnings: 1/2")));
  equal("no kick on the first link", kicks.length, 0);
  sent.length = 0;
  ok("second link is acted on", await withLang("en", () => handleAntiLink(sock, msg)));
  equal("second link kicks", kicks.length, 1);
  equal("link kick uses roster LID", kicks[0].users[0], USER_LID);
  equal("link warnings cleared after kick", store.getUserWarnings(groupId, USER_PN).length, 0);
}

section("anti-link judges every link, in linear time");
{
  const { detectAntiLink } = require("./src/commands/group/antilink.cjs");
  const groupId = "120363-links@g.us";
  const check = (text, antilink) =>
    detectAntiLink(groupMsg(groupId, { text }), { antilink: { enabled: true, ...antilink } });
  const whitelist = { mode: "WHITELIST", allowed_domains: ["example.com"] };
  equal("an allowed link passes", check("see https://example.com/a", whitelist), null);
  equal(
    "an allowed link in front does not carry a forbidden one",
    check("https://example.com/a and https://spam.example/b", whitelist)?.detail,
    "spam.example",
  );
  equal(
    "a blacklisted domain after another link is caught",
    check("www.ok.example then bad.example/x", { mode: "BLACKLIST", blocked_domains: ["bad.example"] })?.detail,
    "bad.example",
  );
  equal("an uppercase scheme is a link", check("HTTP://SPAM.EXAMPLE/x", { mode: "ALL" })?.detail, "spam.example");
  equal("plain text has no link", check("no links here", { mode: "ALL" }), null);
  equal(
    "a price after an allowed link is not a link",
    check("https://example.com/item costs 12.50 USD", whitelist),
    null,
  );
  equal("a price alone is not a link", check("costs 12.50, or 3.14.", { mode: "ALL" }), null);
  equal("a dotted-quad address is a link", check("see 192.0.2.1/x", { mode: "ALL" })?.detail, "192.0.2.1");
  equal("a number with a scheme is a link", check("http://12.50/x", { mode: "ALL" })?.detail, "12.0.0.50");
  for (const [name, body] of [
    ["letters", "a".repeat(65536)],
    ["digits", "1".repeat(65536)],
    ["a scheme and letters", `http://${"a".repeat(65529)}`],
  ]) {
    const started = process.hrtime.bigint();
    check(body, { mode: "ALL" });
    const ms = Number(process.hrtime.bigint() - started) / 1e6;
    ok(`${name}: ${ms.toFixed(1)} ms`, ms < 250);
  }
}

section("media control and forbidden words share the same warn/kick path");
{
  const groupId = "120363-media@g.us";
  const { sock, meta, kicks, sent } = makeSock();
  cache(groupId, meta);
  store.saveGroupSettings(groupId, {
    media_control: { enabled: true, blocked_types: ["image"] },
    moderation: { forbiddenWords: { enabled: true, list: ["forbidden"] } },
    warn_system: { max_warnings: 1, action: "KICK" },
  });
  const image = groupMsg(groupId, { image: true, text: "pic" });
  ok("blocked image is acted on", await withLang("en", () => handleMediaControl(sock, image)));
  equal("media kick at limit 1", kicks.length, 1);
  ok(
    "media notice names the type",
    texts(sent).some((text) => text.includes("photos are not allowed in this group.")),
  );

  const groupId2 = "120363-words@g.us";
  const second = makeSock();
  cache(groupId2, second.meta);
  store.saveGroupSettings(groupId2, {
    moderation: { forbiddenWords: { enabled: true, list: ["forbidden"] } },
    warn_system: { max_warnings: 1, action: "KICK" },
  });
  const wordMsg = groupMsg(groupId2, { text: "this is forbidden here" });
  ok("forbidden word is acted on", await withLang("en", () => handleForbiddenWords(second.sock, wordMsg)));
  equal("forbidden-word kick at limit 1", second.kicks.length, 1);
  ok(
    "forbidden-word notice names the rule",
    texts(second.sent).some((text) => text.includes("Forbidden words are not allowed in this group.")),
  );
}

section("anti-spam WARN counts toward the warn limit; KICK uses the roster id");
{
  const groupId = "120363-spam-warn@g.us";
  const { sock, meta, kicks, sent } = makeSock();
  cache(groupId, meta);
  store.saveGroupSettings(groupId, {
    antispam: { enabled: true, message_count: 2, time_window: 10, action: "WARN" },
    warn_system: { max_warnings: 1, action: "KICK" },
  });
  const msg = groupMsg(groupId, { text: "flood" });
  await handleAntiSpam(sock, msg);
  await handleAntiSpam(sock, msg);
  equal("under the spam window, no action yet", kicks.length, 0);
  await withLang("en", () => handleAntiSpam(sock, msg));
  equal("spam WARN at warn-limit 1 kicks", kicks.length, 1);
  equal("spam kick uses roster LID", kicks[0].users[0], USER_LID);
  ok(
    "spam notice names the rule",
    texts(sent).some((text) => text.includes("Spam is not allowed in this group.")),
  );

  const groupId2 = "120363-spam-kick@g.us";
  const immediate = makeSock();
  cache(groupId2, immediate.meta);
  store.saveGroupSettings(groupId2, {
    antispam: { enabled: true, message_count: 2, time_window: 10, action: "KICK" },
    warn_system: { max_warnings: 9, action: "FLAG" },
  });
  const flood = groupMsg(groupId2, { text: "flood" });
  await handleAntiSpam(immediate.sock, flood);
  await handleAntiSpam(immediate.sock, flood);
  await handleAntiSpam(immediate.sock, flood);
  equal("spam action KICK removes immediately", immediate.kicks.length, 1);
  equal("immediate spam kick uses roster LID", immediate.kicks[0].users[0], USER_LID);
}

section("anti-spam timestamps survive LID then PN on the same person");
{
  const groupId = "120363-spam-id@g.us";
  const unmappedLid = "777@lid";
  const unmappedPn = "201777777777@s.whatsapp.net";
  const metadata = {
    participants: [
      { id: unmappedLid, phoneNumber: unmappedPn, admin: null },
      { id: BOT_LID, phoneNumber: BOT_PN, admin: "admin" },
    ],
  };
  const { sock, kicks } = makeSock({ metadata });
  cache(groupId, metadata);
  store.saveGroupSettings(groupId, {
    antispam: { enabled: true, message_count: 2, time_window: 10, action: "KICK" },
  });
  const lidOnly = groupMsg(groupId, {
    text: "hi",
    participant: unmappedLid,
    participantAlt: undefined,
  });
  delete lidOnly.key.participantAlt;
  await handleAntiSpam(sock, lidOnly);
  await handleAntiSpam(sock, lidOnly);
  equal("two LID messages do not yet kick", kicks.length, 0);
  const withPn = groupMsg(groupId, {
    text: "hi",
    participant: unmappedLid,
    participantAlt: unmappedPn,
  });
  await handleAntiSpam(sock, withPn);
  equal("the PN follow-up shares the LID bucket and kicks", kicks.length, 1);
}

section("bot-admin check: skip WhatsApp actions when the bot is not admin");
{
  const groupId = "120363-noadmin@g.us";
  const { sock, meta, kicks, sent } = makeSock({ botAdmin: false });
  cache(groupId, meta);
  store.saveGroupSettings(groupId, {
    antilink: { enabled: true, mode: "ALL", allowed_domains: [], blocked_domains: [] },
    warn_system: { max_warnings: 1, action: "KICK" },
  });
  const msg = groupMsg(groupId, { text: "https://nope.example" });
  ok("link is still flagged", await withLang("en", () => handleAntiLink(sock, msg)));
  ok("delete is not attempted", !hasDelete(sent));
  equal("kick is not attempted", kicks.length, 0);
  equal("the warning is still recorded", store.getUserWarnings(groupId, USER_LID).length, 1);
  ok("KICK without bot admin records a flag", Boolean(store.getModerationFlag(groupId, USER_PN)));
  ok(
    "the group is told an admin must act",
    texts(sent).some((text) => text.includes("I am not a group admin, so an admin must act.")),
  );
  ok("the group's admins are mentioned", mentionsOf(sent).includes(ADMIN_LID));
}

section("bot-admin check: PN-only sock.user still sees a LID roster admin");
{
  const groupId = "120363-botpn@g.us";
  const metadata = {
    participants: [
      { id: USER_LID, admin: null },
      { id: BOT_LID, admin: "admin" },
    ],
  };
  const { sock, kicks } = makeSock({
    metadata,
    user: { id: `${BOT_PN.split("@")[0]}:7@s.whatsapp.net` },
  });
  cache(groupId, metadata);
  store.saveGroupSettings(groupId, {
    antilink: { enabled: true, mode: "ALL", allowed_domains: [], blocked_domains: [] },
    warn_system: { max_warnings: 1, action: "KICK" },
  });
  const msg = groupMsg(groupId, { text: "https://nope.example" });
  ok("acted with mapped bot admin", await withLang("en", () => handleAntiLink(sock, msg)));
  equal("kick proceeds when the bot is admin via mapping", kicks.length, 1);
}

section("unset warn action kicks at the limit; explicit NONE flags");
{
  const groupId = "120363-default-kick@g.us";
  const { sock, meta, kicks } = makeSock();
  cache(groupId, meta);
  store.saveGroupSettings(groupId, {
    antilink: { enabled: true, mode: "ALL", allowed_domains: [], blocked_domains: [] },
    warn_system: { max_warnings: 1 },
  });
  const msg = groupMsg(groupId, { text: "https://spam.example/now" });
  ok("unset action still flags the link", await withLang("en", () => handleAntiLink(sock, msg)));
  equal("unset action kicks at the warn limit", kicks.length, 1);

  const noneId = "120363-explicit-none@g.us";
  const none = makeSock();
  cache(noneId, none.meta);
  store.saveGroupSettings(noneId, {
    antilink: { enabled: true, mode: "ALL", allowed_domains: [], blocked_domains: [] },
    warn_system: { max_warnings: 1, action: "NONE" },
  });
  ok(
    "explicit NONE still acts on the link",
    await withLang("en", () =>
      handleAntiLink(none.sock, groupMsg(noneId, { text: "https://spam.example/now" })),
    ),
  );
  equal("explicit NONE does not kick", none.kicks.length, 0);
  ok("explicit NONE records a flag", Boolean(store.getModerationFlag(noneId, USER_PN)));

  const setId = "120363-setwarn-none@g.us";
  const set = makeSock();
  cache(setId, set.meta);
  store.saveGroupSettings(setId, {});
  const setMsg = { key: { remoteJid: setId } };
  await withLang("en", () => setwarnCommand.execute(set.sock, setMsg, ["max", "2"]));
  equal("setwarn max does not stamp an action", store.getGroupSettings(setId).warn_system.action, undefined);
  equal("setwarn max keeps the default kick", warnConfigOf(store.getGroupSettings(setId)).action, "KICK");
  equal("setwarn max keeps the chosen limit", store.getGroupSettings(setId).warn_system.max_warnings, 2);
  await withLang("en", () => setwarnCommand.execute(set.sock, setMsg, ["action", "NONE"]));
  equal("setwarn NONE persists as FLAG", store.getGroupSettings(setId).warn_system.action, "FLAG");
  equal("reader treats the stored value as FLAG", warnConfigOf(store.getGroupSettings(setId)).action, "FLAG");
  await withLang("en", () => setwarnCommand.execute(set.sock, setMsg, ["action", "FLAG"]));
  equal("setwarn can persist FLAG", store.getGroupSettings(setId).warn_system.action, "FLAG");
}

section("!rules and welcome append the same Active moderation block");
{
  const groupId = "120363-rules@g.us";
  const { sock, meta, sent } = makeSock();
  cache(groupId, meta);
  store.saveGroupSettings(groupId, {
    rules: "Be kind.",
    antilink: { enabled: true, mode: "WHITELIST", allowed_domains: ["example.com"] },
    warn_system: { max_warnings: 4, action: "FLAG" },
    welcome_system: { enabled: true, messages: ["Hi ${user}"] },
  });
  const summary = buildModerationSummary(
    store.getGroupSettings(groupId),
    "en",
  );
  await withLang("en", () =>
    rulesCommand.execute(sock, { key: { remoteJid: groupId }, pushName: "G" }, [], "", meta),
  );
  ok("rules include the custom text", texts(sent).some((text) => text.includes("Be kind.")));
  ok("rules append the summary", texts(sent).some((text) => text.includes(summary)));
  sent.length = 0;
  await withLang("en", () =>
    handleGroupParticipantsUpdate(sock, { id: groupId, participants: [USER_LID], action: "add" }),
  );
  ok("welcome keeps the greeting", texts(sent).some((text) => text.includes(`Hi @${USER_LID.split("@")[0]}`)));
  ok("welcome appends the same summary", texts(sent).some((text) => text.includes(summary)));
}

section("FLAG at the warn limit records and mentions admins without kicking");
{
  const groupId = "120363-flag-limit@g.us";
  const { sock, meta, kicks, sent } = makeSock();
  cache(groupId, meta);
  store.saveGroupSettings(groupId, {
    antilink: { enabled: true, mode: "ALL", allowed_domains: [], blocked_domains: [] },
    warn_system: { max_warnings: 1, action: "FLAG" },
  });
  ok(
    "link at FLAG limit is acted on",
    await withLang("en", () => handleAntiLink(sock, groupMsg(groupId, { text: "https://spam.example/now" }))),
  );
  equal("FLAG does not kick", kicks.length, 0);
  const flag = store.getModerationFlag(groupId, USER_PN);
  ok("a flag row is stored", Boolean(flag));
  equal("flag warn count matches", flag.warn_count, 1);
  equal("flag last rule is the feature", flag.last_rule, "link");
  ok("flag reasons include the domain", flag.reasons.some((reason) => String(reason).includes("antilink")));
  ok(
    "the group is told admins were notified",
    texts(sent).some((text) =>
      text.includes("The member reached the warning limit. Admins have been notified."),
    ),
  );
  ok("the group's admins are mentioned", mentionsOf(sent).includes(ADMIN_LID));
  ok("the bot is not mentioned as an admin", !mentionsOf(sent).includes(BOT_LID));
  equal("warnings stay on the member", store.getUserWarnings(groupId, USER_PN).length, 1);
}

section("each feature action option reaches the pipeline");
{
  const deleteId = "120363-feat-delete@g.us";
  const deleteSock = makeSock();
  cache(deleteId, deleteSock.meta);
  store.saveGroupSettings(deleteId, {
    antilink: { enabled: true, mode: "ALL", allowed_domains: [], blocked_domains: [], action: "DELETE" },
    warn_system: { max_warnings: 1, action: "KICK" },
  });
  ok(
    "DELETE still removes the link",
    await withLang("en", () =>
      handleAntiLink(deleteSock.sock, groupMsg(deleteId, { text: "https://spam.example/now" })),
    ),
  );
  ok("DELETE deletes the message", hasDelete(deleteSock.sent));
  equal("DELETE does not warn", store.getUserWarnings(deleteId, USER_PN).length, 0);
  equal("DELETE does not kick even at limit 1", deleteSock.kicks.length, 0);
  equal("DELETE does not flag", store.listModerationFlags(deleteId).length, 0);

  const kickNowId = "120363-feat-kick@g.us";
  const kickNow = makeSock();
  cache(kickNowId, kickNow.meta);
  store.saveGroupSettings(kickNowId, {
    antilink: { enabled: true, mode: "ALL", allowed_domains: [], blocked_domains: [], action: "KICK" },
    warn_system: { max_warnings: 9, action: "FLAG" },
  });
  ok(
    "feature KICK acts on the first link",
    await withLang("en", () =>
      handleAntiLink(kickNow.sock, groupMsg(kickNowId, { text: "https://spam.example/now" })),
    ),
  );
  equal("feature KICK removes immediately", kickNow.kicks.length, 1);
  equal("feature KICK uses the roster LID", kickNow.kicks[0].users[0], USER_LID);
  equal("a successful kick clears warnings", store.getUserWarnings(kickNowId, USER_PN).length, 0);
  equal("a successful kick clears the flag", store.listModerationFlags(kickNowId).length, 0);

  const mediaDeleteId = "120363-media-delete@g.us";
  const mediaDelete = makeSock();
  cache(mediaDeleteId, mediaDelete.meta);
  store.saveGroupSettings(mediaDeleteId, {
    media_control: { enabled: true, blocked_types: ["image"], action: "DELETE" },
    warn_system: { max_warnings: 1, action: "KICK" },
  });
  ok(
    "media DELETE acts",
    await withLang("en", () => handleMediaControl(mediaDelete.sock, groupMsg(mediaDeleteId, { image: true }))),
  );
  equal("media DELETE does not kick", mediaDelete.kicks.length, 0);
  equal("media DELETE does not warn", store.getUserWarnings(mediaDeleteId, USER_PN).length, 0);

  const mediaKickId = "120363-media-kick@g.us";
  const mediaKick = makeSock();
  cache(mediaKickId, mediaKick.meta);
  store.saveGroupSettings(mediaKickId, {
    media_control: { enabled: true, blocked_types: ["image"], action: "KICK" },
    warn_system: { max_warnings: 9, action: "FLAG" },
  });
  ok(
    "media KICK acts",
    await withLang("en", () => handleMediaControl(mediaKick.sock, groupMsg(mediaKickId, { image: true }))),
  );
  equal("media KICK removes immediately", mediaKick.kicks.length, 1);

  const wordsDeleteId = "120363-words-delete@g.us";
  const wordsDelete = makeSock();
  cache(wordsDeleteId, wordsDelete.meta);
  store.saveGroupSettings(wordsDeleteId, {
    moderation: { forbiddenWords: { enabled: true, list: ["forbidden"], action: "DELETE" } },
    warn_system: { max_warnings: 1, action: "KICK" },
  });
  ok(
    "forbidden DELETE acts",
    await withLang("en", () =>
      handleForbiddenWords(wordsDelete.sock, groupMsg(wordsDeleteId, { text: "this is forbidden here" })),
    ),
  );
  equal("forbidden DELETE does not kick", wordsDelete.kicks.length, 0);
  equal("forbidden DELETE does not warn", store.getUserWarnings(wordsDeleteId, USER_PN).length, 0);

  const wordsKickId = "120363-words-kick@g.us";
  const wordsKick = makeSock();
  cache(wordsKickId, wordsKick.meta);
  store.saveGroupSettings(wordsKickId, {
    moderation: { forbiddenWords: { enabled: true, list: ["forbidden"], action: "KICK" } },
    warn_system: { max_warnings: 9, action: "FLAG" },
  });
  ok(
    "forbidden KICK acts",
    await withLang("en", () =>
      handleForbiddenWords(wordsKick.sock, groupMsg(wordsKickId, { text: "this is forbidden here" })),
    ),
  );
  equal("forbidden KICK removes immediately", wordsKick.kicks.length, 1);
}

section("commands persist feature and warn-limit actions");
{
  const groupId = "120363-cmd-action@g.us";
  const { sock, meta } = makeSock();
  cache(groupId, meta);
  store.saveGroupSettings(groupId, {
    antilink: { enabled: true, mode: "ALL", allowed_domains: [], blocked_domains: [] },
    media_control: { enabled: true, blocked_types: ["image"] },
    antispam: { enabled: true, message_count: 5, time_window: 10 },
    moderation: { forbiddenWords: { enabled: true, list: ["x"] } },
  });
  const msg = commandMsg(groupId);
  await withLang("en", () => antilinkCommand.execute(sock, msg, ["action", "DELETE"]));
  equal("antilink action DELETE is stored", store.getGroupSettings(groupId).antilink.action, "DELETE");
  await withLang("en", () => mediaCommand.execute(sock, msg, ["action", "KICK"]));
  equal("media action KICK is stored", store.getGroupSettings(groupId).media_control.action, "KICK");
  await withLang("en", () => antispamCommand.execute(sock, msg, ["action", "KICK"]));
  equal("antispam action KICK is stored", store.getGroupSettings(groupId).antispam.action, "KICK");
  await withLang("en", () =>
    modCommand.execute(sock, msg, ["action", "forbiddenWords", "DELETE"], "", meta),
  );
  equal(
    "mod action stores forbidden DELETE",
    store.getGroupSettings(groupId).moderation.forbiddenWords.action,
    "DELETE",
  );
  await withLang("en", () =>
    modCommand.execute(sock, msg, ["action", "antiLink", "KICK"], "", meta),
  );
  equal("mod action stores antilink KICK", store.getGroupSettings(groupId).antilink.action, "KICK");
}

section("flagged list and clear paths from commands");
{
  const groupId = "120363-flagged-cmd@g.us";
  const { sock, meta, kicks, sent } = makeSock();
  cache(groupId, meta);
  store.saveGroupSettings(groupId, {
    antilink: { enabled: true, mode: "ALL", allowed_domains: [], blocked_domains: [] },
    warn_system: { max_warnings: 1, action: "FLAG" },
  });
  await withLang("en", () => handleAntiLink(sock, groupMsg(groupId, { text: "https://spam.example/now" })));
  equal("the member is flagged", store.listModerationFlags(groupId).length, 1);

  sent.length = 0;
  await withLang("en", () => flaggedCommand.execute(sock, commandMsg(groupId)));
  ok(
    "flagged list names the member",
    texts(sent).some((text) => text.includes("*Flagged members*") && text.includes("@")),
  );
  ok("flagged list mentions the member", mentionsOf(sent).includes(USER_PN) || mentionsOf(sent).includes(USER_LID));

  await withLang("en", () =>
    clearwarnsCommand.execute(sock, commandMsg(groupId, { mentioned: [USER_PN] })),
  );
  equal("clearwarns drops the flag", store.listModerationFlags(groupId).length, 0);
  equal("clearwarns drops warnings", store.getUserWarnings(groupId, USER_PN).length, 0);

  store.saveGroupSettings(groupId, {
    antilink: { enabled: true, mode: "ALL", allowed_domains: [], blocked_domains: [] },
    warn_system: { max_warnings: 1, action: "FLAG" },
  });
  await withLang("en", () => handleAntiLink(sock, groupMsg(groupId, { text: "https://spam.example/now" })));
  equal("the member is flagged again", store.listModerationFlags(groupId).length, 1);
  kicks.length = 0;
  await withLang("en", () =>
    kickCommand.execute(sock, commandMsg(groupId, { mentioned: [USER_PN] }), ["@member", "review"], "", meta),
  );
  equal("kick of a flagged member is sent", kicks.length, 1);
  equal("kick of a flagged member clears the flag", store.listModerationFlags(groupId).length, 0);
  equal("kick of a flagged member clears warnings", store.getUserWarnings(groupId, USER_PN).length, 0);
}

function withId(groupId, id, options = {}) {
  const msg = groupMsg(groupId, options);
  msg.key.id = id;
  return msg;
}

const DAY_MS = 24 * 60 * 60 * 1000;
const policyService = require("./src/services/moderationPolicy.cjs");
const { enforceHits, clearMemberModeration, dismissMemberFlag } = require("./src/utils/moderationAction.cjs");
const defaults = require("./src/config/defaults.cjs");
const policyCommand = require("./src/commands/group/policy.cjs");
const { handleGroupModeration } = await import("../src/handlers/message.handler.js");

const forwardCommand = require("./src/commands/group/antiforward.cjs");
const forwardedText = { extendedTextMessage: { text: "hello", contextInfo: { isForwarded: true } } };

section("exact group duplicates use one moderation decision across members");
{
  const id = "120363-duplicates@g.us";
  const { sock, meta, sent, kicks } = makeSock();
  const text = "نتيجة المباراة النهائية بعد انتهاء الوقت الإضافي للفريقين 2-1";
  const members = Array.from({ length: 5 }, (_, i) => `20133333333${i}@s.whatsapp.net`);
  for (const jid of members) meta.participants.push({ id: jid, admin: null });
  cache(id, meta);
  const post = (key, who, body = text) =>
    withId(id, key, { text: body, participant: who, participantAlt: who });
  const run = (msg) => handleGroupModeration(sock, msg, store.accountEpoch());
  const configure = (action) => store.saveGroupSettings(id, {
    antiduplicate: { enabled: true, hours: 6, minLength: 50, action },
  });
  await run(post("disabled", members[0]));
  configure("DELETE");
  await run(post("admin", ADMIN_PN));
  await run({ ...post("recovered", members[1]), [Symbol.for("levix.recoveredDelivery")]: true });
  const batch = members.map((who, i) => post(`news-${i}`, who));
  await Promise.all(batch.map(run));
  equal("five members, one original and four silent deletions", sent.length, 4);
  ok("original stays", sent.every((item) => item.delete && item.delete.id !== "news-0"));
  await run(batch[0]);
  await run(batch[1]);
  await run(post("admin-copy", ADMIN_PN));
  await run(post("updated-score", members[3], text.replace("2-1", "3-1")));
  await run(post("short1", members[1], "إيه"));
  await run(post("short2", members[2], "إيه"));
  await run(post("emoji1", members[1], "⚽".repeat(60)));
  await run(post("emoji2", members[2], "⚽".repeat(60)));
  equal("replays, admins, score changes and short or emoji-only posts pass", sent.length, 4);
  equal("delete only does not warn", store.getUserWarnings(id, members[1]).length, 0);
  configure("WARN");
  const copy = post("warn-copy", members[2]);
  copy.message = { imageMessage: { caption: text } };
  await run(copy);
  await run(copy);
  equal("caption shares text, retry counts once", store.getUserWarnings(id, members[2]).length, 1);
  equal("one extra delete for the caption", sent.filter((item) => item.delete).length, 5);
  await enforceHits(sock, { msg: post("spam-hit", members[2]), groupMetadata: meta,
    hits: [{ rule: "spam", action: "WARN" }] });
  equal("same counter as spam", store.getUserWarnings(id, members[2]).length, 2);
  configure("KICK");
  await run(post("kick-copy", members[4]));
  equal("kick removes only the sender of the copy", kicks[0]?.users[0], members[4]);
  equal("kick deletes too", sent.filter((item) => item.delete).length, 6);

  const { detectDuplicate } = require("./src/services/antiDuplicate.cjs");
  const { q, sweepExpired } = require("./src/db/db.cjs");
  const rows = () => q("SELECT COUNT(*) AS n FROM duplicate_fingerprints WHERE group_id=?").get(id).n;
  const config = store.getGroupSettings(id);
  store.saveGroupSettings(id, { antiduplicate: { enabled: false } });
  equal("disable clears all references", rows(), 0);
  configure("DELETE");
  const now = Date.now();
  const ttl = 6 * 3600000;
  equal("after re-enable the first message stays", detectDuplicate(batch[0], config, now), null);
  equal("isolated by group", detectDuplicate(withId("elsewhere@g.us", "x", { text }), config, now), null);
  equal("window active before expiry", detectDuplicate(batch[1], config, now + ttl - 1)?.rule, "duplicate");
  equal("copy did not extend expiry", detectDuplicate(batch[2], config, now + ttl), null);
  q("UPDATE duplicate_fingerprints SET expires_at=0 WHERE group_id=?").run(id);
  sweepExpired();
  equal("expired rows swept", rows(), 0);
}

section("anti-forward detection and tracking");
{
  const { detectForward } = forwardCommand;
  const { trackForwardedMessage } = await import("../src/middleware/forward-tracking.middleware.js");
  const groupId = "120363-forward-detection@g.us";
  const settings = { antiforward: { enabled: true } };
  const msg = withId(groupId, "forward-detection");
  const contextInfo = { isForwarded: true };
  const sticker = { stickerMessage: { contextInfo } };
  const cases = {
    text: forwardedText,
    image: { imageMessage: { contextInfo } },
    sticker,
    viewOnce: { viewOnceMessage: { message: { videoMessage: { contextInfo } } } },
    ephemeral: { ephemeralMessage: { message: { audioMessage: { contextInfo } } } },
    document: { documentWithCaptionMessage: { message: { documentMessage: { contextInfo } } } },
    edited: { editedMessage: { message: forwardedText } },
    location: { locationMessage: { contextInfo } },
    contact: { contactMessage: { contextInfo } },
    poll: { senderKeyDistributionMessage: {}, pollCreationMessageV3: { contextInfo } },
    lottieSticker: { lottieStickerMessage: { message: { stickerMessage: { contextInfo } } } },
    pollV4: { pollCreationMessageV4: { message: { pollCreationMessage: { contextInfo } } } },
    associatedChild: { associatedChildMessage: { message: { extendedTextMessage: { text: "child", contextInfo } } } },
    pollOptionImage: { pollCreationOptionImageMessage: { message: { imageMessage: { contextInfo } } } },
    groupStatusV2: { groupStatusMessageV2: { message: { imageMessage: { contextInfo } } } },
    spoiler: { spoilerMessage: { message: { videoMessage: { contextInfo } } } },
    futureWrapper: { futureWrapperMessage: { message: { imageMessage: { contextInfo } } } },
    score: { extendedTextMessage: { contextInfo: { forwardingScore: 1 } } },
    newsletter: { imageMessage: { contextInfo: { forwardedNewsletterMessageInfo: {} } } },
    aiBot: { extendedTextMessage: { contextInfo: { forwardedAiBotMessageInfo: {} } } },
    originChannelsNum: { extendedTextMessage: { contextInfo: { forwardOrigin: 3 } } },
    originChannelsName: { extendedTextMessage: { contextInfo: { forwardOrigin: "CHANNELS" } } },
  };
  for (const [name, message] of Object.entries(cases)) {
    const hit = detectForward({ ...msg, message }, settings);
    equal(`detect forwarded ${name}`, hit?.rule, "forward");
    equal(`stable reason for ${name}`, hit?.reason, "forward");
  }
  const forward = { ...msg, message: forwardedText };
  equal("missing toggle is off", detectForward(forward, {}), null);
  equal("a legacy action alone does not opt in", detectForward(forward, { antiforward: { action: "KICK" } }), null);
  equal("disabled rule ignores forwards", detectForward(forward, { antiforward: { enabled: false } }), null);
  equal("private chat is ignored", detectForward({ ...forward, key: { remoteJid: USER_PN } }, settings), null);
  equal("ordinary text is ignored", detectForward(msg, settings), null);
  equal(
    "forwardOrigin UNKNOWN (0) is not forwarded",
    detectForward({ ...msg, message: { extendedTextMessage: { contextInfo: { forwardOrigin: 0 } } } }, settings),
    null,
  );
  equal(
    "forwardOrigin UNKNOWN string is not forwarded",
    detectForward({ ...msg, message: { extendedTextMessage: { contextInfo: { forwardOrigin: "UNKNOWN" } } } }, settings),
    null,
  );
  const reply = { extendedTextMessage: { contextInfo: { quotedMessage: sticker, forwardingScore: 0 } } };
  equal("a reply to a forward is ignored", detectForward({ ...msg, message: reply }, settings), null);
  const wrappedReply = {
    spoilerMessage: {
      message: {
        extendedTextMessage: {
          text: "reply",
          contextInfo: { quotedMessage: forwardedText, forwardingScore: 0 },
        },
      },
    },
  };
  equal("a quoted forward inside a wrapper is ignored", detectForward({ ...msg, message: wrappedReply }, settings), null);
  const wrapped = { ...msg, message: { ephemeralMessage: { message: sticker } } };
  ok("tracking sees a wrapped sticker", await trackForwardedMessage(wrapped));
  equal("tracking ignores quotes", await trackForwardedMessage({ ...msg, message: reply }), false);
  equal("only the forward was counted", store.getForwardScore(msg.key.id)?.count, 1);
}

section("anti-forward command, policy and summary");
{
  const groupId = "120363-forward-policy@g.us";
  const { sock, sent, meta } = makeSock();
  cache(groupId, meta);
  const group = require("./src/commands/group.cjs");
  const msg = commandMsg(groupId);
  const read = () => store.getGroupSettings(groupId);
  const run = (...args) => group.execute(sock, msg, ["antiforward", ...args], "", meta, { authGroupMetadata: meta });
  equal("anti-forward requires admin", forwardCommand.userAdminRequired, true);
  await run("status");
  ok("status shows DELETE by default", texts(sent).at(-1)?.includes("DELETE"));
  equal("status does not write settings", read().antiforward, undefined);
  await run("on");
  equal("group router enables anti-forward", read().antiforward?.enabled, true);
  ok("enabled summary shows deletion", buildModerationSummary(read(), "en").includes("Anti-forward: on. Action: delete only"));
  await run("action", "warn");
  equal("action mirrors to legacy settings", read().antiforward.action, "WARN");
  equal("action writes the policy", read().moderationPolicy.features.antiforward, "WARN");
  await run("action", "FLAG");
  equal("unsupported action leaves policy alone", read().antiforward.action, "WARN");
  await policyCommand.execute(sock, msg, ["set", "action.antiforward", "KICK"]);
  await policyCommand.execute(sock, msg, ["set", "weights.antiforward", "4"]);
  equal("policy command mirrors KICK", read().antiforward.action, "KICK");
  equal("policy command sets forward weight", read().moderationPolicy.weights.antiforward, 4);
  await policyCommand.execute(sock, msg, ["reset"]);
  equal("reset preserves the toggle", read().antiforward.enabled, true);
  equal("reset removes the legacy action", read().antiforward.action, undefined);
  equal("reset restores DELETE", featureActionOf(read(), "antiforward"), "DELETE");
  equal(
    "explicit default overrides a stale mirror",
    featureActionOf({
      antiforward: { action: "KICK" },
      moderationPolicy: { features: { antiforward: null } },
    }, "antiforward"),
    "DELETE",
  );
  equal("reset restores weight 1", policyService.resolveModerationPolicy(read()).weights.antiforward, 1);
  for (const [name, expected] of [["strict", "WARN"], ["relaxed", "DELETE"]]) {
    const { effective } = policyService.applyModerationPreset(groupId, name);
    equal(`${name} action`, effective.features.antiforward, expected);
  }
  await run("off");
  equal("off disables the rule", read().antiforward.enabled, false);
  ok("disabled summary omits anti-forward", !buildModerationSummary(read(), "en").includes("Anti-forward"));
}

section("anti-forward exemptions and enforcement");
{
  const groupId = "120363-forward-enforce@g.us";
  const { sock, meta, sent, kicks } = makeSock();
  cache(groupId, meta);
  store.saveGroupSettings(groupId, { antiforward: { enabled: true } });
  const forward = (id, sender) => ({ ...withId(groupId, id, sender), message: forwardedText });
  await permissions.grantRole(OTHER_PN, "owner");
  try {
    const own = forward("forward-own");
    own.key.fromMe = true;
    for (const msg of [
      own,
      forward("forward-admin", { participant: ADMIN_LID, participantAlt: ADMIN_PN }),
      forward("forward-owner", { participant: OTHER_LID, participantAlt: OTHER_PN }),
    ]) {
      await handleGroupModeration(sock, msg);
      equal(`${msg.key.id} is exempt`, store.getModerationApplied(groupId, msg.key.id), null);
    }
    equal("protected senders trigger no actions", sent.length, 0);
  } finally {
    await permissions.revokeRole(OTHER_PN, "owner");
  }

  const { processMessage } = await import("../src/handlers/message.handler.js");
  const command = forward("forward-command");
  command.message = { extendedTextMessage: { text: "!ping", contextInfo: { isForwarded: true } } };
  await withLang("en", () => processMessage(sock, command, "!ping", store.accountEpoch()));
  equal("DELETE removes the forwarded command", sent.find((p) => p.delete)?.delete.id, command.key.id);
  equal("DELETE writes no warning", store.getUserWarnings(groupId, USER_LID).length, 0);
  equal("only the moderation notice is sent", texts(sent).length, 1);
  ok("notice explains the rule", texts(sent)[0]?.includes("Forwarded messages"));

  policyService.applyModerationPolicy(groupId, { features: { antiforward: "WARN" } });
  const warned = forward("forward-warn");
  await handleGroupModeration(sock, warned);
  await handleGroupModeration(sock, warned);
  const warnings = store.getUserWarnings(groupId, USER_PN);
  equal("redelivery creates no second warning", warnings.length, 1);
  equal("WARN adds one point", warnings[0]?.points, 1);
  equal("WARN records the forward reason", warnings[0]?.reason, "forward");
  equal("WARN also deletes once", sent.filter((p) => p.delete?.id === warned.key.id).length, 1);
  policyService.applyModerationPolicy(groupId, { features: { antiforward: "KICK" } });
  await handleGroupModeration(sock, forward("forward-kick"));
  equal("KICK removes the roster member", kicks[0]?.users[0], USER_LID);

  const otherId = "120363-forward-noadmin@g.us";
  const other = makeSock({ botAdmin: false });
  cache(otherId, other.meta);
  store.saveGroupSettings(otherId, { antiforward: { enabled: true } });
  await handleGroupModeration(other.sock, { ...withId(otherId, "noadmin"), message: forwardedText });
  equal("a non-admin bot skips deletion", hasDelete(other.sent), false);
  equal("skipped DELETE adds no warning", store.getUserWarnings(otherId, USER_PN).length, 0);

  // Forwarded command dispatch gates: protected / no-hit allowed; acted / failure stopped.
  const { loadCommands } = await import("../src/handlers/command.handler.js");
  await loadCommands();
  const settings = require("./src/config/settings.cjs");
  const prevLang = settings.get("bot_language");
  settings.set("bot_language", "en");
  try {
    const cmdGroup = "120363000000962@g.us";
    const cmdSock = makeSock({
      metadata: {
        ...memberRoster(),
        id: cmdGroup,
        announce: false,
        participants: [
          ...memberRoster().participants,
          { id: OTHER_LID, phoneNumber: OTHER_PN, admin: null },
        ],
      },
    });
    cache(cmdGroup, cmdSock.meta);
    store.saveGroupSettings(cmdGroup, { antiforward: { enabled: true } });
    const pingMsg = (id, sender) => ({
      ...withId(cmdGroup, id, sender),
      message: { extendedTextMessage: { text: "!ping", contextInfo: { isForwarded: true } } },
    });
    const pongText = withLang("en", () => t("bot.core.ping.pong"));
    const pongCount = (list) => texts(list).filter((line) => /pong/i.test(line)).length;

    // Protected senders (fromMe, group admin, owner) still run forwarded commands.
    await permissions.grantRole(OTHER_PN, "owner");
    try {
      const fromMePing = pingMsg("cmd-fromme");
      fromMePing.key.fromMe = true;
      for (const allowed of [
        fromMePing,
        pingMsg("cmd-admin", { participant: ADMIN_LID, participantAlt: ADMIN_PN }),
        pingMsg("cmd-owner", { participant: OTHER_LID, participantAlt: OTHER_PN }),
      ]) {
        const check = await handleGroupModeration(cmdSock.sock, allowed);
        equal(`${allowed.key.id} allows command`, check?.allowCommand, true);
        await withLang("en", () => processMessage(cmdSock.sock, allowed, "!ping", store.accountEpoch()));
      }
      equal("all 3 protected senders dispatched !ping", pongCount(cmdSock.sent), 3);
      ok("protected !ping reply matches t('bot.core.ping.pong')", texts(cmdSock.sent).every((line) => line === pongText));
    } finally {
      await permissions.revokeRole(OTHER_PN, "owner");
    }

    // Warned forwarded command stops dispatch.
    cmdSock.sent.length = 0;
    policyService.applyModerationPolicy(cmdGroup, { features: { antiforward: "WARN" } });
    await withLang("en", () =>
      processMessage(cmdSock.sock, pingMsg("cmd-warn"), "!ping", store.accountEpoch()),
    );
    equal("WARN stops forwarded command dispatch", pongCount(cmdSock.sent), 0);

    // Kick-failed forwarded command stops dispatch.
    cmdSock.sent.length = 0;
    policyService.applyModerationPolicy(cmdGroup, { features: { antiforward: "KICK" } });
    const failKickSock = makeSock();
    failKickSock.sock.groupParticipantsUpdate = async () => {
      throw new Error("kick failed");
    };
    await withLang("en", () =>
      processMessage(failKickSock.sock, pingMsg("cmd-kick-fail"), "!ping", store.accountEpoch()),
    );
    equal("kick failure stops forwarded command dispatch", pongCount(failKickSock.sent), 0);

    // Flag write failure stops dispatch.
    const { db } = require("./src/db/db.cjs");
    const flagFailSock = makeSock({ botAdmin: false });
    db.exec(
      `CREATE TRIGGER test_fail_flag_write BEFORE INSERT ON moderation_flags
       WHEN NEW.group_id = '${cmdGroup}'
       BEGIN SELECT RAISE(ABORT, 'flag write failed'); END;`,
    );
    try {
      await withLang("en", () =>
        processMessage(flagFailSock.sock, pingMsg("cmd-flag-fail"), "!ping", store.accountEpoch()),
      );
      equal("flag write failure stops forwarded command dispatch", pongCount(flagFailSock.sent), 0);
    } finally {
      db.exec("DROP TRIGGER IF EXISTS test_fail_flag_write");
    }

    // Missing message id stops dispatch.
    cmdSock.sent.length = 0;
    const noIdPing = {
      ...groupMsg(cmdGroup),
      message: { extendedTextMessage: { text: "!ping", contextInfo: { isForwarded: true } } },
    };
    const noIdMod = await handleGroupModeration(cmdSock.sock, noIdPing);
    equal("missing message id refuses command dispatch", noIdMod?.allowCommand, false);
    await withLang("en", () => processMessage(cmdSock.sock, noIdPing, "!ping", store.accountEpoch()));
    equal("missing message id does not dispatch !ping", pongCount(cmdSock.sent), 0);

    // Thrown error in moderation stops dispatch.
    const { sock: errSock, sent: errSent } = makeSock();
    Object.defineProperty(errSock, "user", {
      get() {
        throw new Error("moderation boom");
      },
    });
    const errPing = pingMsg("cmd-throw");
    const errMod = await handleGroupModeration(errSock, errPing);
    equal("thrown error refuses command dispatch", errMod?.allowCommand, false);
    await withLang("en", () => processMessage(errSock, errPing, "!ping", store.accountEpoch()));
    equal("thrown error does not dispatch !ping", pongCount(errSent), 0);
  } finally {
    settings.set("bot_language", prevLang);
  }
}

section("anti-forward and media share one severity event");
{
  const groupId = "120363-forward-media@g.us";
  const { sock, meta, sent } = makeSock();
  cache(groupId, meta);
  store.saveGroupSettings(groupId, {
    antiforward: { enabled: true, action: "WARN" },
    media_control: { enabled: true, blocked_types: ["image"] },
    moderationPolicy: { mode: "severity", hitMerge: "sum", weights: { antiforward: 2 } },
  });
  const msg = withId(groupId, "forward-media", { image: true });
  msg.message.imageMessage.contextInfo = { isForwarded: true };
  await handleGroupModeration(sock, msg);
  const warnings = store.getUserWarnings(groupId, USER_PN);
  equal("one warning for two rules", warnings.length, 1);
  equal("legacy WARN adds the forward weight", warnings[0]?.points, 3);
  equal("both rules recorded", warnings[0]?.rules?.join(","), "media,forward");
  equal("one delete for both rules", sent.filter((p) => p.delete).length, 1);
}

section("moderation policy resolve, validate, presets, and points");
{
  equal(
    "policy command is admins only",
    defaults.command_permissions.group.sub_commands.policy,
    "ADMINS_ONLY",
  );
  const legacy = policyService.resolveModerationPolicy({
    warn_system: { action: "FLAG", max_warnings: 4 },
    antilink: { action: "DELETE" },
  });
  equal("legacy FLAG is the effective limit action", legacy.limitAction, "FLAG");
  equal("legacy max is the effective limit", legacy.limit, 4);
  equal("legacy antilink DELETE is the effective feature action", legacy.features.antilink, "DELETE");
  const override = policyService.resolveModerationPolicy({
    warn_system: { action: "FLAG", max_warnings: 4 },
    antilink: { action: "DELETE" },
    moderationPolicy: { limitAction: "KICK", features: { antilink: null } },
  });
  equal("a policy field overrides the legacy action", override.limitAction, "KICK");
  equal("explicit null overrides a legacy feature action", override.features.antilink, null);

  const unknown = policyService.validateModerationPolicy({ nope: true }, {});
  ok("unknown key is rejected", unknown.errors.some((item) => item.code === "unknown"));
  const spamDelete = policyService.validateModerationPolicy({ features: { antispam: "DELETE" } }, {});
  ok("antispam DELETE is an enum error", spamDelete.errors.some((item) => item.field === "features.antispam" && item.code === "enum"));
  const order = policyService.validateModerationPolicy({ mode: "severity", kickAt: 3, flagAt: 3 }, {});
  ok("kickAt <= flagAt is a conflict", order.errors.some((item) => item.code === "conflict"));
  const escalate = policyService.validateModerationPolicy(
    { mode: "severity", flag: { whileFlagged: "escalate" }, kickAt: 5, flagAt: 3 },
    {},
  );
  ok("escalate in severity is a conflict", escalate.errors.some((item) => item.field === "flag.whileFlagged" && item.code === "conflict"));
  const silentKick = policyService.validateModerationPolicy({ flag: { notify: "silent" } }, {});
  ok("flag.notify on simple KICK is a conflict", silentKick.errors.some((item) => item.code === "conflict"));
  ok("limit 0 is a range error", policyService.validateModerationPolicy({ limit: 0 }, {}).errors.some((item) => item.field === "limit" && item.code === "range"));
  ok("limit 51 is a range error", policyService.validateModerationPolicy({ limit: 51 }, {}).errors.some((item) => item.field === "limit" && item.code === "range"));
  ok("limit 1.5 is a type error", policyService.validateModerationPolicy({ limit: 1.5 }, {}).errors.some((item) => item.field === "limit" && item.code === "type"));
  ok("limit string is a type error", policyService.validateModerationPolicy({ limit: "3" }, {}).errors.some((item) => item.field === "limit" && item.code === "type"));

  const presetId = "120363-preset-standard@g.us";
  store.saveGroupSettings(presetId, {
    warn_system: { max_warnings: 9, action: "FLAG" },
    antilink: { enabled: true, mode: "ALL", action: "DELETE", allowed_domains: [], blocked_domains: [] },
  });
  policyService.applyModerationPreset(presetId, "standard");
  const standard = store.getGroupSettings(presetId);
  equal("standard preset removes the stored action", standard.warn_system.action, undefined);
  equal("standard preset removes the stored limit", standard.warn_system.max_warnings, undefined);
  equal("standard preset removes a legacy feature action", standard.antilink.action, undefined);
  equal("standard preset removes moderationPolicy", standard.moderationPolicy, undefined);
  equal("standard preset reads as KICK", warnConfigOf(standard).action, "KICK");
  equal("standard preset reads as limit 3", warnConfigOf(standard).max_warnings, 3);
  equal("standard preset keeps the antilink toggle", standard.antilink.enabled, true);
  equal(
    "standard preset membership is clear",
    policyService.resolveModerationPolicy(standard).membership,
    "clear",
  );

  for (const name of ["relaxed", "strict"]) {
    const presetGroup = `120363-preset-${name}@g.us`;
    store.saveGroupSettings(presetGroup, {
      moderationPolicy: { membership: "keep", limit: 9 },
      antilink: { enabled: true, action: "DELETE" },
    });
    policyService.applyModerationPreset(presetGroup, name);
    const applied = store.getGroupSettings(presetGroup);
    equal(`${name} does not store membership`, applied.moderationPolicy.membership, undefined);
    equal(
      `${name} inherits clear`,
      policyService.resolveModerationPolicy(applied).membership,
      "clear",
    );
  }

  const now = Date.parse("2026-10-24T00:00:00.000Z");
  const expire = policyService.resolveModerationPolicy({
    moderationPolicy: { decay: { mode: "expire", days: 30 } },
  });
  const at = (days) => new Date(now - days * DAY_MS).toISOString();
  equal("a 31-day-old event expires", policyService.effectivePoints([{ points: 1, date: at(31) }], expire, now), 0);
  equal("a 29-day-old event still counts", policyService.effectivePoints([{ points: 1, date: at(29) }], expire, now), 1);
  const step = policyService.resolveModerationPolicy({
    moderationPolicy: { decay: { mode: "step", days: 7 } },
  });
  const stepped = (days) =>
    policyService.effectivePoints([{ points: 3, date: at(days) }], step, now);
  equal("step day 0 keeps 3", stepped(0), 3);
  equal("step day 7 keeps 2", stepped(7), 2);
  equal("step day 14 keeps 1", stepped(14), 1);
  equal("step day 21 keeps 0", stepped(21), 0);
  equal("a dateless event does not decay", policyService.effectivePoints([{ reason: "legacy" }], step, now), 1);
}

section("one message with two hits is one ledger event");
{
  const groupId = "120363-combo-hit@g.us";
  const { sock, meta, sent, kicks } = makeSock();
  cache(groupId, meta);
  store.saveGroupSettings(groupId, {
    antilink: { enabled: true, mode: "ALL", action: "KICK", allowed_domains: [], blocked_domains: [] },
    moderation: { forbiddenWords: { enabled: true, list: ["secret"] } },
  });
  let during = null;
  sock.groupParticipantsUpdate = async (_jid, users, action) => {
    during = store.getUserWarnings(groupId, USER_PN).map((event) => ({
      ...event,
      rules: Array.isArray(event.rules) ? event.rules.slice() : event.rules,
    }));
    kicks.push({ users: [...users], action });
  };
  const result = await withLang("en", () =>
    handleGroupModeration(sock, withId(groupId, "combo-1", { text: "secret https://bad.example/x" })),
  );
  equal("combined hit last rule is the link", result.lastRule, "link");
  equal("the ledger has one event during the kick", during.length, 1);
  ok("the event reason is the link", String(during[0].reason).startsWith("antilink:"));
  ok("the event lists both rules", during[0].rules.includes("forbidden") && during[0].rules.includes("link"));
  equal("simple mode stores one point", during[0].points, 1);
  equal("a successful kick clears the ledger", store.getUserWarnings(groupId, USER_PN).length, 0);
  equal("one kick is sent", kicks.length, 1);
  equal("the message is deleted once", sent.filter((payload) => payload.delete).length, 1);
}

section("the same message id is applied once");
{
  const groupId = "120363-dedup-id@g.us";
  const { sock, meta, sent } = makeSock();
  cache(groupId, meta);
  store.saveGroupSettings(groupId, {
    antilink: { enabled: true, mode: "ALL", allowed_domains: [], blocked_domains: [] },
  });
  const msg = withId(groupId, "same-id", { text: "https://spam.example/once" });
  await withLang("en", () => handleGroupModeration(sock, msg));
  await withLang("en", () => handleGroupModeration(sock, msg));
  equal("a redelivery adds one warning", store.getUserWarnings(groupId, USER_PN).length, 1);
  equal(
    "a redelivery sends one notice",
    texts(sent).filter((text) => text.includes("Warnings:")).length,
    1,
  );
  equal("the claim row exists", store.getModerationApplied(groupId, "same-id").outcome, "warn");
  const canonical = store.canonicalWarningUserId(USER_PN);
  const row = store.getModerationApplied(groupId, "same-id", canonical);
  equal("the row is keyed by the canonical identity", row.identity, canonical);
  equal("the notice mark lands on that identity row", row.notified, true);
}

section("ledger dedupe is per identity and returns the stored flags");
{
  const groupId = "120363-ledger-identity@g.us";
  store.commitModerationDecision(groupId, "m1", "a@s.whatsapp.net", () => ({ outcome: "kick" }));
  store.markModerationKicked(groupId, "m1", "a@s.whatsapp.net");
  const other = store.commitModerationDecision(groupId, "m1", "b@s.whatsapp.net", () => ({
    outcome: "warn",
  }));
  ok("a second identity on the same message id is a separate decision", !other.duplicate);
  const again = store.commitModerationDecision(groupId, "m1", "a@s.whatsapp.net", () => ({ outcome: "warn" }));
  equal("a redelivery is a duplicate", again.duplicate, true);
  equal("a redelivery returns the stored outcome", again.outcome, "kick");
  equal("a redelivery returns the kicked flag", again.kicked, true);
  equal("the other identity is not marked kicked", store.getModerationApplied(groupId, "m1", "b@s.whatsapp.net").kicked, false);

  store.commitModerationDecision(groupId, "legacy", null, () => ({ outcome: "kick" }));
  const legacy = store.commitModerationDecision(groupId, "legacy", "a@s.whatsapp.net", () => ({
    outcome: "warn",
  }));
  equal("a pre-migration row is still the prior decision", legacy.duplicate, true);
  store.markModerationKicked(groupId, "legacy", legacy.identity);
  equal("the kick updates the pre-migration row", store.getModerationApplied(groupId, "legacy").kicked, true);
}

section("two message ids reach two points");
{
  const groupId = "120363-two-ids@g.us";
  const { sock, meta } = makeSock();
  cache(groupId, meta);
  store.saveGroupSettings(groupId, {
    antilink: { enabled: true, mode: "ALL", allowed_domains: [], blocked_domains: [] },
  });
  await withLang("en", () =>
    handleGroupModeration(sock, withId(groupId, "id-a", { text: "https://spam.example/a" })),
  );
  await withLang("en", () =>
    handleGroupModeration(sock, withId(groupId, "id-b", { text: "https://spam.example/b" })),
  );
  const rows = store.getUserWarnings(groupId, USER_PN);
  equal("two commits store two events", rows.length, 2);
  equal("two commits store two points", rows.reduce((sum, event) => sum + event.points, 0), 2);
}

section("severity weights cap the points added by one message");
{
  const maxId = "120363-weight-max@g.us";
  const { sock, meta } = makeSock();
  cache(maxId, meta);
  store.saveGroupSettings(maxId, {
    moderationPolicy: {
      mode: "severity",
      hitMerge: "max",
      weights: { forbidden: 2, antilink: 3 },
      flagAt: 40,
      kickAt: 50,
    },
  });
  await enforceHits(sock, {
    msg: withId(maxId, "max-1"),
    groupMetadata: meta,
    hits: [
      { rule: "forbidden", reason: "forbidden-word" },
      { rule: "link", reason: "antilink:a.example" },
    ],
  });
  equal("hitMerge max stores the larger weight", store.getUserWarnings(maxId, USER_PN)[0].points, 3);

  const sumId = "120363-weight-sum@g.us";
  store.saveGroupSettings(sumId, {
    moderationPolicy: {
      mode: "severity",
      hitMerge: "sum",
      weights: { forbidden: 2, antilink: 3 },
      flagAt: 40,
      kickAt: 50,
    },
  });
  await enforceHits(sock, {
    msg: withId(sumId, "sum-1"),
    groupMetadata: meta,
    hits: [
      { rule: "forbidden", reason: "forbidden-word" },
      { rule: "link", reason: "antilink:a.example" },
    ],
  });
  equal("hitMerge sum stores both weights", store.getUserWarnings(sumId, USER_PN)[0].points, 5);

  const capId = "120363-weight-cap@g.us";
  const capped = makeSock({ botAdmin: false });
  cache(capId, capped.meta);
  store.saveGroupSettings(capId, {
    moderationPolicy: {
      mode: "severity",
      hitMerge: "sum",
      weights: { antispam: 10 },
      flagAt: 49,
      kickAt: 50,
    },
  });
  await enforceHits(capped.sock, {
    msg: withId(capId, "cap-1"),
    groupMetadata: capped.meta,
    hits: Array.from({ length: 6 }, () => ({ rule: "spam", reason: "antispam" })),
  });
  equal("sum past 50 stores 50", store.getUserWarnings(capId, USER_PN)[0].points, 50);
}

section("membership defaults to clear; keep is explicit");
{
  const clearId = "120363-member-clear@g.us";
  const keepId = "120363-member-keep@g.us";
  const addId = "120363-member-add@g.us";
  const leaveId = "120363-member-leave@g.us";
  const seed = (groupId) => {
    store.saveUserWarnings(groupId, USER_PN, [
      { reason: "antilink:x", by: "system", date: new Date().toISOString() },
    ]);
    store.upsertModerationFlag(groupId, USER_PN, {
      warnCount: 1,
      lastRule: "link",
      reasons: ["antilink:x"],
    });
  };
  store.saveGroupSettings(clearId, {});
  store.saveGroupSettings(keepId, { moderationPolicy: { membership: "keep" } });
  store.saveGroupSettings(addId, {});
  store.saveGroupSettings(leaveId, {});
  for (const groupId of [clearId, keepId, addId, leaveId]) seed(groupId);
  equal("unset membership resolves to clear", policyService.resolveModerationPolicy({}).membership, "clear");

  await handleGroupParticipantsUpdate({}, { id: clearId, participants: [USER_LID], action: "remove" });
  equal("leaving the group clears the count", store.getUserWarnings(clearId, USER_PN).length, 0);
  equal("leaving the group clears the flag", store.getModerationFlag(clearId, USER_PN), null);
  await handleGroupParticipantsUpdate({}, { id: clearId, participants: [USER_LID], action: "remove" });
  equal("a second clear is a no-op", store.getUserWarnings(clearId, USER_PN).length, 0);
  await handleGroupParticipantsUpdate({}, { id: clearId, participants: [USER_LID], action: "add" });
  equal("rejoin starts at 0", store.getUserWarnings(clearId, USER_PN).length, 0);

  await handleGroupParticipantsUpdate({}, { id: keepId, participants: [USER_LID], action: "remove" });
  equal("leaving the group keeps the count", store.getUserWarnings(keepId, USER_PN).length, 1);
  equal("explicit keep leaves the flag", store.getModerationFlag(keepId, USER_PN).last_rule, "link");

  await handleGroupParticipantsUpdate({}, { id: addId, participants: [USER_LID], action: "add" });
  equal("add does not clear warnings", store.getUserWarnings(addId, USER_PN).length, 1);
  equal("add does not clear the flag", store.getModerationFlag(addId, USER_PN).warn_count, 1);

  await handleGroupParticipantsUpdate({}, { id: leaveId, participants: [USER_PN], action: "leave" });
  equal("a leave event clears warnings", store.getUserWarnings(leaveId, USER_PN).length, 0);
  equal("a leave event clears the flag", store.getModerationFlag(leaveId, USER_PN), null);
}

section("clear drops the ledger and dismiss drops only the flag");
{
  const groupId = "120363-clear-dismiss@g.us";
  const { sock, meta } = makeSock();
  cache(groupId, meta);
  store.saveGroupSettings(groupId, {
    antilink: { enabled: true, mode: "ALL", allowed_domains: [], blocked_domains: [] },
    warn_system: { max_warnings: 1, action: "FLAG" },
  });
  await withLang("en", () => handleAntiLink(sock, groupMsg(groupId, { text: "https://spam.example/flag" })));
  equal("the limit flags the member", store.listModerationFlags(groupId).length, 1);
  dismissMemberFlag(groupId, USER_PN);
  equal("dismiss removes the flag", store.listModerationFlags(groupId).length, 0);
  equal("dismiss keeps warnings", store.getUserWarnings(groupId, USER_PN).length, 1);
  equal("dismiss does not flag on its own", store.listModerationFlags(groupId).length, 0);
  await withLang("en", () => handleAntiLink(sock, groupMsg(groupId, { text: "https://spam.example/again" })));
  equal("the next hit at the limit flags again", store.listModerationFlags(groupId).length, 1);
  clearMemberModeration(groupId, USER_PN);
  equal("clear removes the flag", store.listModerationFlags(groupId).length, 0);
  equal("clear removes warnings", store.getUserWarnings(groupId, USER_PN).length, 0);
}

section("hold leaves points unchanged and escalate kicks on the extra points");
{
  const holdId = "120363-flag-hold@g.us";
  const { sock, meta, sent } = makeSock();
  cache(holdId, meta);
  store.saveGroupSettings(holdId, {
    antilink: { enabled: true, mode: "ALL", allowed_domains: [], blocked_domains: [] },
  });
  policyService.applyModerationPolicy(holdId, {
    limit: 1,
    limitAction: "FLAG",
    flag: { whileFlagged: "hold" },
  });
  await withLang("en", () =>
    handleGroupModeration(sock, withId(holdId, "hold-1", { text: "https://spam.example/hold" })),
  );
  equal("the opening hit stores one warning", store.getUserWarnings(holdId, USER_PN).length, 1);
  sent.length = 0;
  await withLang("en", () =>
    handleGroupModeration(sock, withId(holdId, "hold-2", { text: "https://spam.example/hold2" })),
  );
  equal("hold does not append a point", store.getUserWarnings(holdId, USER_PN).length, 1);
  equal("hold still deletes the message", sent.filter((payload) => payload.delete).length, 1);

  const escId = "120363-flag-escalate@g.us";
  const esc = makeSock();
  cache(escId, esc.meta);
  store.saveGroupSettings(escId, {
    antilink: { enabled: true, mode: "ALL", allowed_domains: [], blocked_domains: [] },
  });
  policyService.applyModerationPolicy(escId, {
    limit: 1,
    limitAction: "FLAG",
    flag: { whileFlagged: "escalate", escalateAfter: 2 },
  });
  await withLang("en", () =>
    handleGroupModeration(esc.sock, withId(escId, "esc-1", { text: "https://spam.example/e1" })),
  );
  equal("the opening flag stores zero repeat points", store.getModerationFlag(escId, USER_PN).repeat_points, 0);
  equal("the opening flag does not kick", esc.kicks.length, 0);
  await withLang("en", () =>
    handleGroupModeration(esc.sock, withId(escId, "esc-2", { text: "https://spam.example/e2" })),
  );
  equal("the first extra point does not kick", esc.kicks.length, 0);
  equal("repeat points follow the extra point", store.getModerationFlag(escId, USER_PN).repeat_points, 1);
  await withLang("en", () =>
    handleGroupModeration(esc.sock, withId(escId, "esc-3", { text: "https://spam.example/e3" })),
  );
  equal("escalateAfter kicks on the next extra point", esc.kicks.length, 1);
}

section("silent flag notices and flag cooldown");
{
  const silentId = "120363-flag-silent@g.us";
  const silent = makeSock({ botAdmin: false });
  cache(silentId, silent.meta);
  store.saveGroupSettings(silentId, {
    antilink: { enabled: true, mode: "ALL", allowed_domains: [], blocked_domains: [] },
  });
  policyService.applyModerationPolicy(silentId, {
    limitAction: "FLAG",
    flag: { notify: "silent" },
  });
  policyService.applyModerationPolicy(silentId, { limitAction: "KICK", limit: 1 });
  await withLang("en", () =>
    handleGroupModeration(silent.sock, withId(silentId, "silent-1", { text: "https://spam.example/silent" })),
  );
  const silentText = texts(silent.sent).join("\n");
  ok("a blocked kick still says an admin must act", silentText.includes("an admin must act"));
  ok("silent notify skips the flag notice", !silentText.includes("Admins have been notified"));
  ok("the blocked kick still mentions an admin", mentionsOf(silent.sent).includes(ADMIN_LID));
  equal("the blocked kick writes a flag", store.listModerationFlags(silentId).length, 1);

  const coolId = "120363-flag-cool@g.us";
  const cool = makeSock();
  cache(coolId, cool.meta);
  store.saveGroupSettings(coolId, {
    antilink: { enabled: true, mode: "ALL", allowed_domains: [], blocked_domains: [] },
  });
  policyService.applyModerationPolicy(coolId, {
    limit: 1,
    limitAction: "FLAG",
    flag: { notify: "group", cooldownMinutes: 60 },
  });
  await withLang("en", () =>
    handleGroupModeration(cool.sock, withId(coolId, "cool-1", { text: "https://spam.example/c1" })),
  );
  ok(
    "the first flag notice is sent",
    texts(cool.sent).some((text) => text.includes("Admins have been notified")),
  );
  cool.sent.length = 0;
  await withLang("en", () =>
    handleGroupModeration(cool.sock, withId(coolId, "cool-2", { text: "https://spam.example/c2" })),
  );
  ok(
    "cooldown suppresses the second flag notice",
    !texts(cool.sent).some((text) => text.includes("Admins have been notified")),
  );
  equal("cooldown still updates the flag", store.getModerationFlag(coolId, USER_PN).warn_count, 2);
}

section("a protected sender is not claimed");
{
  const groupId = "120363-protected-claim@g.us";
  const { sock, meta } = makeSock();
  cache(groupId, meta);
  store.saveGroupSettings(groupId, {
    antilink: { enabled: true, mode: "ALL", allowed_domains: [], blocked_domains: [] },
  });
  await handleGroupModeration(
    sock,
    withId(groupId, "admin-1", {
      text: "https://spam.example/admin",
      participant: ADMIN_LID,
      participantAlt: ADMIN_PN,
    }),
  );
  equal("a group admin is not claimed", store.getModerationApplied(groupId, "admin-1"), null);
  equal("a group admin gains no warning", store.getUserWarnings(groupId, ADMIN_PN).length, 0);
  await handleGroupModeration(sock, groupMsg(groupId, { text: "https://spam.example/noid" }));
  equal("a message without an id is not enforced", store.getUserWarnings(groupId, USER_PN).length, 0);
}

section("the command and the panel persist the same limit");
{
  const express = (await import("express")).default;
  const { default: routes } = await import("../src/routes/dashboard.api.esm.js");
  const app = express();
  app.use(express.json());
  app.use(routes);
  const server = await new Promise((resolve) => {
    const listening = app.listen(0, "127.0.0.1", () => resolve(listening));
  });
  const port = server.address().port;
  async function call(method, path, body) {
    const response = await fetch(`http://127.0.0.1:${port}${path}`, {
      method,
      headers: { "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: response.status, json: await response.json() };
  }
  try {
    const duplicateGroup = "120363-duplicate-panel@g.us";
    const edit = (antiduplicate) => call("PATCH", `/groups/${encodeURIComponent(duplicateGroup)}`, { antiduplicate });
    const enabled = await edit({ enabled: true });
    equal("group duplicate defaults", enabled.json.group?.antiduplicate?.hours, 6);
    equal("default action", enabled.json.group?.antiduplicate?.action, "DELETE");
    equal("default minimum", enabled.json.group?.antiduplicate?.minLength, 50);
    const custom = await edit({ hours: 24, minLength: 30, action: "WARN" });
    equal("partial update keeps enabled", custom.json.group?.antiduplicate?.enabled, true);
    equal("preview lists the configured minimum", custom.json.group?.moderation_summary?.en.includes("30 characters"), true);
    for (const bad of [{ enabled: "true" }, { action: "BAN" }, { hours: 0 }, { hours: 25 },
      { minLength: 0 }, { minLength: 3.5 }, [], null, { unknown: true }]) {
      equal("invalid duplicate patch refused", (await edit(bad)).status, 400);
    }
    equal("invalid patches preserve settings", store.getGroupSettings(duplicateGroup).antiduplicate.hours, 24);
    const cmdGroup = "120363-policy-cmd@g.us";
    const apiGroup = "120363-policy-api@g.us";
    const badGroup = "120363-policy-bad@g.us";
    const starting = { warn_system: { max_warnings: 3, action: "KICK" } };
    store.saveGroupSettings(cmdGroup, JSON.parse(JSON.stringify(starting)));
    store.saveGroupSettings(apiGroup, JSON.parse(JSON.stringify(starting)));
    store.saveGroupSettings(badGroup, { ...starting, rules: "keep-me" });
    const { sock } = makeSock();
    await withLang("en", () => policyCommand.execute(sock, commandMsg(cmdGroup), ["set", "limit", "4"]));
    const patched = await call("PATCH", `/groups/${encodeURIComponent(apiGroup)}`, {
      moderation_policy: { limit: 4 },
    });
    equal("panel limit patch succeeds", patched.status, 200);
    equal("panel response includes the effective limit", patched.json.group.moderation_policy.limit, 4);
    equal("panel response includes visibility", patched.json.group.moderation_policy_visibility.limit, true);
    const commandSettings = store.getGroupSettings(cmdGroup);
    const panelSettings = store.getGroupSettings(apiGroup);
    equal("command and panel store the same max_warnings", commandSettings.warn_system.max_warnings, panelSettings.warn_system.max_warnings);
    equal("both limits are 4", commandSettings.warn_system.max_warnings, 4);
    equal(
      "command and panel store the same moderationPolicy",
      JSON.stringify(commandSettings.moderationPolicy),
      JSON.stringify(panelSettings.moderationPolicy),
    );
    equal("setting the limit does not change the stored action", commandSettings.warn_system.action, "KICK");

    const rejected = await call("PATCH", `/groups/${encodeURIComponent(badGroup)}`, {
      moderation_policy: { limit: 0 },
      rules: "changed",
    });
    equal("an invalid policy is HTTP 400", rejected.status, 400);
    equal("an invalid policy reports failure", rejected.json.success, false);
    ok("an invalid policy returns errors", rejected.json.errors.some((item) => item.code === "range"));
    equal("an invalid policy writes nothing", store.getGroupSettings(badGroup).rules, "keep-me");
    equal("an invalid policy does not store moderationPolicy", store.getGroupSettings(badGroup).moderationPolicy, undefined);

    const preview = await call("POST", "/groups/moderation-preview", {
      moderation_policy: { mode: "severity", flagAt: 4, kickAt: 4 },
    });
    equal("preview stays HTTP 200", preview.status, 200);
    equal("preview success stays true", preview.json.success, true);
    equal("severity hides the limit", preview.json.visibility.limit, false);
    ok("preview returns English", typeof preview.json.en === "string" && preview.json.en.includes("Warn limit"));
    ok("preview returns Arabic", typeof preview.json.ar === "string" && preview.json.ar.includes("حد الإنذارات"));
    ok(
      "preview reports the kickAt conflict",
      preview.json.errors.some((item) => item.code === "conflict" && item.field === "kickAt"),
    );
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

section("the first mention is the only kick, promote, and demote target");
{
  const groupId = "120363-two-mentions@g.us";
  const metadata = {
    subject: "Moderation group",
    participants: [
      { id: OTHER_LID, phoneNumber: OTHER_PN, admin: null },
      { id: USER_LID, phoneNumber: USER_PN, admin: null },
      { id: ADMIN_LID, phoneNumber: ADMIN_PN, admin: "admin" },
      { id: BOT_LID, phoneNumber: BOT_PN, admin: "admin" },
    ],
  };
  const { sock, kicks } = makeSock({ metadata });
  cache(groupId, metadata);
  const mention = {
    key: { remoteJid: groupId, participant: ADMIN_PN },
    message: {
      extendedTextMessage: { contextInfo: { mentionedJid: [USER_PN, OTHER_PN] } },
    },
    pushName: "Admin",
  };
  await kickCommand.execute(sock, mention, ["@member", "@other", "spam"], "", metadata);
  equal("two mentions kick once", kicks.length, 1);
  equal("kick uses the first mention", kicks[0].users[0], USER_LID);

  kicks.length = 0;
  await promoteCommand.execute(sock, mention, ["@member", "@other"], "", metadata);
  equal("two mentions promote once", kicks.length, 1);
  equal("promote uses the first mention", kicks[0].users[0], USER_LID);
  equal("promote action is promote", kicks[0].action, "promote");

  kicks.length = 0;
  const demoteMeta = {
    ...metadata,
    participants: metadata.participants.map((participant) =>
      participant.id === USER_LID || participant.id === OTHER_LID
        ? { ...participant, admin: "admin" }
        : participant,
    ),
  };
  cache(groupId, demoteMeta);
  await demoteCommand.execute(sock, mention, ["@member", "@other"], "", demoteMeta);
  equal("two mentions demote once", kicks.length, 1);
  equal("demote uses the first mention", kicks[0].users[0], USER_LID);

  kicks.length = 0;
  const aliasMeta = {
    subject: "Moderation group",
    participants: [
      { id: OTHER_LID, admin: null },
      { id: USER_LID, admin: null },
      { id: ADMIN_LID, admin: "admin" },
      { id: BOT_LID, admin: "admin" },
    ],
  };
  cache(groupId, aliasMeta);
  await kickCommand.execute(
    sock,
    {
      key: { remoteJid: groupId, participant: ADMIN_PN },
      message: { extendedTextMessage: { contextInfo: { mentionedJid: [USER_PN] } } },
      pushName: "Admin",
    },
    ["@member"],
    "",
    aliasMeta,
  );
  equal("a phone mention kicks the mapped roster lid", kicks.length, 1);
  equal("mapped kick jid is the roster lid", kicks[0].users[0], USER_LID);
}

section("a legacy warn limit above 50 is kept; new writes stay 1-50");
{
  equal(
    "legacy max 100 resolves to 100",
    policyService.resolveModerationPolicy({ warn_system: { max_warnings: 100, action: "KICK" } }).limit,
    100,
  );
  equal(
    "legacy max 0 stays the default",
    policyService.resolveModerationPolicy({ warn_system: { max_warnings: 0 } }).limit,
    3,
  );
  ok(
    "a new limit of 100 is rejected",
    policyService
      .validateModerationPolicy({ limit: 100 }, {})
      .errors.some((item) => item.field === "limit" && item.code === "range"),
  );
  const groupId = "120363-legacy-100@g.us";
  const { sock, meta, kicks } = makeSock();
  cache(groupId, meta);
  store.saveGroupSettings(groupId, { warn_system: { max_warnings: 100, action: "KICK" } });
  for (const [index, reason] of ["one", "two", "three"].entries()) {
    await withLang("en", () =>
      warnCommand.execute(
        sock,
        {
          key: { remoteJid: groupId, participant: ADMIN_PN, id: `legacy-100-${index}` },
          message: { extendedTextMessage: { contextInfo: { mentionedJid: [USER_LID] } } },
        },
        ["@u", reason],
        "",
        meta,
      ),
    );
  }
  equal("three warnings do not kick at a legacy limit of 100", kicks.length, 0);
  equal("all three warnings stay on the ledger", store.getUserWarnings(groupId, USER_PN).length, 3);
}

section("a leave participant object clears every identity it carries");
{
  const groupId = "120363-leave-object@g.us";
  store.saveGroupSettings(groupId, {});
  store.saveUserWarnings(groupId, USER_LID, [
    { reason: "antilink:x", by: "system", date: new Date().toISOString() },
  ]);
  store.upsertModerationFlag(groupId, USER_LID, {
    warnCount: 1,
    lastRule: "link",
    reasons: ["antilink:x"],
  });
  await handleGroupParticipantsUpdate(
    {},
    {
      id: groupId,
      participants: [
        { id: USER_LID, lid: USER_LID, phoneNumber: USER_PN, admin: null },
      ],
      action: "remove",
    },
  );
  equal("an object leave clears warnings", store.getUserWarnings(groupId, USER_PN).length, 0);
  equal("an object leave clears the flag", store.getModerationFlag(groupId, USER_PN), null);

  const lidOnly = "120363-leave-lid-field@g.us";
  store.saveGroupSettings(lidOnly, {});
  store.saveUserWarnings(lidOnly, USER_PN, [
    { reason: "antilink:y", by: "system", date: new Date().toISOString() },
  ]);
  await handleGroupParticipantsUpdate(
    {},
    { id: lidOnly, participants: [{ lid: USER_LID }], action: "leave" },
  );
  equal("a lid field clears the phone ledger", store.getUserWarnings(lidOnly, USER_PN).length, 0);
}

section("a refused participant update is not a kick");
{
  const groupId = "120363-kick-403@g.us";
  const { sock, meta, kicks } = makeSock();
  cache(groupId, meta);
  store.saveGroupSettings(groupId, {
    antilink: { enabled: true, mode: "ALL", action: "KICK", allowed_domains: [], blocked_domains: [] },
  });
  sock.groupParticipantsUpdate = async (_jid, users, action) => {
    kicks.push({ users: [...users], action });
    return [{ status: "403", jid: users[0] }];
  };
  const result = await withLang("en", () =>
    handleGroupModeration(sock, withId(groupId, "deny-1", { text: "https://spam.example/deny" })),
  );
  equal("the removal was attempted", kicks.length, 1);
  equal("status 403 is not a kick", result.kicked, false);
  equal("status 403 keeps the warning", store.getUserWarnings(groupId, USER_PN).length, 1);
  equal("status 403 records a flag", store.listModerationFlags(groupId).length, 1);
  equal("status 403 does not mark kicked", store.getModerationApplied(groupId, "deny-1").kicked, false);

  const okId = "120363-kick-200@g.us";
  const okSock = makeSock();
  cache(okId, okSock.meta);
  store.saveGroupSettings(okId, {
    antilink: { enabled: true, mode: "ALL", action: "KICK", allowed_domains: [], blocked_domains: [] },
  });
  okSock.sock.groupParticipantsUpdate = async (_jid, users, action) => {
    okSock.kicks.push({ users: [...users], action });
    return [{ status: "200", jid: users[0] }];
  };
  const removed = await withLang("en", () =>
    handleGroupModeration(okSock.sock, withId(okId, "ok-1", { text: "https://spam.example/ok" })),
  );
  equal("status 200 kicks", removed.kicked, true);
  equal("status 200 clears warnings", store.getUserWarnings(okId, USER_PN).length, 0);
  equal("status 200 marks kicked", store.getModerationApplied(okId, "ok-1").kicked, true);

  const commandId = "120363-kick-cmd-403@g.us";
  store.saveUserWarnings(commandId, USER_PN, [
    { reason: "keep", by: "admin", date: new Date().toISOString() },
  ]);
  const commandSock = makeSock();
  cache(commandId, commandSock.meta);
  commandSock.sock.groupParticipantsUpdate = async () => ({ status: "403" });
  await kickCommand.execute(
    commandSock.sock,
    {
      key: { remoteJid: commandId, participant: ADMIN_PN },
      message: { extendedTextMessage: { contextInfo: { mentionedJid: [USER_PN] } } },
      pushName: "Admin",
    },
    ["@member", "spam"],
    "",
    commandSock.meta,
  );
  equal("!kick status 403 keeps warnings", store.getUserWarnings(commandId, USER_PN).length, 1);
}

section("a linked-account warn checks the target, not the sender");
{
  const groupId = "120363-warn-fromme@g.us";
  const { sock, meta, kicks } = makeSock();
  cache(groupId, meta);
  store.saveGroupSettings(groupId, { warn_system: { max_warnings: 2, action: "KICK" } });
  await withLang("en", () =>
    warnCommand.execute(
      sock,
      {
        key: { remoteJid: groupId, fromMe: true, id: "warn-fromme", participant: BOT_PN },
        message: { extendedTextMessage: { contextInfo: { mentionedJid: [USER_LID] } } },
      },
      ["@u", "manual"],
      "",
      meta,
    ),
  );
  equal("fromMe warn stores a warning", store.getUserWarnings(groupId, USER_PN).length, 1);
  equal("fromMe warn does not kick under the limit", kicks.length, 0);

  const blocked = await enforceHits(sock, {
    msg: { key: { remoteJid: groupId, fromMe: true, id: "warn-admin" } },
    groupId,
    groupMetadata: meta,
    hits: [{ rule: "warn", reason: "nope", detail: "nope" }],
    targetCandidates: [ADMIN_PN],
  });
  equal("fromMe warn of an admin does not act", blocked.acted, false);
  equal("fromMe warn of an admin stores nothing", store.getUserWarnings(groupId, ADMIN_PN).length, 0);

  const botTarget = await enforceHits(sock, {
    msg: { key: { remoteJid: groupId, fromMe: true, id: "warn-bot" } },
    groupId,
    groupMetadata: meta,
    hits: [{ rule: "warn", reason: "nope", detail: "nope" }],
    targetCandidates: [BOT_PN],
  });
  equal("fromMe warn of the bot does not act", botTarget.acted, false);

  const automatic = await enforceHits(sock, {
    msg: { key: { remoteJid: groupId, fromMe: true, id: "self-link" } },
    groupId,
    groupMetadata: meta,
    hits: [{ rule: "link", reason: "antilink:self", detail: "https://spam.example/self" }],
    targetCandidates: [USER_PN],
  });
  equal("fromMe automatic moderation does not act", automatic.acted, false);
  equal("fromMe automatic moderation does not add a warning", store.getUserWarnings(groupId, USER_PN).length, 1);
}

section("kickGroupMember re-reads the roster; the caller's snapshot does not decide");
{
  const { kickGroupMember } = require("./src/utils/moderationAction.cjs");
  const rosterWith = (changes) => {
    const roster = memberRoster();
    return {
      ...roster,
      participants: roster.participants.map((participant) =>
        participant.id in changes ? { ...participant, admin: changes[participant.id] } : participant,
      ),
    };
  };
  const failedLine = t("bot.group.kick.failed");

  // The target became admin after the caller took its snapshot.
  const promotedId = "120363-kick-promoted@g.us";
  const promoted = makeSock();
  cache(promotedId, rosterWith({ [USER_LID]: "admin" }));
  const promotedResult = await kickGroupMember(promoted.sock, {
    groupId: promotedId,
    groupMetadata: memberRoster(),
    targetCandidates: [USER_PN],
  });
  equal("a member promoted since the snapshot is not kicked", promotedResult.kicked, false);
  equal("the fresh roster protects the new admin", promotedResult.error, "protected");
  equal("no remove call for the new admin", promoted.kicks.length, 0);

  // No fresh roster: fail closed, whatever the caller passed.
  const missingId = "120363-kick-nometa@g.us";
  const missing = makeSock();
  missing.sock.groupMetadata = async () => {
    throw new Error("offline");
  };
  const missingResult = await kickGroupMember(missing.sock, {
    groupId: missingId,
    groupMetadata: memberRoster(),
    targetCandidates: [USER_PN],
  });
  equal("an unreachable roster is not a kick", missingResult.kicked, false);
  equal("an unreachable roster says so", missingResult.error, "metadata-unavailable");
  equal("no remove call without a roster", missing.kicks.length, 0);

  const noFetchId = "120363-kick-nofetch@g.us";
  const noFetch = makeSock();
  delete noFetch.sock.groupMetadata;
  const noFetchResult = await kickGroupMember(noFetch.sock, {
    groupId: noFetchId,
    groupMetadata: memberRoster(),
    targetCandidates: [USER_PN],
  });
  equal("a socket that cannot fetch gives no kick", noFetchResult.error, "metadata-unavailable");
  equal("no remove call without a way to fetch", noFetch.kicks.length, 0);

  // Only a stale roster is left: not good enough for a removal.
  const staleId = "120363-kick-stale@g.us";
  const stale = makeSock();
  stale.sock.groupMetadata = async () => {
    throw new Error("offline");
  };
  cache(staleId, memberRoster());
  groupMetadataCache.markRosterChanged(stale.sock, staleId);
  const staleResult = await kickGroupMember(stale.sock, {
    groupId: staleId,
    groupMetadata: memberRoster(),
    targetCandidates: [USER_PN],
  });
  equal("a stale roster is not a kick", staleResult.error, "metadata-unavailable");
  equal("no remove call on a stale roster", stale.kicks.length, 0);

  // The requester lost admin after the dispatcher's check.
  const demotedId = "120363-kick-demoted@g.us";
  const demoted = makeSock();
  cache(demotedId, rosterWith({ [ADMIN_LID]: null }));
  const demotedResult = await kickGroupMember(demoted.sock, {
    groupId: demotedId,
    groupMetadata: memberRoster(),
    targetCandidates: [USER_PN],
    requesterCandidates: [ADMIN_PN],
  });
  equal("a demoted requester cannot kick", demotedResult.kicked, false);
  equal("the demotion is the reason", demotedResult.error, "requester-not-admin");
  equal("no remove call for a demoted requester", demoted.kicks.length, 0);

  const demotedCommand = makeSock();
  await kickCommand.execute(
    demotedCommand.sock,
    {
      key: { remoteJid: demotedId, participant: ADMIN_PN },
      message: { extendedTextMessage: { contextInfo: { mentionedJid: [USER_PN] } } },
      pushName: "Admin",
    },
    ["@member", "spam"],
    "",
    memberRoster(),
  );
  equal("!kick from a demoted requester removes nobody", demotedCommand.kicks.length, 0);
  ok("!kick keeps its failure line", texts(demotedCommand.sent).includes(failedLine));

  // A requester with no identity at all is refused too.
  const anonymous = await kickGroupMember(demoted.sock, {
    groupId: demotedId,
    targetCandidates: [USER_PN],
    requesterCandidates: [],
  });
  equal("an empty requester is refused", anonymous.error, "requester-not-admin");

  // The re-check applies the gate that admitted the command: the dispatcher
  // ("direct") or `!group kick` ("nested", which also admits an owner).
  const kickMsg = (groupId, participant, fromMe = false) => ({
    key: { remoteJid: groupId, participant, fromMe },
    message: { extendedTextMessage: { contextInfo: { mentionedJid: [USER_PN] } } },
    pushName: "Requester",
  });
  const runKick = async (groupId, roster, participant, path, fromMe = false) => {
    const run = makeSock();
    cache(groupId, roster);
    const args = [kickMsg(groupId, participant, fromMe), ["@member", "spam"], "", memberRoster()];
    if (path === "nested") args.push({ nested: true });
    if (path === "direct") args.push({ invokedName: "kick" });
    await kickCommand.execute(run.sock, ...args);
    return run;
  };

  // An owner who is not a group admin.
  await permissions.grantRole(OTHER_PN, "owner");
  try {
    const ownerNested = await runKick("120363-kick-owner-nested@g.us", memberRoster(), OTHER_PN, "nested");
    equal("a non-admin owner kicks through !group kick", ownerNested.kicks.length, 1);
    equal("the owner's kick removes the roster id", ownerNested.kicks[0]?.users[0], USER_LID);
    ok("the owner's kick has no failure line", !texts(ownerNested.sent).includes(failedLine));

    // A0-1: the bot owner may run admin commands without being a group admin on every path.
    const ownerDirect = await runKick("120363-kick-owner-direct@g.us", memberRoster(), OTHER_PN, "direct");
    equal("a non-admin owner kicks on the direct path (A0-1)", ownerDirect.kicks.length, 1);
    ok("the owner direct kick has no failure line (A0-1)", !texts(ownerDirect.sent).includes(failedLine));

    const ownerRuleId = "120363-kick-owner-rule@g.us";
    const ownerRule = makeSock();
    cache(ownerRuleId, memberRoster());
    const base = { groupId: ownerRuleId, targetCandidates: [USER_PN], requesterCandidates: [OTHER_PN] };
    equal(
      "kickGroupMember admits an owner on the default direct rule (A0-1)",
      (await kickGroupMember(ownerRule.sock, base)).kicked,
      true,
    );
    equal(
      "kickGroupMember admits an owner on the reaction rule (A0-1)",
      (await kickGroupMember(ownerRule.sock, { ...base, requesterRule: "reaction" })).kicked,
      true,
    );
    equal(
      "the direct rule admits an owner who is not a group admin (A0-1)",
      (await kickGroupMember(ownerRule.sock, { ...base, requesterRule: "direct" })).kicked,
      true,
    );
    equal("the nested rule admits the owner roster", (await kickGroupMember(ownerRule.sock, { ...base, requesterRule: "nested" })).kicked, true);
    equal("owner kicks succeed on all four paths", ownerRule.kicks.length, 4);

    // A0-1: fromMe is an owner on every path; WhatsApp admin is still checked on the bot.
    const fromMeSock = makeSock();
    cache("120363-kick-fromme@g.us", memberRoster());
    const fromMeBase = {
      groupId: "120363-kick-fromme@g.us",
      targetCandidates: [USER_PN],
      requesterCandidates: [],
      requesterFromMe: true,
    };
    equal(
      "the direct rule admits fromMe (A0-1)",
      (await kickGroupMember(fromMeSock.sock, { ...fromMeBase, requesterRule: "direct" })).kicked,
      true,
    );
    equal(
      "the nested rule admits fromMe",
      (await kickGroupMember(fromMeSock.sock, { ...fromMeBase, requesterRule: "nested" })).kicked,
      true,
    );
  } finally {
    await permissions.revokeRole(OTHER_PN, "owner");
  }

  // A non-owner, non-admin member is refused on both paths.
  for (const path of ["nested", "direct"]) {
    const member = await runKick(`120363-kick-member-${path}@g.us`, memberRoster(), OTHER_PN, path);
    equal(`a plain member is refused on the ${path} path`, member.kicks.length, 0);
  }

  // A group admin works on both paths.
  for (const path of ["nested", "direct"]) {
    const admin = await runKick(`120363-kick-admin-${path}@g.us`, memberRoster(), ADMIN_PN, path);
    equal(`a group admin kicks on the ${path} path`, admin.kicks.length, 1);
  }

  // A group admin demoted after the gate is refused on both paths.
  for (const path of ["nested", "direct"]) {
    const gone = await runKick(
      `120363-kick-gone-${path}@g.us`,
      rosterWith({ [ADMIN_LID]: null }),
      ADMIN_PN,
      path,
    );
    equal(`a demoted group admin is refused on the ${path} path`, gone.kicks.length, 0);
    ok(`the ${path} refusal keeps the failure line`, texts(gone.sent).includes(failedLine));
  }

  // Normal paths still kick once.
  const okId = "120363-kick-normal@g.us";
  const normal = makeSock();
  cache(okId, memberRoster());
  const normalResult = await kickGroupMember(normal.sock, {
    groupId: okId,
    groupMetadata: memberRoster(),
    targetCandidates: [USER_PN],
    requesterCandidates: [ADMIN_PN],
  });
  equal("an admin requester kicks", normalResult.kicked, true);
  equal("one remove call", normal.kicks.length, 1);
  equal("the roster id is removed", normal.kicks[0].users[0], USER_LID);
  equal("the action is remove", normal.kicks[0].action, "remove");

  const panelId = "120363-kick-panel@g.us";
  const panel = makeSock();
  cache(panelId, memberRoster());
  const panelResult = await kickGroupMember(panel.sock, {
    groupId: panelId,
    targetCandidates: [USER_PN],
  });
  equal("a caller with no requester still kicks", panelResult.kicked, true);
  equal("one remove call for the panel path", panel.kicks.length, 1);

  // A bot admin who is not a group admin passes the same rule as the dispatcher.
  await permissions.grantRole(OTHER_PN, "admin");
  try {
    const botAdminId = "120363-kick-botadmin@g.us";
    const botAdmin = makeSock();
    cache(botAdminId, memberRoster());
    const botAdminResult = await kickGroupMember(botAdmin.sock, {
      groupId: botAdminId,
      targetCandidates: [USER_PN],
      requesterCandidates: [OTHER_PN],
    });
    equal("a bot admin requester kicks", botAdminResult.kicked, true);
  } finally {
    await permissions.revokeRole(OTHER_PN, "admin");
  }

  // The existing protections hold on the fresh roster.
  const selfId = "120363-kick-self@g.us";
  const self = makeSock();
  cache(selfId, memberRoster());
  const selfResult = await kickGroupMember(self.sock, {
    groupId: selfId,
    targetCandidates: [BOT_PN],
  });
  equal("the bot itself is protected", selfResult.error, "protected");
  const adminResult = await kickGroupMember(self.sock, {
    groupId: selfId,
    targetCandidates: [ADMIN_PN],
  });
  equal("a group admin target is protected", adminResult.error, "protected");
  equal("protected targets are never removed", self.kicks.length, 0);
}

section("panel presets use the backend membership default");
{
  const source = readFileSync(new URL("../frontend/src/views/GroupsView.tsx", import.meta.url), "utf8");
  const defaults = source.slice(source.indexOf("const DEFAULT_POLICY"), source.indexOf("type PresetKey"));
  const presets = source.slice(source.indexOf("const PRESET_POLICIES"), source.indexOf("interface PolicyDraft"));
  equal("panel default membership is clear", defaults.match(/membership:\s*"([^"]+)"/)?.[1], "clear");
  ok("presets do not set membership themselves", !/membership\s*:/.test(presets));
  for (const name of ["standard", "relaxed", "strict"]) {
    equal(
      `${name} preset membership is clear`,
      policyService.resolveModerationPolicy(
        name === "standard" ? {} : policyService.applyModerationPreset(`120363-panel-${name}@g.us`, name).settings,
      ).membership,
      "clear",
    );
  }
}

section("a late account epoch skips moderation writes");

{
  const groupId = "120363-epoch@g.us";
  const { sock } = makeSock();
  const pending = enforceHits(sock, {
    msg: withId(groupId, "epoch-msg", { text: "hello" }),
    hits: [{ rule: "link", reason: "antilink", detail: "https://example.com/epoch" }],
  });
  store.advanceAccountEpoch();
  const result = await pending;
  equal("stale moderation does not act", result.acted, false);
  const warnings =
    store.getUserWarnings(groupId, USER_PN).length +
    store.getUserWarnings(groupId, USER_LID).length;
  equal("stale moderation stores no warning", warnings, 0);
  equal("stale moderation stores no flag", store.listModerationFlags(groupId).length, 0);
  equal(
    "stale moderation stores no applied row",
    store.getModerationApplied(groupId, "epoch-msg"),
    null,
  );
}

section("kick refuses when the epoch moves while metadata is awaited");

{
  const { kickGroupMember } = require("./src/utils/moderationAction.cjs");
  const groupId = "120363-kick-epoch@g.us";
  const { sock, kicks } = makeSock();
  let releaseMeta;
  sock.groupMetadata = () =>
    new Promise((resolve) => {
      releaseMeta = resolve;
    });
  const epoch = store.accountEpoch();
  const pending = kickGroupMember(sock, {
    groupId,
    targetCandidates: [USER_PN],
    accountEpoch: epoch,
  });
  const started = Date.now();
  while (!releaseMeta) {
    if (Date.now() - started > 1000) throw new Error("kick did not await metadata");
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  store.advanceAccountEpoch();
  releaseMeta(memberRoster());
  const result = await pending;
  equal("a stale kick does not remove", result.kicked, false);
  equal("a stale kick reports stale", result.error, "stale");
  equal("no groupParticipantsUpdate while metadata was in flight", kicks.length, 0);
}

section("manual kick keeps the admitting gate and the entry epoch");

{
  const moderation = require("./src/utils/moderationAction.cjs");
  const realKick = moderation.kickGroupMember;
  const seen = [];
  moderation.kickGroupMember = async (sock, opts) => {
    seen.push(opts);
    return realKick(sock, opts);
  };
  const kickMsg = (groupId, participant) => ({
    key: { remoteJid: groupId, participant, fromMe: false },
    message: { extendedTextMessage: { contextInfo: { mentionedJid: [USER_PN] } } },
    pushName: "Requester",
  });
  try {
    const entry = store.accountEpoch();
    const directId = "120363-kick-epoch-direct@g.us";
    const direct = makeSock();
    cache(directId, direct.meta);
    await kickCommand.execute(
      direct.sock,
      kickMsg(directId, ADMIN_PN),
      ["@member", "spam"],
      "",
      direct.meta,
      { invokedName: "kick", accountEpoch: entry },
    );
    equal("direct kick passes the direct rule", seen[0]?.requesterRule, "direct");
    equal("direct kick passes the entry epoch", seen[0]?.accountEpoch, entry);

    const nestedId = "120363-kick-epoch-nested@g.us";
    const nested = makeSock();
    cache(nestedId, nested.meta);
    await kickCommand.execute(
      nested.sock,
      kickMsg(nestedId, ADMIN_PN),
      ["@member", "spam"],
      "",
      nested.meta,
      { nested: true, accountEpoch: entry },
    );
    equal("nested kick passes the nested rule", seen[1]?.requesterRule, "nested");
    equal("nested kick passes the entry epoch", seen[1]?.accountEpoch, entry);

    const announceId = "120363-kick-announce-epoch@g.us";
    const hung = makeSock();
    cache(announceId, hung.meta);
    let releaseAnnounce;
    let announcements = 0;
    hung.sock.sendMessage = (_jid, payload) => {
      announcements += 1;
      if (announcements === 1) {
        return new Promise((resolve) => {
          releaseAnnounce = () => resolve({ key: { id: "ann" } });
        });
      }
      hung.sent.push(payload);
      return { key: { id: `out-${announcements}` } };
    };
    const before = store.accountEpoch();
    const pending = kickCommand.execute(
      hung.sock,
      kickMsg(announceId, ADMIN_PN),
      ["@member", "spam"],
      "",
      hung.meta,
      { invokedName: "kick", accountEpoch: before },
    );
    const started = Date.now();
    while (!releaseAnnounce) {
      if (Date.now() - started > 1000) throw new Error("kick did not await the announcement");
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    store.advanceAccountEpoch();
    releaseAnnounce();
    await pending;
    equal("a kick announced across an epoch change does not remove", hung.kicks.length, 0);
  } finally {
    moderation.kickGroupMember = realKick;
  }
}

section("A-6 kick identities");
{
  const moderation = require("./src/utils/moderationAction.cjs");
  const pn = "201555000075@s.whatsapp.net";
  const lid = "201555000075@lid";
  const groupId = "120363075005@g.us";
  await permissions.grantRole(pn, "owner");
  const meta = {
    participants: [
      { id: BOT_LID, phoneNumber: BOT_PN, admin: "admin" },
      { id: lid, admin: null },
      { id: USER_LID, phoneNumber: USER_PN, admin: null },
    ],
  };
  const { sock, kicks } = makeSock({ metadata: meta });
  equal("same-digit LID is not owner-protected",
    moderation.isProtectedMember(sock, meta, [lid]), false);
  const refused = await moderation.kickGroupMember(sock, {
    groupId, targetCandidates: [USER_LID], requesterCandidates: [lid], requesterRule: "nested",
  });
  equal("same-digit LID cannot request owner kick", refused.error, "requester-not-admin");
  const removed = await moderation.kickGroupMember(sock, { groupId, targetCandidates: [lid] });
  equal("same-digit LID can be removed", removed.kicked, true);
  equal("remove call targets exact LID", kicks[0]?.users[0], lid);
  await permissions.revokeRole(pn, "owner");
}

section("prototype keys are an unknown field, not a lookup crash");
{
  const groupId = "120363-policy-proto@g.us";
  store.saveGroupSettings(groupId, { rules: "keep-proto" });
  const { sock, sent } = makeSock();
  const replyFor = async (field) => {
    sent.length = 0;
    try {
      await withLang("en", () =>
        policyCommand.execute(sock, commandMsg(groupId), ["set", field, "5"]),
      );
    } catch (error) {
      return `THREW ${error.name}: ${error.message}`;
    }
    return texts(sent).join("\n");
  };
  const unknown = await replyFor("nonsense");
  equal(
    "!group policy set __proto__ matches an unknown field",
    await replyFor("__proto__"),
    unknown,
  );
  equal(
    "!group policy set constructor matches an unknown field",
    await replyFor("constructor"),
    unknown,
  );
  equal(
    "!group policy set toString matches an unknown field",
    await replyFor("toString"),
    unknown,
  );
  ok("the unknown-field reply is the existing catalog line", unknown.includes("Unknown field"));
  equal(
    "prototype fields write no policy",
    store.getGroupSettings(groupId).moderationPolicy,
    undefined,
  );
  equal("prototype fields leave other settings", store.getGroupSettings(groupId).rules, "keep-proto");

  const marker = "levixPolicyProtoPolluted";
  delete Object.prototype[marker];
  try {
    const protoError = throws("assignPath rejects a __proto__ segment", () => {
      policyCommand.assignPath({}, `__proto__.${marker}`, 1);
    });
    equal(
      "the __proto__ rejection names the guard",
      protoError?.message,
      "Refusing a prototype path",
    );
    const constructorError = throws("assignPath rejects a constructor segment", () => {
      policyCommand.assignPath({}, `constructor.prototype.${marker}`, 1);
    });
    equal(
      "the constructor rejection names the guard",
      constructorError?.message,
      "Refusing a prototype path",
    );
    const prototypeError = throws("assignPath rejects a prototype segment", () => {
      policyCommand.assignPath({}, `flag.prototype.${marker}`, 1);
    });
    equal(
      "the prototype rejection names the guard",
      prototypeError?.message,
      "Refusing a prototype path",
    );
    const leafError = throws("assignPath rejects a __proto__ leaf", () => {
      policyCommand.assignPath({}, "flag.__proto__", 1);
    });
    equal("the leaf rejection names the guard", leafError?.message, "Refusing a prototype path");
    ok("assignPath did not pollute Object.prototype", Object.prototype[marker] === undefined);
    const inherited = {};
    policyCommand.assignPath(inherited, `toString.${marker}`, 1);
    ok(
      "an inherited key becomes an own object",
      Object.hasOwn(inherited, "toString") && inherited.toString[marker] === 1,
    );
    ok("the shared toString is untouched", Object.prototype.toString[marker] === undefined);
    const nested = {};
    policyCommand.assignPath(nested, "decay.days", 12);
    equal("assignPath still writes an INTS path", nested.decay.days, 12);
  } finally {
    delete Object.prototype[marker];
    delete Object.prototype.toString[marker];
  }
}


section("recovered offline deliveries skip anti-spam and auto-reply only");
{
  const { processMessage } = await import("../src/handlers/message.handler.js");
  const RECOVERED = Symbol.for("levix.recoveredDelivery");
  const recovered = (msg) => Object.defineProperty(msg, RECOVERED, { value: true });
  const groupId = "120363-recovered-burst@g.us";
  const { sock, meta, kicks, sent } = makeSock();
  cache(groupId, meta);
  store.saveGroupSettings(groupId, {
    antispam: { enabled: true, message_count: 2, time_window: 10, action: "KICK" },
    antilink: { enabled: true, mode: "ALL", allowed_domains: [], blocked_domains: [] },
  });
  for (let i = 0; i < 6; i++) {
    await withLang("en", () =>
      handleGroupModeration(sock, recovered(withId(groupId, `burst-${i}`, { text: "catching up" }))),
    );
  }
  equal("a recovered burst is not a flood", kicks.length, 0);
  await withLang("en", () =>
    handleGroupModeration(sock, recovered(withId(groupId, "burst-link", { text: "https://spam.example/r" }))),
  );
  ok("content moderation still applies to a recovered link", hasDelete(sent));
  for (let i = 0; i < 3; i++) {
    await withLang("en", () =>
      handleGroupModeration(sock, withId(groupId, `live-${i}`, { text: "live flood" })),
    );
  }
  equal("live anti-spam still counts", kicks.length, 1);

  const { host } = require("./src/extensions/host.cjs");
  const original = host.dispatchAutoReply;
  const replies = [];
  host.dispatchAutoReply = (_sock, msg) => {
    replies.push(msg.key.id);
    return Promise.resolve();
  };
  try {
    const dm = (id) => ({
      key: { remoteJid: USER_PN, fromMe: false, id },
      message: { conversation: "hello there" },
      pushName: "Member",
    });
    await processMessage(sock, dm("dm-live"), "hello there", store.accountEpoch());
    await processMessage(sock, recovered(dm("dm-recovered")), "hello there", store.accountEpoch());
    equal("auto-reply answers live messages only", replies.join(","), "dm-live");
  } finally {
    host.dispatchAutoReply = original;
  }
}

section("F-b52041bd16 / X-1a602bdfad: mass-mention commands are moderator-only");
{
  const allCmd = require("./src/commands/group/all.cjs");
  const tagAdminsCmd = require("./src/commands/group/tagadmins.cjs");
  equal("!all demands a group admin", allCmd.userAdminRequired, true);
  equal("!tagadmins demands a group admin", tagAdminsCmd.userAdminRequired, true);
  const { command_permissions } = require("./src/config/defaults.cjs");
  equal(
    "group all default is ADMINS_ONLY",
    command_permissions.group.sub_commands.all,
    "ADMINS_ONLY",
  );
  equal(
    "group tagadmins default is ADMINS_ONLY",
    command_permissions.group.sub_commands.tagadmins,
    "ADMINS_ONLY",
  );
}

section("F-a925281658: clearwarns clears every alias of the mentioned member");
{
  const groupId = "120363-clearwarns-alias@g.us";
  const { sock } = makeSock();
  cache(groupId, memberRoster());
  store.saveUserWarnings(groupId, USER_PN, [
    { rule: "antilink", at: Date.now(), reason: "link" },
  ]);
  store.upsertModerationFlag(groupId, USER_PN, { rule: "forbidden", at: Date.now() });
  await withLang("en", () =>
    clearwarnsCommand.execute(sock, commandMsg(groupId, { participant: ADMIN_LID, mentioned: [USER_LID] })),
  );
  equal("warnings cleared via the LID mention", store.getUserWarnings(groupId, USER_PN).length, 0);
  equal("flag cleared via the LID mention", store.listModerationFlags(groupId).length, 0);
}

section("F-e418f5e315: a reused message id stops suppressing the spam count");
{
  const groupId = "120363-spam-reuse-id@g.us";
  const { sock, kicks } = makeSock();
  cache(groupId, memberRoster());
  store.saveGroupSettings(groupId, {
    antispam: { enabled: true, message_count: 2, time_window: 30, action: "KICK" },
  });
  // One message id, replayed forever: the first copy records, the second
  // is the single redelivery allowance, and every copy past that is
  // counted as the fresh message it claims to be. The spam limit is 2, so
  // the fourth copy trips the kick.
  const replay = {
    key: { remoteJid: groupId, id: "reused-id-1", participant: USER_LID, participantAlt: USER_PN, fromMe: false },
    message: { conversation: "flood" },
    pushName: "Member",
  };
  await handleAntiSpam(sock, replay);
  await handleAntiSpam(sock, replay);
  await handleAntiSpam(sock, replay);
  equal("under the spam window, no action yet", kicks.length, 0);
  await handleAntiSpam(sock, replay);
  equal("the flood is counted and acts on the reused id", kicks.length, 1);
  equal("spam kick on reused id uses roster LID", kicks[0].users[0], USER_LID);
}

section("F-132916366a: a debt conversation without remoteJidAlt keeps its own bucket");
{
  const debt = require("./src/commands/debt.cjs");
  const makeDebtSock = () => {
    const sent = [];
    return { sent, async sendMessage(_jid, payload) { sent.push(payload); return { key: { id: `d-${sent.length}` } }; } };
  };
  const dmMsg = (jid) => ({ key: { remoteJid: jid, fromMe: false }, message: { conversation: "x" } });
  const senderA = "201555000001@s.whatsapp.net";
  const senderB = "201555000002@s.whatsapp.net";
  const sockA = makeDebtSock();
  await withLang("en", () =>
    debt.execute(sockA, dmMsg(senderA), ["add", "5", "coffee", "--from", senderA]),
  );
  equal("debt add replies", sockA.sent.length, 1);
  const listB = makeDebtSock();
  await withLang("en", () => debt.execute(listB, dmMsg(senderB), ["list"]));
  ok(
    "sender B's list does not show sender A's debt",
    !texts(listB.sent).join("\n").includes("555000001"),
  );
}

section("F-695405e8cc: the typed !stt obeys the AI kill switch");
{
  const stt = require("./src/commands/stt.cjs");
  const settings = require("./src/config/settings.cjs");
  const audioMsg = {
    key: { remoteJid: "120363-stt@g.us", fromMe: false },
    message: { audioMessage: { mimetype: "audio/ogg" } },
  };
  const sent = [];
  const audioSock = { async sendMessage(_jid, payload) { sent.push(payload); return { key: { id: "s1" } }; } };
  const original = settings.get("ai_stt_enabled");
  settings.set("ai_stt_enabled", false);
  try {
    await withLang("en", () => stt.execute(audioSock, audioMsg, [], "!stt", null, {}));
  } finally {
    settings.set("ai_stt_enabled", original);
  }
  ok(
    "typed !stt refuses while STT is off",
    texts(sent).some((text) => text.includes("Speech-to-text is turned off")),
  );
}

section("F-ef3b1159d8: a command message is still moderated");
{
  const settings = require("./src/config/settings.cjs");
  const { setCached: seedCached } = require("./src/utils/groupMetadataCache.cjs");
  const { handleIncomingMessage } = await import("../src/handlers/message.handler.js");
  const { loadCommands } = await import("../src/handlers/command.handler.js");
  await loadCommands();
  settings.set("bot_min_delay_ms", 0);
  settings.set("bot_max_delay_ms", 0);

  const groupId = "120363-cmd-mod@g.us";
  const roster = {
    subject: "Cmd group",
    participants: [
      { id: USER_LID, phoneNumber: USER_PN, admin: null },
      { id: BOT_LID, phoneNumber: BOT_PN, admin: "admin" },
    ],
  };
  seedCached(groupId, roster);
  store.saveGroupSettings(groupId, {
    antilink: { enabled: true, mode: "ALL", allowed_domains: [], blocked_domains: [] },
    warn_system: { max_warnings: 1, action: "FLAG" },
  });
  const deleted = [];
  const modSock = {
    user: { id: `${BOT_PN.split("@")[0]}:12@s.whatsapp.net`, lid: `${BOT_LID.split("@")[0]}:12@lid` },
    async sendMessage(_jid, payload) {
      if (payload && payload.delete) deleted.push(payload.delete);
      return { key: { id: `m-${deleted.length + 1}` } };
    },
    async groupMetadata() { return roster; },
    async groupParticipantsUpdate() {},
  };
  const cmdMsg = {
    key: { remoteJid: groupId, id: "cmd-mod-1", participant: USER_LID, participantAlt: USER_PN, fromMe: false },
    message: { conversation: "!ping https://spam.example/bad" },
    pushName: "Member",
  };
  await handleIncomingMessage(modSock, { type: "notify", messages: [cmdMsg] });
  ok(
    "a command message carrying a forbidden link is still moderated",
    deleted.length >= 1,
  );
}

finish();
