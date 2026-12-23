// Share settings as a file: export what the operator changed, import it back
// on another install — the "my friend set their bot up like mine" flow.
//
// Three rules make the file safe to pass around:
//
//   * Secrets never leave. API keys, the proxy password, the panel password —
//     every `type: "secret"` setting is skipped on export AND refused on
//     import, so a shared file can't carry a credential and can't overwrite
//     the importer's own. Everyone fills their own keys in the panel.
//   * Nothing that decides where a secret goes travels either (`sendsSecret`:
//     each provider's base URL and the WhatsApp proxy). Otherwise a shared
//     file could send the importer's own API key, or every WhatsApp
//     connection, to the sharer's server.
//   * Nothing that decides where a message goes travels either (`reply_route*`:
//     the reply destination, the authorized chat and its per-command overrides).
//     A shared file otherwise redirects every reply of this install — secrets
//     and progress included — to the sharer's own chat (security audit
//     F-11ae859748). The importer sets its own routing in the panel.
//   * Nothing that describes the machine travels (`local`: port, bind
//     address, proxy hops, domain, extra origin, ffmpeg binary). Those widen
//     who can reach the panel or pick the program that runs on media.
//   * Only overrides are exported. A setting the operator never touched stays
//     out of the file, so the importer keeps following their own shipped
//     defaults wherever the sharer also hadn't changed anything.
//
// What is covered: every other `setting:*` row (AI provider and models,
// language, delays, thumbnails, …) plus the command
// table — prefix, permission overrides, alias overrides, disabled commands.
// Not covered on purpose: per-group config and the memory files (they are
// personal data, not settings), the AI persona (a behaviour file the
// operator authors, shared by copy-paste if wanted), and account security
// (`auth:password`, `auth:recovery-email`). The recovery address is sealed
// outside the settings list and must never be added to this file.

const settings = require("../config/settings.cjs");
const runtimeConfig = require("../config/runtime-config.cjs");
const logger = require("../utils/logger.cjs");
const {
  invalidateDiscoveryCache,
  applyCapabilityGuards,
  resolveCapabilities,
} = require("./modelRegistry.cjs");

const FORMAT = "levix-settings";
const VERSION = 1;

// Reply routing decides where this install's replies go. Like the
// secret-destination keys, it never travels in a shared file: an imported
// file would silently redirect every command reply to the sharer's chat
// (security audit F-11ae859748).
const REPLY_ROUTE_KEYS = ["reply_route", "reply_route_chat", "reply_route_overrides"];

