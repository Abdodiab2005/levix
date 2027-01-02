// The one ordered list of checks for commands, `!group`, reactions and
// capabilities (docs/plans/v6/A1-PLAN.md, step 5). A caller names its source
// and cannot skip a check.
//
// It is synchronous on purpose: called right before a send, nothing can change
// between the check and the send.

const runtimeConfig = require("../config/runtime-config.cjs");
const { accountEpoch } = require("../db/store.cjs");
const { canonicalJid } = require("../messaging/router.cjs");
const { getCached, isRosterStale } = require("../utils/groupMetadataCache.cjs");
const { t } = require("../utils/i18n.cjs");
const logger = require("../utils/logger.cjs");
const { evaluatePermissionLevel } = require("../utils/permissionLevel.cjs");
const {
  isActor,
  isOwnChat,
  linkedParticipant,
  rolesOf,
  verifiedAliasesOf,
} = require("./actors.cjs");
const { Refused } = require("./errors.cjs");
const { PRIVATE_SCOPE, resolveProfileForAliases } = require("./permissionProfiles.cjs");

const isGroupJid = (jid) => typeof jid === "string" && jid.endsWith("@g.us");
const PROFILE_ELIGIBLE_LEVELS = new Set(["MEMBERS", "ALL", "ADMINS_ONLY", "ADMINS_OWNER"]);

/** A socket that is still the live one and has finished starting. */
function isReady(sock) {
  const live = sock?.[Symbol.for("levix.socketLive")];
  return (
    Boolean(sock) &&
    sock[Symbol.for("levix.runtimeReady")] !== false &&
    (typeof live !== "function" || live())
  );
}

function isValidRoster(roster, chat) {
  return Boolean(
    roster &&
      Array.isArray(roster.participants) &&
      canonicalJid(roster.id) === canonicalJid(chat),
  );
}

function resolveRoster(ctx, chat) {
  const raw = Object.hasOwn(ctx, "authMetadata")
    ? ctx.authMetadata
    : isRosterStale(chat)
      ? null
      : getCached(chat);
  return isValidRoster(raw, chat) ? raw : null;
}

/**
 * @param {object} definition - the registered capability or command shape
 * @param {object} ctx
 * @param {object} ctx.actor             - from actors.cjs
 * @param {string} ctx.chat              - where the work happens; for a send, the destination
 * @param {string} [ctx.sourceChat]      - where the person asked, when `chat` is a destination
 * @param {string} [ctx.source]          - "text" | "group" | "reaction" | "command" | "ai" | "dashboard"
 * @param {number} ctx.accountEpoch      - captured when the work started
 * @param {object} [ctx.sock]
 * @param {AbortSignal} [ctx.signal]
 * @param {object|null} [ctx.authMetadata] - caller's verified roster (undefined falls back to fresh cache)
 * @param {object} [options]
 * @param {boolean} [options.effect=false] - something leaves this device
 * @param {(name: string) => boolean} [options.entitled]
 * @param {boolean} [options.rosterOptional=false] - typed commands: the roster only decides roles
 *   and admins-only. Without it, or without the sender in it, commands that need no group role
 *   still run; role requirements stay closed
 * @param {boolean} [options.privateBotAdmin=true] - false for `!group <sub>` so private-chat access does not widen
 */
