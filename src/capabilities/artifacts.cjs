// Files that capabilities made, and the approvals to send them somewhere else.
// They live in memory for minutes and share one byte budget. An unlink clears
// both (core/session.js).

const { createHash, randomUUID } = require("node:crypto");
const { failure } = require("./errors.cjs");

const TTL_MS = 10 * 60_000;
const MAX_BYTES = 64 * 1024 * 1024;

const artifacts = new Map();
const approvals = new Map();
// Expire even when the operator never comes back. Keep the timer off the
// event loop's critical path and the number of small entries bounded too.
const sweep = setInterval(() => {
  dropExpired(artifacts);
  dropExpired(approvals);
}, 15_000);
sweep.unref();

function dropExpired(map, now = Date.now()) {
  for (const [id, entry] of map) if (entry.expires <= now) map.delete(id);
}

function putArtifact({ bytes, mime, name, ...origin }) {
  if (bytes.length > MAX_BYTES) throw failure("LIMIT_EXCEEDED");
  dropExpired(artifacts);
  let total = bytes.length;
  for (const artifact of artifacts.values()) total += artifact.bytes.length;
  // The oldest go first. A Map keeps the order of insertion.
  for (const [id, artifact] of artifacts) {
    if (total <= MAX_BYTES && artifacts.size < 256) break;
    total -= artifact.bytes.length;
    artifacts.delete(id);
  }
  const id = `artifact:${randomUUID()}`;
  const digest = createHash("sha256").update(bytes).digest("hex");
  artifacts.set(
    id,
    Object.freeze({ ...origin, id, bytes, mime, name, digest, expires: Date.now() + TTL_MS }),
  );
  return id;
}

function getArtifact(id) {
  dropExpired(artifacts);
  return artifacts.get(id) || null;
}

function putApproval(approval) {
  dropExpired(approvals);
  if (approvals.size >= 256) approvals.delete(approvals.keys().next().value);
  const id = randomUUID();
  approvals.set(id, { ...approval, approved: false });
  return id;
}

// An expired approval is still returned, so the answer can say "expired".
const getApproval = (id) => approvals.get(id) || null;
const dropApproval = (id) => approvals.delete(id);

function clear() {
  artifacts.clear();
  approvals.clear();
}

module.exports = {
  putArtifact,
  getArtifact,
  putApproval,
  getApproval,
  dropApproval,
  clear,
  MAX_BYTES,
  TTL_MS,
};
