// Per-person, per-scope permission profiles and grants (PERMISSIONS.md step 1).
// Covers store CRUD & validation, authorize rule 5 & check order across typed
// commands, `!group <sub>`, reactions and capabilities, verified LID/PN matching,
// schema upgrade, backup round trip, and unlink cleanup.

import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { equal, finish, ok, require, section, throws, useTempDataDir } from "./harness.mjs";

useTempDataDir("levix-permission-profiles");

const { db, migrate, MIGRATIONS } = require("./src/db/db.cjs");
const store = require("./src/db/store.cjs");
const settings = require("./src/config/settings.cjs");
const runtime = require("./src/config/runtime-config.cjs");
const { primePermissions } = require("./src/utils/permissions.cjs");
const perms = await import("../src/utils/permissions.esm.js");
const { timing } = await import("../src/utils/sendBotMessage.esm.js");
const { actorFromMessage } = require("./src/capabilities/actors.cjs");
const { authorize } = require("./src/capabilities/authorize.cjs");
const { Refused } = require("./src/capabilities/errors.cjs");
const capabilities = require("./src/capabilities/index.cjs");
const profiles = require("./src/capabilities/permissionProfiles.cjs");
const { createBackup } = require("./src/backup/create.cjs");
const uploads = require("./src/backup/uploads.cjs");
const { restoreUpload } = require("./src/backup/restore.cjs");
const { activatePendingIfMatching } = require("./src/backup/activation.cjs");
const { executeCommandInvocation, getLoadedCommands, handleCommand, loadCommands } = await import(
  "../src/handlers/command.handler.js"
);

settings.set("bot_language", "en");
timing.sleep = async () => {};
await primePermissions();
await loadCommands();

const BOT_PN = "201070000099@s.whatsapp.net";
const BOT_LID = "900000000099@lid";
const MEMBER = "201070000001@s.whatsapp.net";
const MEMBER_LID = "700000000001@lid";
const FAKE_SAME_DIGIT_LID = "201070000001@lid";
const GROUP_ADMIN = "201070000002@s.whatsapp.net";
const BOT_ADMIN = "201070000003@s.whatsapp.net";
const OWNER = "201070000004@s.whatsapp.net";
const GROUP_A = "120363700000001@g.us";
const GROUP_B = "120363700000002@g.us";
const GROUP_ADMINS_ONLY = "120363700000003@g.us";
const GROUP_BOT_NOT_ADMIN = "120363700000004@g.us";

perms.grantRole(BOT_ADMIN, "admin");
perms.grantRole(OWNER, "owner");

const ROSTERS = {
  [GROUP_A]: {
    id: GROUP_A,
    subject: "Group A",
    announce: false,
    participants: [
      { id: BOT_PN, admin: "admin" },
      { id: MEMBER, admin: null },
      { id: MEMBER_LID, admin: null },
      { id: FAKE_SAME_DIGIT_LID, admin: null },
      { id: GROUP_ADMIN, admin: "admin" },
      { id: BOT_ADMIN, admin: null },
      { id: OWNER, admin: null },
    ],
  },
  [GROUP_B]: {
    id: GROUP_B,
    subject: "Group B",
    announce: false,
    participants: [
      { id: BOT_PN, admin: "admin" },
      { id: MEMBER, admin: null },
      { id: GROUP_ADMIN, admin: "admin" },
      { id: BOT_ADMIN, admin: null },
      { id: OWNER, admin: null },
    ],
  },
  [GROUP_ADMINS_ONLY]: {
    id: GROUP_ADMINS_ONLY,
    subject: "Admins Only",
    announce: true,
    participants: [
      { id: BOT_PN, admin: "admin" },
      { id: MEMBER, admin: null },
      { id: GROUP_ADMIN, admin: "admin" },
      { id: OWNER, admin: null },
    ],
  },
  [GROUP_BOT_NOT_ADMIN]: {
    id: GROUP_BOT_NOT_ADMIN,
    subject: "Bot Not Admin",
    announce: false,
    participants: [
      { id: BOT_PN, admin: null },
      { id: MEMBER, admin: null },
      { id: GROUP_ADMIN, admin: "admin" },
      { id: OWNER, admin: null },
    ],
  },
};

