import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  equal,
  finish,
  httpClient,
  ok,
  require,
  section,
  startServer,
  throws,
  useTempDataDir,
} from "./harness.mjs";

const dataDir = useTempDataDir("levix-reactions-api");
const prefix = "/dashboard/api/reactions";
const chat = "120363700000001@g.us";
const bot = "201070000099@s.whatsapp.net";
const author = "201070000001@s.whatsapp.net";
const reactor = "201070000002@s.whatsapp.net";
function definition(patch = {}) {
  return {
    version: 1,
    emoji: "😀",
    transitions: ["add", "change", "remove"],
    originalTypes: ["text"],
    senders: { role: "any", ids: [] },
    action: "ping",
    destination: { mode: "same_chat" },
    ...patch,
  };
}
const draft = (patch = {}) => ({ chatJid: chat, priority: 0, definition: definition(), ...patch });
const endpoints = [
  ["GET", ""],
  ["POST", "/rules/check"],
  ["POST", "/rules"],
  ["PUT", "/rules/missing"],
  ["POST", "/rules/missing/enabled"],
  ["DELETE", "/rules/missing?revision=old"],
  ["PUT", "/automation"],
];
const server = await startServer({ dataDir, routes: true });
const http = httpClient(server.base);
async function json(path, body, method = "POST") {
  const response = await http.json(prefix + path, body, method);
  return { status: response.status, body: await response.json() };
}
async function invalid(label, path, body, method = "POST", field, code = "invalid") {
  const result = await json(path, body, method);
  equal(`${label}: HTTP 400`, result.status, 400);
  equal(`${label}: fixed error`, result.body.error, "REACTION_RULE_INVALID");
  equal(`${label}: failure`, result.body.success, false);
  if (field)
    ok(
      `${label}: field issue`,
      result.body.issues?.some((issue) => issue.field === field && issue.code === code),
    );
}
async function savedAutomation() {
  const response = await http.call(prefix);
  const body = await response.json();
  return { status: response.status, automation: body.automation };
}

