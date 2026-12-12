// Execution diagnostics stay in RAM and contain no event or provider data.
const store = require("../db/store.cjs");
const CODES = new Set([
  "REACTION_CANCELLED",
  "REACTION_ORIGINAL_UNAVAILABLE",
  "REACTION_INVALIDATED",
  "REACTION_NOT_LIVE",
  "REACTION_STALE_GENERATION",
  "REACTION_NOT_READY",
  "REACTION_DISABLED",
  "REACTION_TIMEOUT",
  "REACTION_STALE",
  "REACTION_INACCESSIBLE",
  "REACTION_FORBIDDEN",
  "REACTION_STT_DISABLED",
  "REACTION_DELIVERY_REFUSED",
  "REACTION_CAPACITY",
  "REACTION_IDENTITY_INVALID",
  "REACTION_VOICE_REQUIRED",
  "STT_KEY_REQUIRED",
  "STT_OUTPUT_INVALID",
  "MEDIA_AUDIO_INVALID",
  "MEDIA_TOO_LARGE",
  "MEDIA_NOT_AVAILABLE",
  "MEDIA_URL_INVALID",
  "REACTION_COMMAND_DENIED",
  "REACTION_COMMAND_UNSUPPORTED",
  "REACTION_COMMAND_FAILED",
  "DELIVERED",
  "NO_MATCH",
  "BUSY",
  "ACTION_FAILED",
  "RATE_LIMIT",
  "CAPACITY",
  "EVENT_MISSING",
  "DUPLICATE",
]);
const REASONS = new Set([
  "emoji",
  "transition",
  "transition_change",
  "transition_remove",
  "message_type",
  "sender",
  "linked_messages",
  "before_connection",
  "before_activation",
  "clock_unverified",
  "arrival_before_activation",
  "arrival_unknown",
  "arrival_ambiguous",
  "config_changed",
  "unsupported",
]);
let latestEntry = null;
const entries = new Map();
let globalEntry = null;
let accountEpoch = 0;

function record(ruleId, code, at = Date.now(), expectedEpoch = accountEpoch, reason = null) {
  if (expectedEpoch !== accountEpoch) return;
  if (ruleId !== null && (typeof ruleId !== "string" || !/^[A-Za-z0-9_-]{1,128}$/.test(ruleId)))
    return;
  const safeCode = CODES.has(code) ? code : "ACTION_FAILED";
  const entry = (ruleId === null ? globalEntry : entries.get(ruleId)) || {
    lastCode: null,
    lastAt: null,
    counts: {},
  };
  entry.lastCode = safeCode;
  entry.lastAt = Number.isSafeInteger(at) && at >= 0 ? at : Date.now();
  latestEntry = { code: safeCode, at: entry.lastAt, reason: REASONS.has(reason) ? reason : null };
  entry.counts[safeCode] = (entry.counts[safeCode] || 0) + 1;
  if (ruleId === null) globalEntry = entry;
  else {
    if (!entries.has(ruleId) && entries.size >= 1000) entries.delete(entries.keys().next().value);
    entries.set(ruleId, entry);
  }
}

function get(ruleId) {
  return structuredClone(entries.get(ruleId) || null);
}
function latest() {
  return structuredClone(latestEntry);
}
function global() {
  return structuredClone(globalEntry);
}
function clear(ruleId) {
  entries.delete(ruleId);
}
function reset() {
  accountEpoch++;
  entries.clear();
  globalEntry = null;
  latestEntry = null;
}
function epoch() {
  return accountEpoch;
}

store.subscribeReactionChanges((change) => {
  latestEntry = null;
  if (change.type === "rule") clear(change.id);
  if (change.account === true) reset();
});

module.exports = { record, get, latest, global, clear, reset, epoch };
