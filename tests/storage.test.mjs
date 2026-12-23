// Every read and write the bot performs, against a real SQLite file.
//
// Ported from the migration's verification run — the same assertions, now
// runnable with `npm test`. Covers the storage API, the settings layer, the
// command table and the generated secrets.

import { equal, finish, ok, require, section, useTempDataDir } from "./harness.mjs";

useTempDataDir("levix-storage");

const store = require("./src/db/store.cjs");
const settings = require("./src/config/settings.cjs");
const secrets = require("./src/config/secrets.cjs");
const runtime = require("./src/config/runtime-config.cjs");

section("bot settings: strings, numbers, objects, arrays");
store.saveBotSetting("k:str", "hello");
store.saveBotSetting("k:num", 42);
store.saveBotSetting("k:obj", { a: 1, b: ["x"] });
store.saveBotSetting("k:arr", ["a", "b"]);
ok("string", store.getBotSetting("k:str") === "hello");
ok("number", store.getBotSetting("k:num") === 42);
ok("object", store.getBotSetting("k:obj").b[0] === "x");
ok("array", store.getBotSetting("k:arr").length === 2);
ok("default", store.getBotSetting("k:missing", "fb") === "fb");
store.deleteBotSetting("k:str");
ok("deleted", store.getBotSetting("k:str", null) === null);

section("group settings");
store.saveGroupSettings("g1@g.us", { antilink: true, warnLimit: 3 });
ok("group read", store.getGroupSettings("g1@g.us").antilink === true);
ok("group empty", Object.keys(store.getGroupSettings("nope@g.us")).length === 0);
ok("group count", store.countGroups() === 1);
ok("group all", store.getAllGroupSettings()[0].settings.warnLimit === 3);
// mutating what we got back must not leak into storage
const gs = store.getGroupSettings("g1@g.us");
gs.antilink = false;
ok("group copy", store.getGroupSettings("g1@g.us").antilink === true);

section("warnings");
store.saveUserWarnings("g1@g.us", "u1@s.whatsapp.net", [{ reason: "spam" }]);
ok("warn read", store.getUserWarnings("g1@g.us", "u1@s.whatsapp.net")[0].reason === "spam");
ok("warn count", store.countWarnings() === 1);
ok("warn all", store.getAllWarnings()[0].user_id === "u1@s.whatsapp.net");
store.clearUserWarnings("g1@g.us", "u1@s.whatsapp.net");
ok("warn cleared", store.getUserWarnings("g1@g.us", "u1@s.whatsapp.net").length === 0);

section("warnings LID/PN aliases");
store.storeLidPnMapping("555@lid", "201555555555@s.whatsapp.net");
store.saveUserWarnings("g2@g.us", "555@lid", [
  { reason: "link", date: "2020-01-01T00:00:00.000Z", by: "admin" },
]);
equal(
  "read via phone JID finds the LID warning",
  store.getUserWarnings("g2@g.us", "201555555555@s.whatsapp.net").length,
  1,
);
store.saveUserWarnings("g2@g.us", "201555555555@s.whatsapp.net", [
  { reason: "link", date: "2020-01-01T00:00:00.000Z", by: "admin" },
  { reason: "spam", date: "2020-01-02T00:00:00.000Z", by: "admin" },
]);
equal(
  "canonical row is the phone JID",
  store.getAllWarnings().find((row) => row.group_id === "g2@g.us")?.user_id,
  "201555555555@s.whatsapp.net",
);
equal(
  "LID row is collapsed on save",
  store.getAllWarnings().filter((row) => row.user_id === "555@lid").length,
  0,
);
store.saveUserWarnings("g3@g.us", "201555555555@s.whatsapp.net", [{ reason: "other" }]);
equal("warnings stay per group", store.getUserWarnings("g2@g.us", "555@lid").length, 2);
equal("the other group is separate", store.getUserWarnings("g3@g.us", "555@lid").length, 1);
store.clearUserWarnings("g2@g.us", "555@lid");
equal(
  "clear via LID wipes the phone-JID row",
  store.getUserWarnings("g2@g.us", "201555555555@s.whatsapp.net").length,
  0,
);