try {
  section("authentication on all seven routes");
  for (const [method, path] of endpoints) {
    const response = await http.call(prefix + path, {
      method,
      ...(method === "GET"
        ? {}
        : {
            headers: { "content-type": "application/json" },
            body: JSON.stringify(draft()),
          }),
    });
    equal(`${method} ${path}: no session`, response.status, 401);
  }
  const setup = await http.form(
    "/setup",
    {
      password: "a-good-password",
      confirm: "a-good-password",
    },
    { origin: server.base },
  );
  equal("setup signs in", setup.status, 303);

  section("origin guard on every mutation");
  for (const origin of ["null", "https://foreign.example.invalid"]) {
    for (const [method, path] of endpoints.filter(([method]) => method !== "GET")) {
      const response = await http.call(prefix + path, {
        method,
        headers: { origin, "content-type": "application/json" },
        body: JSON.stringify(draft()),
      });
      equal(`${method} ${path}: Origin ${origin}`, response.status, 403);
    }
  }

  section("draft checks, field errors and strict body shapes");
  let response = await http.call(prefix);
  let overview = await response.json();
  equal("initial overview succeeds", response.status, 200);
  equal("automation starts off", overview.automation.enabled, false);
  equal("automation revision starts at 0", overview.automation.revision, "0");
  equal("no session is disconnected", overview.connection.connected, false);
  equal("unpaired owner is not linked", overview.owner.linked, false);
  equal("initial rules empty", overview.rules.length, 0);
  equal("no prior reaction at startup", overview.latest, null);
  let result = await json("/rules/check", draft());
  equal("valid draft check succeeds", result.status, 200);
  equal("valid draft issues empty", result.body.issues.length, 0);
  result = await json(
    "/rules/check",
    draft({ priority: -1, definition: definition({ action: "shell" }) }),
  );
  equal("invalid draft check is read-only feedback", result.status, 200);
  ok(
    "draft identifies priority",
    result.body.issues.some((issue) => issue.field === "priority"),
  );
  ok(
    "draft identifies action",
    result.body.issues.some((issue) => issue.field === "definition.action"),
  );
  response = await http.call(prefix);
  equal("draft checks write no rules", (await response.json()).rules.length, 0);

  await invalid(
    "missing definition",
    "/rules",
    { chatJid: chat, priority: 0 },
    "POST",
    "definition",
  );
  for (const chatJid of [
    "",
    "123",
    "1:7@lid",
    "status@broadcast",
    "1@newsletter",
    "201000000001-1600000000@s.whatsapp.net",
    "1-2-3@g.us",
    "abc@g.us",
  ])
    await invalid(`chat ${chatJid}`, "/rules", draft({ chatJid }), "POST", "chatJid");
  for (const priority of [-1, 1001, 1.5, "0", null])
    await invalid(`priority ${priority}`, "/rules", draft({ priority }), "POST", "priority");
  await invalid("non-object body", "/rules", []);
  for (const key of ["id", "enabled", "enabledAt", "revision", "code", "__proto__", "constructor"])
    await invalid(
      `smuggled ${key}`,
      "/rules",
      { ...draft(), [key]: true },
      "POST",
      "body",
      "unknown_field",
    );
  await invalid(
    "definition arguments",
    "/rules",
    draft({
      definition: definition({ arguments: "!kick @all" }),
    }),
    "POST",
    "definition.arguments",
    "unknown_field",
  );
  await invalid(
    "destination JID",
    "/rules",
    draft({
      definition: definition({ destination: { mode: "same_chat", jid: chat } }),
    }),
    "POST",
    "definition.destination.jid",
    "unknown_field",
  );
  await invalid(
    "STT requires voice only",
    "/rules",
    draft({
      definition: definition({ action: "stt" }),
    }),
    "POST",
    "definition.originalTypes",
    "voice_only",
  );
  await invalid(
    "legacy group is not a sender",
    "/rules",
    draft({
      definition: definition({ senders: { role: "any", ids: ["201000000001-1600000000@g.us"] } }),
    }),
    "POST",
    "definition.senders.ids",
  );

  section("create, revisions, edits, switches and deletion");
  result = await json("/rules", draft());
  equal("create uses 201", result.status, 201);
  equal("create succeeds", result.body.success, true);
  let rule = result.body.rule;
  equal("created rule starts disabled", rule.enabled, false);
  equal("created rule has no enablement epoch", rule.enabledAt, null);
  ok("created rule has revision", typeof rule.revision === "string" && rule.revision.length > 0);
  ok("created rule reports off", rule.statuses.includes("RULE_OFF"));
  const createdRevision = rule.revision;
  const id = rule.id;
  result = await json(`/rules/${id}/enabled`, { revision: rule.revision, enabled: true });
  equal("enable succeeds", result.status, 200);
  rule = result.body.rule;
  equal("rule is enabled", rule.enabled, true);
  ok("enable sets epoch", Number.isSafeInteger(rule.enabledAt));
  ok("enable rotates revision", rule.revision !== createdRevision);
  result = await json(`/rules/${id}`, { ...draft(), revision: createdRevision }, "PUT");
  equal("stale edit conflicts", result.status, 409);
  equal("stale edit code", result.body.error, "REACTION_RULE_CHANGED");
  result = await json(`/rules/${id}/enabled`, { revision: createdRevision, enabled: false });
  equal("stale toggle conflicts", result.status, 409);
  response = await http.call(`${prefix}/rules/${id}?revision=${createdRevision}`, {
    method: "DELETE",
  });
  equal("stale delete conflicts", response.status, 409);
  equal("stale delete code", (await response.json()).error, "REACTION_RULE_CHANGED");
  const enabledRevision = rule.revision;
  await invalid(
    "edit cannot set enabled",
    `/rules/${id}`,
    {
      ...draft(),
      revision: rule.revision,
      enabled: true,
    },
    "PUT",
    "body",
    "unknown_field",
  );
  await invalid("edit requires revision", `/rules/${id}`, draft(), "PUT", "revision");
  result = await json(
    `/rules/${id}`,
    { ...draft({ priority: 20 }), revision: rule.revision },
    "PUT",
  );
  equal("edit succeeds", result.status, 200);
  rule = result.body.rule;
  equal("edit disables rule", rule.enabled, false);
  equal("edit clears epoch", rule.enabledAt, null);
  equal("edit saves priority", rule.priority, 20);
  ok("edit rotates revision", rule.revision !== enabledRevision);
  for (const enabled of [true, false]) {
    const prior = rule.revision;
    result = await json(`/rules/${id}/enabled`, { revision: prior, enabled });
    equal(`toggle ${enabled} succeeds`, result.status, 200);
    rule = result.body.rule;
    equal(`toggle ${enabled} saved`, rule.enabled, enabled);
    ok("toggle rotates revision", rule.revision !== prior);
  }
  await invalid(
    "toggle needs boolean",
    `/rules/${id}/enabled`,
    {
      revision: rule.revision,
      enabled: "true",
    },
    "POST",
    "enabled",
  );
  await invalid(
    "toggle rejects extras",
    `/rules/${id}/enabled`,
    {
      revision: rule.revision,
      enabled: true,
      definition: definition(),
    },
    "POST",
    "body",
    "unknown_field",
  );
  let automation = (await savedAutomation()).automation;
  equal("revision 0 is still current", automation.revision, "0");
  for (const enabled of [true, false]) {
    const sent = automation.revision;
    result = await json("/automation", { enabled, revision: sent }, "PUT");
    equal(`automation ${enabled} succeeds`, result.status, 200);
    equal(`automation ${enabled} saved`, result.body.automation.enabled, enabled);
    ok(
      `automation ${enabled} rotates revision`,
      typeof result.body.automation.revision === "string" &&
        result.body.automation.revision !== sent,
    );
    automation = result.body.automation;
  }
  equal("default returns to off", automation.enabled, false);
  await invalid(
    "automation boolean",
    "/automation",
    { enabled: 1, revision: automation.revision },
    "PUT",
    "enabled",
  );
  await invalid(
    "automation extras",
    "/automation",
    { enabled: true, revision: automation.revision, extra: 1 },
    "PUT",
    "body",
    "unknown_field",
  );

  section("stale automation revision conflicts and writes nothing");
  {
    const shared = automation.revision;
    const winner = await json("/automation", { enabled: true, revision: shared }, "PUT");
    const loser = await json("/automation", { enabled: false, revision: shared }, "PUT");
    equal("first client wins", winner.status, 200);
    equal("first client turns on", winner.body.automation.enabled, true);
    ok("first client rotates revision", winner.body.automation.revision !== shared);
    equal("second client conflicts", loser.status, 409);
    equal("second client code", loser.body.error, "REACTION_AUTOMATION_CHANGED");
    equal("second client unsuccessful", loser.body.success, false);
    equal("conflict has no field issues", loser.body.issues, undefined);
    let current = await savedAutomation();
    equal("conflict leaves the winner", current.automation.enabled, true);
    equal(
      "conflict leaves the winner revision",
      current.automation.revision,
      winner.body.automation.revision,
    );
    const held = current.automation.revision;
    const newer = await json("/automation", { enabled: false, revision: held }, "PUT");
    equal("newer write succeeds", newer.status, 200);
    equal("newer write turns off", newer.body.automation.enabled, false);
    const delayed = await json("/automation", { enabled: true, revision: held }, "PUT");
    equal("delayed stale request conflicts", delayed.status, 409);
    equal("delayed stale code", delayed.body.error, "REACTION_AUTOMATION_CHANGED");
    current = await savedAutomation();
    equal("delayed stale leaves enabled", current.automation.enabled, false);
    equal(
      "delayed stale leaves revision",
      current.automation.revision,
      newer.body.automation.revision,
    );
    const unchanged = current.automation;
    await invalid(
      "automation missing revision",
      "/automation",
      { enabled: true },
      "PUT",
      "revision",
    );
    await invalid(
      "automation empty revision",
      "/automation",
      { enabled: true, revision: "" },
      "PUT",
      "revision",
    );
    await invalid(
      "automation revision type",
      "/automation",
      { enabled: true, revision: 0 },
      "PUT",
      "revision",
    );
    await invalid(
      "automation revision length",
      "/automation",
      { enabled: false, revision: "x".repeat(129) },
      "PUT",
      "revision",
    );
    const staleZero = await json("/automation", { enabled: true, revision: "0" }, "PUT");
    equal("literal 0 is a valid stale revision", staleZero.status, 409);
    equal("literal 0 uses the conflict code", staleZero.body.error, "REACTION_AUTOMATION_CHANGED");
    current = await savedAutomation();
    equal("invalid revisions write nothing", current.automation.enabled, unchanged.enabled);
    equal("invalid revisions keep revision", current.automation.revision, unchanged.revision);
    equal("switch stays off", current.automation.enabled, false);
    automation = current.automation;
  }
  section("recovery window shares the switch revision without changing its value");
  equal("default window", automation.windowMinutes, 30);
  for (const windowMinutes of [5, 10, 60, 30]) {
    const revision = automation.revision;
    const saved = await json("/automation", { windowMinutes, revision }, "PUT");
    equal("window save", saved.status, 200);
    automation = saved.body.automation;
    equal("window persisted", (await savedAutomation()).automation.windowMinutes, windowMinutes);
    equal("switch unaffected", automation.enabled, false);
    const stale = await json("/automation", { windowMinutes: 10, revision }, "PUT");
    equal("stale window change refused", stale.status, 409);
  }
  for (const windowMinutes of [0, 15, 61, "60", null]) {
    const invalid = await json("/automation", { windowMinutes, revision: automation.revision }, "PUT");
    equal("invalid window refused", invalid.status, 400);
  }
  response = await http.call(`${prefix}/rules/${id}`, { method: "DELETE" });
  equal("delete requires revision", response.status, 400);
  response = await http.call(`${prefix}/rules/${id}?revision=${rule.revision}`, {
    method: "DELETE",
  });
  equal("delete succeeds", response.status, 200);
  equal("delete body", JSON.stringify(await response.json()), JSON.stringify({ success: true }));
  for (const [method, path, body] of [
    ["PUT", `/rules/${id}`, { ...draft(), revision: rule.revision }],
    ["POST", `/rules/${id}/enabled`, { revision: rule.revision, enabled: true }],
    ["DELETE", `/rules/${id}?revision=${rule.revision}`, undefined],
  ]) {
    response =
      method === "DELETE"
        ? await http.call(prefix + path, { method })
        : await http.json(prefix + path, body, method);
    equal(`${method} missing rule`, response.status, 404);
    equal("missing rule code", (await response.json()).error, "REACTION_RULE_MISSING");
  }

  section("Global and selected chats require explicit, mutually exclusive scopes");
  {
    const base = { priority: 0, definition: definition() };
    for (const bad of [
      {}, { scope: "*" }, { chatJid: "*" }, { scope: "all", chatJid: chat },
      { scope: "all", chatJids: [] }, { scope: "selected", chatJids: [] },
      { scope: "selected", chatJids: [chat, chat] },
      { scope: "selected", chatJids: [author, "status@broadcast"] },
      { scope: "selected", chatJids: Array.from({ length: 101 }, (_, i) => `${i}@g.us`) },
    ]) await invalid("bad scope", "/rules", { ...base, ...bad }, "POST", "chatJid");
    let result = await json("/rules", { ...base, scope: "all" });
    equal("global create", result.status, 201);
    const global = result.body.rule;
    equal("global rule", global.scope, "all");
    equal("global rule has no contact", global.chatJids.length, 0);
    equal("global rule starts off", global.enabled, false);
    const path = `/rules/${global.id}`;
    const enabled = await json(path + "/enabled", { enabled: true, revision: global.revision });
    equal("global enabled", enabled.body.rule.enabled, true);
    const selected = { ...base, scope: "selected", chatJids: [chat, author] };
    result = await json(path, { ...selected, revision: enabled.body.rule.revision }, "PUT");
    equal("changing scope disables the rule", result.body.rule.enabled, false);
    const reloaded = (await (await http.call(prefix)).json()).rules.find((r) => r.id === global.id);
    equal("selected chats retained", reloaded.chatJids.join(), selected.chatJids.join());
    equal("selected scope retained", reloaded.scope, "selected");
    await http.call(prefix + path + "?revision=" + reloaded.revision, { method: "DELETE" });
  }

  section("legacy group rule create, reload, edit, enable and delete");
  {
    const legacyChat = "201000000001-1600000000@g.us";
    const legacyDraft = draft({ chatJid: legacyChat });
    result = await json("/rules/check", legacyDraft);
    equal("legacy draft check succeeds", result.status, 200);
    equal("legacy draft has no issues", result.body.issues.length, 0);
    result = await json("/rules", legacyDraft);
    equal("legacy create uses 201", result.status, 201);
    let legacyRule = result.body.rule;
    const legacyId = legacyRule.id;
    equal("legacy chat saved unchanged", legacyRule.chatJid, legacyChat);
    equal("legacy rule starts disabled", legacyRule.enabled, false);
    equal("legacy rule has no enablement epoch", legacyRule.enabledAt, null);
    equal("legacy rule is valid", legacyRule.valid, true);
    response = await http.call(prefix);
    equal("legacy reload succeeds", response.status, 200);
    let reloaded = await response.json();
    equal(
      "legacy reload includes the rule",
      reloaded.rules.find((item) => item.id === legacyId)?.chatJid,
      legacyChat,
    );
    equal("creating a rule leaves automation off", reloaded.automation.enabled, false);
    const edited = draft({
      chatJid: legacyChat,
      priority: 12,
      definition: definition({ emoji: "❤️", originalTypes: ["text", "image"] }),
    });
    result = await json(`/rules/${legacyId}`, { ...edited, revision: legacyRule.revision }, "PUT");
    equal("legacy edit succeeds", result.status, 200);
    legacyRule = result.body.rule;
    equal("legacy edit keeps chat", legacyRule.chatJid, legacyChat);
    equal("legacy edit keeps rule off", legacyRule.enabled, false);
    equal(
      "legacy edit saves chosen types",
      JSON.stringify(legacyRule.definition.originalTypes),
      '["text","image"]',
    );
    result = await json(`/rules/${legacyId}/enabled`, {
      revision: legacyRule.revision,
      enabled: true,
    });
    equal("legacy enable succeeds", result.status, 200);
    legacyRule = result.body.rule;
    equal("legacy rule is enabled", legacyRule.enabled, true);
    ok("legacy rule has enablement epoch", Number.isSafeInteger(legacyRule.enabledAt));
    ok("legacy status has no invalid-rule warning", !legacyRule.statuses.includes("RULE_INVALID"));
    response = await http.call(prefix);
    reloaded = await response.json();
    equal(
      "legacy enabled state survives reload",
      reloaded.rules.find((item) => item.id === legacyId)?.enabled,
      true,
    );
    equal("enabling a rule leaves automation off", reloaded.automation.enabled, false);
    response = await http.call(`${prefix}/rules/${legacyId}?revision=${legacyRule.revision}`, {
      method: "DELETE",
    });
    equal("legacy delete succeeds", response.status, 200);
    response = await http.call(prefix);
    equal(
      "legacy deletion survives reload",
      (await response.json()).rules.some((item) => item.id === legacyId),
      false,
    );
  }

  section("150 rules have no tier cap and unpaired destinations explain refusal");
  for (let index = 0; index < 150; index++) {
    result = await json(
      "/rules",
      draft({
        priority: index % 3,
        definition: definition({
          destination: { mode: index === 0 ? "owner_private" : "same_chat" },
        }),
      }),
    );
    equal(`create rule ${index}`, result.status, 201);
    if (index === 0)
      ok(
        "unpaired owner destination status",
        result.body.rule.statuses.includes("OWNER_NOT_LINKED"),
      );
  }
  response = await http.call(prefix);
  overview = await response.json();
  equal("list all 150", overview.rules.length, 150);
  ok(
    "all are disabled",
    overview.rules.every((item) => !item.enabled),
  );
  const ids = overview.rules.map((item) => item.id);
  equal("list has distinct ids", new Set(ids).size, 150);
  const sorted = [...overview.rules].sort(
    (a, b) => a.priority - b.priority || Buffer.compare(Buffer.from(a.id), Buffer.from(b.id)),
  );
  equal(
    "list uses priority then binary id",
    JSON.stringify(ids),
    JSON.stringify(sorted.map((item) => item.id)),
  );
  equal("overlaps capped", overview.rules.at(-1).overlaps.length, 20);
} finally {
  server.stop();
}

