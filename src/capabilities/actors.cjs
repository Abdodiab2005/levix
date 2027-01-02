// Who a capability acts for.
//
// An actor is made from the message that started the work, and only here. A
// plain object with the owner's address is nobody. Identity is fixed when the
// actor is made. Roles are read again at every check, so a revoked role stops
// work that is already running.

const secrets = require("../config/secrets.cjs");
const normalizeJid = require("../utils/normalizeJid.cjs");
const {
  findGroupParticipantSync,
  getSenderCandidatesSync,
  isAdminInGroupSync,
  isBotAdminUserSync,
  isOwnerJidSync,
  sameUserSync,
} = require("../utils/permissions.cjs");

/** actor -> { fromMe, candidates } */
const identities = new WeakMap();

function actorFromMessage(msg, sock) {
  const candidates = getSenderCandidatesSync(msg, sock);
  const fromMe = msg?.key?.fromMe === true;
  if (!candidates.length) throw new Error("an actor needs a message with a sender");
  const actor = Object.freeze({ id: candidates[0] });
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

/** The same person can appear under a phone number and a LID. */
function isSameActor(left, right) {
  const a = identities.get(left);
  const b = identities.get(right);
  if (!a || !b) return false;
  if (a.panel || b.panel) return a.panel === b.panel && a.passwordUpdatedAt === b.passwordUpdatedAt;
  if (a.fromMe && b.fromMe) return true;
  return a.candidates.some((id) => {
    const norm = normalizeJid(id);
    return b.candidates.some(
      (other) => (Boolean(norm) && norm === normalizeJid(other)) || sameUserSync(id, other),
    );
  });
}

/** Live roles of `actor`. `roster` is the group's metadata, or null in a private chat. */
function rolesOf(actor, roster) {
  const { fromMe, candidates } = identities.get(actor);
  const isOwner = fromMe || candidates.some((id) => isOwnerJidSync(id, roster));
  const isBotAdmin = !isOwner && candidates.some((id) => isBotAdminUserSync(id, roster));
  const isGroupAdmin = Boolean(roster) && candidates.some((id) => isAdminInGroupSync(roster, id));
  return {
    isOwner,
    isBotAdmin,
    isGroupAdmin,
    isSenderAdmin: isBotAdmin || isGroupAdmin,
    isParticipant:
      Boolean(roster) && candidates.some((id) => Boolean(findGroupParticipantSync(roster, id))),
  };
}

const isOwnChat = (actor, jid) => identities.get(actor).candidates.includes(normalizeJid(jid));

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
};