section("two lids of one phone share one warning ledger");
{
  const phone = "201777777777@s.whatsapp.net";
  const lidA = "7771@lid";
  const lidB = "7772@lid";
  const groupId = "g-two-lids@g.us";
  store.saveUserWarnings(groupId, lidA, [
    { reason: "first", date: "2020-01-01T00:00:00.000Z", by: "admin", messageId: "lid-a-1" },
  ]);
  store.storeLidPnMapping(lidA, phone);
  store.storeLidPnMapping(lidB, phone);
  equal(
    "the second lid reads the first lid's warning",
    store.getUserWarnings(groupId, lidB).length,
    1,
  );
  const merged = store.getUserWarnings(groupId, lidB);
  store.saveUserWarnings(groupId, lidB, [
    ...merged,
    { reason: "second", date: "2020-01-02T00:00:00.000Z", by: "admin", messageId: "lid-b-2" },
  ]);
  const rows = store.getAllWarnings().filter((row) => row.group_id === groupId);
  equal("a later save keeps one ledger", rows.length, 1);
  equal("the ledger is the phone number", rows[0].user_id, phone);
  equal("both warnings are visible from the first lid", store.getUserWarnings(groupId, lidA).length, 2);
  store.clearUserWarnings(groupId, lidB);
  equal("clear through the second lid removes the first", store.getUserWarnings(groupId, lidA).length, 0);
  equal("clear through the second lid removes the phone row", store.getUserWarnings(groupId, phone).length, 0);
}

section("warning dedup uses the message id");
{
  const groupId = "g-warn-dedup@g.us";
  const userId = "201888888888@s.whatsapp.net";
  const same = { reason: "spam", by: "admin", date: "2020-01-01T00:00:00.000Z" };
  store.saveUserWarnings(groupId, userId, [
    { ...same, messageId: "m-a" },
    { ...same, messageId: "m-b" },
    { ...same },
  ]);
  equal(
    "different message ids with the same tuple stay separate",
    store.getUserWarnings(groupId, userId).length,
    3,
  );
  store.saveUserWarnings(groupId, userId, [
    { ...same, messageId: "m-a", reason: "spam" },
    { ...same, messageId: "m-a", reason: "other" },
  ]);
  equal("the same message id collapses to one warning", store.getUserWarnings(groupId, userId).length, 1);
  store.saveUserWarnings(groupId, userId, [{ ...same }, { ...same }]);
  equal(
    "events without an id still collapse on the legacy tuple",
    store.getUserWarnings(groupId, userId).length,
    1,
  );
}

section("todos / notes");
store.saveUserTodos("u1", [{ text: "buy milk" }]);
ok("todo", store.getUserTodos("u1")[0].text === "buy milk");
ok("todo all", store.getAllTodos().length === 1);
store.saveNote("g1@g.us", "rules", "be nice");
store.saveNote("g1@g.us", "rules", "be nicer");
ok("note upsert", store.getNote("g1@g.us", "rules") === "be nicer");
ok("note list", store.getAllNotes("g1@g.us").join() === "rules");
ok("note flat", store.getAllNotesFlat()[0].keyword === "rules");
ok("note delete", store.deleteNote("g1@g.us", "rules") === true);
ok("note delete again", store.deleteNote("g1@g.us", "rules") === false);

section("qr");
store.saveQrCode("QR1");
ok("qr", store.getQrCode() === "QR1");
store.saveQrCode("QR2");
ok("qr replace", store.getQrCode() === "QR2");
store.deleteQrCode();
ok("qr gone", store.getQrCode() === null);

section("lid mapping");
// The LID/PN warnings fixture above stores one mapping. This section's
// original "lid all" check is the whole table after the two rows below.
store.clearLidMappings();
store.storeLidPnMappings([
  { lid: "111@lid", pn: "201111111111@s.whatsapp.net", deviceIndex: 0 },
  { lid: "222@lid", pn: "202222222222@s.whatsapp.net" },
]);
ok("lid->pn", store.getPnForLid("111@lid") === "201111111111@s.whatsapp.net");
ok("pn->lid", store.getLidForPn("202222222222@s.whatsapp.net") === "222@lid");
ok("lids bulk", store.getLidsForPns(["201111111111@s.whatsapp.net"]).size === 1);
ok("lid all", store.getAllLidMappings().length === 2);
store.storeLidPnMapping("333@lid", "203333333333@s.whatsapp.net");
store.storeLidPnMapping("444@lid", "203333333333:4@s.whatsapp.net");
store.storeLidPnMapping("555:9@lid", "203333333333@s.whatsapp.net");
equal(
  "every lid stored for one phone",
  store.getLidsForPn("203333333333@s.whatsapp.net").sort().join(),
  "333@lid,444@lid,555:9@lid",
);
equal(
  "a device-suffixed phone matches only that stored row",
  store.getLidsForPn("203333333333:4@s.whatsapp.net").join(),
  "444@lid",
);
ok("an unknown phone has no lids", store.getLidsForPn("209000000000@s.whatsapp.net").length === 0);

