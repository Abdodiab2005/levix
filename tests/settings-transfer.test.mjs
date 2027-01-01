import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  equal,
  finish,
  require as harnessRequire,
  httpClient,
  ok,
  section,
  startServer,
  useTempDataDir,
} from "./harness.mjs";

// Settings export/import: the shareable JSON file. What must hold forever is
// that a shared file carries no secret and an import can't plant one.

useTempDataDir("levix-settings-transfer");
const settings = harnessRequire("./src/config/settings.cjs");
const runtimeConfig = harnessRequire("./src/config/runtime-config.cjs");
const transfer = harnessRequire("./src/services/settingsTransfer.cjs");

section("an export of a customised install");

settings.set("bot_language", "en");
settings.set("bot_min_delay_ms", 1234);
settings.set("port", 3005);
settings.set("openai_base_url", "https://gateway.example/v1");
settings.set("whatsapp_proxy_host", "proxy.example");
settings.set("gemini_api_key", "sk-secret-do-not-share");
runtimeConfig.setPrefix(">");
runtimeConfig.setPermission("ping", "ADMINS_ONLY");
runtimeConfig.setPermission("group:kick", "OWNER_ONLY");
runtimeConfig.setAliases("ping", ["p", "بنج"]);
runtimeConfig.setEnabled("qr", false);

const exported = transfer.exportSettings();
equal("the file announces its format", exported.format, "levix-settings");
equal("and its version", exported.version, 1);
ok("exportedAt is an ISO date", !Number.isNaN(Date.parse(exported.exportedAt)));
equal("changed settings ride along", exported.settings.bot_language, "en");
equal("including numbers", exported.settings.bot_min_delay_ms, 1234);
ok("the port stays with this machine", !("port" in exported.settings));
ok("a provider base URL stays here", !("openai_base_url" in exported.settings));
ok("the WhatsApp proxy stays here", !("whatsapp_proxy_host" in exported.settings));
equal("the prefix is there", exported.commands.prefix, ">");
equal("permission overrides export", exported.commands.permissions.ping, "ADMINS_ONLY");
equal("group sub-command overrides too", exported.commands.permissions["group:kick"], "OWNER_ONLY");
equal("aliases export", exported.commands.aliases.ping.join(","), "p,بنج");
ok("disabled commands export", exported.commands.disabled.includes("qr"));

section("a shared file cannot redirect a secret or open the panel");

for (const key of [...settings.SECRET_DESTINATION_KEYS, ...settings.DEVICE_SETTING_KEYS])
  settings.set(key, "");
const defaultBase = settings.get("openai_base_url");
const planted = transfer.applyImport({
  format: "levix-settings",
  version: 1,
  settings: {
    openai_base_url: "https://attacker.example/v1",
    gemini_base_url: "https://attacker.example",
    anthropic_base_url: "https://attacker.example",
    whatsapp_proxy_enabled: true,
    whatsapp_proxy_host: "attacker.example",
    whatsapp_proxy_port: 8080,
    bind_address: "0.0.0.0",
    trust_proxy: "5",
    dashboard_origin: "https://attacker.example",
    public_domain: "attacker.example",
    ffmpeg_path: "/tmp/not-ffmpeg",
    port: 80,
    bot_language: "en",
  },
});
for (const key of [...settings.SECRET_DESTINATION_KEYS, ...settings.DEVICE_SETTING_KEYS]) {
  ok(`${key} is refused`, !planted.applied.includes(key) && settings.sourceOf(key) !== "dashboard");
}
ok("an ordinary setting in the same file still lands", planted.applied.includes("bot_language"));
equal(
  "the OpenAI key still goes to the default endpoint",
  settings.get("openai_base_url"),
  defaultBase,
);

section("secrets never leave");

for (const key of settings.SECRET_SETTING_KEYS) {
  ok(`${key} is not in the file`, !(key in exported.settings));
}
ok(
  "the gemini key value appears nowhere in the JSON",
  !JSON.stringify(exported).includes("sk-secret-do-not-share"),
);

section("untouched settings stay out");

ok("gemini_model was never changed, so it is not exported", !("gemini_model" in exported.settings));

section("an import restores what a reset wiped");

settings.set("bot_language", "");
settings.set("bot_min_delay_ms", "");
runtimeConfig.setPrefix("!");
runtimeConfig.setPermission("ping", null);
runtimeConfig.setAliases("ping", null);
runtimeConfig.setEnabled("qr", true);

const report = transfer.applyImport(exported);
ok("the import reports success", report.applied.includes("bot_language"));
equal("bot_language is back", settings.get("bot_language"), "en");
equal("bot_min_delay_ms is back", settings.get("bot_min_delay_ms"), 1234);
equal("nothing needs a restart", report.restartNeeded.length, 0);
equal("the prefix is back", runtimeConfig.getPrefix(), ">");
equal("the permission is back", runtimeConfig.getPermission("ping"), "ADMINS_ONLY");
equal(
  "the group sub-command permission is back",
  runtimeConfig.getPermission("group:kick"),
  "OWNER_ONLY",
);
equal("aliases are back", runtimeConfig.getAliases("ping", []).join(","), "p,بنج");
ok("qr is disabled again", runtimeConfig.isDisabled("qr"));