section("facade reads live session, linked identity, directory and readiness");
const store = require("./src/db/store.cjs");
const { db } = require("./src/db/db.cjs");
const settings = require("./src/config/settings.cjs");
const runtime = require("./src/config/runtime-config.cjs");
const groups = require("./src/utils/groupMetadataCache.cjs");
const manage = await import("../src/automation/manage.js");
const setSwitch = (enabled) =>
  manage.setAutomation({ enabled, revision: store.getReactionAutomation().revision });
const { createReactionAutomation, REACTION_ACTION_LIMITS } = await import(
  "../src/automation/engine.js"
);
db.exec("DELETE FROM reaction_rules");
store.saveBotSetting("disabled_commands", []);
store.saveBotSetting("command_permissions", {});
store.authRemove("creds");
let connected = false;
manage.setSession({ getState: () => ({ connected }) });
for (const body of [null, "rule", 1]) {
  const error = throws("facade rejects non-object body", () => manage.createRule(body));
  equal("non-object body uses typed 400", error?.status, 400);
}
let local = manage.createRule(draft());
equal("facade initially disconnected", manage.overview().connection.connected, false);
connected = true;
equal("facade follows same manager live", manage.overview().connection.connected, true);
equal("exported reactor budget", REACTION_ACTION_LIMITS.perReactor, 3);
equal("exported chat budget", REACTION_ACTION_LIMITS.perChat, 10);
equal("exported rule budget", REACTION_ACTION_LIMITS.perRule, 5);
equal("exported global jobs", REACTION_ACTION_LIMITS.globalJobs, 2);
equal("exported window", REACTION_ACTION_LIMITS.windowMs, 60_000);
groups.setCached(chat, { id: chat, subject: "Cached group", participants: [] });
equal("chat name uses RAM cache", manage.overview().rules[0].chatName, "Cached group");
groups.flushAll();
store.upsertGroupDirectory(chat, { subject: "Directory group", participantCount: 3 });
equal("chat name falls back to directory", manage.overview().rules[0].chatName, "Directory group");
store.setReactionAutomationEnabled(true);
local = manage.setRuleEnabled(local.id, { revision: local.revision, enabled: true });
equal("unpaired same-chat ping is ready", local.statuses.join(","), "READY");
runtime.setEnabled("ping", false);
ok("disabled command reported", manage.overview().rules[0].statuses.includes("ACTION_DISABLED"));
runtime.setEnabled("ping", true);
const voice = manage.createRule(
  draft({
    priority: 2,
    definition: definition({
      action: "stt",
      originalTypes: ["voice"],
      destination: { mode: "owner_private" },
    }),
  }),
);
settings.set("ai_stt_enabled", false);
settings.set("ai_stt_provider", "openai");
settings.set("openai_api_key", "");
let voiceView = manage.overview().rules.find((item) => item.id === voice.id);
for (const code of ["STT_DISABLED", "STT_KEY_MISSING", "OWNER_NOT_LINKED"])
  ok(`readiness ${code}`, voiceView.statuses.includes(code));