const sent = [];
const sock = {
  user: { id: BOT_PN, lid: BOT_LID },
  async groupMetadata(jid) {
    return ROSTERS[jid] || null;
  },
  async sendPresenceUpdate() {},
  async sendMessage(jid, content) {
    sent.push(content);
    return { key: { remoteJid: jid, id: `sent-${sent.length}` } };
  },
};

let seq = 0;
function msgFrom(senderJid, chatJid, body = "", { fromMe = false } = {}) {
  const isGroup = chatJid.endsWith("@g.us");
  return {
    key: {
      remoteJid: chatJid,
      id: `m-${++seq}`,
      fromMe,
      ...(isGroup ? { participant: senderJid } : {}),
    },
    messageTimestamp: 1_800_000_000,
    message: { conversation: body },
  };
}

// Replace command bodies with a recorder so tests exercise the real gates only.
const allCommands = [...new Set(getLoadedCommands().values())];
const groupRouter = allCommands.find((cmd) => cmd.name === "group");
const byName = new Map(allCommands.map((cmd) => [cmd.name, cmd]));
let lastRan = null;
for (const cmd of allCommands) {
  if (cmd === groupRouter) continue;
  cmd.execute = async () => {
    lastRan = cmd.__category === "group" ? `group:${cmd.name}` : cmd.name;
  };
}

async function runTyped(senderJid, chatJid, text, opts) {
  lastRan = null;
  sent.length = 0;
  await handleCommand(sock, msgFrom(senderJid, chatJid, text, opts), text);
  return { ran: lastRan, text: sent.map((item) => item.text).join(" / ") };
}

async function runReaction(senderJid, chatJid, commandName, opts) {
  lastRan = null;
  sent.length = 0;
  const command = byName.get(commandName);
  const result = await executeCommandInvocation(sock, {
    command,
    msg: msgFrom(senderJid, chatJid, "original", opts),
    args: [],
    body: "",
    isGroup: chatJid.endsWith("@g.us"),
    accountEpoch: store.accountEpoch(),
    options: { source: "reaction", senderJid, requester: { jid: senderJid } },
  });
  return { ran: lastRan, status: result?.status, reason: result?.reason };
}

capabilities.register({
  id: "test.profile.ping",
  schemaVersion: 1,
  permissionKey: "ping",
  parse: () => ({}),
  async handler() {
    return { bytes: Buffer.from("ok"), mime: "text/plain", name: "ping.txt" };
  },
});
capabilities.register({
  id: "test.profile.schedule",
  schemaVersion: 1,
  permissionKey: "schedule",
  parse: () => ({}),
  async handler() {
    return { bytes: Buffer.from("ok"), mime: "text/plain", name: "sched.txt" };
  },
});

function checkAuth(definition, { sender = MEMBER, chat = GROUP_A, fromMe = false, roster } = {}, opts = {}) {
  const actor = actorFromMessage(msgFrom(sender, chat, "", { fromMe }), sock);
  try {
    authorize(
      definition,
      {
        actor,
        chat,
        sourceChat: chat,
        source: opts.source || "text",
        sock,
        accountEpoch: store.accountEpoch(),
        authMetadata: roster !== undefined ? roster : chat.endsWith("@g.us") ? ROSTERS[chat] : null,
      },
      { effect: true, ...opts },
    );
    return { ok: true, reason: null };
  } catch (error) {
    if (error instanceof Refused) {
      return { ok: false, status: error.status, reason: error.reason, detail: error.detail || null };
    }
    throw error;
  }
}

// =========================================================================
section("store CRUD and validation");
// =========================================================================