function authorize(definition, ctx, options = {}) {
  const { effect = false, entitled, privateBotAdmin = true, rosterOptional = false } = options;
  const { actor, chat, sock, signal, source } = ctx;
  if (!isActor(actor)) throw new Refused("denied", "actor");
  if (signal?.aborted) throw new Refused("cancelled", "aborted");
  if (accountEpoch() !== ctx.accountEpoch) throw new Refused("stale", "account");
  if (effect && !isReady(sock)) throw new Refused("denied", "session");

  const { permissionKey } = definition;
  const plainName = permissionKey.replace(/^group:/, "");
  if (runtimeConfig.isDisabled(permissionKey) || runtimeConfig.isDisabled(plainName))
    throw new Refused("disabled", "disabled");

  const isGroup = isGroupJid(chat);
  const chatScope = (definition.chat || "all").toLowerCase();
  // A0-2: chat scope is enforced uniformly across typed commands, `!group <sub>` and reactions.
  if (chatScope === "group" && !isGroup)
    throw new Refused("denied", "scope", { expected: "group" });

  const roster = isGroup ? resolveRoster(ctx, chat) : null;
  const isReaction = source === "reaction";
  const rawRoles = rolesOf(actor, roster, { sock, strict: isReaction });
  const roles =
    !isGroup && !privateBotAdmin
      ? { ...rawRoles, isBotAdmin: false, isSenderAdmin: false }
      : rawRoles;
  const bot = isGroup && roster ? linkedParticipant(roster, sock) : null;
  const linkedIsAdmin =
    Boolean(bot) && (bot.admin === "admin" || bot.admin === "superadmin");

  if (isGroup && roster) {
    // A typed command never required the sender or the linked account to be
    // found in the roster. An unmapped LID or PN row must not silence it; the
    // role checks below stay closed for whoever is not found.
    if (!rosterOptional && !bot)
      throw new Refused("denied", "destination", { why: "botParticipant" });
    if (!rosterOptional && !roles.isParticipant)
      throw new Refused("denied", "destination", { why: "participant" });
    // A0-5: only WhatsApp group admins can write in an admins-only group.
    // A role in Levix does not change WhatsApp posting restrictions.
    const adminsOnly = rosterOptional ? roster.announce === true : roster.announce !== false;
    if (adminsOnly || roster.isCommunityAnnounce) {
      if (!roles.isGroupAdmin || (effect && !linkedIsAdmin)) {
        throw new Refused("denied", "adminsOnly", {
          isGroupAdmin: roles.isGroupAdmin,
          linkedIsAdmin,
        });
      }
    }
  }

  if (chatScope === "private" && isGroup)
    throw new Refused("denied", "scope", { expected: "private" });

  const level = runtimeConfig.getPermission(permissionKey);
  // Check order (docs/plans/v6/PERMISSIONS.md):
  //   1. Owner has every right and ignores profiles.
  //   2. Disabled commands stayed off above.
  //   3. WhatsApp requirements (admins-only above; roster, group-admin and
  //      bot-admin below) still apply; a grant never replaces them.
  //   4. OWNER_ONLY commands cannot be granted (not in PROFILE_ELIGIBLE_LEVELS).
  //   5. A profile exists for this person and scope: only its grants are allowed.
  //   6. No profile: command levels and bot-admin role apply unchanged.
  const profileScope = isGroup ? canonicalJid(chat) : PRIVATE_SCOPE;
  const profile =
    !roles.isOwner && PROFILE_ELIGIBLE_LEVELS.has(level) && profileScope
      ? resolveProfileForAliases(verifiedAliasesOf(actor), profileScope)
      : null;

  if (profile) {
    if (!profile.grants.has(`command:${permissionKey}`)) {
      throw new Refused("denied", "permission", {
        level,
        profile: profile.id,
        message: t("bot.group.group.noPermission"),
        unknownLevel: false,
      });
    }
  } else {
    const verdict = evaluatePermissionLevel(level, { ...roles, isGroup });
    if (verdict.unknownLevel) {
      logger.warn(`Unknown permission level: ${level} for command: ${permissionKey}`);
    }
    if (!verdict.hasPermission) {
      throw new Refused("denied", "permission", {
        level,
        message: verdict.reason,
        unknownLevel: verdict.unknownLevel,
      });
    }
  }

  if (isGroup && !roster && !rosterOptional) throw new Refused("denied", "roster");

  // In a group, an admin command needs a WhatsApp group admin: neither the bot
  // owner nor a Levix bot-admin role substitutes, so the bot never moderates for
  // somebody WhatsApp would not let do it. A private chat has no group admins,
  // so there the owner or a bot admin runs it.
  const canRunAdmin = isGroup ? roles.isGroupAdmin : roles.isSenderAdmin || roles.isOwner;
  if (definition.userAdminRequired && !canRunAdmin) throw new Refused("denied", "admin");

  if (definition.botAdminRequired && !linkedIsAdmin) throw new Refused("denied", "botAdmin");

  if (
    !isGroup &&
    effect &&
    chat !== ctx.sourceChat &&
    !isOwnChat(actor, chat) &&
    !roles.isOwner
  ) {
    // Somebody else's private chat. Only the owner can write to people there.
    throw new Refused("denied", "destination", { why: "privateChat" });
  }

  if (definition.entitlement && !entitled?.(definition.entitlement))
    throw new Refused("denied", "entitlement");

  return { roles, roster, bot, linkedIsAdmin };
}

module.exports = { authorize, isGroupJid };
