// Files that capabilities made, and the approvals to send them somewhere else.
// They live in memory for minutes and share one byte budget. An unlink clears
// both (core/session.js).

const { createHash, randomUUID } = require("node:crypto");
const secrets = require("../config/secrets.cjs");
const settings = require("../config/settings.cjs");
const { accountEpoch } = require("../db/store.cjs");
const { isPanelActor, isSameActor, panelPasswordEpoch, panelSessionId } = require("./actors.cjs");
const { failure } = require("./errors.cjs");

const MiB = 1024 * 1024;
const TTL_MS = 10 * 60_000;
const MIN_MAX_BYTES = 64 * MiB;
const MAX_ENTRIES = 256;

function pdfTotalMb() {
  const mobile = process.env.LEVIX_ANDROID === "1";
  const maxMb = mobile ? 48 : 200;
  const fallback = mobile ? 12 : 40;
  const raw = Number(settings.get("pdf_merge_max_mb"));
  const value = Number.isFinite(raw) ? Math.trunc(raw) : fallback;
  return Math.min(maxMb, Math.max(10, value));
}

function deriveMaxBytes(totalMb) {
  return Math.max(MIN_MAX_BYTES, Math.ceil((Math.trunc(totalMb) * 8) / 5) * MiB);
}

function maxBytes() {
  return deriveMaxBytes(pdfTotalMb());
}

const artifacts = new Map();
const approvals = new Map();
// Expire even when the operator never comes back. Keep the timer off the
// event loop's critical path and the number of small entries bounded too.
const sweep = setInterval(() => {
  dropExpired(artifacts);
  dropExpired(approvals);
}, 15_000);
sweep.unref();

function isStale(entry, now, epoch, passwordEpoch) {
  return (
    entry.expires <= now ||
    (entry.accountEpoch !== undefined && entry.accountEpoch !== epoch) ||
    (entry.panelPasswordEpoch !== undefined && entry.panelPasswordEpoch !== passwordEpoch)
  );
}

function dropExpired(
  map,
  now = Date.now(),
  epoch = accountEpoch(),
  passwordEpoch = secrets.getPasswordUpdatedAt(),
) {
  for (const [id, entry] of map) {
    if (isStale(entry, now, epoch, passwordEpoch)) map.delete(id);
  }
}

function sameOwner(left, right) {
  if (!left && !right) return true;
  return Boolean(left && right && isSameActor(left, right));
}

// One sender may only evict its own oldest entries. A panel login may also
// reclaim chat entries so chat traffic cannot starve the operator, never
// another panel login. Plan before deleting so a BUSY refusal drops nothing.
function makeRoom(map, actor, incomingBytes, budgetBytes, maxEntries) {
  let total = incomingBytes;
  for (const entry of map.values()) total += entry.bytes?.length || 0;
  let count = map.size;
  if (total <= budgetBytes && count < maxEntries) return;

  const victims = [];
  const reclaim = (predicate) => {
    for (const [id, entry] of map) {
      if (total <= budgetBytes && count < maxEntries) break;
      if (!predicate(entry)) continue;
      victims.push(id);
      total -= entry.bytes?.length || 0;
      count -= 1;
    }
  };

  reclaim((entry) => sameOwner(entry.actor, actor));
  if (isPanelActor(actor) && (total > budgetBytes || count >= maxEntries)) {
    reclaim((entry) => !sameOwner(entry.actor, actor) && !isPanelActor(entry.actor));
  }
  if (total > budgetBytes || count >= maxEntries) throw failure("BUSY");
  for (const id of victims) map.delete(id);
}

function putArtifact({ bytes, mime, name, ...origin }) {
  const budget = maxBytes();
  if (bytes.length > budget) throw failure("LIMIT_EXCEEDED");
  dropExpired(artifacts);
  makeRoom(artifacts, origin.actor, bytes.length, budget, MAX_ENTRIES);
  const id = `artifact:${randomUUID()}`;
  const digest = createHash("sha256").update(bytes).digest("hex");
  const entry = {
    accountEpoch: accountEpoch(),
    ...origin,
    id,
    bytes,
    mime,
    name,
    digest,
    expires: Date.now() + TTL_MS,
  };
  if (isPanelActor(origin.actor)) entry.panelPasswordEpoch = panelPasswordEpoch(origin.actor);
  artifacts.set(id, Object.freeze(entry));
  return id;
}

function getArtifact(id) {
  dropExpired(artifacts);
  return artifacts.get(id) || null;
}

const dropArtifact = (id) => artifacts.delete(id);

function putApproval(approval) {
  dropExpired(approvals);
  makeRoom(approvals, approval.actor, 0, maxBytes(), MAX_ENTRIES);
  const id = randomUUID();
  const entry = { accountEpoch: accountEpoch(), ...approval, approved: false };
  if (isPanelActor(approval.actor)) entry.panelPasswordEpoch = panelPasswordEpoch(approval.actor);
  approvals.set(id, entry);
  return id;
}

// An expired approval is still returned, so the answer can say "expired".
const getApproval = (id) => approvals.get(id) || null;
const dropApproval = (id) => approvals.delete(id);

function dropPanelSession(sessionId) {
  const match = (entry) =>
    sessionId == null ? isPanelActor(entry.actor) : panelSessionId(entry.actor) === sessionId;
  for (const [id, entry] of artifacts) if (match(entry)) artifacts.delete(id);
  for (const [id, entry] of approvals) if (match(entry)) approvals.delete(id);
}

function pruneStale() {
  dropExpired(artifacts);
  dropExpired(approvals);
}

function clear() {
  artifacts.clear();
  approvals.clear();
}

module.exports = {
  putArtifact,
  getArtifact,
  dropArtifact,
  putApproval,
  getApproval,
  dropApproval,
  dropPanelSession,
  pruneStale,
  clear,
  maxBytes,
  deriveMaxBytes,
  MAX_ENTRIES,
  TTL_MS,
};
Object.defineProperty(module.exports, "MAX_BYTES", { enumerable: true, get: maxBytes });