{
  equal("empty database has no profiles", profiles.listProfiles().length, 0);
  equal("getProfile returns null when absent", profiles.getProfile(MEMBER, GROUP_A), null);
  equal("deleteProfile returns false when absent", profiles.deleteProfile(MEMBER, GROUP_A), false);

  const created = profiles.setProfile(MEMBER, GROUP_A, [
    "command:schedule",
    "command:ping",
    "command:ping",
    "action:send_elsewhere",
    "action:schedule",
    "action:ai",
  ]);
  ok("profile id is 16 hex chars", /^[0-9a-f]{16}$/.test(created.id));
  equal("person JID stored canonically", created.personJid, MEMBER);
  equal("scope stored", created.scope, GROUP_A);
  equal(
    "grants deduplicated, sorted, and action:* preserved",
    created.grants.join(","),
    "action:ai,action:schedule,action:send_elsewhere,command:ping,command:schedule",
  );

  const fetched = profiles.getProfile(MEMBER, GROUP_A);
  equal("getProfile reads stored id", fetched?.id, created.id);
  equal("getProfile reads action:* and command:* grants", fetched?.grants.join(","), created.grants.join(","));

  const priv = profiles.setProfile(MEMBER, "private", ["command:ping", "action:ai"]);
  equal("private scope accepted", priv.scope, "private");
  equal("listProfiles returns all profiles", profiles.listProfiles().length, 2);
  equal("listProfiles filters by scope", profiles.listProfiles({ scope: GROUP_A }).length, 1);
  equal("listProfiles filters by person", profiles.listProfiles({ personJid: MEMBER }).length, 2);
  equal(
    "listProfiles filters by person and scope",
    profiles.listProfiles({ personJid: MEMBER, scope: "private" })[0]?.grants.join(","),
    "action:ai,command:ping",
  );

  // Update in place keeps id and replaces grants (including empty grant list).
  const updated = profiles.setProfile(MEMBER, GROUP_A, []);
  equal("update keeps profile id", updated.id, created.id);
  equal("empty grant list is allowed", updated.grants.length, 0);
  equal("getProfile sees empty grant list", profiles.getProfile(MEMBER, GROUP_A)?.grants.length, 0);

  // Validation failures.
  for (const badScope of ["*", "all", "all_groups", "", MEMBER, "not-a-group"]) {
    const err = throws(`rejects invalid scope ${JSON.stringify(badScope)}`, () =>
      profiles.setProfile(MEMBER, badScope, ["command:ping"]),
    );
    equal(`invalid scope ${JSON.stringify(badScope)} code`, err?.code, "INVALID_SCOPE");
  }
  for (const badPerson of ["", GROUP_A, "not-a-jid", "201070000001"]) {
    const err = throws(`rejects invalid person ${JSON.stringify(badPerson)}`, () =>
      profiles.setProfile(badPerson, GROUP_A, ["command:ping"]),
    );
    equal(`invalid person ${JSON.stringify(badPerson)} code`, err?.code, "INVALID_PERSON");
  }
  for (const badGrant of [
    "ping",
    "command:doesnotexist",
    "command:group",
    "command:kick",
    "command:group:doesnotexist",
    "action:unknown",
    "action:send",
    "command:PING",
  ]) {
    const err = throws(`rejects unknown grant ${badGrant}`, () =>
      profiles.setProfile(MEMBER, GROUP_A, [badGrant]),
    );
    equal(`unknown grant ${badGrant} code`, err?.code, "UNKNOWN_GRANT");
  }
  for (const ownerOnly of ["command:perm", "command:restart", "command:status", "command:group:removeall"]) {
    const err = throws(`rejects OWNER_ONLY grant ${ownerOnly}`, () =>
      profiles.setProfile(MEMBER, GROUP_A, [ownerOnly]),
    );
    equal(`OWNER_ONLY grant ${ownerOnly} code`, err?.code, "OWNER_ONLY_GRANT");
  }

  // Runtime override to OWNER_ONLY is also rejected by store validation.
  runtime.setPermission("weather", "OWNER_ONLY");
  const runtimeErr = throws("rejects runtime-overridden OWNER_ONLY grant", () =>
    profiles.setProfile(MEMBER, GROUP_A, ["command:weather"]),
  );
  equal("runtime OWNER_ONLY code", runtimeErr?.code, "OWNER_ONLY_GRANT");
  runtime.setPermission("weather", null);

  equal("deleteProfile removes GROUP_A profile", profiles.deleteProfile(MEMBER, GROUP_A), true);
  equal("deleteProfile removes private profile", profiles.deleteProfile(MEMBER, "private"), true);
  equal("all profiles removed", profiles.listProfiles().length, 0);
}