section("users & roles: the four-step lookup");
store.saveUserMetadata({
  jid: "201234567890@s.whatsapp.net",
  lid: "999@lid",
  phone: "201234567890",
  displayName: "Abdo",
});
ok("user by jid", store.getUserMetadata("201234567890@s.whatsapp.net").displayName === "Abdo");
ok("user by lid", store.getUserMetadata("999@lid").jid === "201234567890@s.whatsapp.net");
ok("user by phone", store.getUserMetadata("201234567890").jid === "201234567890@s.whatsapp.net");
ok(
  "user by device suffix",
  store.getUserMetadata("201234567890:12@s.whatsapp.net")?.jid === "201234567890@s.whatsapp.net",
);
ok("user unknown", store.getUserMetadata("000@s.whatsapp.net") === null);

store.setUserRole("201234567890", "owner", true);
ok("owner set", store.isUserOwner("201234567890@s.whatsapp.net") === true);
// the regression that demoted owners: a plain message write must not clear it
store.saveUserMetadata({ jid: "201234567890@s.whatsapp.net" });
ok("owner survives a metadata write", store.isUserOwner("201234567890") === true);
ok("display name survives", store.getUserMetadata("201234567890").displayName === "Abdo");
ok("lid survives", store.getUserMetadata("201234567890").lid === "999@lid");
store.setUserRole("201234567890", "admin", true);
ok("admin set", store.isUserBotAdmin("201234567890") === true);
ok("owner still set", store.isUserOwner("201234567890") === true);
store.setUserRole("201234567890", "owner", false);
ok("owner revoked", store.isUserOwner("201234567890") === false);
ok("admin kept", store.isUserBotAdmin("201234567890") === true);
ok("owners list", store.getAllOwners().length === 0);
ok("admins list", store.getAllBotAdmins().length === 1);
store.setUserRole("2099999999", "owner", true);
ok("role creates user", store.getUserMetadata("2099999999").jid === "2099999999@s.whatsapp.net");
const before = store.getUserMetadata("201234567890").lastSeen;
store.updateUserLastSeen("201234567890@s.whatsapp.net");
ok("last seen", store.getUserMetadata("201234567890").lastSeen >= before);
ok("user count", store.countUsers() === 2);

section("forward scores");
ok("forward 1", store.incrementForwardScore("m1", "g1@g.us", "u1") === 1);
ok("forward 2", store.incrementForwardScore("m1", "g1@g.us", "u1") === 2);
ok("forward read", store.getForwardScore("m1").count === 2);
store.incrementForwardScore("m2", "g1@g.us", "u2");
ok("forward top", store.getTopForwardedMessages("g1@g.us")[0].message_id === "m1");
ok("forward missing", store.getForwardScore("nope") === null);

section("debts");
const d = store.addDebt({
  groupId: "g1@g.us",
  debtorId: "u1",
  creditorId: "u2",
  amount: 50,
  description: "lunch",
});
ok("debt id", Number.isInteger(d.id));
ok("debt read", store.getDebt(d.id).amount === 50);
ok("debt bool", store.getDebt(d.id).settled === false);
ok("debt list", store.listDebts("g1@g.us").length === 1);
ok("debt settled list", store.listDebts("g1@g.us", { settled: true }).length === 0);
ok("debt count", store.countDebts(false) === 1);
ok("debt recent", store.getRecentDebts()[0].id === d.id);
ok("debt delete", store.deleteDebt(d.id) === true);
ok("debt delete again", store.deleteDebt(d.id) === false);