store.authWrite("creds", JSON.stringify({ me: { id: bot }, registered: true }));
settings.set("ai_stt_enabled", true);
settings.set("openai_api_key", "isolated-not-a-real-key");
voiceView = manage.setRuleEnabled(voice.id, { revision: voice.revision, enabled: true });
equal("configured owner STT ready", voiceView.statuses.join(","), "READY");
equal("owner linked from credentials", manage.overview().owner.linked, true);
const privateRule = manage.createRule(draft({ chatJid: author }));
store.saveUserMetadata({ jid: author, displayName: "Known contact" });
equal(
  "contact label uses describePeer",
  manage.overview().rules.find((item) => item.id === privateRule.id).chatName,
  store.describePeer(author).label,
);
db.prepare("UPDATE reaction_rules SET definition='not-json' WHERE id=?").run(privateRule.id);
const corrupt = manage.overview().rules.find((item) => item.id === privateRule.id);
equal("corrupt rule remains visible", corrupt.valid, false);
ok("corrupt rule explains invalidity", corrupt.statuses.includes("RULE_INVALID"));

section("invalid stored definition can be disabled, not enabled");
const jsonRule = manage.createRule(draft({ priority: 3 }));
const jsonOn = manage.setRuleEnabled(jsonRule.id, { revision: jsonRule.revision, enabled: true });
db.prepare("UPDATE reaction_rules SET definition='not-json' WHERE id=?").run(jsonRule.id);
const jsonOff = manage.setRuleEnabled(jsonRule.id, { revision: jsonOn.revision, enabled: false });
equal("invalid JSON disable works", jsonOff.enabled, false);
equal("invalid JSON disable clears epoch", jsonOff.enabledAt, null);
ok("invalid JSON disable rotates revision", jsonOff.revision !== jsonOn.revision);
const jsonEnable = throws("invalid JSON cannot be enabled", () =>
  manage.setRuleEnabled(jsonRule.id, { revision: jsonOff.revision, enabled: true }),
);
equal("invalid JSON enable status", jsonEnable?.status, 400);
equal("invalid JSON enable code", jsonEnable?.message, "REACTION_RULE_INVALID");
equal("store disable invalid JSON", store.setReactionRuleEnabled(jsonRule.id, false).enabled, 0);
throws("store cannot enable invalid JSON", () => store.setReactionRuleEnabled(jsonRule.id, true));