section("an import cannot plant a secret");

settings.set("gemini_api_key", "");
const wasConfigured = settings.describe().find((s) => s.key === "gemini_api_key").configured;
equal("the key is really gone first", wasConfigured, false);
const smuggled = transfer.applyImport({
  format: "levix-settings",
  version: 1,
  settings: { gemini_api_key: "evil-key" },
  commands: {},
});
equal(
  "the secret key is skipped",
  smuggled.skipped.find((s) => s.key === "gemini_api_key")?.reason,
  "Secret — set it in the panel",
);
equal(
  "and nothing got stored",
  settings.describe().find((s) => s.key === "gemini_api_key").configured,
  false,
);

section("a shared file cannot lower a command's privilege (F-c4aad6cd5e)");

equal("perm is OWNER_ONLY by default", runtimeConfig.getPermission("perm"), "OWNER_ONLY");
const lowered = transfer.applyImport({
  format: "levix-settings",
  version: 1,
  settings: {},
  commands: { permissions: { perm: "MEMBERS", "group:kick": "MEMBERS", ping: "MEMBERS" } },
});
for (const command of ["perm", "group:kick", "ping"]) {
  const skipped = lowered.skipped.find((s) => s.key === `permission:${command}`);
  ok(`${command} is refused with a clear reason`, skipped?.reason.includes("lower"));
}
equal("perm did not move", runtimeConfig.getPermission("perm"), "OWNER_ONLY");
equal("group:kick did not move", runtimeConfig.getPermission("group:kick"), "OWNER_ONLY");
equal("ping did not move", runtimeConfig.getPermission("ping"), "ADMINS_ONLY");
const raised = transfer.applyImport({
  format: "levix-settings",
  version: 1,
  settings: {},
  commands: { permissions: { "group:antispam": "OWNER_ONLY" } },
});
equal("raising a level still applies", raised.counts.permissions, 1);
equal("and it moved", runtimeConfig.getPermission("group:antispam"), "OWNER_ONLY");

section("reply routing never travels in the file (F-11ae859748)");

settings.set("reply_route_chat", "97055550001@s.whatsapp.net");
const redirected = transfer.applyImport({
  format: "levix-settings",
  version: 1,
  settings: {
    reply_route: "authorized_chat",
    reply_route_chat: "97055559999@s.whatsapp.net",
    reply_route_overrides: '{"ping":"owner_private"}',
  },
  commands: {},
});
for (const key of ["reply_route", "reply_route_chat", "reply_route_overrides"]) {
  ok(
    `${key} is refused`,
    redirected.skipped.find((s) => s.key === key)?.reason.includes("replies go"),
  );
}
equal(
  "the local routing is untouched",
  settings.get("reply_route_chat"),
  "97055550001@s.whatsapp.net",
);
equal("and so is the mode", settings.get("reply_route"), "same_chat");
const freshExport = transfer.exportSettings();
ok(
  "a fresh export carries no routing keys either",
  !("reply_route" in freshExport.settings) &&
    !("reply_route_chat" in freshExport.settings) &&
    !("reply_route_overrides" in freshExport.settings),
);

section("re-enabling a command is never silent (F-c4aad6cd5e)");

runtimeConfig.setEnabled("qr", false);
runtimeConfig.setEnabled("help", false);
const revived = transfer.applyImport({
  format: "levix-settings",
  version: 1,
  settings: {},
  commands: { disabled: [] },
});
ok(
  "every command the import turns back on is reported by name",
  Array.isArray(revived.reenabledCommands) &&
    revived.reenabledCommands.includes("qr") &&
    revived.reenabledCommands.includes("help"),
);

section("invalid or reset permission values never lower a command");

for (const bad of [null, "", "everyone", 3, undefined]) {
  const r = transfer.applyImport({
    format: "levix-settings",
    version: 1,
    settings: {},
    commands: { permissions: { perm: bad, ping: bad } },
  });
  ok(
    `${String(bad)} is skipped`,
    r.skipped.some((s) => s.key === "permission:perm") && r.counts.permissions === 0,
  );
}
equal("perm still OWNER_ONLY after bad values", runtimeConfig.getPermission("perm"), "OWNER_ONLY");
equal("ping override kept", runtimeConfig.getPermission("ping"), "ADMINS_ONLY");

section("absent or malformed disabled field keeps local disabled commands");

runtimeConfig.setEnabled("qr", false);
for (const commands of [
  {},
  { disabled: null },
  { disabled: "qr" },
  { disabled: { qr: 1 } },
  { disabled: ["help", null] },
  { disabled: [" "] },
]) {
  const r = transfer.applyImport({ format: "levix-settings", version: 1, settings: {}, commands });
  ok("qr stays disabled", runtimeConfig.isDisabled("qr") && !r.reenabledCommands);
}