function isPlainObject(value) {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

/** Why a setting never travels in this file, or null when it may. */
function refusal(key) {
  // A hand-crafted file doesn't get to plant a credential.
  if (settings.SECRET_SETTING_KEYS.includes(key)) return "Secret — set it in the panel";
  if (settings.SECRET_DESTINATION_KEYS.includes(key))
    return "Decides where a secret goes. Set it in the panel";
  if (REPLY_ROUTE_KEYS.includes(key))
    return "Decides where replies go. Set it in the panel";
  if (settings.DEVICE_SETTING_KEYS.includes(key))
    return "Belongs to this machine. Set it in the panel";
  return null;
}

/**
 * The file a friend shares. Hand the JSON straight to the importer UI.
 */
function exportSettings() {
  const exported = {};
  for (const key of settings.SETTING_KEYS) {
    if (refusal(key)) continue;
    if (settings.sourceOf(key) !== "dashboard") continue;
    exported[key] = settings.get(key);
  }

  // Hand-edited rows can't happen through the panel, but a copy that passed
  // through someone's editor might — export only the levels the code acts on.
  const permissions = {};
  for (const [command, level] of Object.entries(runtimeConfig.permissionOverrides())) {
    if (runtimeConfig.PERMISSION_LEVELS.includes(level)) permissions[command] = level;
  }
  const aliases = {};
  for (const [command, list] of Object.entries(runtimeConfig.aliasOverrides())) {
    if (Array.isArray(list)) aliases[command] = list.map(String);
  }

  return {
    format: FORMAT,
    version: VERSION,
    exportedAt: new Date().toISOString(),
    settings: exported,
    commands: {
      prefix: runtimeConfig.getPrefix(),
      permissions,
      aliases,
      disabled: runtimeConfig.disabledCommands(),
    },
  };
}

/**
 * Apply one non-secret setting exactly the way PATCH /dashboard/api/settings
 * does: model-capability guards around vision/STT, discovery-cache drops when
 * a credential or endpoint moves. The PATCH route calls this too, so a hand
 * edit and an import can't drift apart.
 *
 * @returns the value actually in force afterwards
 */
function applySettingChange(key, value) {
  if (key === "ai_vision_enabled" || key === "ai_stt_enabled") {
    const provider = String(settings.get("ai_provider") || "gemini");
    const modelKey =
      provider === "gemini"
        ? "gemini_model"
        : provider === "anthropic"
          ? "anthropic_model"
          : "openai_model";
    const resolved = resolveCapabilities(provider, settings.get(modelKey));
    const next = applyCapabilityGuards({
      visionEnabled: key === "ai_vision_enabled" ? value : settings.get("ai_vision_enabled"),
      sttEnabled: key === "ai_stt_enabled" ? value : settings.get("ai_stt_enabled"),
      capabilities: resolved.capabilities,
      capabilitySource: resolved.capabilitySource,
      autoDetect: settings.get("ai_auto_detect_capabilities"),
    });
    if (key === "ai_vision_enabled") value = next.visionEnabled;
    if (key === "ai_stt_enabled") value = next.sttEnabled;
  }

  settings.set(key, value);

  if (key.includes("api_key") || key.includes("base_url")) {
    const prov = key.startsWith("gemini")
      ? "gemini"
      : key.startsWith("anthropic")
        ? "anthropic"
        : key.startsWith("openai")
          ? "openai"
          : null;
    if (prov) invalidateDiscoveryCache(prov);
    else invalidateDiscoveryCache();
  }
  if (
    key === "ai_provider" ||
    key === "gemini_model" ||
    key === "openai_model" ||
    key === "anthropic_model"
  ) {
    const provider = key === "ai_provider" ? String(value || "gemini") : key.split("_")[0];
    const modelKey =
      provider === "gemini"
        ? "gemini_model"
        : provider === "anthropic"
          ? "anthropic_model"
          : "openai_model";
    const modelId = key.endsWith("_model") ? value : settings.get(modelKey);
    const resolved = resolveCapabilities(provider, modelId);
    const next = applyCapabilityGuards({
      visionEnabled: settings.get("ai_vision_enabled"),
      sttEnabled: settings.get("ai_stt_enabled"),
      capabilities: resolved.capabilities,
      capabilitySource: resolved.capabilitySource,
      autoDetect: settings.get("ai_auto_detect_capabilities"),
    });
    if (Boolean(settings.get("ai_vision_enabled")) !== next.visionEnabled) {
      settings.set("ai_vision_enabled", next.visionEnabled);
    }
    if (Boolean(settings.get("ai_stt_enabled")) !== next.sttEnabled) {
      settings.set("ai_stt_enabled", next.sttEnabled);
    }
  }
  return settings.get(key);
}

/**
 * Apply a shared file to this install. One bad value never stops the rest —
 * it is reported and the import carries on.
 *
 * @returns {object} a report the panel shows: what landed, what didn't, and
 *   which keys wait for a restart.
 */
function applyImport(payload) {
  if (!isPlainObject(payload) || payload.format !== FORMAT) {
    throw new Error("That file isn't a Levix settings export");
  }
  if (payload.version !== VERSION) {
    throw new Error(`Unsupported export version: ${String(payload.version)}`);
  }

  const report = { applied: [], skipped: [], restartNeeded: [], counts: {} };

  for (const [key, value] of Object.entries(
    isPlainObject(payload.settings) ? payload.settings : {},
  )) {
    if (!settings.SETTING_KEYS.includes(key)) {
      report.skipped.push({ key, reason: "Unknown setting" });
      continue;
    }
    const reason = refusal(key);
    if (reason) {
      report.skipped.push({ key, reason });
      continue;
    }
    try {
      applySettingChange(key, value);
      report.applied.push(key);
      if (settings.RESTART_SETTING_KEYS.includes(key)) report.restartNeeded.push(key);
    } catch (error) {
      report.skipped.push({ key, reason: error.message });
    }
  }

  const commands = isPlainObject(payload.commands) ? payload.commands : {};
  const commandReport = { permissions: 0, aliases: 0, disabled: 0 };

  if (typeof commands.prefix === "string" && commands.prefix.trim()) {
    try {
      runtimeConfig.setPrefix(commands.prefix);
      report.applied.push("prefix");
    } catch (error) {
      report.skipped.push({ key: "prefix", reason: error.message });
    }
  }

  for (const [command, level] of Object.entries(
    isPlainObject(commands.permissions) ? commands.permissions : {},
  )) {
    // A shared file may raise a command's privilege but never lower it:
    // OWNER_ONLY commands (perm, restart, stopbot) would otherwise drop to
    // MEMBERS for every remote member of this install, and the sharer —
    // themselves a member here — could run them (security audit
    // F-c4aad6cd5e). The importer raises levels it wants in the panel.
    // Only an explicit allowed level applies. Null, empty, unknown or non-string
    // values would reset the override to the default (a silent lowering).
    const imported = runtimeConfig.PERMISSION_LEVELS.indexOf(level);
    if (imported < 0) {
      report.skipped.push({
        key: `permission:${command}`,
        reason: "Not a valid permission level",
      });
      continue;
    }
    const active = runtimeConfig.PERMISSION_LEVELS.indexOf(runtimeConfig.getPermission(command));
    if (imported < active) {
      report.skipped.push({
        key: `permission:${command}`,
        reason: "Would lower a command's permission — set it in the panel",
      });
      continue;
    }
    try {
      runtimeConfig.setPermission(command, level);
      commandReport.permissions += 1;
    } catch (error) {
      report.skipped.push({ key: `permission:${command}`, reason: error.message });
    }
  }

  for (const [command, list] of Object.entries(
    isPlainObject(commands.aliases) ? commands.aliases : {},
  )) {
    try {
      runtimeConfig.setAliases(command, Array.isArray(list) ? list : null);
      commandReport.aliases += 1;
    } catch (error) {
      report.skipped.push({ key: `aliases:${command}`, reason: error.message });
    }
  }

  // An explicit list replaces the local one in one write. Report what it
  // re-enables only after the replacement succeeds.
  const disabled = commands.disabled;
  if (disabled !== undefined) {
    if (Array.isArray(disabled) && disabled.every((name) => typeof name === "string" && name.trim())) {
      const wanted = new Set(disabled);
      const reenabled = runtimeConfig.disabledCommands().filter((name) => !wanted.has(name));
      try {
        runtimeConfig.setDisabledCommands(wanted);
        commandReport.disabled = wanted.size;
        report.applied.push("disabled_commands");
        if (reenabled.length) report.reenabledCommands = reenabled;
      } catch (error) {
        report.skipped.push({ key: "disabled_commands", reason: error.message });
      }
    } else {
      report.skipped.push({
        key: "disabled_commands",
        reason: "Expected a list of command names — local disabled commands kept",
      });
    }
  }

  report.counts = commandReport;
  logger.info(
    {
      applied: report.applied.length,
      skipped: report.skipped.length,
      reenabled: report.reenabledCommands?.length ?? 0,
    },
    "[settings] import applied",
  );
  return report;
}

module.exports = {
  FORMAT,
  VERSION,
  exportSettings,
  applyImport,
  applySettingChange,
};

// A Gemini thought signature is valid only for the model, endpoint and project
// that issued it. Panel saves, imports and backup restore all apply settings
// here, and set() notifies commands that write a setting directly.
const GEMINI_SIGNATURE_SETTINGS = new Set(["gemini_model", "gemini_base_url", "gemini_api_key"]);
settings.onChange((key) => {
  if (!GEMINI_SIGNATURE_SETTINGS.has(key)) return;
  const store = require("../db/store.cjs");
  // Move the generation before the sweep. emitChange swallows a sweep
  // failure and the setting still saves; an in-flight turn must still see
  // that the value changed and changed back.
  store.bumpGeminiSignatureGeneration();
  try {
    store.stripGeminiThoughtSignatures();
  } catch (error) {
    store.markGeminiSignatureSweepPending();
    logger.error({ err: error, key }, "[ai_history] thought-signature sweep failed");
  }
});