const schemaRule = manage.createRule(draft({ priority: 4 }));
const schemaOn = manage.setRuleEnabled(schemaRule.id, {
  revision: schemaRule.revision,
  enabled: true,
});
db.prepare("UPDATE reaction_rules SET definition=? WHERE id=?").run('{"version":2}', schemaRule.id);
const schemaStoreOff = store.setReactionRuleEnabled(schemaRule.id, false);
equal("store disable invalid definition", schemaStoreOff.enabled, 0);
equal("store disable clears epoch", schemaStoreOff.enabled_at, null);
ok("store disable rotates revision", schemaStoreOff.revision !== schemaOn.revision);
const schemaStoreOn = throws("store cannot enable invalid definition", () =>
  store.setReactionRuleEnabled(schemaRule.id, true),
);
equal("store enable throws REACTION_RULE_INVALID", schemaStoreOn?.message, "REACTION_RULE_INVALID");
const schemaOff = manage.setRuleEnabled(schemaRule.id, {
  revision: schemaStoreOff.revision,
  enabled: false,
});
equal("invalid definition disable works", schemaOff.enabled, false);
const schemaEnable = throws("invalid definition cannot be enabled", () =>
  manage.setRuleEnabled(schemaRule.id, { revision: schemaOff.revision, enabled: true }),
);
equal("invalid definition enable status", schemaEnable?.status, 400);
equal("invalid definition enable code", schemaEnable?.message, "REACTION_RULE_INVALID");

section("candidate warning and binary overlap precedence");
for (const id of ["a", "A", "z"]) store.saveReactionRule({ id, ...draft({ priority: 5 }) });
let views = manage.overview().rules;
equal(
  "uppercase id sorts before lowercase",
  views.find((item) => item.id === "a").overlaps.includes("A"),
  true,
);
equal(
  "later lowercase id is not earlier",
  views.find((item) => item.id === "A").overlaps.includes("a"),
  false,
);
const nonoverlap = manage.createRule(draft({ definition: definition({ emoji: "👍" }) }));
ok(
  "different emoji never overlaps",
  manage
    .overview()
    .rules.find((item) => item.id === "z")
    .overlaps.every((id) => id !== nonoverlap.id),
);
for (let index = 0; index < 100; index++) {
  const rule = store.saveReactionRule({ id: `candidate-${index}`, ...draft() });
  store.setReactionRuleEnabled(rule.id, true);
  if (index === 98)
    ok(
      "100 candidates do not warn",
      !manage
        .overview()
        .rules.find((item) => item.id === local.id)
        .statuses.includes("CANDIDATE_LIMIT"),
    );
}
views = manage.overview().rules;
ok(
  "101 shared enabled candidates warn",
  views.find((item) => item.id === local.id).statuses.includes("CANDIDATE_LIMIT"),
);
ok(
  "warning is per trigger",
  !views.find((item) => item.id === nonoverlap.id).statuses.includes("CANDIDATE_LIMIT"),
);