// =========================================================================
section("no profile is unchanged (rule 6)");
// =========================================================================

equal("member runs MEMBERS ping with no profile", (await runTyped(MEMBER, GROUP_A, "!ping")).ran, "ping");
equal(
  "member refused ADMINS_OWNER schedule with no profile",
  (await runTyped(MEMBER, GROUP_A, "!schedule")).ran,
  null,
);
equal(
  "member runs !group rules with no profile",
  (await runTyped(MEMBER, GROUP_A, "!group rules")).ran,
  "group:rules",
);
equal(
  "member refused !group note with no profile",
  (await runTyped(MEMBER, GROUP_A, "!group note")).ran,
  null,
);
equal(
  "member runs ping via reaction with no profile",
  (await runReaction(MEMBER, GROUP_A, "ping")).ran,
  "ping",
);
equal(
  "member runs ping capability with no profile",
  (
    await capabilities.invoke({
      capabilityId: "test.profile.ping",
      params: {},
      source: "command",
      actor: actorFromMessage(msgFrom(MEMBER, GROUP_A), sock),
      chat: GROUP_A,
      sock,
      accountEpoch: store.accountEpoch(),
    })
  ).status,
  "ok",
);

// =========================================================================
section("profile allows listed grants and refuses unlisted ones (rule 5)");
// =========================================================================

{
  profiles.setProfile(MEMBER, GROUP_A, ["command:schedule", "command:group:note"]);

  // Typed commands: listed ADMINS_OWNER allowed, unlisted MEMBERS refused.
  equal(
    "profile allows listed ADMINS_OWNER command (typed)",
    (await runTyped(MEMBER, GROUP_A, "!schedule")).ran,
    "schedule",
  );
  const deniedPing = await runTyped(MEMBER, GROUP_A, "!ping");
  equal("profile refuses unlisted MEMBERS command (typed)", deniedPing.ran, null);
  ok("refusal has localized message", Boolean(deniedPing.text));

  // !group <sub>: listed sub-command allowed, unlisted MEMBERS sub-command refused.
  equal(
    "profile allows listed !group <sub>",
    (await runTyped(MEMBER, GROUP_A, "!group note")).ran,
    "group:note",
  );
  equal(
    "profile refuses unlisted MEMBERS !group <sub>",
    (await runTyped(MEMBER, GROUP_A, "!group rules")).ran,
    null,
  );

  // Reactions: unlisted MEMBERS command refused; listed ADMINS_OWNER command allowed.
  const deniedReact = await runReaction(MEMBER, GROUP_A, "ping");
  equal("profile refuses unlisted MEMBERS command (reaction)", deniedReact.ran, null);
  equal("reaction denial reason is permission", deniedReact.reason, "permission");
  equal(
    "profile allows listed ADMINS_OWNER command (reaction)",
    (await runReaction(MEMBER, GROUP_A, "note")).ran,
    "group:note",
  );

  // Capabilities: unlisted ping refused, listed schedule allowed.
  profiles.setProfile(MEMBER, GROUP_A, ["command:schedule"]);
  const capDenied = await capabilities.invoke({
    capabilityId: "test.profile.ping",
    params: {},
    source: "command",
    actor: actorFromMessage(msgFrom(MEMBER, GROUP_A), sock),
    chat: GROUP_A,
    sock,
    accountEpoch: store.accountEpoch(),
  });
  equal("capability refuses unlisted MEMBERS command", capDenied.status, "denied");
  equal("capability refusal reason is permission", capDenied.reason, "permission");
  const capAllowed = await capabilities.invoke({
    capabilityId: "test.profile.schedule",
    params: {},
    source: "command",
    actor: actorFromMessage(msgFrom(MEMBER, GROUP_A), sock),
    chat: GROUP_A,
    sock,
    accountEpoch: store.accountEpoch(),
  });
  equal("capability allows listed ADMINS_OWNER command", capAllowed.status, "ok");

  // Empty profile denies everything including MEMBERS.
  profiles.setProfile(MEMBER, GROUP_A, []);
  equal("empty profile refuses MEMBERS ping", (await runTyped(MEMBER, GROUP_A, "!ping")).ran, null);
  equal("empty profile refuses schedule", (await runTyped(MEMBER, GROUP_A, "!schedule")).ran, null);

  // Group admin or bot admin with a restrictive profile is also bounded by its grants.
  profiles.setProfile(GROUP_ADMIN, GROUP_A, ["command:ping"]);
  equal("group admin with profile runs listed ping", (await runTyped(GROUP_ADMIN, GROUP_A, "!ping")).ran, "ping");
  equal(
    "group admin with profile refused unlisted schedule",
    (await runTyped(GROUP_ADMIN, GROUP_A, "!schedule")).ran,
    null,
  );
  profiles.setProfile(BOT_ADMIN, GROUP_A, ["command:ping"]);
  equal(
    "bot admin with profile refused unlisted schedule",
    (await runTyped(BOT_ADMIN, GROUP_A, "!schedule")).ran,
    null,
  );

  // Other group and private chat are unaffected by GROUP_A profile.
  equal("other group unaffected: MEMBER still runs ping in GROUP_B", (await runTyped(MEMBER, GROUP_B, "!ping")).ran, "ping");
  equal(
    "other group unaffected: MEMBER still refused schedule in GROUP_B",
    (await runTyped(MEMBER, GROUP_B, "!schedule")).ran,
    null,
  );
  equal(
    "private chat unaffected: MEMBER still runs ping in private",
    (await runTyped(MEMBER, MEMBER, "!ping")).ran,
    "ping",
  );

  // Private scope profile affects private chat only.
  profiles.setProfile(MEMBER, "private", ["command:schedule"]);
  equal(
    "private profile allows listed schedule in private",
    (await runTyped(MEMBER, MEMBER, "!schedule")).ran,
    "schedule",
  );
  equal(
    "private profile refuses unlisted ping in private",
    (await runTyped(MEMBER, MEMBER, "!ping")).ran,
    null,
  );
  equal(
    "private profile does not affect GROUP_B",
    (await runTyped(MEMBER, GROUP_B, "!ping")).ran,
    "ping",
  );

  profiles.deleteProfile(MEMBER, GROUP_A);
  profiles.deleteProfile(MEMBER, "private");
  profiles.deleteProfile(GROUP_ADMIN, GROUP_A);
  profiles.deleteProfile(BOT_ADMIN, GROUP_A);
}

