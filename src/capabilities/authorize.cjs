// The one ordered list of checks. A caller names its source. It cannot skip a
// check. Step 5 of docs/plans/v6/A1-PLAN.md moves commands, `!group` and
// reactions onto it.
//
// It is synchronous on purpose: called right before a send, nothing can change
// between the check and the send.

const runtimeConfig = require("../config/runtime-config.cjs");
const { accountEpoch } = require("../db/store.cjs");
const { getCached, isRosterStale } = require("../utils/groupMetadataCache.cjs");
const { evaluatePermissionLevel } = require("../utils/permissionLevel.cjs");
const { isBotAdminInGroupSync } = require("../utils/permissions.cjs");
const { isActor, isOwnChat, rolesOf } = require("./actors.cjs");
const { Refused } = require("./errors.cjs");

const isGroupJid = (jid) => jid.endsWith("@g.us");

/** A socket that is still the live one and has finished starting. */
function isReady(sock) {
  const live = sock?.[Symbol.for("levix.socketLive")];
  return (
    Boolean(sock) &&
    sock[Symbol.for("levix.runtimeReady")] !== false &&
    (typeof live !== "function" || live())
  );
}

function rosterOf(chat) {
  const roster = isRosterStale(chat) ? null : getCached(chat);
  if (!Array.isArray(roster?.participants) || roster.id !== chat)
    throw new Refused("denied", "roster");
  return roster;
}

/**
 * @param {object} definition - the registered capability
 * @param {object} ctx
 * @param {object} ctx.actor        - from actors.cjs
 * @param {string} ctx.chat         - where the work happens; for a send, the destination
 * @param {string} [ctx.sourceChat] - where the person asked, when `chat` is a destination
 * @param {number} ctx.accountEpoch - captured when the work started
 * @param {object} [ctx.sock]
 * @param {AbortSignal} [ctx.signal]
 * @param {object} options
 * @param {boolean} options.effect  - something leaves this device
 * @param {(name: string) => boolean} options.entitled
 */
function authorize(definition, ctx, { effect = false, entitled }) {
  const { actor, chat, sock, signal } = ctx;
  if (!isActor(actor)) throw new Refused("denied", "actor");
  if (signal?.aborted) throw new Refused("cancelled", "aborted");
  if (accountEpoch() !== ctx.accountEpoch) throw new Refused("stale", "account");
  if (effect && !isReady(sock)) throw new Refused("denied", "session");

  const { permissionKey } = definition;
  const plainName = permissionKey.replace(/^group:/, "");
  if (runtimeConfig.isDisabled(permissionKey) || runtimeConfig.isDisabled(plainName))
    throw new Refused("disabled", "disabled");

  const isGroup = isGroupJid(chat);
  if (definition.chat === "group" && !isGroup) throw new Refused("denied", "scope");
  if (definition.chat === "private" && isGroup) throw new Refused("denied", "scope");

  const roster = isGroup ? rosterOf(chat) : null;
  const roles = rolesOf(actor, roster);
  const level = runtimeConfig.getPermission(permissionKey);
  if (!evaluatePermissionLevel(level, { ...roles, isGroup }).hasPermission)
    throw new Refused("denied", "permission");
  // A0-1: the bot owner may run admin commands without being a group admin.
  if (definition.userAdminRequired && !roles.isSenderAdmin && !roles.isOwner)
    throw new Refused("denied", "admin");

  if (isGroup) {
    const linkedIsAdmin = isBotAdminInGroupSync(roster, sock);
    if (definition.botAdminRequired && !linkedIsAdmin) throw new Refused("denied", "botAdmin");
    if (!roles.isParticipant) throw new Refused("denied", "destination");
    // Only WhatsApp admins can write here. A role in Levix does not change that.
    if (roster.announce !== false || roster.isCommunityAnnounce) {
      if (!roles.isGroupAdmin || (effect && !linkedIsAdmin))
        throw new Refused("denied", "adminsOnly");
    }
  } else if (effect && chat !== ctx.sourceChat && !isOwnChat(actor, chat) && !roles.isOwner) {
    // Somebody else's private chat. Only the owner can write to people there.
    throw new Refused("denied", "destination");
  }

  if (definition.entitlement && !entitled(definition.entitlement))
    throw new Refused("denied", "entitlement");
}

module.exports = { authorize, isGroupJid };