section("candidate warnings count concrete event pairs, not their union");
db.exec("DELETE FROM reaction_rules");
function addEnabled(id, chatJid, priority, patch = {}, enabled = true) {
  const row = store.saveReactionRule({
    id,
    chatJid,
    priority,
    definition: definition(patch),
  });
  if (enabled) store.setReactionRuleEnabled(id, true);
  return row;
}
addEnabled("broad-target", chat, 5, { originalTypes: ["text", "voice"] });
for (const [transition, type] of [
  ["add", "text"],
  ["change", "voice"],
  ["remove", "text"],
]) {
  for (let index = 0; index < 60; index++) {
    addEnabled(`${transition}-${index}`, chat, 10, {
      transitions: [transition],
      originalTypes: [type],
    });
  }
}
let eventViews = manage.overview().rules;
ok(
  "181 overlapping enabled rules do not exceed any event's limit",
  !eventViews.find((item) => item.id === "broad-target").statuses.includes("CANDIDATE_LIMIT"),
);
equal(
  "engine prefilter sees only 61 add/text candidates",
  store.reactionRulesForChats([chat], { emoji: "😀", type: "add", originalType: "text" }).length,
  61,
);
for (let index = 0; index < 39; index++)
  addEnabled(`boundary-${index}`, chat, 10, { transitions: ["add"], originalTypes: ["text"] });
ok(
  "exactly 100 candidates for a concrete event do not warn",
  !manage
    .overview()
    .rules.find((item) => item.id === "broad-target")
    .statuses.includes("CANDIDATE_LIMIT"),
);
addEnabled("event-101", chat, 10, { transitions: ["add"], originalTypes: ["text"] });
eventViews = manage.overview().rules;
ok(
  "101 candidates for one concrete event warn",
  eventViews.find((item) => item.id === "broad-target").statuses.includes("CANDIDATE_LIMIT"),
);
ok(
  "a disjoint transition/type pair does not warn",
  !eventViews.find((item) => item.id === "change-0").statuses.includes("CANDIDATE_LIMIT"),
);
addEnabled("multi-pair-overlap", chat, 1, { originalTypes: ["text", "voice"] }, false);
const pairOverlap = manage.overview().rules.find((item) => item.id === "broad-target").overlaps;
equal(
  "shared multiple pairs contribute one overlap id",
  pairOverlap.join(","),
  "multi-pair-overlap",
);

section("candidate warnings and overlaps share PN/LID alias scope");
db.exec("DELETE FROM reaction_rules");
const pnChat = "201070000123@s.whatsapp.net";
const lidChat = "700000123@lid";
store.storeLidPnMapping(lidChat, pnChat);
const onePair = { transitions: ["add"], originalTypes: ["text"] };
addEnabled("pn-target", pnChat, 5, onePair);
for (let index = 0; index < 50; index++) {
  addEnabled(index === 0 ? "Z-pn" : `pn-${index}`, pnChat, index === 0 ? 1 : 10, onePair);
  addEnabled(index === 0 ? "A-lid" : `lid-${index}`, lidChat, index === 0 ? 1 : 10, onePair);
}
let aliasViews = manage.overview().rules;
for (const id of ["pn-target", "A-lid"]) {
  ok(
    `${id}: 101 candidates across aliases warn`,
    aliasViews.find((item) => item.id === id).statuses.includes("CANDIDATE_LIMIT"),
  );
}
equal(
  "engine prefilter counts the same alias candidates",
  store.reactionRulesForChats(store.reactionIdentityAliases(pnChat), {
    emoji: "😀",
    type: "add",
    originalType: "text",
  }).length,
  101,
);
equal(
  "overlaps sort priority and binary id across aliases",
  aliasViews.find((item) => item.id === "pn-target").overlaps.join(","),
  "A-lid,Z-pn",
);
equal(
  "overlaps across aliases are capped at 20",
  aliasViews.find((item) => item.id === "pn-49").overlaps.length,
  20,
);
store.setReactionRuleEnabled("lid-49", false);
for (let index = 0; index < 5; index++) {
  addEnabled(`disabled-${index}`, pnChat, 10, onePair, false);
  addEnabled(`wrong-emoji-${index}`, pnChat, 10, { ...onePair, emoji: "👍" });
  addEnabled(`other-chat-${index}`, chat, 10, onePair);
}
aliasViews = manage.overview().rules;
ok(
  "disabled, other emoji and unrelated chat rules do not push an event above 100",
  !aliasViews.find((item) => item.id === "pn-target").statuses.includes("CANDIDATE_LIMIT"),
);