// =========================================================================
section("check order: owner (1), disabled (2), WhatsApp/admin (3), OWNER_ONLY (4)");
// =========================================================================

{
  // Rule 1: Owner ignores profiles (even an empty profile).
  profiles.setProfile(OWNER, GROUP_A, []);
  profiles.setProfile(BOT_PN, GROUP_A, []);
  equal("owner ignores empty profile for ping", (await runTyped(OWNER, GROUP_A, "!ping")).ran, "ping");
  equal("owner ignores empty profile for OWNER_ONLY perm", (await runTyped(OWNER, GROUP_A, "!perm")).ran, "perm");
  equal(
    "linked account ignores empty profile",
    (await runTyped(BOT_PN, GROUP_A, "!ping", { fromMe: true })).ran,
    "ping",
  );

  // Rule 2: Disabled command stays off even when granted.
  profiles.setProfile(MEMBER, GROUP_A, ["command:ping"]);
  runtime.setEnabled("ping", false);
  const disabledCheck = checkAuth({ permissionKey: "ping", chat: "all" });
  equal("disabled command refused despite grant (status)", disabledCheck.status, "disabled");
  equal("disabled command refused despite grant (reason)", disabledCheck.reason, "disabled");
  runtime.setEnabled("ping", true);

  // Rule 3: Grant does NOT replace group-admin or bot-admin or admins-only requirement.
  profiles.setProfile(MEMBER, GROUP_A, ["command:group:kick", "command:mod"]);
  const memberKick = checkAuth({
    permissionKey: "group:kick",
    chat: "group",
    userAdminRequired: true,
    botAdminRequired: true,
  });
  equal("member with group:kick grant still fails userAdminRequired", memberKick.reason, "admin");
  equal(
    "member with group:kick grant refused via !group kick",
    (await runTyped(MEMBER, GROUP_A, "!group kick")).ran,
    null,
  );
  equal(
    "member with group:kick grant refused via reaction",
    (await runReaction(MEMBER, GROUP_A, "kick")).reason,
    "admin",
  );
  equal(
    "member with mod grant still fails userAdminRequired",
    checkAuth({ permissionKey: "mod", chat: "group", userAdminRequired: true }).reason,
    "admin",
  );

  profiles.setProfile(GROUP_ADMIN, GROUP_BOT_NOT_ADMIN, ["command:group:kick"]);
  const botNotAdminKick = checkAuth(
    {
      permissionKey: "group:kick",
      chat: "group",
      userAdminRequired: true,
      botAdminRequired: true,
    },
    { sender: GROUP_ADMIN, chat: GROUP_BOT_NOT_ADMIN },
  );
  equal(
    "group admin with group:kick grant still fails botAdminRequired when bot is not admin",
    botNotAdminKick.reason,
    "botAdmin",
  );

  profiles.setProfile(MEMBER, GROUP_ADMINS_ONLY, ["command:ping"]);
  const announceDenied = checkAuth(
    { permissionKey: "ping", chat: "all" },
    { sender: MEMBER, chat: GROUP_ADMINS_ONLY },
  );
  equal("grant does not bypass admins-only group", announceDenied.reason, "adminsOnly");

  // Rule 4: OWNER_ONLY cannot be granted — even if tampered in SQLite or raised later.
  const memberProfile = profiles.setProfile(MEMBER, GROUP_A, ["command:ping"]);
  db.prepare("INSERT INTO permission_grants (profile_id, grant_name) VALUES (?, ?)").run(
    memberProfile.id,
    "command:perm",
  );
  equal(
    "direct DB tampered OWNER_ONLY grant is still refused by authorize",
    checkAuth({ permissionKey: "perm", chat: "all" }).reason,
    "permission",
  );
  runtime.setPermission("ping", "OWNER_ONLY");
  equal(
    "command raised to OWNER_ONLY after granting is refused by authorize",
    checkAuth({ permissionKey: "ping", chat: "all" }).reason,
    "permission",
  );
  runtime.setPermission("ping", null);

  profiles.deleteProfile(OWNER, GROUP_A);
  profiles.deleteProfile(BOT_PN, GROUP_A);
  profiles.deleteProfile(MEMBER, GROUP_A);
  profiles.deleteProfile(GROUP_ADMIN, GROUP_BOT_NOT_ADMIN);
  profiles.deleteProfile(MEMBER, GROUP_ADMINS_ONLY);
}