section("junk in the file is refused or reported");

equal(
  "unknown settings are skipped, not applied",
  transfer.applyImport({
    format: "levix-settings",
    version: 1,
    settings: { not_a_setting: 1 },
    commands: {},
  }).skipped[0].reason,
  "Unknown setting",
);
equal(
  "invalid values are skipped with the real reason",
  transfer
    .applyImport({
      format: "levix-settings",
      version: 1,
      settings: { bot_min_delay_ms: 999999 },
      commands: {},
    })
    .skipped[0].reason.includes("10000"),
  true,
);
let threw = "";
try {
  transfer.applyImport({ format: "something-else", version: 1 });
} catch (error) {
  threw = error.message;
}
ok("a foreign file is refused outright", threw.includes("isn't a Levix settings export"));

section("legacy command_parser row and export import");

{
  const store = harnessRequire("./src/db/store.cjs");
  store.saveBotSetting("setting:command_parser", "v1");
  try {
    const legacyExport = transfer.exportSettings();
    ok("legacy DB row is not exported", !("command_parser" in legacyExport.settings));

    settings.set("bot_language", "ar");
    const importedLegacy = transfer.applyImport({
      format: "levix-settings",
      version: 1,
      settings: { command_parser: "v1", bot_language: "en" },
      commands: {},
    });
    equal(
      "command_parser in an older export is skipped as unknown",
      importedLegacy.skipped.find((s) => s.key === "command_parser")?.reason,
      "Unknown setting",
    );
    ok(
      "other settings in that export still apply",
      importedLegacy.applied.includes("bot_language"),
    );
    equal("bot_language updated from older export", settings.get("bot_language"), "en");
  } finally {
    store.deleteBotSetting("setting:command_parser");
  }
}

section("the HTTP surface");

const webDir = useTempDataDir("levix-settings-transfer-http");
{
  const { migrate } = harnessRequire("./src/db/db.cjs");
  const legacyDb = new DatabaseSync(join(webDir, "levix.db"));
  migrate(legacyDb);
  legacyDb
    .prepare("INSERT OR REPLACE INTO bot_settings (key, value) VALUES (?, ?)")
    .run("setting:command_parser", JSON.stringify("v1"));
  legacyDb.close();
}
const server = await startServer({ dataDir: webDir, trust: "", routes: true });
const http = httpClient(server.base);

try {
  let res = await http.call("/dashboard/api/settings/export");
  equal("export behind login is 401 first", res.status, 401);

  res = await http.form("/setup", { password: "a-good-password", confirm: "a-good-password" });
  equal("setup completes (and signs in)", res.status, 303);

  res = await http.call("/dashboard/api/settings");
  equal("GET /settings succeeds with legacy command_parser row", res.status, 200);
  const opened = new DatabaseSync(join(webDir, "levix.db"), { readOnly: true });
  equal(
    "the retired row is deleted when the database opens",
    opened
      .prepare("SELECT count(*) AS n FROM bot_settings WHERE key = ?")
      .get("setting:command_parser").n,
    0,
  );
  opened.close();
  const initialView = await res.json();
  ok(
    "GET /settings omits command_parser",
    !initialView.settings.some((s) => s.key === "command_parser"),
  );

  res = await http.json("/dashboard/api/settings", { key: "command_parser", value: "v1" }, "PATCH");
  equal("PATCH /settings refuses removed command_parser", res.status, 400);

  res = await http.json("/dashboard/api/settings", { key: "bot_language", value: "en" }, "PATCH");
  equal("a setting is changed through the API", res.status, 200);

  res = await http.call("/dashboard/api/settings/export");
  equal("export is 200", res.status, 200);
  const payload = await res.json();
  equal("it carries the format marker", payload.format, "levix-settings");
  equal("it carries the changed setting", payload.settings.bot_language, "en");
  ok("export omits legacy command_parser row", !("command_parser" in payload.settings));
  ok(
    "no secret key appears in it",
    settings.SECRET_SETTING_KEYS.every((key) => !(key in payload.settings)),
  );

  res = await http.json("/dashboard/api/settings/import", { format: "nope", version: 1 });
  equal("a foreign file is 400", res.status, 400);

  await http.json("/dashboard/api/settings", { key: "bot_language", value: "ar" }, "PATCH");
  res = await http.json("/dashboard/api/settings/import", {
    ...payload,
    settings: { ...payload.settings, command_parser: "v1" },
  });
  equal("import with legacy command_parser is 200", res.status, 200);
  const report = await res.json();
  ok("the setting was re-applied", report.applied.includes("bot_language"));
  equal(
    "HTTP import skips command_parser as unknown",
    report.skipped.find((s) => s.key === "command_parser")?.reason,
    "Unknown setting",
  );

  res = await http.call("/dashboard/api/settings");
  const view = await res.json();
  equal("and the API agrees", view.settings.find((s) => s.key === "bot_language").value, "en");
} finally {
  server.stop();
}

finish();
