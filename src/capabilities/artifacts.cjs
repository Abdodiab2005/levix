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
// Result files one sender keeps. A single job with more parts replaces them all.
const MAX_FILES_PER_ACTOR = 10;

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
function makeRoom(
  map,
  actor,
  incomingBytes,
  budgetBytes,
  maxEntries,
  incomingCount = 1,
  maxOwned = maxEntries,
) {
  let total = incomingBytes;
  let owned = 0;
  for (const entry of map.values()) {
    total += entry.bytes?.length || 0;
    if (sameOwner(entry.actor, actor)) owned += 1;
  }
  let count = map.size;
  const ownedLimit = Math.max(maxOwned, incomingCount);
  const full = () => total > budgetBytes || count + incomingCount > maxEntries;
  const overOwned = () => owned + incomingCount > ownedLimit;
  if (!full() && !overOwned()) return;

  const victims = [];
  const reclaim = (wanted, predicate) => {
    for (const [id, entry] of map) {
      if (!wanted()) break;
      if (!predicate(entry)) continue;
      victims.push(id);
      total -= entry.bytes?.length || 0;
      count -= 1;
      if (sameOwner(entry.actor, actor)) owned -= 1;
    }
  };

  reclaim(
    () => full() || overOwned(),
    (entry) => sameOwner(entry.actor, actor),
  );
  if (isPanelActor(actor)) {
    reclaim(full, (entry) => !sameOwner(entry.actor, actor) && !isPanelActor(entry.actor));
  }
  if (full()) throw failure("BUSY");
  for (const id of victims) map.delete(id);
}

function buildArtifact({ bytes, mime, name, ...origin }, now, epoch) {
  const id = `artifact:${randomUUID()}`;
  const digest = createHash("sha256").update(bytes).digest("hex");
  const entry = {
    accountEpoch: epoch,
    ...origin,
    id,
    bytes,
    mime,
    name,
    digest,
    expires: now + TTL_MS,
  };
  if (isPanelActor(origin.actor)) entry.panelPasswordEpoch = panelPasswordEpoch(origin.actor);
  return Object.freeze(entry);
}

function putArtifacts(items) {
  if (!Array.isArray(items) || items.length === 0) throw failure("INVALID_INPUT");
  const budget = maxBytes();
  let totalBytes = 0;
  for (const item of items) {
    totalBytes += item.bytes.length;
    if (totalBytes > budget) throw failure("LIMIT_EXCEEDED");
  }
  if (items.length > MAX_ENTRIES) throw failure("LIMIT_EXCEEDED");
  dropExpired(artifacts);
  makeRoom(
    artifacts,
    items[0].actor,
    totalBytes,
    budget,
    MAX_ENTRIES,
    items.length,
    MAX_FILES_PER_ACTOR,
  );
  const now = Date.now();
  const epoch = accountEpoch();
  const ids = [];
  for (const item of items) {
    const entry = buildArtifact(item, now, epoch);
    artifacts.set(entry.id, entry);
    ids.push(entry.id);
  }
  return ids;
}

function putArtifact(item) {
  return putArtifacts([item])[0];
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
  putArtifacts,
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
  MAX_FILES_PER_ACTOR,
  TTL_MS,
};
Object.defineProperty(module.exports, "MAX_BYTES", { enumerable: true, get: maxBytes });