// =========================================================================
section("LID/PN match only through a verified mapping");
// =========================================================================

{
  profiles.setProfile(MEMBER, GROUP_A, ["command:schedule"]);

  // Unmapped same-digit LID must NOT match PN profile.
  equal(
    "same-digit unmapped LID does not match PN in getProfile",
    profiles.getProfile(FAKE_SAME_DIGIT_LID, GROUP_A),
    null,
  );
  equal(
    "same-digit unmapped LID does not inherit PN schedule grant",
    checkAuth({ permissionKey: "schedule", chat: "all" }, { sender: FAKE_SAME_DIGIT_LID }).reason,
    "permission",
  );
  equal(
    "same-digit unmapped LID still gets Rule 6 for MEMBERS ping",
    checkAuth({ permissionKey: "ping", chat: "all" }, { sender: FAKE_SAME_DIGIT_LID }).ok,
    true,
  );

  // Unverified user_metadata.user_lid column must NOT join IDs.
  store.saveUserMetadata({ jid: MEMBER, lid: MEMBER_LID, displayName: "Member" });
  equal(
    "unverified user_metadata.user_lid does not match in getProfile",
    profiles.getProfile(MEMBER_LID, GROUP_A),
    null,
  );
  equal(
    "unverified user_metadata.user_lid does not inherit PN schedule grant",
    checkAuth({ permissionKey: "schedule", chat: "all" }, { sender: MEMBER_LID }).reason,
    "permission",
  );

  // Unverified roster participant pairing must NOT join IDs for profiles.
  const unverifiedRoster = {
    id: GROUP_A,
    announce: false,
    participants: [
      { id: BOT_PN, admin: "admin" },
      { id: MEMBER_LID, phoneNumber: MEMBER, admin: null },
    ],
  };
  equal(
    "unverified roster phoneNumber does not join LID to PN profile",
    checkAuth(
      { permissionKey: "schedule", chat: "all" },
      { sender: MEMBER_LID, roster: unverifiedRoster },
    ).reason,
    "permission",
  );

  // Now store a verified lid_mapping row: both directions match.
  store.storeLidPnMapping(MEMBER_LID, MEMBER);
  equal(
    "verified LID matches PN profile in getProfile",
    profiles.getProfile(MEMBER_LID, GROUP_A)?.grants.join(","),
    "command:schedule",
  );
  equal(
    "verified LID inherits PN schedule grant in authorize",
    checkAuth({ permissionKey: "schedule", chat: "all" }, { sender: MEMBER_LID }).ok,
    true,
  );
  equal(
    "verified LID is also restricted on unlisted MEMBERS ping",
    checkAuth({ permissionKey: "ping", chat: "all" }, { sender: MEMBER_LID }).reason,
    "permission",
  );

  // Reverse direction: store profile under LID, access from PN.
  profiles.deleteProfile(MEMBER_LID, GROUP_A);
  equal("deleteProfile via verified LID removed PN profile", profiles.getProfile(MEMBER, GROUP_A), null);
  profiles.setProfile(MEMBER_LID, GROUP_A, ["command:group:warns"]);
  equal(
    "verified PN matches LID profile in getProfile",
    profiles.getProfile(MEMBER, GROUP_A)?.grants.join(","),
    "command:group:warns",
  );
  equal(
    "verified PN uses LID profile in authorize",
    checkAuth({ permissionKey: "group:warns", chat: "group" }, { sender: MEMBER }).ok,
    true,
  );
  equal(
    "verified PN refused unlisted ping by LID profile",
    checkAuth({ permissionKey: "ping", chat: "all" }, { sender: MEMBER }).reason,
    "permission",
  );

  // Pre-mapping duplicate rows fail closed (intersection of grants).
  const OTHER_PN = "201070000055@s.whatsapp.net";
  const OTHER_LID = "700000000055@lid";
  profiles.setProfile(OTHER_PN, GROUP_A, ["command:ping", "command:schedule"]);
  profiles.setProfile(OTHER_LID, GROUP_A, ["command:schedule", "command:weather"]);
  store.storeLidPnMapping(OTHER_LID, OTHER_PN);
  equal(
    "pre-mapping duplicate profiles intersect grants (fail-closed)",
    profiles.getProfile(OTHER_PN, GROUP_A)?.grants.join(","),
    "command:schedule",
  );
  profiles.setProfile(OTHER_PN, GROUP_A, ["command:ping"]);
  equal(
    "setProfile consolidates duplicate alias rows in the same scope",
    db
      .prepare(
        "SELECT COUNT(*) AS n FROM permission_profiles WHERE scope = ? AND person_jid IN (?, ?)",
      )
      .get(GROUP_A, OTHER_PN, OTHER_LID).n,
    1,
  );

  profiles.deleteProfile(MEMBER_LID, GROUP_A);
  profiles.deleteProfile(OTHER_PN, GROUP_A);
}