section("overview builds each alias index once and avoids cross-chat pairwise scans");
const savedAliasLookup = store.reactionIdentityAliases;
const savedRuleList = store.listReactionRules;
let aliasCalls = 0;
let enabledReads = 0;
try {
  const aliasRows = savedRuleList().filter((row) => [pnChat, lidChat].includes(row.chat_jid));
  store.listReactionRules = () =>
    aliasRows.map((row) => ({
      ...row,
      get enabled() {
        enabledReads++;
        return row.enabled;
      },
    }));
  store.reactionIdentityAliases = (jid) => {
    aliasCalls++;
    return savedAliasLookup(jid);
  };
  manage.overview();
  equal("alias lookup cached per distinct chat", aliasCalls, 2);
  ok("equivalent aliases build enabled counts once", enabledReads <= aliasRows.length * 3);
} finally {
  store.listReactionRules = savedRuleList;
  store.reactionIdentityAliases = savedAliasLookup;
}
db.exec("DELETE FROM reaction_rules");
for (let chatIndex = 0; chatIndex < 50; chatIndex++) {
  const jid = `${120363800000000 + chatIndex}@g.us`;
  for (let index = 0; index < 3; index++)
    addEnabled(`isolated-${chatIndex}-${index}`, jid, index, onePair);
}
let chatReads = 0;
aliasCalls = 0;
try {
  const rows = savedRuleList();
  store.listReactionRules = () =>
    rows.map((row) => ({
      ...row,
      get chat_jid() {
        chatReads++;
        return row.chat_jid;
      },
    }));
  store.reactionIdentityAliases = (jid) => {
    aliasCalls++;
    return savedAliasLookup(jid);
  };
  const isolatedViews = manage.overview().rules;
  equal("each chat's aliases resolved once per overview", aliasCalls, 50);
  ok("chat reads stay linear in rule count", chatReads < rows.length * 30);
  ok(
    "overlaps stay within their chat group",
    isolatedViews.every((item) =>
      item.overlaps.every((id) => id.split("-")[1] === item.id.split("-")[1]),
    ),
  );
} finally {
  store.listReactionRules = savedRuleList;
  store.reactionIdentityAliases = savedAliasLookup;
}

section("Global and multi-chat rules share a single ordered match per event");
db.exec("DELETE FROM reaction_rules");
{
  const input = { definition: definition(), priority: 5 };
  const global = manage.createRule({ ...input, scope: "all" });
  const local = manage.createRule({ ...input, priority: 10, scope: "selected", chatJids: [author, chat] });
  for (const rule of [global, local]) manage.setRuleEnabled(rule.id, { enabled: true, revision: rule.revision });
  const matches = (ids) => store.reactionRulesForChats(ids, { emoji: "😀", type: "add", originalType: "text" })
    .map((row) => row.id).join();
  equal("both cover a selected group", matches([chat]), [global.id, local.id].join());
  equal("both cover a selected DM", matches([author]), [global.id, local.id].join());
  equal("one match per rule even on two aliases", matches([author, chat]), [global.id, local.id].join());
  equal("unselected chat matches global only", matches([bot]), global.id);
  equal("local warns of earlier global", manage.overview().rules.find((r) => r.id === local.id).overlaps.join(), global.id);
  store.deleteReactionRule(global.id);
  equal("removing global narrows intake", store.isReactionChatEnabled(bot), false);
  equal("second selected chat still enabled", store.isReactionChatEnabled(chat), true);
  store.setReactionRuleEnabled(local.id, false);
  equal("disabled chat still tracks deletes", store.isReactionChatConfigured(chat), true);
  equal("disabled rule cannot run", store.isReactionChatEnabled(chat), false);
  store.deleteReactionRule(local.id);
}

section("every facade write notifies a running engine and cancels pending work");
db.exec(
  "DELETE FROM reaction_rules; DELETE FROM reaction_events; DELETE FROM reaction_state; DELETE FROM reaction_budgets;",
);
let clock = Date.now() + 10_000;
let sequence = 0;
let release;
let entered;
function notifyReaction(intake, event) {
  intake.observeUpsert({ type: "notify", messages: [{ key: event.reaction.key,
    messageTimestamp: Math.floor(clock / 1000),
    message: { reactionMessage: { key: event.key, text: event.reaction.text } } }] });
}
const sock = {
  user: { id: bot },
  groupMetadata() {
    entered = true;
    return new Promise((resolve) => {
      release = resolve;
    });
  },
  sendMessage() {
    throw new Error("cancelled job must not send");
  },
};
const changes = [];
const unsubscribe = store.subscribeReactionChanges((change) => changes.push(change));
const engine = createReactionAutomation(sock, { now: () => clock });
engine.intake.open();
try {
  for (const operation of [
    "create",
    "update",
    "enable",
    "disable",
    "delete",
    "automation-on",
    "automation-off",
  ]) {
    let rule = manage.createRule(draft());
    store.setReactionRuleEnabled(rule.id, true, clock);
    setSwitch(true);
    rule = store.getReactionRule(rule.id);
    clock += 2000;
    const original = {
      key: { remoteJid: chat, participant: author, id: `original-${++sequence}`, fromMe: false },
      message: { conversation: "private input never enters management" },
      messageTimestamp: Math.floor(clock / 1000),
    };
    engine.intake.observeUpsert({ type: "notify", messages: [original] });
    equal(`${operation}: lookup retained`, engine.intake.stats().items, 1);
    entered = false;
    const event = {
      key: original.key,
      reaction: {
        key: { remoteJid: chat, participant: reactor, id: `event-${++sequence}`, fromMe: false },
        text: "😀",
        senderTimestampMs: ++clock,
      },
    };
    if (operation === "create")
      equal("reaction without notify starts no job", engine.intake.observeReactions([event]).length, 0);
    notifyReaction(engine.intake, event);
    engine.intake.observeReactions([event]);
    equal(`${operation}: job entered fake metadata`, entered, true);
    equal(`${operation}: running job`, engine.stats().active, 1);
    const before = changes.length;
    if (operation === "create") manage.createRule(draft({ priority: 1 }));
    if (operation === "update") manage.updateRule(rule.id, { ...draft(), revision: rule.revision });
    if (operation === "enable")
      manage.setRuleEnabled(rule.id, { revision: rule.revision, enabled: true });
    if (operation === "disable")
      manage.setRuleEnabled(rule.id, { revision: rule.revision, enabled: false });
    if (operation === "delete") manage.deleteRule(rule.id, rule.revision);
    if (operation === "automation-on") setSwitch(true);
    if (operation === "automation-off") setSwitch(false);
    ok(`${operation}: store notification`, changes.length > before);
    equal(`${operation}: lookup reset immediately`, engine.intake.stats().items, 0);
    release({ id: chat, participants: [{ id: bot }, { id: author }, { id: reactor }] });
    await engine.settled();
    equal(`${operation}: action cancelled`, engine.stats().lastCode, "REACTION_CANCELLED");
    db.exec("DELETE FROM reaction_rules; DELETE FROM reaction_budgets;");
  }
} finally {
  unsubscribe();
  engine.close();
  manage.setSession(null);
}

