// Who a capability acts for.
//
// An actor is made from the message that started the work, and only here. A
// plain object with the owner's address is nobody. Identity is fixed when the
// actor is made. Roles are read again at every check, so a revoked role stops
// work that is already running.

const secrets = require("../config/secrets.cjs");
const store = require("../db/store.cjs");
const { MAX_IDENTITY_ALIASES } = require("../automation/limits.cjs");
const { linkedIdentity } = require("../messaging/identity.cjs");
const { canonicalJid } = require("../messaging/router.cjs");
const normalizeJid = require("../utils/normalizeJid.cjs");
const {
  getSenderCandidatesSync,
  isBotAdminUserSync,
  isOwnerJidSync,
  participantIdsSync,
} = require("../utils/permissions.cjs");

/** actor -> { fromMe, candidates } */
const identities = new WeakMap();

/** Exact canonical identity and its current database-verified LID/PN aliases only. */
function verifiedIdentityAliases(value) {
  const jid = canonicalJid(value);
  if (!jid || jid.endsWith("@g.us")) return [];
  const ids = store.roleIdentityAliases(jid);
  return ids.length <= MAX_IDENTITY_ALIASES ? ids : [];
}

function collectVerifiedAliases(values) {
  const out = [];
  for (const value of values || []) {
    for (const id of verifiedIdentityAliases(value)) {
      if (!out.includes(id)) out.push(id);
    }
  }
  return out;
}

/** Group roster participant matching `value` through database-verified aliases only. */
function verifiedParticipant(roster, value) {
  const ids = verifiedIdentityAliases(value);
  if (!ids.length) return null;
  return (
    roster?.participants?.find((p) =>
      participantIdsSync(p).some((id) => ids.includes(canonicalJid(id))),
    ) || null
  );
}

/** Verified roster participant for the linked WhatsApp account; null if absent or conflicting. */
function linkedParticipant(roster, sock) {
  const linked = [sock?.user?.id, sock?.user?.lid]
    .filter(Boolean)
    .map((id) => verifiedParticipant(roster, id))
    .filter(Boolean);
  const bot = linked[0] || null;
  if (!bot || linked.some((row) => row !== bot)) return null;
  return bot;
}

function fallbackSelfCandidates(msg) {
  let linked = {};
  try {
    linked = linkedIdentity();
  } catch {
    linked = {};
  }
  const raw = [msg?.key?.author, msg?.key?.participant, linked.phone, linked.lid];
  const out = [];
  for (const value of raw) {
    const norm = normalizeJid(value);
    if (norm && !out.includes(norm)) out.push(norm);
  }
  return out;
}

function actorFromMessage(msg, sock) {
  const fromMe = msg?.key?.fromMe === true;
  let candidates = getSenderCandidatesSync(msg, sock);
  if (!candidates.length && fromMe) candidates = fallbackSelfCandidates(msg);
  // `fromMe` already says who sent it, even before the socket reports its ids.
  if (!candidates.length && !fromMe) throw new Error("an actor needs a message with a sender");
  const actor = Object.freeze({ id: candidates[0] || "self" });
  identities.set(actor, { fromMe, candidates: [...candidates] });
  return actor;
}

// Called only by authenticated dashboard routes. A panel session can build
// files offline. For delivery its group membership comes from the live linked
// account. A chat actor or another panel session cannot read its files.
function actorFromPanel(sessionId, sock, passwordUpdatedAt = secrets.getPasswordUpdatedAt()) {
  if (typeof sessionId !== "string" || !sessionId) throw new Error("panel session required");
  const candidates = sock?.user ? getSenderCandidatesSync({ key: { fromMe: true } }, sock) : [];
  const actor = Object.freeze({ id: "panel" });
  identities.set(actor, { panel: sessionId, passwordUpdatedAt, fromMe: true, candidates });
  return actor;
}

const isActor = (value) => identities.has(value);
const isPanelActor = (value) => Boolean(identities.get(value)?.panel);
const panelSessionId = (value) => identities.get(value)?.panel || null;
const panelPasswordEpoch = (value) => identities.get(value)?.passwordUpdatedAt;

function verifiedAliasesOf(actor) {
  const entry = identities.get(actor);
  if (!entry) return [];
  return collectVerifiedAliases(entry.candidates);
}

/** The same person can appear under a phone number and a LID. */
function isSameActor(left, right) {
  const a = identities.get(left);
  const b = identities.get(right);
  if (!a || !b) return false;
  if (a.panel || b.panel) return a.panel === b.panel && a.passwordUpdatedAt === b.passwordUpdatedAt;
  if (a.fromMe && b.fromMe) return true;
  const rightAliases = new Set(collectVerifiedAliases(b.candidates));
  return collectVerifiedAliases(a.candidates).some((id) => rightAliases.has(id));
}

function findCandidateParticipant(roster, candidates) {
  if (!roster?.participants) return null;
  for (const id of candidates) {
    const row = verifiedParticipant(roster, id);
    if (row) return row;
  }
  return null;
}

/** Live roles of `actor`. `roster` is the group's metadata, or null in a private chat. */
function rolesOf(actor, roster, { sock = null, strict = false } = {}) {
  const { fromMe, candidates } = identities.get(actor);
  const aliases = collectVerifiedAliases(candidates);
  const participant = roster ? findCandidateParticipant(roster, candidates) : null;
  const self =
    fromMe ||
    [sock?.user?.id, sock?.user?.lid].some((id) => {
      const canon = canonicalJid(id);
      return Boolean(canon) && aliases.includes(canon);
    });

  let isOwner;
  let isBotAdmin;
  if (strict) {
    const dbRoles = store.verifiedUserRoles(aliases);
    isOwner = self || dbRoles.isOwner;
    isBotAdmin = !isOwner && dbRoles.isBotAdmin;
  } else {
    const roleIds = [...candidates];
    if (participant) {
      for (const id of participantIdsSync(participant)) {
        if (!roleIds.includes(id)) roleIds.push(id);
      }
    }
    isOwner =
      self || roleIds.some((id) => isOwnerJidSync(id, roster) || store.isUserOwner(id));
    isBotAdmin =
      !isOwner &&
      roleIds.some((id) => isBotAdminUserSync(id, roster) || store.isUserBotAdmin(id));
  }

  const isGroupAdmin =
    Boolean(participant) &&
    (participant.admin === "admin" || participant.admin === "superadmin");
  return {
    isOwner,
    isBotAdmin,
    isGroupAdmin,
    isSenderAdmin: isBotAdmin || isGroupAdmin,
    isParticipant: Boolean(participant),
  };
}

function isOwnChat(actor, jid) {
  const target = canonicalJid(jid) || normalizeJid(jid);
  if (!target) return false;
  const { candidates } = identities.get(actor);
  return (
    candidates.includes(normalizeJid(jid)) ||
    collectVerifiedAliases(candidates).includes(target)
  );
}

module.exports = {
  actorFromMessage,
  actorFromPanel,
  isActor,
  isPanelActor,
  panelSessionId,
  panelPasswordEpoch,
  isSameActor,
  rolesOf,
  isOwnChat,
  verifiedIdentityAliases,
  verifiedAliasesOf,
  verifiedParticipant,
  linkedParticipant,
};