// =========================================================================
section("upgrade from previous schema (v15) keeps data");
// =========================================================================

{
  const file = join(mkdtempSync(join(tmpdir(), "levix-perm-mig-")), "v15.db");
  const scratch = new DatabaseSync(file);
  scratch.exec("PRAGMA journal_mode = WAL");
  scratch.exec("PRAGMA foreign_keys = ON");
  migrate(scratch, MIGRATIONS.slice(0, 15));
  scratch
    .prepare("INSERT INTO notes (group_id, keyword, note_text) VALUES (?, ?, ?)")
    .run(GROUP_A, "rules", "be kind");
  migrate(scratch);
  equal("migrated to latest version", scratch.prepare("PRAGMA user_version").get().user_version, MIGRATIONS.length);
  equal(
    "existing note survives upgrade",
    scratch.prepare("SELECT note_text FROM notes WHERE group_id = ? AND keyword = ?").get(GROUP_A, "rules").note_text,
    "be kind",
  );
  scratch
    .prepare(
      "INSERT INTO permission_profiles (id, person_jid, scope, created_at, updated_at) VALUES (?, ?, ?, 1, 1)",
    )
    .run("1".repeat(16), MEMBER, GROUP_A);
  scratch
    .prepare("INSERT INTO permission_grants (profile_id, grant_name) VALUES (?, ?)")
    .run("1".repeat(16), "action:send_elsewhere");
  equal(
    "new tables accept profile and grant rows",
    scratch.prepare("SELECT grant_name FROM permission_grants WHERE profile_id = ?").get("1".repeat(16)).grant_name,
    "action:send_elsewhere",
  );
  scratch.close();
}