section("schedules");
store.saveSchedule({
  id: "j1",
  type: "once",
  targetJid: "g1@g.us",
  message: "hi",
  date: "2030-01-01T00:00:00.000Z",
  status: "pending",
  creatorJid: "u1",
});
store.saveSchedule({
  id: "j2",
  type: "recurring",
  targetJid: "g1@g.us",
  message: "daily",
  cronString: "0 9 * * *",
  status: "active",
});
ok("schedules", store.getSchedules().length === 2);
ok("schedule shape", store.getSchedule("j2").cronString === "0 9 * * *");
store.setScheduleStatus("j1", "sent");
ok("schedule status", store.getSchedule("j1").status === "sent");
store.setScheduleDelivery("j2", "failed", 123456, "offline");
equal("schedule delivery status", store.getSchedule("j2").lastDeliveryStatus, "failed");
equal("schedule delivery time", store.getSchedule("j2").lastRunAt, 123456);
equal("schedule delivery error", store.getSchedule("j2").lastError, "offline");
ok("schedule delete", store.deleteSchedule("j1") === true);
ok("schedule count", store.countSchedules() === 1);

section("ai history");
store.saveChatHistory("chat1", [{ role: "user", parts: [{ text: "hi" }] }]);
ok("history", store.getChatHistory("chat1")[0].parts[0].text === "hi");
ok("history empty", store.getChatHistory("nope").length === 0);
ok("history delete", store.deleteChatHistory("chat1") === true);
store.saveChatHistory("a", [1]);
store.saveChatHistory("b", [2]);
store.deleteAllChatHistories();
ok("history wiped", store.getChatHistory("a").length === 0);

section("baileys auth");
ok("no creds yet", store.hasCredentials() === false);
store.authWrite("creds", '{"me":1}');
ok("has creds", store.hasCredentials() === true);
ok("auth read", store.authRead("creds") === '{"me":1}');

section("secrets at rest");
{
  const vault = require("./src/config/vault.cjs");
  const { q } = require("./src/db/db.cjs");
  const fs = require("node:fs");

  store.authWrite("creds", '{"pretend":"session-secret-xyz"}');
  equal("callers still see plaintext session JSON", store.authRead("creds"), '{"pretend":"session-secret-xyz"}');
  const rawCreds = q("SELECT value FROM baileys_auth WHERE key = ?").get("creds").value;
  ok("whatsapp session is sealed in sqlite", vault.isSealed(rawCreds));
  ok("session plaintext is not in sqlite", !String(rawCreds).includes("session-secret-xyz"));

  settings.set("gemini_api_key", "AIzaSy-test-key-not-real");
  equal("settings.get returns the api key", settings.get("gemini_api_key"), "AIzaSy-test-key-not-real");
  const rawKey = store.getBotSetting("setting:gemini_api_key");
  ok("api key is sealed in sqlite", vault.isSealed(rawKey));
  ok("api key plaintext is not in sqlite", !String(rawKey).includes("AIzaSy-test-key-not-real"));
  equal(
    "describe() never returns the api key",
    settings.describe().find((s) => s.key === "gemini_api_key")?.value,
    null,
  );

  q("INSERT INTO baileys_auth (key, value) VALUES (?, ?)").run("legacy", "plain-legacy-creds");
  store.migrateSecretsAtRest();
  ok(
    "legacy session rows are sealed on migrate",
    vault.isSealed(q("SELECT value FROM baileys_auth WHERE key = ?").get("legacy").value),
  );
  equal("legacy session still reads", store.authRead("legacy"), "plain-legacy-creds");

  const keyStat = fs.statSync(vault.keyPath());
  ok("encryption key is not world-readable", (keyStat.mode & 0o077) === 0);
  ok("encryption key is not stored in the database", store.getBotSetting("levix.key", null) === null);

  store.authRemove("legacy");
  settings.set("gemini_api_key", "");
}
store.authRemove("creds");
ok("auth removed", store.authRead("creds") === null);
store.authWrite("x", "1");
store.authClearAll();
ok("auth cleared", store.authRead("x") === null);

store.authWrite("creds", JSON.stringify({ me: { id: "2010@s.whatsapp.net" }, registered: true }));
ok("paired session is recognized", store.isPairedSession() === true);
store.authWrite("creds", JSON.stringify({ me: { id: "2010@s.whatsapp.net" }, registered: false }));
ok("unfinished pairing is not a linked session", store.isPairedSession() === false);
store.authWrite(
  "creds",
  JSON.stringify({ me: { id: "2010@s.whatsapp.net" }, account: { details: "x" }, registered: false }),
);
ok("a QR-linked session (registered false, account set) is a linked session", store.isPairedSession() === true);
store.authClearAll();