section("typed errors and internal error response");
const error = throws("facade rejects invalid create", () =>
  manage.createRule(draft({ priority: -1 })),
);
ok("facade error type", error instanceof manage.ReactionManageError);
equal("facade status", error?.status, 400);
const router = (await import("../src/routes/reactions.api.esm.js")).default;
const logger = require("./src/utils/logger.cjs");
const savedList = store.listReactionRules;
const savedError = logger.error;
let logged;
let payload;
let statusCode;
try {
  store.listReactionRules = () => {
    throw new Error("isolated storage failure");
  };
  logger.error = (...args) => {
    logged = args;
  };
  const handler = router.stack.find((layer) => layer.route?.path === "/reactions").route.stack[0]
    .handle;
  handler(
    { body: { secret: "must-not-be-logged" } },
    {
      status(code) {
        statusCode = code;
        return this;
      },
      json(body) {
        payload = body;
      },
    },
  );
  equal("unexpected failure uses 500", statusCode, 500);
  equal("unexpected failure uses INTERNAL", payload?.error, "INTERNAL");
  equal("unexpected failure is unsuccessful", payload?.success, false);
  ok(
    "unexpected failure logged without body",
    logged && !JSON.stringify(logged).includes("must-not-be-logged"),
  );
} finally {
  store.listReactionRules = savedList;
  logger.error = savedError;
}

section("account clear and backup activation rotate the automation revision");
{
  const { RESTORABLE_BOT_KEYS } = require("./src/backup/content.cjs");
  const transfer = require("./src/services/settingsTransfer.cjs");
  const { migrate } = require("./src/db/db.cjs");
  const { activatePendingIfMatching } = require("./src/backup/activation.cjs");
  const key = "reaction:automation-revision";
  ok("backup allowlist omits the automation revision", !RESTORABLE_BOT_KEYS.includes(key));
  const prior = store.getReactionAutomation();
  const opted = store.setReactionAutomationEnabled(true, prior.revision);
  equal("explicit opt-in turns the switch on", opted.enabled, true);
  equal("opt-in writes reaction:enabled", store.getBotSetting("reaction:enabled"), true);
  ok("opt-in rotates the revision", opted.revision !== prior.revision);
  const exported = JSON.stringify(transfer.exportSettings());
  ok("settings export omits the revision key", !exported.includes(key));
  ok("settings export omits the revision value", !exported.includes(opted.revision));
  transfer.applyImport({
    format: "levix-settings",
    version: 1,
    settings: { [key]: "planted-revision" },
  });
  equal("import cannot plant the revision", store.getReactionAutomation().revision, opted.revision);
  store.clearReactionAccountState();
  const cleared = store.getReactionAutomation();
  equal("unlink forces the switch off", cleared.enabled, false);
  equal("unlink writes reaction:enabled false", store.getBotSetting("reaction:enabled"), false);
  ok(
    "unlink rotates the revision",
    cleared.revision !== opted.revision && cleared.revision !== "0",
  );
  equal(
    "unlink stores JSON text",
    db.prepare("SELECT value FROM bot_settings WHERE key = ?").get(key).value,
    JSON.stringify(cleared.revision),
  );
  const again = store.setReactionAutomationEnabled(true, cleared.revision);
  equal("opt-in still works after unlink", again.enabled, true);
  store.authWrite("creds", JSON.stringify({ me: { id: bot }, registered: true }));
  const pendingRoot = join(dataDir, "restore", "pending");
  rmSync(pendingRoot, { recursive: true, force: true });
  mkdirSync(join(pendingRoot, "files"), { recursive: true });
  const copy = new DatabaseSync(join(pendingRoot, "levix.db"));
  try {
    migrate(copy);
  } finally {
    copy.close();
  }
  writeFileSync(
    join(pendingRoot, "pending.json"),
    JSON.stringify({ id: "c".repeat(32), account: { pn: bot } }),
  );
  ok("matching activation runs", activatePendingIfMatching());
  const activated = store.getReactionAutomation();
  equal("activation forces the switch off", activated.enabled, false);
  equal("activation writes reaction:enabled false", store.getBotSetting("reaction:enabled"), false);
  ok("activation rotates the revision", activated.revision !== again.revision);
  ok("activation revision is a plain uuid", /^[0-9a-f-]{36}$/.test(activated.revision));
  equal(
    "activation stores JSON text",
    db.prepare("SELECT value FROM bot_settings WHERE key = ?").get(key).value,
    JSON.stringify(activated.revision),
  );
  const internal = store.setReactionAutomationEnabled(false);
  equal("internal write keeps the switch off", internal.enabled, false);
  ok("internal write rotates without a client revision", internal.revision !== activated.revision);
}
finish();