// =========================================================================
section("backup round trip");
// =========================================================================

{
  const kdf = { N: 32768, r: 8, p: 1 };
  const password = "permission-backup-password-123";
  store.authWrite(
    "creds",
    JSON.stringify({
      me: { id: `${BOT_PN.split("@")[0]}:4@s.whatsapp.net`, lid: `${BOT_LID.split("@")[0]}:4@lid` },
      account: { key: 1 },
      registered: false,
    }),
  );
  profiles.setProfile(MEMBER, GROUP_A, ["command:schedule", "action:send_elsewhere"]);
  profiles.setProfile(MEMBER, "private", ["command:ping", "action:ai"]);

  const exported = await createBackup({ password, kdf });
  ok("backup archive created", Boolean(exported.path));

  // Clear local profiles before restoring to prove round trip restores them.
  store.clearPermissionProfiles();
  equal("profiles cleared before restore", profiles.listProfiles().length, 0);

  const bytes = readFileSync(exported.path);
  const req = Object.assign(
    (async function* () {
      yield bytes;
    })(),
    { headers: { "content-length": String(bytes.length) } },
  );
  const upload = await uploads.receiveUpload(req);
  await restoreUpload(upload.uploadId, password, undefined, { confirmDestructive: true });
  const activated = activatePendingIfMatching();
  equal("matching account activated restored backup", activated, true);

  equal("restored group profile grants match", profiles.getProfile(MEMBER, GROUP_A)?.grants.join(","), "action:send_elsewhere,command:schedule");
  equal("restored private profile grants match", profiles.getProfile(MEMBER, "private")?.grants.join(","), "action:ai,command:ping");
  equal(
    "restored profile enforced by authorize (listed schedule allowed)",
    checkAuth({ permissionKey: "schedule", chat: "all" }, { sender: MEMBER, chat: GROUP_A }).ok,
    true,
  );
  equal(
    "restored profile enforced by authorize (unlisted ping refused)",
    checkAuth({ permissionKey: "ping", chat: "all" }, { sender: MEMBER, chat: GROUP_A }).reason,
    "permission",
  );
}

// =========================================================================
section("unlink clears profiles and grants");
// =========================================================================

ok("profiles exist before unlink", profiles.listProfiles().length > 0);
store.clearWhatsAppDirectory();
equal("unlink clears permission_profiles", profiles.listProfiles().length, 0);
equal(
  "unlink clears permission_grants",
  db.prepare("SELECT COUNT(*) AS n FROM permission_grants").get().n,
  0,
);
equal(
  "after unlink, member returns to Rule 6 (ping allowed)",
  checkAuth({ permissionKey: "ping", chat: "all" }, { sender: MEMBER, chat: GROUP_A }).ok,
  true,
);
equal(
  "after unlink, member returns to Rule 6 (schedule refused)",
  checkAuth({ permissionKey: "schedule", chat: "all" }, { sender: MEMBER, chat: GROUP_A }).reason,
  "permission",
);

finish();
