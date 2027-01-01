// One reference per group and exact text. Never store the body or quoted text.
const { createHash } = require("node:crypto");
const { q } = require("../db/db.cjs");
const { visibleText } = require("../utils/messageContent.cjs");

function options(value = {}) {
  return {
    enabled: value?.enabled === true,
    hours: Number.isInteger(value?.hours) && value.hours >= 1 && value.hours <= 24 ? value.hours : 6,
    minLength: Number.isInteger(value?.minLength) && value.minLength >= 1 && value.minLength <= 4096
      ? value.minLength : 50,
    action: ["WARN", "KICK"].includes(value?.action) ? value.action : "DELETE",
  };
}

function validPatch(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const normalized = options(value);
  return Object.keys(value).every((key) => Object.hasOwn(normalized, key) && normalized[key] === value[key]);
}

function digest(group, value) {
  return createHash("sha256").update(group).update("\0").update(value).digest();
}

function detectDuplicate(msg, settings, now = Date.now()) {
  const key = msg?.key;
  if (!settings?.antiduplicate?.enabled || !key?.id || key.fromMe || !key.remoteJid?.endsWith("@g.us")) return null;
  const config = options(settings.antiduplicate);
  const text = visibleText(msg.message);
  if (!config.enabled || typeof text !== "string" || text.length < config.minLength) return null;
  // Count Unicode code points without changing what is compared. Ignore emoji-only posts.
  if (!/[\p{L}\p{N}]/u.test(text.replace(/[0-9]\uFE0F?\u20E3/gu, ""))) return null;
  let length = 0;
  for (const _char of text.trim()) {
    if (++length >= config.minLength) break;
  }
  if (length < config.minLength) return null;
  const group = key.remoteJid;
  const hash = digest(group, text);
  const source = digest(group, key.id);
  // Claim atomically. Retries of the original never delete it, and a copy
  // never refreshes the expiry. Expired entries need not wait for a sweep.
  const result = q(`INSERT INTO duplicate_fingerprints (group_id, fingerprint, source, expires_at)
    VALUES (?, ?, ?, ?)
    ON CONFLICT(group_id, fingerprint) DO UPDATE SET source=excluded.source, expires_at=excluded.expires_at
    WHERE duplicate_fingerprints.expires_at <= ?`).run(group, hash, source, now + config.hours * 3600000, now);
  if (result.changes) return null;
  const copy = q(`SELECT 1 FROM duplicate_fingerprints
    WHERE group_id = ? AND fingerprint = ? AND source <> ?`).get(group, hash, source);
  return copy ? { rule: "duplicate", action: config.action } : null;
}

module.exports = { options, validPatch, detectDuplicate };
