// CommonJS shim around permissions.esm.js.
//
// Same gotcha as sendBotMessage.cjs: we can't `require` the ESM module
// directly, so we lazy-import on first call and cache the bindings.
//
// To avoid making every call site async (a lot of legacy .cjs commands are
// synchronous in their permission gates), we also expose **synchronous**
// variants `isOwnerJidSync` / `isAdminInGroupSync`. Those rely on a snapshot
// of the ESM module that we eagerly populate during connection bootstrap by
// calling `primePermissions()` once. If the snapshot isn't ready yet the sync
// variant falls back to the conservative `false` so we never grant a
// permission we can't verify.

const logger = require("./logger.cjs");
const normalizeJidCjs = require("./normalizeJid.cjs");

let mod = null;

async function getMod() {
  if (mod) return mod;
  mod = await import("./permissions.esm.js");
  return mod;
}

/**
 * Eagerly load the ESM module so the sync variants below can use it.
 * Returns true when the module is loaded, false when it is not. Keeps the log
 * and stays best-effort for callers that ignore the result.
 */
async function primePermissions() {
  try {
    await getMod();
    return true;
  } catch (err) {
    logger.error({ err }, "[permissions.cjs] prime failed");
    return false;
  }
}

function isOwnerJidSync(jid, groupMetadata) {
  if (!mod) return false;
  try {
    return mod.isOwnerJid(jid, groupMetadata);
  } catch (err) {
    logger.error({ err }, "[permissions.cjs] isOwnerJidSync failed");
    return false;
  }
}

function isBotAdminUserSync(jid, groupMetadata) {
  if (!mod) return false;
  try {
    return mod.isBotAdminUser(jid, groupMetadata);
  } catch (err) {
    logger.error({ err }, "[permissions.cjs] isBotAdminUserSync failed");
    return false;
  }
}

function hasBotPrivilegesSync(jid, groupMetadata) {
  if (!mod) return false;
  try {
    return mod.hasBotPrivileges(jid, groupMetadata);
  } catch (err) {
    logger.error({ err }, "[permissions.cjs] hasBotPrivilegesSync failed");
    return false;
  }
}

function isAdminInGroupSync(groupMetadata, jid) {
  if (!mod) return false;
  try {
    return mod.isAdminInGroup(groupMetadata, jid);
  } catch (err) {
    logger.error({ err }, "[permissions.cjs] isAdminInGroupSync failed");
    return false;
  }
}

function isBotAdminInGroupSync(groupMetadata, sock) {
  if (!mod) return false;
  try {
    return mod.isBotAdminInGroup(groupMetadata, sock);
  } catch (err) {
    logger.error({ err }, "[permissions.cjs] isBotAdminInGroupSync failed");
    return false;
  }
}

function sameUserSync(a, b) {
  if (!mod) return false;
  try {
    return mod.sameUser(a, b);
  } catch {
    return false;
  }
}

function collectNormalized(values) {
  const seen = new Set();
  const out = [];
  for (const value of values || []) {
    const norm = normalizeJidCjs(value);
    if (norm && !seen.has(norm)) {
      seen.add(norm);
      out.push(norm);
    }
  }
  return out;
}

function getSenderCandidatesSync(msg, sock) {
  if (mod?.getSenderCandidates) {
    try {
      return mod.getSenderCandidates(msg, sock);
    } catch (err) {
      logger.error({ err }, "[permissions.cjs] getSenderCandidatesSync failed");
    }
  }
  if (!msg) return [];
  const key = msg.key || {};
  let raw;
  if (key.fromMe) raw = [sock?.user?.id, sock?.user?.lid];
  else if (key.remoteJid?.endsWith("@g.us")) {
    raw = [key.participant, key.participantAlt, key.participantPn, key.senderPn];
  } else {
    raw = [key.remoteJid, key.remoteJidAlt, key.senderPn];
  }
  return collectNormalized(raw);
}

function participantIdsSync(participant) {
  if (mod?.participantIds) return mod.participantIds(participant);
  if (!participant) return [];
  return [participant.id, participant.lid, participant.phoneNumber, participant.jid].filter(
    Boolean,
  );
}

function findGroupParticipantSync(groupMetadata, jidOrList) {
  if (mod?.findGroupParticipant) {
    try {
      return mod.findGroupParticipant(groupMetadata, jidOrList);
    } catch (err) {
      logger.error({ err }, "[permissions.cjs] findGroupParticipantSync failed");
    }
  }
  const targets = collectNormalized(Array.isArray(jidOrList) ? jidOrList : [jidOrList]);
  if (!groupMetadata?.participants || !targets.length) return null;
  return (
    groupMetadata.participants.find((p) =>
      [p.id, p.lid, p.phoneNumber, p.jid]
        .filter(Boolean)
        .some((pid) => targets.includes(normalizeJidCjs(pid))),
    ) || null
  );
}

function rosterJidForSync(groupMetadata, jidOrList) {
  if (mod?.rosterJidFor) {
    try {
      return mod.rosterJidFor(groupMetadata, jidOrList);
    } catch (err) {
      logger.error({ err }, "[permissions.cjs] rosterJidForSync failed");
    }
  }
  const found = findGroupParticipantSync(groupMetadata, jidOrList);
  if (found?.id) return found.id;
  const list = Array.isArray(jidOrList) ? jidOrList : [jidOrList];
  return collectNormalized(list)[0] || list.find(Boolean) || null;
}

async function isOwnerJid(jid, groupMetadata) {
  const m = await getMod();
  return m.isOwnerJid(jid, groupMetadata);
}

async function isAdminInGroup(groupMetadata, jid) {
  const m = await getMod();
  return m.isAdminInGroup(groupMetadata, jid);
}

async function isBotAdminInGroup(groupMetadata, sock) {
  const m = await getMod();
  return m.isBotAdminInGroup(groupMetadata, sock);
}

async function bootstrapOwners(values, verifiedSelf) {
  const m = await getMod();
  return m.bootstrapOwners(values, verifiedSelf);
}

async function addBootstrapOwner(value) {
  const m = await getMod();
  return m.addBootstrapOwner(value);
}

async function isBotAdminUser(jid, groupMetadata) {
  const m = await getMod();
  return m.isBotAdminUser(jid, groupMetadata);
}

async function grantRole(target, role) {
  const m = await getMod();
  return m.grantRole(target, role);
}

async function revokeRole(target, role, verifiedAliases) {
  const m = await getMod();
  return m.revokeRole(target, role, verifiedAliases);
}

async function listRoles() {
  const m = await getMod();
  return m.listRoles();
}

// An admins-only group accepts a message from the linked account only when it is
// an admin there.
function canPostToGroupSync(groupMetadata, sock) {
  const restricted = groupMetadata?.announce === true || groupMetadata?.isCommunityAnnounce;
  return !restricted || isBotAdminInGroupSync(groupMetadata, sock);
}

module.exports = {
  canPostToGroupSync,
  primePermissions,
  isOwnerJid,
  isAdminInGroup,
  isBotAdminInGroup,
  bootstrapOwners,
  addBootstrapOwner,
  isBotAdminUser,
  grantRole,
  revokeRole,
  listRoles,
  isOwnerJidSync,
  isBotAdminUserSync,
  hasBotPrivilegesSync,
  isAdminInGroupSync,
  isBotAdminInGroupSync,
  sameUserSync,
  getSenderCandidatesSync,
  findGroupParticipantSync,
  participantIdsSync,
  rosterJidForSync,
};
