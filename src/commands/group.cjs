// file: /commands/group.js (Permission-aware sub-command router)
//
// All sub-command checks run through the single `capabilities/authorize.cjs` gate.

const fs = require("fs");
const path = require("path");
const logger = require("../utils/logger.cjs");
const runtimeConfig = require("../config/runtime-config.cjs");
const settings = require("../config/settings.cjs");
const { resolveGroupMetadata } = require("../utils/groupMetadataCache.cjs");
const { accountEpoch } = require("../utils/storage.cjs");
const { langForCommand, withLang, t } = require("../utils/i18n.cjs");
const { attachCommandDocs } = require("../utils/commandDocs.cjs");
const { actorFromMessage } = require("../capabilities/actors.cjs");
const { authorize } = require("../capabilities/authorize.cjs");
const { Refused } = require("../capabilities/errors.cjs");

// --- Sub-command Loader ---
//
// Same story as the top-level command loader: read the directory normally, and
// take a generated manifest instead when there is no directory to read (a
// packaged executable). See scripts/build-sea.mjs.
const subCommands = new Map();

function register(command, label) {
  try {
    if (!command?.name) return;
    attachCommandDocs(command, "group");
    subCommands.set(command.name, command);
    if (Array.isArray(command.aliases)) {
      command.aliases.forEach((alias) => {
        subCommands.set(alias, command);
      });
    }
  } catch (error) {
    logger.error({ err: error, file: label }, `Failed to load group sub-command from ${label}`);
  }
}

let manifest = null;
try {
  const loaded = require("./group/_manifest.cjs");
  if (Array.isArray(loaded)) manifest = loaded;
} catch (error) {
  if (error?.code !== "MODULE_NOT_FOUND") {
    logger.error({ err: error }, "[group] manifest failed to load");
  }
}

if (manifest) {
  for (const entry of manifest) register(entry.module, entry.label);
} else {
  const subCommandsPath = path.join(__dirname, "group");
  for (const file of fs.readdirSync(subCommandsPath)) {
    if (!file.endsWith(".cjs") || file.startsWith("_")) continue;
    try {
      register(require(path.join(subCommandsPath, file)), file);
    } catch (error) {
      logger.error({ err: error, file }, `Failed to load group sub-command from ${file}`);
    }
  }
}

// The dispatcher passes the fresh roster it already read. A direct call reads
// with `{ fresh: true }` so a stale admin flag cannot grant the sub-command.
async function authMetadataFor(sock, msg, ctx) {
  if (ctx && Object.prototype.hasOwnProperty.call(ctx, "authGroupMetadata")) {
    return ctx.authGroupMetadata;
  }
  const jid = msg?.key?.remoteJid;
  if (!jid || !String(jid).endsWith("@g.us")) return null;
  return resolveGroupMetadata(sock, jid, { fresh: true });
}

function refusalText(error) {
  if (error.status === "disabled") return t("bot.group.group.disabled");
  if (error.reason === "scope") {
    return t(
      error.detail?.expected === "private"
        ? "bot.core.commandHandler.privateOnly"
        : "bot.core.commandHandler.groupsOnly",
    );
  }
  if (error.reason === "permission") {
    return error.detail?.message || t("bot.group.group.noPermission");
  }
  if (error.reason === "admin") return t("bot.group.group.userAdminRequired");
  if (error.reason === "botAdmin") return t("bot.group.group.botAdminRequired");
  return null;
}

module.exports = {
  name: "group",
  chat: "group",

  async execute(sock, msg, args, body, groupMetadata, ctx) {
    const subCommandName = args.shift()?.toLowerCase();

    if (!subCommandName) {
      return await sock.sendMessage(msg.key.remoteJid, {
        text: t("bot.group.group.missingSubCommand"),
      });
    }

    const subCommand = subCommands.get(subCommandName);
    if (!subCommand) {
      return await sock.sendMessage(msg.key.remoteJid, {
        text: t("bot.group.group.unknownSubCommand", {
          name: subCommandName,
          prefix: runtimeConfig.getPrefix(),
        }),
      });
    }

    // The dispatcher judged the language against `!group`'s own syntax, where
    // `kick` looks like an English word. Judge it again against the
    // sub-command's, the way a direct `!kick` is judged.
    const lang = langForCommand(subCommand, args);
    return withLang(lang, () =>
      runSubCommand(sock, msg, args, body, groupMetadata, subCommand, ctx),
    );
  },
};

async function runSubCommand(sock, msg, args, body, groupMetadata, subCommand, ctx) {
  const subCommandName = subCommand.name;
  const authMetadata = await authMetadataFor(sock, msg, ctx);
  const chat = msg.key.remoteJid;
  const entryEpoch = Number.isInteger(ctx?.accountEpoch) ? ctx.accountEpoch : accountEpoch();

  let actor;
  try {
    actor = actorFromMessage(msg, sock);
  } catch {
    return;
  }

  try {
    authorize(
      {
        permissionKey: `group:${subCommandName}`,
        chat: subCommand.chat || "all",
        userAdminRequired: Boolean(subCommand.userAdminRequired),
        botAdminRequired: Boolean(subCommand.botAdminRequired),
      },
      {
        actor,
        chat,
        sourceChat: chat,
        source: "group",
        sock,
        accountEpoch: entryEpoch,
        signal: ctx?.signal,
        authMetadata,
      },
      // Keep `!group deletenote`'s private-chat access from widening to bot admins.
      { rosterOptional: true, privateBotAdmin: false },
    );
  } catch (error) {
    if (!(error instanceof Refused)) throw error;
    if (error.status === "stale") {
      logger.debug("[group] skipped account work after account change");
      return;
    }
    const text = refusalText(error);
    if (text) await sock.sendMessage(chat, { text });
    return;
  }

  try {
    await subCommand.execute(sock, msg, args, body, groupMetadata, {
      nested: true,
      accountEpoch: entryEpoch,
    });
  } catch (error) {
    logger.error({ err: error, subCommand: subCommandName }, "Error executing a group sub-command");
    await sock.sendMessage(chat, {
      text: t("bot.group.group.failed", {
        errorName: error.name || "Error",
        // Same rule as the dispatcher's failure reply: an SDK error can echo a
        // credential, and the chat must never be where it lands.
        errorMessage: settings.redactSecrets(error.message) || t("bot.group.group.unknownError"),
      }),
    });
  }
}