store.saveUserMetadata({ jid: "123@lid", phone: "201012345678", displayName: "Ali" });
store.storeLidPnMapping("123@lid", "201012345678");
const peer = store.describePeer("123@lid");
equal("LID peer shows the phone", peer.phone, "+201012345678");
equal("LID peer uses the display name", peer.label, "Ali");
equal("LID peer exposes the push name", peer.pushName, "Ali");
equal("LID peer has no saved name yet", peer.savedName, null);

section("saved-name precedence over push name");
{
  store.saveUserMetadata({
    jid: "201098765432@s.whatsapp.net",
    lid: "888@lid",
    phone: "201098765432",
    displayName: "CoolGuy",
    savedName: "Mona Hassan",
  });
  store.storeLidPnMapping("888@lid", "201098765432@s.whatsapp.net");

  const byPn = store.describePeer("201098765432@s.whatsapp.net");
  const byLid = store.describePeer("888@lid");
  equal("saved name beats push name", byPn.label, "Mona Hassan");
  equal("saved name field", byPn.savedName, "Mona Hassan");
  equal("push name field stays separate", byPn.pushName, "CoolGuy");
  equal("phone is always present", byPn.phone, "+201098765432");
  equal("LID and PN share one label", byLid.label, "Mona Hassan");
  equal("LID lookup shows the same phone", byLid.phone, "+201098765432");
  ok("the label is not a LID", !byLid.label.includes("@") && !byLid.label.includes("lid"));
  ok("the label is not a JID", !byPn.label.includes("@"));

  store.saveUserMetadata({
    jid: "201098765432@s.whatsapp.net",
    displayName: "NewPush",
  });
  equal(
    "push name never overwrites saved name",
    store.getUserMetadata("201098765432@s.whatsapp.net").savedName,
    "Mona Hassan",
  );
  equal(
    "push name still updates",
    store.getUserMetadata("201098765432@s.whatsapp.net").displayName,
    "NewPush",
  );

  const before = store.getAllUsers().length;
  store.applyContactRecord({
    id: "888@lid",
    name: "Mona Hassan",
    notify: "CoolGuy",
    phoneNumber: "201098765432@s.whatsapp.net",
  });
  equal("LID and PN of one person stay one row", store.getAllUsers().length, before);
  equal(
    "contact.name is stored as saved name",
    store.getUserMetadata("201098765432").savedName,
    "Mona Hassan",
  );

  store.applyContactRecord({
    id: "201098765432@s.whatsapp.net",
    notify: "ShouldNotBecomeSaved",
  });
  equal(
    "notify does not overwrite saved name",
    store.getUserMetadata("201098765432").savedName,
    "Mona Hassan",
  );
  equal(
    "notify updates the push name",
    store.getUserMetadata("201098765432").displayName,
    "ShouldNotBecomeSaved",
  );

  store.saveUserMetadata({ jid: "123456789012345@lid" });
  const lidOnly = store.describePeer("123456789012345@lid");
  equal("a LID with no names is labelled Contact", lidOnly.label, "Contact");
  equal("a LID with no mapping has no phone", lidOnly.phone, null);
  ok("no LID digits leak into the label", !lidOnly.label.includes("123456789012345"));

  store.rememberSavedName("201011122233@s.whatsapp.net", "Picked Name");
  equal(
    "picked contact name is stored when none exists",
    store.getUserMetadata("201011122233").savedName,
    "Picked Name",
  );
  store.rememberSavedName("201011122233@s.whatsapp.net", "Ignored Later Name");
  equal(
    "rememberSavedName does not overwrite",
    store.getUserMetadata("201011122233").savedName,
    "Picked Name",
  );
}

store.upsertGroupDirectory("120363@g.us", { subject: "Family", participantCount: 12 });
const groupPeer = store.describePeer("120363@g.us");
equal("group peer uses the stored subject", groupPeer.label, "Family");
equal("group peer kind", groupPeer.kind, "group");

// Per-account user rows are account-derived too: the next paired account must
// not inherit the previous one's moderation counts, todos, notes or debts
// (security audit X-74c5294738).
store.saveUserWarnings("120363@g.us", "97055550001@s.whatsapp.net", [
  { messageId: "m1", points: 1, rules: ["link"], reason: "link", by: "97055550002@s.whatsapp.net" },
]);
store.saveUserTodos("97055550001@s.whatsapp.net", [{ text: "buy milk", done: false }]);
store.saveNote("120363@g.us", "wifi", "the network password");
store.addDebt({
  groupId: "120363@g.us",
  debtorId: "97055550001@s.whatsapp.net",
  creditorId: "97055550002@s.whatsapp.net",
  amount: 5,
});
equal("warnings are seeded", store.getAllWarnings().length > 0, true);
ok("todos are seeded", store.getAllTodos().length > 0);
equal("notes are seeded", store.getAllNotes("120363@g.us").length, 1);
equal("debts are seeded", store.listDebts("120363@g.us").length, 1);

store.clearWhatsAppDirectory();
ok("directory wipe removes users", store.getAllUsers().length === 0);
ok("directory wipe removes groups", store.getAllGroupDirectory().length === 0);
ok("directory wipe removes LID map", store.getPnForLid("123@lid") === null);
equal("directory wipe removes warnings", store.getAllWarnings().length, 0);
equal("directory wipe removes todos", store.getAllTodos().length, 0);
equal("directory wipe removes notes", store.getAllNotes("120363@g.us").length, 0);
equal("directory wipe removes debts", store.listDebts("120363@g.us").length, 0);

section("settings layer");
ok("setting default", settings.get("gemini_model") === "gemini-3.7-flash");
ok("source default", settings.sourceOf("gemini_model") === "default");
settings.set("gemini_model", "some-other-model");
ok("setting saved", settings.get("gemini_model") === "some-other-model");
ok("source dashboard", settings.sourceOf("gemini_model") === "dashboard");
settings.set("gemini_model", "");
ok("setting cleared", settings.get("gemini_model") === "gemini-3.7-flash");
settings.set("ai_agent", "off");
ok("bool coercion", settings.get("ai_agent") === false);
settings.set("bot_min_delay_ms", "700");
ok("int coercion", settings.get("bot_min_delay_ms") === 700);
try {
  settings.set("bot_min_delay_ms", 999999);
  ok("range rejected", false);
} catch {
  ok("range rejected", true);
}
try {
  settings.set("bot_timezone", "Not/AZone");
  ok("tz rejected", false);
} catch {
  ok("tz rejected", true);
}
settings.set("gemini_api_key", "sekrit");
const described = settings.describe();
const secretField = described.find((d) => d.key === "gemini_api_key");
ok("secret hidden", secretField.value === null && secretField.configured === true);
ok("restart flagged", described.find((d) => d.key === "port").restart === true);

section("runtime config");
ok("prefix default", runtime.getPrefix() === "!");
runtime.setPrefix(".");
ok("prefix saved", runtime.getPrefix() === ".");
ok("perm default", runtime.getPermission("ping") === "MEMBERS");
ok("perm group default", runtime.getPermission("group:kick") === "ADMINS_OWNER");
runtime.setPermission("ping", "OWNER_ONLY");
ok("perm override", runtime.getPermission("ping") === "OWNER_ONLY");
runtime.setPermission("ping", null);
ok("perm restored", runtime.getPermission("ping") === "MEMBERS");
runtime.setAliases("ping", ["p", "pong"]);
ok("aliases", runtime.getAliases("ping").join() === "p,pong");
runtime.setEnabled("ping", false);
ok("disabled", runtime.isDisabled("ping") === true);
runtime.setEnabled("ping", true);
ok("enabled", runtime.isDisabled("ping") === false);

section("secrets");
const s1 = secrets.getSessionSecret();
ok("session secret length", s1.length >= 64);
ok("session secret stable", secrets.getSessionSecret() === s1);
ok("no password yet", secrets.hasDashboardPassword() === false);
ok("verify with no password", secrets.verifyDashboardPassword("anything") === false);
try {
  secrets.setDashboardPassword("short");
  ok("short rejected", false);
} catch {
  ok("short rejected", true);
}
secrets.setDashboardPassword("correct horse battery");
ok("has password", secrets.hasDashboardPassword() === true);
ok("verify right", secrets.verifyDashboardPassword("correct horse battery") === true);
ok("verify wrong", secrets.verifyDashboardPassword("correct horse batteryy") === false);
ok("verify non-string", secrets.verifyDashboardPassword(undefined) === false);
const code = secrets.getSetupCode();
ok("setup code stable", secrets.getSetupCode() === code);
ok("setup code matches", secrets.setupCodeMatches(code.toLowerCase()) === true);
ok("setup code rejects", secrets.setupCodeMatches("DEADBEEF") === false);
finish();
