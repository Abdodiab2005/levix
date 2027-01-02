// The bot's view of the database.
//
// Every read and every write in here is synchronous, because SQLite is
// synchronous and so are the ~40 call sites that use it — the anti-spam and
// blacklist middleware, the prefix lookup, every permission check all run
// inline on the per-message path with no `await` in sight.
//
// There is no cache and no write-behind queue: a query against a local SQLite
// file is a function call, not a round trip. What you read is what is on disk.
//
// The file itself, the schema and the migrations are in src/db/db.cjs.
//
// This module is CommonJS on purpose: both the CJS command files and the ESM
// handlers need the *same* singleton, and only a CJS module can be required
// synchronously from both sides.

const crypto = require("node:crypto");

const logger = require("../utils/logger.cjs");
const normalizeJid = require("../utils/normalizeJid.cjs");
const { db, q, parseJson, sweepExpired, checkpoint, DB_PATH } = require("./db.cjs");
const { emojiKey } = require("../automation/emoji.cjs");
const {
  candidateLimit,
  MAX_IDENTITY_ALIASES,
  WINDOW_MINUTES,
} = require("../automation/limits.cjs");

const DAY_MS = 24 * 60 * 60 * 1000;
const DEFAULT_FORWARD_TTL_DAYS = 30;
const reactionListeners = new Set();
function notifyReactionChange(change) {
  for (const listener of reactionListeners) {
    try {
      listener(change);
    } catch {
      logger.warn("[Reactions] policy listener failed");
    }
  }
}
function subscribeReactionChanges(listener) {
  reactionListeners.add(listener);
  return () => reactionListeners.delete(listener);
}

// ===================================================================
// --- Lifecycle ---
// ===================================================================
//
// Database access is lazy; startup prepares it before calling initStore().
// Direct store use outside startup opens it on the first query.

let sweepTimer = null;

function migrateSecretsAtRest() {
  const vault = require("../config/vault.cjs");
  const rows = q("SELECT key, value FROM baileys_auth").all();
  for (const row of rows) {
    if (row.value && !vault.isSealed(row.value)) {
      q("UPDATE baileys_auth SET value = ? WHERE key = ?").run(vault.seal(row.value), row.key);
    }
  }

  let secretKeys = [];
  try {
    secretKeys = require("../config/settings.cjs").SECRET_SETTING_KEYS || [];
  } catch {
    secretKeys = [];
  }
  for (const key of secretKeys) {
    const stored = getBotSetting(`setting:${key}`, null);
    if (typeof stored === "string" && stored && !vault.isSealed(stored)) {
      saveBotSetting(`setting:${key}`, vault.seal(stored));
    }
  }
}

async function initStore() {
  sweepExpired();
  try {
    // Stale sticker uploads and half-finished conversions from a crash.
    // The timer lives in uploads.cjs; this is the boot pass.
    require("../stickers/uploads.cjs").sweepStale();
  } catch (err) {
    logger.error({ err }, "[Store] sticker temp sweep failed");
  }
  try {
    migrateSecretsAtRest();
  } catch (err) {
    logger.error({ err }, "[Store] Failed to encrypt existing secrets at rest");
  }
  if (!sweepTimer) {
    sweepTimer = setInterval(sweepExpired, 6 * 60 * 60 * 1000);
    sweepTimer.unref();
  }
  logger.info(
    `[Store] SQLite ready at ${DB_PATH} — ${countGroups()} group(s), ` +
      `${countUsers()} user(s), ${countNotes()} note(s), ${countLidMappings()} LID mapping(s)`,
  );
}

/** Nothing is ever in flight, but shutdown paths call this. Flush the WAL. */
async function flushStore() {
  checkpoint();
}

function isStoreReady() {
  return true;
}

/** Kept for the dashboard's health card. Always zero now. */
function pendingWrites() {
  return 0;
}

// ===================================================================
// --- Helpers ---
// ===================================================================

function digitsOf(value) {
  const match = String(value || "").match(/\d{5,}/);
  return match ? match[0] : null;
}

const bool = (value) => (value ? 1 : 0);

/** Forward-score retention. Read at call time so the dashboard can change it. */
function forwardExpiry() {
  let days = DEFAULT_FORWARD_TTL_DAYS;
  try {
    days = require("../config/settings.cjs").get("forward_score_ttl_days");
  } catch {
    // settings.cjs reads through this module; during its own load we take the
    // default rather than recursing.
  }
  return Date.now() + Number(days || DEFAULT_FORWARD_TTL_DAYS) * DAY_MS;
}

// ===================================================================
// --- Bot settings ---
// ===================================================================
//
// One table for the prefix, everything the dashboard saves ("setting:*"), the
// permission / alias / disabled override maps, and the generated secrets.
// Values are JSON, so an object or an array round-trips as itself.

function getBotSetting(key, defaultValue = null) {
  const row = q("SELECT value FROM bot_settings WHERE key = ?").get(key);
  if (!row) return defaultValue;
  const value = parseJson(row.value, undefined);
  return value === undefined ? defaultValue : value;
}

function saveBotSetting(key, value) {
  q(
    `INSERT INTO bot_settings (key, value) VALUES (?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
  ).run(key, JSON.stringify(value ?? null));
  if (
    ["reaction:enabled", "reaction:window", "command_permissions", "disabled_commands"].includes(
      key,
    )
  )
    notifyReactionChange({ type: "policy", key });
}

function deleteBotSetting(key) {
  q("DELETE FROM bot_settings WHERE key = ?").run(key);
  notifyReactionChange({ type: "policy" });
}

const EXT_VALUE_MAX_BYTES = 64 * 1024;
const EXT_MAX_NAMES = 200;
const EXT_NAME_RE = /^[A-Za-z][A-Za-z0-9._-]{0,63}$/;

function extStoragePrefix(id, kind) {
  return `ext:${id}:${kind}:`;
}

function listBotSettingsByPrefix(prefix) {
  const rows = q("SELECT key, value FROM bot_settings WHERE key >= ? AND key < ?").all(
    prefix,
    `${prefix}\uFFFF`,
  );
  return rows.filter((row) => row.key.startsWith(prefix));
}

function getExtStorage(id, kind, name) {
  if (typeof name !== "string" || !EXT_NAME_RE.test(name)) return undefined;
  const row = q("SELECT value FROM bot_settings WHERE key = ?").get(
    extStoragePrefix(id, kind) + name,
  );
  if (!row) return undefined;
  return parseJson(row.value, null);
}

function setExtStorage(id, kind, name, value) {
  if (typeof name !== "string" || !EXT_NAME_RE.test(name)) {
    throw new Error("invalid extension storage name");
  }
  const encoded = JSON.stringify(value ?? null);
  if (Buffer.byteLength(encoded, "utf8") > EXT_VALUE_MAX_BYTES) {
    throw new Error("extension storage value too large");
  }
  const prefix = extStoragePrefix(id, kind);
  const key = prefix + name;
  const existing = q("SELECT 1 AS found FROM bot_settings WHERE key = ?").get(key);
  if (!existing) {
    if (listBotSettingsByPrefix(prefix).length >= EXT_MAX_NAMES) {
      throw new Error("extension storage name limit");
    }
  }
  saveBotSetting(key, value);
}

function deleteExtStorage(id, kind, name) {
  if (typeof name !== "string" || !EXT_NAME_RE.test(name)) return;
  q("DELETE FROM bot_settings WHERE key = ?").run(extStoragePrefix(id, kind) + name);
}

function listExtStorage(id, kind) {
  const prefix = extStoragePrefix(id, kind);
  return listBotSettingsByPrefix(prefix).map((row) => row.key.slice(prefix.length));
}

function wipeExtStorage(id, kind) {
  const prefix = extStoragePrefix(id, kind);
  for (const row of listBotSettingsByPrefix(prefix)) {
    q("DELETE FROM bot_settings WHERE key = ?").run(row.key);
  }
}

// ===================================================================
// --- Group settings ---
// ===================================================================

function getGroupSettings(groupId) {
  const row = q("SELECT settings FROM group_settings WHERE group_id = ?").get(groupId);
  return row ? parseJson(row.settings, {}) : {};
}

function saveGroupSettings(groupId, settings) {
  const previous = getGroupSettings(groupId).antiduplicate;
  const next = settings?.antiduplicate;
  if (
    previous?.enabled &&
    (!next?.enabled || previous.hours !== next.hours || previous.minLength !== next.minLength)
  ) {
    q("DELETE FROM duplicate_fingerprints WHERE group_id = ?").run(groupId);
  }
  q(
    `INSERT INTO group_settings (group_id, settings) VALUES (?, ?)
     ON CONFLICT(group_id) DO UPDATE SET settings = excluded.settings`,
  ).run(groupId, JSON.stringify(settings || {}));
  notifyReactionChange({ type: "chat", chat: groupId });
}

function getAllGroupSettings() {
  return q("SELECT group_id, settings FROM group_settings")
    .all()
    .map((row) => ({
      group_id: row.group_id,
      settings: parseJson(row.settings, {}),
    }));
}

function countGroups() {
  return q("SELECT COUNT(*) AS n FROM group_settings").get().n;
}

function upsertGroupDirectory(groupId, { subject = null, participantCount = null } = {}) {
  if (!groupId) return;
  const existing = q(
    "SELECT subject, participant_count FROM group_directory WHERE group_id = ?",
  ).get(groupId);
  q(
    `INSERT INTO group_directory (group_id, subject, participant_count, updated_at)
     VALUES (?, ?, ?, ?)
     ON CONFLICT(group_id) DO UPDATE SET
       subject = COALESCE(excluded.subject, group_directory.subject),
       participant_count = COALESCE(excluded.participant_count, group_directory.participant_count),
       updated_at = excluded.updated_at`,
  ).run(
    groupId,
    subject || existing?.subject || null,
    participantCount == null ? (existing?.participant_count ?? null) : participantCount,
    Date.now(),
  );
}

function getGroupDirectory(groupId) {
  return q(
    "SELECT group_id, subject, participant_count, updated_at FROM group_directory WHERE group_id = ?",
  ).get(groupId);
}

function getAllGroupDirectory() {
  return q(
    "SELECT group_id, subject, participant_count, updated_at FROM group_directory ORDER BY subject COLLATE NOCASE",
  ).all();
}

function clearGroupDirectory() {
  q("DELETE FROM group_directory").run();
}

function clearGroupSettings() {
  q("DELETE FROM duplicate_fingerprints").run();
  q("DELETE FROM group_settings").run();
}

function clearUserMetadata() {
  q("DELETE FROM user_metadata").run();
}

function clearLidMappings() {
  q("DELETE FROM lid_mapping").run();
}

// Account lifetime (Phase 07.5). Work that started for one linked account
// captures accountEpoch() and must not write account-scoped state once it has
// moved. Unlink, logout and backup activation advance it synchronously, before
// their first await, so a late completion from the previous account is dropped.
let accountEpochValue = 0;
function accountEpoch() {
  return accountEpochValue;
}
function advanceAccountEpoch() {
  accountEpochValue += 1;
  return accountEpochValue;
}

function clearPermissionProfiles() {
  withImmediateTransaction(() => {
    q("DELETE FROM permission_grants").run();
    q("DELETE FROM permission_profiles").run();
  });
}

/** Drop WhatsApp-derived directory data after unlink / logged-out. */
function clearWhatsAppDirectory() {
  clearReactionAccountState();
  clearGroupDirectory();
  clearGroupSettings();
  clearUserMetadata();
  clearLidMappings();
  clearAllModerationFlags();
  clearPermissionProfiles();
  clearAccountUserRows();
}

// Reaction intake claims contain hashes/times/emoji only, never message bodies.
const REACTION_LEDGER_CAP = 10_000;
// Verified aliases of one slot share a state key; bounded separately so a
// cluster of PN/LID forms cannot fill the ledger on its own.
const REACTION_ALIAS_CAP = REACTION_LEDGER_CAP * 4;

// One predicate for intake, deletion invalidation and candidate selection.
// The prefix narrows array parsing to multi-chat rows. EXISTS gives a rule
// just one place in priority order even if both PN and LID were selected.
function reactionScopeSql(chats) {
  const placeholders = sqlIn(chats);
  return `(chat_jid IN ('*', ${placeholders}) OR chat_jid IN (
    SELECT chat_jid FROM reaction_rules
    WHERE chat_jid >= '[' AND chat_jid < ']' AND EXISTS (
      SELECT 1 FROM json_each(CASE WHEN json_valid(chat_jid) THEN chat_jid ELSE '[]' END)
      WHERE value IN (${placeholders})
    )
  ))`;
}
function isReactionChatEnabled(chatJid) {
  return Boolean(
    q(
      `SELECT 1 FROM reaction_rules WHERE enabled=1 AND ${reactionScopeSql([chatJid])} LIMIT 1`,
    ).get(chatJid, chatJid),
  );
}
function isReactionChatConfigured(chatJid) {
  return Boolean(
    q(`SELECT 1 FROM reaction_rules WHERE ${reactionScopeSql([chatJid])} LIMIT 1`).get(
      chatJid,
      chatJid,
    ),
  );
}

// Bound trusted alias expansion. Excess/ambiguous aliases fail closed at intake.
function reactionIdentityAliases(jid) {
  if (typeof jid !== "string" || !jid) return [];
  if (jid.endsWith("@g.us")) return [jid];
  const pn = jid.endsWith("@lid") ? getPnForLid(jid) : jid;
  if (!pn) return [jid];
  const rows = q(`SELECT lid FROM lid_mapping WHERE pn = ? LIMIT ${MAX_IDENTITY_ALIASES}`).all(pn);
  const lids = [];
  for (const row of rows) {
    if (!acceptableMappingSide(row.lid, "@lid")) continue;
    lids.push(normalizeJid(row.lid));
  }
  return [...new Set([jid, pn, ...lids])];
}

// Hash-only negative lookup state survives restart. Saturation replaces markers
// with one conservative global block, never with a revived original.
function invalidateReactionLookup(keys, expiresAt, now, cap = 500) {
  return withImmediateTransaction(() => {
    q("DELETE FROM reaction_invalidations WHERE expires_at <= ?").run(now);
    const global = q(
      "SELECT expires_at FROM reaction_invalidations WHERE invalidation_key='*'",
    ).get();
    const existing = q(
      "SELECT COUNT(*) AS n, MAX(expires_at) AS expiry FROM reaction_invalidations",
    ).get();
    if (!keys || global || existing.n + keys.length > cap) {
      q("DELETE FROM reaction_invalidations").run();
      q("INSERT INTO reaction_invalidations VALUES ('*', ?)").run(
        Math.max(expiresAt, existing.expiry || 0),
      );
      return true;
    } else {
      for (const key of keys)
        q(`INSERT INTO reaction_invalidations VALUES (?, ?)
        ON CONFLICT(invalidation_key) DO UPDATE SET expires_at=MAX(expires_at, excluded.expires_at)`).run(
          key,
          expiresAt,
        );
    }
    return false;
  });
}
function isReactionLookupInvalidated(keys, now) {
  return Boolean(
    q(`SELECT 1 FROM reaction_invalidations WHERE expires_at > ?
    AND invalidation_key IN (${sqlIn(["*", ...keys])}) LIMIT 1`).get(now, "*", ...keys),
  );
}

// Cross-tab guard for the global switch. Never in backups or settings export. A
// missing row on an existing install reads as "0" until the first write.
const REACTION_AUTOMATION_REVISION_KEY = "reaction:automation-revision";

function clearReactionAccountState() {
  withImmediateTransaction(() => {
    q("UPDATE reaction_rules SET enabled = 0").run();
    q("DELETE FROM reaction_events").run();
    q("DELETE FROM reaction_state").run();
    q("DELETE FROM reaction_slot_aliases").run();
    q("DELETE FROM reaction_invalidations").run();
    q("DELETE FROM reaction_executions").run();
    q("DELETE FROM reaction_budgets").run();
    saveBotSetting("reaction:enabled", false);
    saveBotSetting(REACTION_AUTOMATION_REVISION_KEY, crypto.randomUUID());
  });
  notifyReactionChange({ type: "policy", account: true });
}

/** Claim before handoff. Saturation never deletes a live replay key. */
function claimReactionEvent(
  { eventKey, slotKeys, timestampMs, emoji, expiresAt },
  now,
  details = false,
) {
  const keys = [...new Set(slotKeys)];
  if (!keys.length) return null;
  return withImmediateTransaction(() => {
    q("DELETE FROM reaction_events WHERE expires_at <= ?").run(now);
    q("DELETE FROM reaction_state WHERE expires_at <= ?").run(now);
    q("DELETE FROM reaction_slot_aliases WHERE expires_at <= ?").run(now);
    if (q("SELECT 1 FROM reaction_events WHERE event_key = ?").get(eventKey)) return null;
    // One stored state per verified alias group. Groups meet only through the
    // keys a claim brought together or through an existing alias row.
    const groups = q(`SELECT DISTINCT state_key FROM reaction_slot_aliases
      WHERE slot_key IN (${sqlIn(keys)}) ORDER BY state_key`)
      .all(...keys)
      .map((row) => row.state_key);
    const states = groups.length
      ? q(`SELECT slot_key AS stateKey, timestamp_ms, emoji FROM reaction_state
          WHERE slot_key IN (${sqlIn(groups)}) ORDER BY timestamp_ms DESC, slot_key ASC`).all(
          ...groups,
        )
      : [];
    const [previous] = states;
    if (previous && timestampMs <= previous.timestamp_ms) return null;
    const target = previous?.stateKey ?? groups[0] ?? keys[0];
    const others = groups.filter((group) => group !== target);
    if (q("SELECT COUNT(*) AS n FROM reaction_events").get().n >= REACTION_LEDGER_CAP) return null;
    const merged = others.length
      ? q(`SELECT COUNT(*) AS n FROM reaction_state
          WHERE slot_key IN (${sqlIn(others)})`).get(...others).n
      : 0;
    const targetHasState = Boolean(
      q("SELECT 1 FROM reaction_state WHERE slot_key = ?").get(target),
    );
    const stateRows = q("SELECT COUNT(*) AS n FROM reaction_state").get().n;
    if (stateRows + (targetHasState ? 0 : 1) - merged > REACTION_LEDGER_CAP) return null;
    const aliasRows = q("SELECT COUNT(*) AS n FROM reaction_slot_aliases").get().n;
    const knownAliases = q(`SELECT COUNT(*) AS n FROM reaction_slot_aliases
      WHERE slot_key IN (${sqlIn(keys)})`).get(...keys).n;
    if (aliasRows + keys.length - knownAliases > REACTION_ALIAS_CAP) return null;
    if (others.length) {
      q(`UPDATE reaction_slot_aliases SET state_key = ?
        WHERE state_key IN (${sqlIn(others)})`).run(target, ...others);
      q(`DELETE FROM reaction_state WHERE slot_key IN (${sqlIn(others)})`).run(...others);
    }
    q("INSERT INTO reaction_events (event_key, expires_at) VALUES (?, ?)").run(eventKey, expiresAt);
    q(`INSERT INTO reaction_state (slot_key, timestamp_ms, emoji, expires_at) VALUES (?, ?, ?, ?)
       ON CONFLICT(slot_key) DO UPDATE SET timestamp_ms=excluded.timestamp_ms,
       emoji=excluded.emoji, expires_at=excluded.expires_at`).run(
      target,
      timestampMs,
      emoji,
      expiresAt,
    );
    const alias = q(`INSERT INTO reaction_slot_aliases (slot_key, state_key, expires_at)
      VALUES (?, ?, ?) ON CONFLICT(slot_key) DO UPDATE SET
      state_key=excluded.state_key, expires_at=excluded.expires_at`);
    for (const key of keys) alias.run(key, target, expiresAt);
    q("UPDATE reaction_slot_aliases SET expires_at = ? WHERE state_key = ?").run(expiresAt, target);
    if (previous && emojiKey(previous.emoji) === emojiKey(emoji)) return null;
    const type = !emoji ? "remove" : previous?.emoji ? "change" : "add";
    return details ? { type, previousEmoji: previous?.emoji || "" } : type;
  });
}

// A reset clears the shared state of every alias group these keys reach, and
// any state row stored under a key directly. Aliases stay: membership is what
// makes a later claim through any of them find the same (now empty) group.
function resetReactionSlots(slotKeys) {
  if (!Array.isArray(slotKeys) || slotKeys.some((key) => !/^[a-f0-9]{64}$/.test(key))) return;
  const keys = [...new Set(slotKeys)];
  if (!keys.length) return;
  withImmediateTransaction(() => {
    const groups = q(`SELECT DISTINCT state_key FROM reaction_slot_aliases
      WHERE slot_key IN (${sqlIn(keys)})`)
      .all(...keys)
      .map((row) => row.state_key);
    const targets = [...new Set([...groups, ...keys])];
    q(`DELETE FROM reaction_state WHERE slot_key IN (${sqlIn(targets)})`).run(...targets);
  });
}

// Internal rule writes only; Phase 07c must put authenticated management over
// these methods. Every edit disables execution and rotates the revision.
function saveReactionRule(input) {
  const { validateDefinition } = require("../automation/rules.cjs");
  if (
    !input ||
    Object.keys(input).some(
      (key) => !["id", "chatJid", "scope", "chatJids", "priority", "definition"].includes(key),
    )
  )
    throw new Error("REACTION_RULE_INVALID");
  const id = input.id || crypto.randomUUID();
  if (typeof id !== "string" || !/^[A-Za-z0-9_-]{1,128}$/.test(id))
    throw new Error("REACTION_RULE_INVALID");
  const chat = require("../automation/scope.cjs").encodeScope(input);
  const priority = input.priority ?? 0;
  if (!Number.isInteger(priority) || priority < 0 || priority > 1000)
    throw new Error("REACTION_RULE_INVALID");
  const definition = validateDefinition(input.definition);
  q(`INSERT INTO reaction_rules(id,chat_jid,definition,revision,priority) VALUES(?,?,?,?,?)
     ON CONFLICT(id) DO UPDATE SET chat_jid=excluded.chat_jid,definition=excluded.definition,
     revision=excluded.revision,priority=excluded.priority,enabled=0,enabled_at=NULL`).run(
    id,
    chat,
    JSON.stringify(definition),
    crypto.randomUUID(),
    priority,
  );
  saveBotSetting("reaction:revision", crypto.randomUUID());
  notifyReactionChange({ type: "rule", id });
  return getReactionRule(id);
}
function getReactionRule(id) {
  return q("SELECT * FROM reaction_rules WHERE id=?").get(id) || null;
}
function listReactionRules() {
  return q("SELECT * FROM reaction_rules ORDER BY chat_jid, priority, id COLLATE BINARY").all();
}
function setReactionRuleEnabled(id, enabled, now = Date.now()) {
  if (typeof enabled !== "boolean" || !Number.isSafeInteger(now) || now < 0)
    throw new Error("REACTION_RULE_INVALID");
  const rule = getReactionRule(id);
  if (!rule) throw new Error("REACTION_RULE_MISSING");
  if (enabled) {
    require("../automation/scope.cjs").decodeScope(rule.chat_jid);
    require("../automation/rules.cjs").validateDefinition(JSON.parse(rule.definition));
  }
  q("UPDATE reaction_rules SET enabled=?,enabled_at=?,revision=? WHERE id=?").run(
    enabled ? 1 : 0,
    enabled ? now : null,
    crypto.randomUUID(),
    id,
  );
  saveBotSetting("reaction:revision", crypto.randomUUID());
  notifyReactionChange({ type: "rule", id });
  return getReactionRule(id);
}
function deleteReactionRule(id) {
  q("DELETE FROM reaction_rules WHERE id=?").run(id);
  saveBotSetting("reaction:revision", crypto.randomUUID());
  notifyReactionChange({ type: "rule", id });
}
function getReactionAutomation() {
  const minutes = getBotSetting("reaction:window");
  const revision = getBotSetting(REACTION_AUTOMATION_REVISION_KEY, "0");
  return {
    windowMinutes: WINDOW_MINUTES.includes(minutes) ? minutes : 30,
    enabled: getBotSetting("reaction:enabled", false) === true,
    revision: typeof revision === "string" && revision ? revision : "0",
  };
}
/**
 * Set the global switch or recovery window and rotate its revision in one transaction. With
 * `expectedRevision` the compare and the write share that transaction; a stale
 * value throws REACTION_AUTOMATION_CHANGED and writes nothing. Without it the
 * write is unconditional (internal callers).
 */
function setReactionAutomationEnabled(enabled, expectedRevision) {
  if (typeof enabled !== "boolean") throw new Error("REACTION_SWITCH_INVALID");
  return writeReactionSetting("reaction:enabled", enabled, expectedRevision);
}
function setReactionWindow(minutes, expectedRevision) {
  if (!WINDOW_MINUTES.includes(minutes)) throw new Error("REACTION_WINDOW_INVALID");
  return writeReactionSetting("reaction:window", minutes, expectedRevision);
}
function writeReactionSetting(key, value, expectedRevision) {
  return withImmediateTransaction(() => {
    if (expectedRevision !== undefined && getReactionAutomation().revision !== expectedRevision)
      throw new Error("REACTION_AUTOMATION_CHANGED");
    saveBotSetting(key, value);
    saveBotSetting(REACTION_AUTOMATION_REVISION_KEY, crypto.randomUUID());
    return getReactionAutomation();
  });
}
// Only on a miss. Report the furthest matching filter without materializing
// all enabled rules or any sender or chat identifiers in the result.
function reactionMissReason(chats, { emoji, type }) {
  if (!chats.length || chats.length > MAX_IDENTITY_ALIASES) return null;
  const { stage } = q(`WITH rules AS (
      SELECT CASE WHEN json_valid(definition) THEN definition ELSE '{}' END AS config
      FROM reaction_rules WHERE enabled=1 AND ${reactionScopeSql(chats)}
    ) SELECT MAX(CASE
      WHEN replace(json_extract(config,'$.emoji'),char(65039),'') IS NOT ? THEN 1
      WHEN NOT EXISTS (SELECT 1 FROM json_each(config,'$.transitions') WHERE value=?) THEN 2
      ELSE 3 END) AS stage FROM rules`).get(...chats, ...chats, emojiKey(emoji), type);
  return [null, "emoji", "transition", "message_type"][stage] ?? null;
}
function reactionRulesForChats(chats, { emoji, type, originalType }) {
  if (!chats.length || chats.length > MAX_IDENTITY_ALIASES) return [];
  return q(`WITH rules AS (
      SELECT *, CASE WHEN json_valid(definition) THEN definition ELSE '{}' END AS config
      FROM reaction_rules WHERE enabled=1 AND ${reactionScopeSql(chats)}
    ) SELECT id,chat_jid,enabled,definition,revision,enabled_at,priority FROM rules
    WHERE replace(json_extract(config,'$.emoji'),char(65039),'')=?
      AND EXISTS (SELECT 1 FROM json_each(config,'$.transitions') WHERE value=?)
      AND EXISTS (SELECT 1 FROM json_each(config,'$.originalTypes') WHERE value=?)
    ORDER BY priority ASC,id COLLATE BINARY ASC LIMIT ?`).all(
    ...chats,
    ...chats,
    emojiKey(emoji),
    type,
    originalType,
    candidateLimit + 1,
  );
}
// Strict role lookup deliberately never converts LID digits into phone digits.
function verifiedUserRoles(ids) {
  if (!ids.length || ids.length > MAX_IDENTITY_ALIASES)
    return { isOwner: false, isBotAdmin: false };
  // Legacy contact merging can populate user_lid/phone_number by matching
  // numeric digits alone. Only the role row's primary JID and authoritative
  // lid_mapping expansion above may establish automation privileges.
  const rows = q(
    `SELECT is_owner,is_admin FROM user_metadata WHERE user_jid IN (${sqlIn(ids)})`,
  ).all(...ids);
  return {
    isOwner: rows.some((row) => row.is_owner === 1),
    isBotAdmin: rows.some((row) => row.is_admin === 1),
  };
}
// Nonmatching reactions never perform remote authorization. Matching attempts
// spend reactor/chat budgets before metadata reads; rule budgets precede actions.
function spendReactionBudgets(budgets, now) {
  q("DELETE FROM reaction_budgets WHERE expires_at<=?").run(now);
  let added = 0;
  for (const budget of budgets) {
    const row = q("SELECT attempts FROM reaction_budgets WHERE budget_key=?").get(budget.key);
    if (row && row.attempts >= budget.limit) return "RATE_LIMIT";
    if (!row) added++;
  }
  if (q("SELECT COUNT(*) AS n FROM reaction_budgets").get().n + added > REACTION_LEDGER_CAP)
    return "CAPACITY";
  for (const budget of budgets)
    q(`INSERT INTO reaction_budgets VALUES(?,1,?)
    ON CONFLICT(budget_key) DO UPDATE SET attempts=attempts+1`).run(budget.key, now + 60_000);
  return "ADMITTED";
}
function admitReactionAttempt(budgets, now) {
  return withImmediateTransaction(() => spendReactionBudgets(budgets, now));
}

// True when the reaction ledger has no room left for another row. Intake uses
// this to tell a capacity drop (security audit X-5b01d91ab3) apart from an
// ordinary duplicate replay, which claimReactionEvent also answers with null.
function isReactionLedgerSaturated() {
  return q("SELECT COUNT(*) AS n FROM reaction_events").get().n >= REACTION_LEDGER_CAP;
}
function claimReactionExecution({ eventKey, ruleKey, actionKey, expiresAt, budgets }, now) {
  return withImmediateTransaction(() => {
    q("DELETE FROM reaction_executions WHERE expires_at<=?").run(now);
    q("DELETE FROM reaction_budgets WHERE expires_at<=?").run(now);
    if (!q("SELECT 1 FROM reaction_events WHERE event_key=? AND expires_at>?").get(eventKey, now))
      return "EVENT_MISSING";
    if (
      q("SELECT 1 FROM reaction_executions WHERE event_key=? OR rule_key=? OR action_key=?").get(
        eventKey,
        ruleKey,
        actionKey,
      )
    )
      return "DUPLICATE";
    if (q("SELECT COUNT(*) AS n FROM reaction_executions").get().n >= REACTION_LEDGER_CAP)
      return "CAPACITY";
    const admitted = spendReactionBudgets(budgets, now);
    if (admitted !== "ADMITTED") return admitted;
    q("INSERT INTO reaction_executions VALUES(?,?,?,?)").run(
      eventKey,
      ruleKey,
      actionKey,
      expiresAt,
    );
    return "CLAIMED";
  });
}

// ===================================================================
// --- Warnings ---
// ===================================================================
//
// Rows are keyed by (group_id, user_id). Baileys v7 names the same person as a
// LID on one message and a phone JID on the next, so every read/write walks
// the known aliases (the stored id plus lid_mapping) and collapses them onto
// one canonical row — the phone JID when we have it, otherwise the LID.

function warningUserIds(userId) {
  const ids = [];
  const add = (value) => {
    const norm = normalizeJid(value);
    if (norm && !ids.includes(norm)) ids.push(norm);
  };
  add(userId);
  const norm = normalizeJid(userId);
  if (!norm) return ids;
  // A LID resolves to a phone, then that phone expands to every LID stored
  // for it. Otherwise a second LID of the same number misses the first ledger.
  const phones = [];
  const addPhone = (value) => {
    const phone = normalizeJid(value);
    if (!phone || isLidJid(phone) || phones.includes(phone)) return;
    phones.push(phone);
  };
  if (isLidJid(norm)) {
    addPhone(getPnForLid(norm));
    if (norm !== userId) addPhone(getPnForLid(userId));
  } else {
    addPhone(norm);
    if (norm !== userId) addPhone(userId);
  }
  for (const phone of phones) {
    add(phone);
    add(getLidForPn(phone));
    for (const lid of getLidsForPn(phone)) add(lid);
  }
  return ids;
}

function canonicalWarningUserId(userId) {
  const ids = warningUserIds(userId);
  const pn = ids.find((id) => String(id).includes("@s.whatsapp.net"));
  return pn || ids[0] || userId;
}

function readWarningRows(groupId, userIds) {
  const merged = [];
  const seen = new Set();
  const seenIds = new Set();
  for (const id of userIds) {
    const row = q("SELECT warnings FROM warnings WHERE group_id = ? AND user_id = ?").get(
      groupId,
      id,
    );
    const list = row ? parseJson(row.warnings, []) : [];
    for (const warning of list) {
      const messageId = warning?.messageId;
      if (messageId) {
        if (seenIds.has(messageId)) continue;
        seenIds.add(messageId);
        merged.push(warning);
        continue;
      }
      const key = `${warning?.date || ""}|${warning?.reason || ""}|${warning?.by || ""}`;
      if (seen.has(key)) continue;
      seen.add(key);
      merged.push(warning);
    }
  }
  merged.sort((a, b) => String(a?.date || "").localeCompare(String(b?.date || "")));
  return merged;
}

function getUserWarnings(groupId, userId) {
  return readWarningRows(groupId, warningUserIds(userId));
}

function saveUserWarnings(groupId, userId, warningsArray) {
  const canonical = canonicalWarningUserId(userId);
  const aliases = warningUserIds(userId);
  q(
    `INSERT INTO warnings (group_id, user_id, warnings) VALUES (?, ?, ?)
     ON CONFLICT(group_id, user_id) DO UPDATE SET warnings = excluded.warnings`,
  ).run(groupId, canonical, JSON.stringify(warningsArray || []));
  for (const id of aliases) {
    if (id !== canonical) {
      q("DELETE FROM warnings WHERE group_id = ? AND user_id = ?").run(groupId, id);
    }
  }
}

function clearUserWarnings(groupId, userId) {
  for (const id of warningUserIds(userId)) {
    q("DELETE FROM warnings WHERE group_id = ? AND user_id = ?").run(groupId, id);
  }
}

function getAllWarnings() {
  return q("SELECT group_id, user_id, warnings FROM warnings")
    .all()
    .map((row) => ({
      group_id: row.group_id,
      user_id: row.user_id,
      warnings: parseJson(row.warnings, []),
    }));
}

function countWarnings() {
  return q("SELECT COUNT(*) AS n FROM warnings").get().n;
}

// ===================================================================
// --- Moderation flags ---
// ===================================================================
//
// One row per (group, canonical member). Same LID/PN alias collapse as
// warnings: the phone JID when we have it, otherwise the LID.

const FLAG_COLUMNS =
  "group_id, user_id, warn_count, last_rule, flagged_at, reasons, last_notified_at, repeat_points";

function parseFlagRow(row) {
  if (!row) return null;
  return {
    group_id: row.group_id,
    user_id: row.user_id,
    warn_count: Number(row.warn_count) || 0,
    last_rule: row.last_rule || "",
    flagged_at: Number(row.flagged_at) || 0,
    reasons: parseJson(row.reasons, []),
    last_notified_at: row.last_notified_at == null ? null : Number(row.last_notified_at),
    repeat_points: Number(row.repeat_points) || 0,
  };
}

function getModerationFlag(groupId, userId) {
  for (const id of warningUserIds(userId)) {
    const row = q(
      `SELECT ${FLAG_COLUMNS}
       FROM moderation_flags WHERE group_id = ? AND user_id = ?`,
    ).get(groupId, id);
    if (row) return parseFlagRow(row);
  }
  return null;
}

function upsertModerationFlag(groupId, userId, payload = {}) {
  const canonical = canonicalWarningUserId(userId);
  const existing = getModerationFlag(groupId, userId);
  const incoming = Array.isArray(payload.reasons) ? payload.reasons : [];
  const reasons = [];
  const seen = new Set();
  for (const item of [...(existing?.reasons || []), ...incoming]) {
    const text = String(item || "").slice(0, 200);
    if (!text || seen.has(text)) continue;
    seen.add(text);
    reasons.push(text);
    if (reasons.length >= 20) break;
  }
  const warnCount =
    payload.warnCount != null ? Number(payload.warnCount) : existing?.warn_count || 0;
  const lastRule =
    payload.lastRule != null ? String(payload.lastRule).slice(0, 80) : existing?.last_rule || "";
  const flaggedAt = Number(payload.flaggedAt) || Date.now();
  const repeatPoints =
    payload.repeatPoints != null ? Number(payload.repeatPoints) : existing?.repeat_points || 0;
  const lastNotifiedAt =
    "lastNotifiedAt" in payload ? payload.lastNotifiedAt : (existing?.last_notified_at ?? null);
  q(
    `INSERT INTO moderation_flags (
       group_id, user_id, warn_count, last_rule, flagged_at, reasons, last_notified_at, repeat_points
     )
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(group_id, user_id) DO UPDATE SET
       warn_count = excluded.warn_count,
       last_rule = excluded.last_rule,
       flagged_at = excluded.flagged_at,
       reasons = excluded.reasons,
       last_notified_at = excluded.last_notified_at,
       repeat_points = excluded.repeat_points`,
  ).run(
    groupId,
    canonical,
    warnCount,
    lastRule,
    flaggedAt,
    JSON.stringify(reasons),
    lastNotifiedAt == null ? null : Number(lastNotifiedAt),
    Number.isFinite(repeatPoints) ? repeatPoints : 0,
  );
  for (const id of warningUserIds(userId)) {
    if (id !== canonical) {
      q("DELETE FROM moderation_flags WHERE group_id = ? AND user_id = ?").run(groupId, id);
    }
  }
  return getModerationFlag(groupId, canonical);
}

function clearModerationFlag(groupId, userId) {
  for (const id of warningUserIds(userId)) {
    q("DELETE FROM moderation_flags WHERE group_id = ? AND user_id = ?").run(groupId, id);
  }
}

function listModerationFlags(groupId) {
  return q(
    `SELECT ${FLAG_COLUMNS}
     FROM moderation_flags WHERE group_id = ? ORDER BY flagged_at DESC`,
  )
    .all(groupId)
    .map(parseFlagRow);
}

function clearAllModerationFlags() {
  q("DELETE FROM moderation_flags").run();
  q("DELETE FROM moderation_applied").run();
}

// Per-account user rows: keyed by the WhatsApp identities the previous
// account met. Left behind, the next paired account inherits the previous
// account's moderation counts, todo lists, group notes and debts — including
// readable history keyed by the old users' JIDs (security audit
// X-74c5294738).
function clearAccountUserRows() {
  q("DELETE FROM warnings").run();
  q("DELETE FROM todos").run();
  q("DELETE FROM notes").run();
  q("DELETE FROM debts").run();
  // A status schedule names contacts of the account that created it.
  q(
    `UPDATE schedules SET media = json_remove(media, '$.audience')
      WHERE target_jid = 'status@broadcast' AND json_valid(media)`,
  ).run();
}

// With an identity, the exact (group, message, identity) row wins; a legacy
// v13-migrated row (identity NULL) is the fallback. Without one, any row.
function getModerationApplied(groupId, messageId, identity) {
  if (!groupId || !messageId) return null;
  const cols = "outcome, kicked, notified, identity";
  let row;
  if (identity === undefined) {
    row = q(`SELECT ${cols} FROM moderation_applied WHERE group_id = ? AND message_id = ?`).get(
      groupId,
      messageId,
    );
  } else {
    row =
      q(
        `SELECT ${cols} FROM moderation_applied
         WHERE group_id = ? AND message_id = ? AND identity = ?`,
      ).get(groupId, messageId, identity) ||
      q(
        `SELECT ${cols} FROM moderation_applied
         WHERE group_id = ? AND message_id = ? AND identity IS NULL`,
      ).get(groupId, messageId);
  }
  if (!row) return null;
  return {
    outcome: row.outcome,
    kicked: row.kicked === 1,
    notified: row.notified === 1,
    identity: row.identity ?? null,
  };
}

// Update the claimed row, including a legacy row whose identity is NULL.
function updateModerationApplied(column, groupId, messageId, identity) {
  q(
    `UPDATE moderation_applied SET ${column} = 1
     WHERE group_id = ? AND message_id = ? AND identity IS ?`,
  ).run(groupId, messageId, identity);
}

// Claim once per sender. A migrated NULL identity remains a prior decision
// for the message. Use the actual row's identity for all post-commit updates.
function commitModerationDecision(groupId, messageId, identity, decide) {
  return withImmediateTransaction(() => {
    const existing = getModerationApplied(groupId, messageId, identity);
    if (existing) return { duplicate: true, ...existing };
    const result = decide();
    if (messageId && result) {
      q(
        `INSERT INTO moderation_applied
           (group_id, message_id, identity, outcome, kicked, notified, applied_at)
         VALUES (?, ?, ?, ?, 0, 0, ?)`,
      ).run(groupId, messageId, identity, result.outcome || "none", Date.now());
    }
    return result && { ...result, identity };
  });
}

function markModerationNotice(
  groupId,
  messageId,
  userId,
  { flagNotice = false, at = Date.now(), identity = null } = {},
) {
  if (!messageId) return;
  withImmediateTransaction(() => {
    updateModerationApplied("notified", groupId, messageId, identity);
    if (flagNotice && userId) {
      q(`UPDATE moderation_flags SET last_notified_at = ? WHERE group_id = ? AND user_id = ?`).run(
        at,
        groupId,
        canonicalWarningUserId(userId),
      );
    }
  });
}

function markModerationKicked(groupId, messageId, identity = null) {
  if (!messageId) return;
  withImmediateTransaction(() => {
    updateModerationApplied("kicked", groupId, messageId, identity);
  });
}

// ===================================================================
// --- Shared data limits ---
// ===================================================================
// Task and debt limits apply to commands and control-panel writes. Note limits
// apply to control-panel writes only; !save stores what WhatsApp delivers.
const MAX_TASKS = 50;
const MAX_TASK_CHARS = 500;
const MAX_DEBTS_PER_CHAT = 100;
const MAX_DESCRIPTION_CHARS = 300;
const MAX_CURRENCY_CHARS = 16;
const MAX_NOTE_KEYWORD_CHARS = 64;
const MAX_NOTE_TEXT_CHARS = 65536;

// ===================================================================
// --- Todos ---
// ===================================================================

function getUserTodos(userId) {
  const row = q("SELECT tasks FROM todos WHERE user_id = ?").get(userId);
  return row ? parseJson(row.tasks, []) : [];
}

function saveUserTodos(userId, tasksArray) {
  q(
    `INSERT INTO todos (user_id, tasks) VALUES (?, ?)
     ON CONFLICT(user_id) DO UPDATE SET tasks = excluded.tasks`,
  ).run(userId, JSON.stringify(tasksArray || []));
}

function getAllTodos() {
  return q("SELECT user_id, tasks FROM todos")
    .all()
    .map((row) => ({ user_id: row.user_id, tasks: parseJson(row.tasks, []) }));
}

function countTodos() {
  return q("SELECT COUNT(*) AS n FROM todos").get().n;
}

// ===================================================================
// --- Notes ---
// ===================================================================

function saveNote(groupId, keyword, text) {
  q(
    `INSERT INTO notes (group_id, keyword, note_text) VALUES (?, ?, ?)
     ON CONFLICT(group_id, keyword) DO UPDATE SET note_text = excluded.note_text`,
  ).run(groupId, keyword, text);
}

function getNote(groupId, keyword) {
  const row = q("SELECT note_text FROM notes WHERE group_id = ? AND keyword = ?").get(
    groupId,
    keyword,
  );
  return row ? row.note_text : null;
}

function getAllNotes(groupId) {
  return q("SELECT keyword FROM notes WHERE group_id = ? ORDER BY keyword")
    .all(groupId)
    .map((row) => row.keyword);
}

function deleteNote(groupId, keyword) {
  const { changes } = q("DELETE FROM notes WHERE group_id = ? AND keyword = ?").run(
    groupId,
    keyword,
  );
  return changes > 0;
}

function updateNote(groupId, oldKeyword, newKeyword, text) {
  return withImmediateTransaction(() => {
    const existing = getNote(groupId, oldKeyword);
    if (existing === null) return { ok: false, reason: "NOT_FOUND" };
    if (newKeyword !== oldKeyword && getNote(groupId, newKeyword) !== null) {
      return { ok: false, reason: "CONFLICT" };
    }
    if (newKeyword !== oldKeyword) {
      q("DELETE FROM notes WHERE group_id = ? AND keyword = ?").run(groupId, oldKeyword);
    }
    saveNote(groupId, newKeyword, text);
    return { ok: true };
  });
}

function getAllNotesFlat(limit = 100) {
  return q(
    `SELECT group_id, keyword, note_text FROM notes
     ORDER BY group_id, keyword LIMIT ?`,
  ).all(limit);
}

function countNotes() {
  return q("SELECT COUNT(*) AS n FROM notes").get().n;
}

// ===================================================================
// --- Pairing QR ---
// ===================================================================

function saveQrCode(qr) {
  q(
    `INSERT INTO qr_codes (id, qr_string) VALUES (1, ?)
     ON CONFLICT(id) DO UPDATE SET qr_string = excluded.qr_string`,
  ).run(qr);
}

function getQrCode() {
  const row = q("SELECT qr_string FROM qr_codes WHERE id = 1").get();
  return row ? row.qr_string : null;
}

function deleteQrCode() {
  q("DELETE FROM qr_codes WHERE id = 1").run();
}

// ===================================================================
// --- LID <-> phone number (Baileys v7) ---
// ===================================================================

// A real LID or phone JID. Device suffixes are accepted; the normalized local
// part has to be digits. Callers that must keep the raw stored text check
// first, then write the original string.
function acceptableMappingSide(value, suffix) {
  const norm = roleJid(value);
  if (typeof norm !== "string" || !norm.endsWith(suffix)) return false;
  const local = norm.slice(0, -suffix.length);
  return /^\d{1,30}$/.test(local);
}

// Raw event text, before roleJid. A non-numeric device suffix must not
// disappear inside normalizeJid, and a bare phone is not a PN JID.
const RAW_MAPPING_JID = /^(\d{1,30})(?::(\d{1,3}))?@(lid|s\.whatsapp\.net)$/;

function rawMappingJid(value, domain) {
  if (typeof value !== "string") return false;
  const match = RAW_MAPPING_JID.exec(value.trim());
  return Boolean(match && match[3] === domain);
}

// Baileys rc14 emits { lid, pn } or an array of those. Older builds emit a
// map of lid -> pn. A pair is stored only when both sides are real JIDs.
function lidMappingsFromUpdate(updates) {
  const mappings = [];
  const push = (lid, pn) => {
    if (!rawMappingJid(lid, "lid") || !rawMappingJid(pn, "s.whatsapp.net")) return;
    if (!acceptableMappingSide(lid, "@lid") || !acceptableMappingSide(pn, "@s.whatsapp.net"))
      return;
    mappings.push({ lid: roleJid(lid), pn: roleJid(pn), deviceIndex: 0 });
  };
  if (Array.isArray(updates)) {
    for (const item of updates) push(item?.lid, item?.pn);
    return mappings;
  }
  if (updates && typeof updates === "object") {
    if (Object.hasOwn(updates, "lid") || Object.hasOwn(updates, "pn")) {
      push(updates.lid, updates.pn);
      return mappings;
    }
    for (const [lid, pn] of Object.entries(updates)) push(lid, pn);
  }
  return mappings;
}

function latestReactionSlot(slotKeys) {
  if (!Array.isArray(slotKeys) || !slotKeys.length || slotKeys.length > 64) return null;
  if (slotKeys.some((key) => typeof key !== "string" || key.length > 128)) return null;
  const groups = q(`SELECT DISTINCT state_key FROM reaction_slot_aliases
    WHERE slot_key IN (${sqlIn(slotKeys)})`)
    .all(...slotKeys)
    .map((row) => row.state_key);
  const targets = [...new Set([...groups, ...slotKeys])];
  const row = q(
    `SELECT emoji, timestamp_ms FROM reaction_state WHERE slot_key IN (${sqlIn(targets)}) ORDER BY timestamp_ms DESC, slot_key ASC LIMIT 1`,
  ).get(...targets);
  if (!row) return null;
  return { emoji: row.emoji, timestampMs: Number(row.timestamp_ms) };
}

function latestReactionEmoji(slotKeys) {
  return latestReactionSlot(slotKeys)?.emoji ?? null;
}

// Epoch, rule revision, slot version and the action key, in one transaction.
// Membership is checked by the caller immediately before this. Do not call
// claimReactionExecution from here: it opens its own transaction.
function claimDestructiveReaction(input, now) {
  return withImmediateTransaction(() => {
    if (accountEpoch() !== input.accountEpoch) return "REACTION_STALE";
    const rule = getReactionRule(input.ruleId);
    if (!rule || !rule.enabled || rule.revision !== input.revision) return "REACTION_CANCELLED";
    const latest = latestReactionSlot(input.slotKeys);
    const expected = input.expectedEmoji;
    if (!latest || latest.emoji !== expected || latest.timestampMs !== input.timestampMs)
      return "REACTION_STALE";
    q("DELETE FROM reaction_executions WHERE expires_at<=?").run(now);
    q("DELETE FROM reaction_budgets WHERE expires_at<=?").run(now);
    if (
      !q("SELECT 1 FROM reaction_events WHERE event_key=? AND expires_at>?").get(
        input.eventKey,
        now,
      )
    )
      return "EVENT_MISSING";
    if (
      q("SELECT 1 FROM reaction_executions WHERE event_key=? OR rule_key=? OR action_key=?").get(
        input.eventKey,
        input.ruleKey,
        input.actionKey,
      )
    )
      return "DUPLICATE";
    if (q("SELECT COUNT(*) AS n FROM reaction_executions").get().n >= REACTION_LEDGER_CAP)
      return "CAPACITY";
    const admitted = spendReactionBudgets(input.budgets, now);
    if (admitted !== "ADMITTED") return admitted;
    q("INSERT INTO reaction_executions VALUES(?,?,?,?)").run(
      input.eventKey,
      input.ruleKey,
      input.actionKey,
      input.expiresAt,
    );
    return "CLAIMED";
  });
}

function storeLidPnMapping(lid, pn, deviceIndex = 0) {
  // Keep the caller's text, including a device suffix. Validation uses the
  // normalized form so "555:9@lid" still stores as "555:9@lid".
  if (!acceptableMappingSide(lid, "@lid") || !acceptableMappingSide(pn, "@s.whatsapp.net"))
    return false;
  // An LID bound to one phone never follows a later pair for another phone.
  // The wire (lid-mapping.update, contacts.upsert) is format-validated only,
  // and role rows resolve through these pairs: a silent rebind would hand
  // whoever sent it the bound identity's owner/admin privileges
  // (security audit F-1cac864d69). The first binding stands; a genuinely
  // changed pairing arrives as a new LID, which is the model every reader of
  // this table already uses. Log-only: pairs are identifiers.
  const existing = q("SELECT pn FROM lid_mapping WHERE lid = ?").get(lid);
  if (existing && normalizeJid(existing.pn) !== normalizeJid(pn)) {
    logger.debugOnly.debug({ lid }, "[LID] Refused rebind of a bound LID");
    return false;
  }
  q(
    `INSERT INTO lid_mapping (lid, pn, device_index, updated_at) VALUES (?, ?, ?, ?)
     ON CONFLICT(lid) DO UPDATE SET
       pn = excluded.pn,
       device_index = excluded.device_index,
       updated_at = excluded.updated_at`,
  ).run(lid, pn, deviceIndex, Date.now());
  // The pair is an identifier: sanitized debug log only, never combined.log.
  logger.debugOnly.debug({ lid, pn }, "[LID] Stored mapping");
  return true;
}

function storeLidPnMappings(mappings) {
  if (!mappings?.length) return;
  let stored = 0;
  for (const { lid, pn, deviceIndex = 0 } of mappings) {
    if (storeLidPnMapping(lid, pn, deviceIndex)) stored += 1;
  }
  if (stored) logger.info(`[LID] Stored ${stored} mappings`);
}

function getLidForPn(pn) {
  if (!acceptableMappingSide(pn, "@s.whatsapp.net")) return null;
  const row = q("SELECT lid FROM lid_mapping WHERE pn = ?").get(pn);
  if (!row || !acceptableMappingSide(row.lid, "@lid")) return null;
  return row.lid;
}

// Every LID stored for this phone. Writers persist the pn they are given
// (storeLidPnMapping); a device suffix is the only form normalizeJid folds
// onto the same number, so the lookup is an index read of that pn plus the
// `user:` prefix, not a scan of the table.
function getLidsForPn(pn) {
  if (!pn) return [];
  const found = new Map();
  const consider = (rows) => {
    for (const row of rows) {
      if (!row?.lid || !row?.pn || found.has(row.lid)) continue;
      if (
        !acceptableMappingSide(row.lid, "@lid") ||
        !acceptableMappingSide(row.pn, "@s.whatsapp.net")
      )
        continue;
      if (normalizeJid(row.pn) !== pn && row.pn !== pn) continue;
      found.set(row.lid, row.lid);
    }
  };
  consider(q("SELECT lid, pn FROM lid_mapping WHERE pn = ?").all(pn));
  if (!String(pn).includes(":")) {
    const at = String(pn).lastIndexOf("@");
    if (at > 0) {
      const user = String(pn).slice(0, at);
      consider(
        q("SELECT lid, pn FROM lid_mapping WHERE pn >= ? AND pn < ?").all(`${user}:`, `${user};`),
      );
    }
  }
  return [...found.keys()];
}

function getLidsForPns(pns) {
  const map = new Map();
  if (!pns?.length) return map;
  for (const pn of pns) {
    const lid = getLidForPn(pn);
    if (lid) map.set(pn, lid);
  }
  return map;
}

function getPnForLid(lid) {
  if (!acceptableMappingSide(lid, "@lid")) return null;
  const row = q("SELECT pn FROM lid_mapping WHERE lid = ?").get(lid);
  if (!row || !acceptableMappingSide(row.pn, "@s.whatsapp.net")) return null;
  return row.pn;
}

function getAllLidMappings() {
  return q("SELECT lid, pn, device_index FROM lid_mapping").all();
}

function countLidMappings() {
  return q("SELECT COUNT(*) AS n FROM lid_mapping").get().n;
}

// ===================================================================
// --- User metadata & bot roles ---
// ===================================================================

function rowToUser(row) {
  if (!row) return null;
  return {
    jid: row.user_jid,
    lid: row.user_lid ?? null,
    phone: row.phone_number ?? null,
    isOwner: row.is_owner === 1,
    isAdmin: row.is_admin === 1,
    firstSeen: row.first_seen,
    lastSeen: row.last_seen,
    displayName: row.display_name ?? null,
    savedName: row.saved_name ?? null,
  };
}

function isLidJid(value) {
  return String(value || "").includes("@lid");
}

function isGroupJid(value) {
  return String(value || "").endsWith("@g.us");
}

function asLidJid(value) {
  if (!value) return null;
  const raw = String(value).trim();
  if (!raw) return null;
  const local = raw.split(":")[0].split("@")[0];
  if (!local) return null;
  if (raw.includes("@lid") || (!raw.includes("@") && !/^\d{8,15}$/.test(local))) {
    return `${local}@lid`;
  }
  return null;
}

function asPnJid(value) {
  const phone = digitsOf(value);
  if (!phone || phone.length < 8 || phone.length > 15) return null;
  return `${phone}@s.whatsapp.net`;
}

function personName(value) {
  const text = String(value || "").trim();
  if (!text || text.includes("@")) return null;
  return text.slice(0, 128);
}

function lidLocalPart(value) {
  if (!isLidJid(value)) return null;
  return String(value).split("@")[0].split(":")[0];
}

// Contact writes may reuse a proven primary alias, never a numeric contact match.
function resolveExistingUser(userData) {
  return resolveRoleUser(userData?.jid);
}

// Bare phones and PN JIDs share a namespace. LID digits never enter it.
function roleJid(identifier) {
  if (typeof identifier !== "string") return null;
  const raw = identifier.trim();
  if (!raw) return null;
  if (!raw.includes("@")) {
    if (!/^\+?[\d ()-]+$/.test(raw)) return null;
    const phone = raw.replace(/\D/g, "");
    return phone ? `${phone}@s.whatsapp.net` : null;
  }
  return normalizeJid(raw);
}

// Mapping writers retain historical rows. Only the newest pair for a PN is
// current. Tied conflicting pairs fail closed. Device suffixes are the only
// aliases accepted when reading either indexed column.
function roleMappingRows(column, jid) {
  const local = jid.split("@")[0];
  return q(`SELECT lid, pn, updated_at FROM lid_mapping
    WHERE ${column} IN (?, ?) OR (${column} >= ? AND ${column} < ?)
    ORDER BY updated_at DESC`)
    .all(jid, column === "pn" ? local : jid, `${local}:`, `${local};`)
    .filter((row) => roleJid(row[column]) === jid);
}

function currentRoleMapping(pn) {
  const rows = roleMappingRows("pn", pn);
  const newest = rows[0];
  if (!newest) return null;
  const lid = roleJid(newest.lid);
  if (!lid?.endsWith("@lid")) return null;
  if (rows.some((row) => row.updated_at === newest.updated_at && roleJid(row.lid) !== lid)) {
    return null;
  }
  // The normalized LID may itself have device-suffixed historical rows.
  // Accept the pair only when its latest reverse link agrees as well.
  const reverse = roleMappingRows("lid", lid);
  const latest = reverse[0];
  if (
    !latest ||
    roleJid(latest.pn) !== pn ||
    reverse.some((row) => row.updated_at === latest.updated_at && roleJid(row.pn) !== pn)
  )
    return null;
  return newest;
}

// Shared by role reads/writes and the permission helpers. Secondary contact
// columns are deliberately excluded: old digit merges could have populated them.
function roleIdentityAliases(identifier) {
  const jid = roleJid(identifier);
  if (!jid) return [];
  if (!jid.endsWith("@lid") && !jid.endsWith("@s.whatsapp.net")) return [jid];
  if (jid.endsWith("@s.whatsapp.net")) {
    const pair = currentRoleMapping(jid);
    const lid = pair && roleJid(pair.lid);
    return lid?.endsWith("@lid") ? [jid, lid] : [jid];
  }
  const pair = roleMappingRows("lid", jid)[0];
  const pn = pair && roleJid(pair.pn);
  if (!pn?.endsWith("@s.whatsapp.net")) return [jid];
  const current = currentRoleMapping(pn);
  return current && roleJid(current.lid) === jid ? [jid, pn] : [jid];
}

function roleUserRows(identifier) {
  const rows = [];
  for (const jid of roleIdentityAliases(identifier)) {
    const exact = userRow(jid);
    if (exact) rows.push(exact);
    if (jid.endsWith("@s.whatsapp.net")) {
      const bare = userRow(jid.split("@")[0]);
      if (bare) rows.push(bare);
    }
    if (!jid.includes("@")) continue;
    const local = jid.split("@")[0];
    for (const row of q(`SELECT * FROM user_metadata
      WHERE user_jid >= ? AND user_jid < ?`).all(`${local}:`, `${local};`)) {
      if (roleJid(row.user_jid) === jid) rows.push(row);
    }
  }
  return rows;
}

function userRow(jid) {
  return q("SELECT * FROM user_metadata WHERE user_jid = ?").get(jid);
}

// Privilege writes must not follow the legacy contact digit-merging path.
function resolveRoleUser(identifier) {
  return rowToUser(roleUserRows(identifier)[0]);
}

/**
 * Save or update user metadata.
 *
 * Role flags (`isOwner` / `isAdmin`) are written ONLY when the caller passes
 * them. The message handler calls this for every incoming message without any
 * role information, and resetting the flags there demoted real owners on their
 * next message. Same story for `lid` / `phone` / `displayName`: a missing
 * field keeps whatever we already knew instead of nulling it out.
 *
 * @param {object} userData - { jid, lid?, phone?, isOwner?, isAdmin?, displayName?, savedName?, seen? }
 */
function saveUserMetadata(userData) {
  if (!userData?.jid) return;
  const now = Date.now();
  const writesRole = userData.isOwner !== undefined || userData.isAdmin !== undefined;
  const resolved = writesRole ? null : resolveExistingUser(userData);
  const jid = resolved?.jid || roleJid(userData.jid);
  if (!jid) return;
  const existing = userRow(jid) || (resolved ? userRow(resolved.jid) : null);

  let phone = userData.phone || existing?.phone_number || null;
  const lidDigits = lidLocalPart(userData.jid);
  if (phone && lidDigits && String(phone).replace(/\D/g, "") === lidDigits) {
    phone = existing?.phone_number || null;
  }
  if (phone && isLidJid(phone)) phone = existing?.phone_number || null;

  const incomingSaved = personName(userData.savedName);
  const incomingPush = personName(userData.displayName);

  const row = {
    user_jid: jid,
    user_lid: userData.lid || existing?.user_lid || (isLidJid(userData.jid) ? userData.jid : null),
    phone_number: phone,
    is_owner:
      userData.isOwner === undefined ? (existing?.is_owner === 1 ? 1 : 0) : bool(userData.isOwner),
    is_admin:
      userData.isAdmin === undefined ? (existing?.is_admin === 1 ? 1 : 0) : bool(userData.isAdmin),
    first_seen: existing?.first_seen ?? now,
    last_seen: userData.seen === false ? (existing?.last_seen ?? 0) : now,
    display_name: incomingPush || existing?.display_name || null,
    saved_name: incomingSaved || existing?.saved_name || null,
  };

  q(
    `INSERT INTO user_metadata
       (user_jid, user_lid, phone_number, is_owner, is_admin, first_seen, last_seen, display_name, saved_name)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(user_jid) DO UPDATE SET
       user_lid     = excluded.user_lid,
       phone_number = excluded.phone_number,
       is_owner     = excluded.is_owner,
       is_admin     = excluded.is_admin,
       last_seen    = excluded.last_seen,
       display_name = excluded.display_name,
       saved_name   = excluded.saved_name`,
  ).run(
    row.user_jid,
    row.user_lid,
    row.phone_number,
    row.is_owner,
    row.is_admin,
    row.first_seen,
    row.last_seen,
    row.display_name,
    row.saved_name,
  );
  if (writesRole) {
    // Separate PN/LID rows can predate a learned mapping. A revocation must
    // cover every proven primary alias, or the other row would retain access.
    const ids = roleUserRows(userData.jid).map((entry) => entry.user_jid);
    let revoked = 0;
    for (const [field, column] of [
      ["isOwner", "is_owner"],
      ["isAdmin", "is_admin"],
    ]) {
      // A grant belongs to the requested primary identity. Copying it to a
      // mapped LID would leave an independent grant when that mapping changes.
      if (userData[field] !== undefined && !bool(userData[field]) && ids.length) {
        revoked += q(`UPDATE user_metadata SET ${column}=0
          WHERE user_jid IN (${sqlIn(ids)}) AND ${column} <> 0`).run(...ids).changes;
      }
    }
    // An unchanged owner refresh on reconnect must not reset reaction status or cancel jobs.
    const changed = existing
      ? row.is_owner !== bool(existing.is_owner) ||
        row.is_admin !== bool(existing.is_admin) ||
        (row.user_lid ?? null) !== (existing.user_lid ?? null) ||
        (row.phone_number ?? null) !== (existing.phone_number ?? null)
      : row.is_owner === 1 || row.is_admin === 1;
    if (changed || revoked > 0) notifyReactionChange({ type: "policy" });
  }
}

/**
 * Store an address-book name for a number only when none is saved yet.
 * Used when the panel creates a schedule from a picked phone-book contact.
 */
function rememberSavedName(identifier, name) {
  const savedName = personName(name);
  if (!identifier || !savedName) return null;
  const existing = getUserMetadata(identifier);
  if (existing?.savedName) return existing;
  let jid = existing?.jid;
  if (!jid) {
    if (String(identifier).includes("@")) jid = identifier;
    else {
      const phone = digitsOf(identifier);
      jid = phone ? `${phone}@s.whatsapp.net` : identifier;
    }
  }
  saveUserMetadata({
    jid,
    lid: existing?.lid || (isLidJid(identifier) ? identifier : null),
    phone: existing?.phone || digitsOf(identifier),
    savedName,
  });
  return getUserMetadata(jid);
}

function isIgnoredContactId(id) {
  const value = String(id || "");
  if (!value) return true;
  if (value.endsWith("@g.us")) return true;
  if (value.includes("@broadcast") || value.includes("@newsletter")) return true;
  if (value === "status@broadcast") return true;
  return false;
}

/**
 * Persist a Baileys v7 contact record from `contacts.upsert` / `contacts.update`.
 * `name` is the address-book name; `notify` is the push name. Never writes a
 * push name into saved_name.
 */
function applyContactRecord(contact) {
  if (!contact?.id || isIgnoredContactId(contact.id) || isGroupJid(contact.id)) return;

  const id = String(contact.id);
  const lid = asLidJid(contact.lid) || (isLidJid(id) ? asLidJid(id) : null);
  const pnJid = asPnJid(contact.phoneNumber) || (!isLidJid(id) ? asPnJid(id) : null);
  if (lid && pnJid) storeLidPnMapping(lid, pnJid);

  const jid = pnJid || lid || id;
  if (isIgnoredContactId(jid)) return;

  const savedName = personName(contact.name);
  const pushName = personName(contact.notify) || personName(contact.verifiedName);
  saveUserMetadata({
    jid,
    lid,
    phone: pnJid ? digitsOf(pnJid) : null,
    // An address-book sync is no activity by that person.
    seen: Boolean(pushName),
    ...(savedName ? { savedName } : {}),
    ...(pushName ? { displayName: pushName } : {}),
  });
}

/**
 * Get user metadata using exact self ids and verified aliases only.
 * Checks exact user_jid, user_lid, device suffixes on the same JID, and verified
 * mappings in lid_mapping. Never falls back to fuzzy digit matching across PN and LID namespaces.
 */
function getUserMetadataExact(identifier) {
  if (!identifier) return null;
  const raw = String(identifier).trim();
  if (!raw) return null;

  function acceptUserLidRow(row, lid) {
    if (!row) return null;
    const targetLid = roleJid(lid || row.user_lid);
    const rowPn =
      (row.user_jid && !row.user_jid.endsWith("@lid") && !row.user_jid.endsWith("@g.us")
        ? roleJid(row.user_jid)
        : null) || (row.phone_number ? asPnJid(row.phone_number) : null);
    if (!rowPn) return row;
    if (targetLid) {
      const current = currentRoleMapping(rowPn);
      if (current && roleJid(current.lid) === targetLid) return row;
    }
    return null;
  }

  let row = userRow(raw);
  if (row) return rowToUser(row);

  row = acceptUserLidRow(q("SELECT * FROM user_metadata WHERE user_lid = ?").get(raw), raw);
  if (row) return rowToUser(row);

  const norm = roleJid(raw);
  if (norm && norm !== raw) {
    row =
      userRow(norm) ||
      acceptUserLidRow(q("SELECT * FROM user_metadata WHERE user_lid = ?").get(norm), norm);
    if (row) return rowToUser(row);
  }

  for (const alias of roleIdentityAliases(raw)) {
    if (alias === raw) continue;
    row =
      userRow(alias) ||
      acceptUserLidRow(q("SELECT * FROM user_metadata WHERE user_lid = ?").get(alias), alias);
    if (row) return rowToUser(row);
  }

  return null;
}

/**
 * Get user metadata by JID, LID, or bare phone number. Four steps, in order:
 * exact JID, then LID, then phone, then a digits-only match against either
 * identifier (which is what handles the `:12` device suffixes).
 *
 * With `{ exact: true }`, matches exact self ids and verified aliases only.
 */
function getUserMetadata(identifier, { exact = false } = {}) {
  if (!identifier) return null;
  if (exact) return getUserMetadataExact(identifier);

  let row = userRow(identifier);

  if (!row) {
    row = q("SELECT * FROM user_metadata WHERE user_lid = ?").get(identifier);
  }

  if (!row) {
    row = q("SELECT * FROM user_metadata WHERE phone_number = ?").get(identifier);
  }

  if (!row) {
    const phone = digitsOf(identifier);
    if (phone) {
      row =
        q("SELECT * FROM user_metadata WHERE phone_number = ?").get(phone) ||
        q(
          `SELECT * FROM user_metadata
           WHERE user_jid LIKE ? OR user_lid LIKE ?
           LIMIT 1`,
        ).get(`${phone}@%`, `${phone}@%`);
    }
  }

  return rowToUser(row);
}

function isUserOwner(identifier) {
  return roleUserRows(identifier).some((row) => row.is_owner === 1);
}

/**
 * Check if user carries the bot-level admin role (not the same thing as being
 * an admin of a WhatsApp group).
 */
function isUserBotAdmin(identifier) {
  return roleUserRows(identifier).some((row) => row.is_admin === 1);
}

function getAllOwners() {
  return q("SELECT * FROM user_metadata WHERE is_owner = 1").all().map(rowToUser);
}

function getAllBotAdmins() {
  return q("SELECT * FROM user_metadata WHERE is_admin = 1").all().map(rowToUser);
}

function getAllUsers() {
  return q("SELECT * FROM user_metadata ORDER BY last_seen DESC").all().map(rowToUser);
}

function countUsers() {
  return q("SELECT COUNT(*) AS n FROM user_metadata").get().n;
}

/**
 * Grant or revoke a bot-level role, creating the user record when needed.
 *
 * @param {string} identifier - JID / LID / phone
 * @param {"owner"|"admin"} role
 * @param {boolean} enabled
 * @returns {object|null} the stored user record
 */
function setUserRole(identifier, role, enabled = true) {
  if (!identifier) return null;

  const wanted = String(role).toLowerCase() === "owner" ? "isOwner" : "isAdmin";
  const jid = roleJid(identifier);
  if (!jid) return null;
  const existing = rowToUser(userRow(jid));

  saveUserMetadata({
    jid,
    lid: existing?.lid || (jid.endsWith("@lid") ? jid : null),
    phone: existing?.phone || (jid.endsWith("@s.whatsapp.net") ? digitsOf(jid) : null),
    displayName: existing?.displayName || null,
    [wanted]: !!enabled,
  });

  return rowToUser(userRow(jid));
}

function updateUserLastSeen(jid) {
  q("UPDATE user_metadata SET last_seen = ? WHERE user_jid = ?").run(Date.now(), jid);
}

// ===================================================================
// --- Forward scores ---
// ===================================================================

function incrementForwardScore(messageId, groupId, senderId) {
  const now = Date.now();
  q(
    `INSERT INTO forward_scores
       (message_id, group_id, original_sender, forward_count,
        first_forwarded_at, last_forwarded_at, expires_at)
     VALUES (?, ?, ?, 1, ?, ?, ?)
     ON CONFLICT(message_id) DO UPDATE SET
       forward_count     = forward_count + 1,
       last_forwarded_at = excluded.last_forwarded_at,
       expires_at        = excluded.expires_at`,
  ).run(messageId, groupId, senderId, now, now, forwardExpiry());

  return (
    q("SELECT forward_count FROM forward_scores WHERE message_id = ?").get(messageId)
      ?.forward_count ?? 1
  );
}

function getForwardScore(messageId) {
  const row = q("SELECT * FROM forward_scores WHERE message_id = ?").get(messageId);
  return row
    ? {
        count: row.forward_count,
        sender: row.original_sender,
        firstForwardedAt: row.first_forwarded_at,
        lastForwardedAt: row.last_forwarded_at,
      }
    : null;
}

function getTopForwardedMessages(groupId, limit = 10) {
  return q(
    `SELECT message_id, original_sender, forward_count, first_forwarded_at
     FROM forward_scores
     WHERE group_id = ?
     ORDER BY forward_count DESC
     LIMIT ?`,
  ).all(groupId, limit);
}

// ===================================================================
// --- Debts ---
// ===================================================================

function debtRow(row) {
  if (!row) return null;
  return { ...row, settled: row.settled === 1 };
}

function addDebt({ groupId, debtorId, creditorId, amount, currency = "USD", description = null }) {
  const createdAt = Date.now();
  const { lastInsertRowid } = q(
    `INSERT INTO debts
       (group_id, debtor_id, creditor_id, amount, currency, description, created_at, settled, settled_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, 0, NULL)`,
  ).run(groupId, debtorId, creditorId, amount, currency, description, createdAt);

  return getDebt(Number(lastInsertRowid));
}

function getDebt(id) {
  return debtRow(q("SELECT * FROM debts WHERE id = ?").get(id));
}

function deleteDebt(id) {
  const { changes } = q("DELETE FROM debts WHERE id = ?").run(id);
  return changes > 0;
}

function updateDebt(id, patch = {}) {
  return withImmediateTransaction(() => {
    const current = getDebt(id);
    if (!current) return null;
    const groupId = patch.groupId !== undefined ? patch.groupId : current.group_id;
    const debtorId = patch.debtorId !== undefined ? patch.debtorId : current.debtor_id;
    const creditorId = patch.creditorId !== undefined ? patch.creditorId : current.creditor_id;
    const amount = patch.amount !== undefined ? patch.amount : current.amount;
    const currency = patch.currency !== undefined ? patch.currency : current.currency;
    const description = patch.description !== undefined ? patch.description : current.description;
    const settled = patch.settled !== undefined ? Boolean(patch.settled) : current.settled;
    let settledAt = current.settled_at ?? null;
    if (patch.settled !== undefined) {
      if (settled && !current.settled) settledAt = Date.now();
      else if (!settled) settledAt = null;
    }
    q(
      `UPDATE debts
       SET group_id = ?, debtor_id = ?, creditor_id = ?, amount = ?, currency = ?, description = ?, settled = ?, settled_at = ?
       WHERE id = ?`,
    ).run(
      groupId,
      debtorId,
      creditorId,
      amount,
      currency,
      description,
      bool(settled),
      settledAt,
      id,
    );
    return getDebt(id);
  });
}

function getUnsettledDebtTotals() {
  return q(
    `SELECT currency, SUM(amount) AS total, COUNT(*) AS count
     FROM debts
     WHERE settled = 0
     GROUP BY currency
     ORDER BY total DESC, currency ASC`,
  )
    .all()
    .map((row) => ({
      currency: row.currency,
      total: Number(row.total) || 0,
      count: Number(row.count) || 0,
    }));
}

function getRecentUnsettledDebts(limit = 3) {
  return q(
    `SELECT * FROM debts
     WHERE settled = 0
     ORDER BY created_at DESC, id DESC
     LIMIT ?`,
  )
    .all(limit)
    .map(debtRow);
}

function listDebts(groupId, { settled = false } = {}) {
  return q(
    `SELECT * FROM debts WHERE group_id = ? AND settled = ?
     ORDER BY created_at DESC`,
  )
    .all(groupId, bool(settled))
    .map(debtRow);
}

function getRecentDebts(limit = 50) {
  return q("SELECT * FROM debts ORDER BY created_at DESC LIMIT ?").all(limit).map(debtRow);
}

function countDebts(settled = false) {
  return q("SELECT COUNT(*) AS n FROM debts WHERE settled = ?").get(bool(settled)).n;
}

// ===================================================================
// --- Scheduled messages ---
// ===================================================================
//
// Used to be config/schedule.json. In the database the dashboard can list
// them, and a crash in the middle of a write can't truncate the file.
//
// A job is `{ id, type, targetJid, message, cronString?, date?, status,
// creatorJid, lastRunAt?, lastDeliveryStatus?, lastError? }`.

/** The `media` column holds a small JSON object, or NULL for a text job. */
function parseMediaColumn(value) {
  if (!value) return undefined;
  try {
    const parsed = JSON.parse(value);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : undefined;
  } catch {
    return undefined;
  }
}

function scheduleRow(row) {
  if (!row) return null;
  return {
    id: row.id,
    type: row.type,
    targetJid: row.target_jid,
    message: row.message,
    cronString: row.cron_string ?? undefined,
    date: row.date ?? undefined,
    status: row.status,
    creatorJid: row.creator_jid ?? null,
    createdAt: row.created_at,
    lastRunAt: row.last_run_at ?? null,
    lastDeliveryStatus: row.last_delivery_status ?? null,
    lastError: row.last_error ?? null,
    media: parseMediaColumn(row.media),
  };
}

function getSchedules() {
  return q("SELECT * FROM schedules ORDER BY created_at").all().map(scheduleRow);
}

function getSchedule(id) {
  return scheduleRow(q("SELECT * FROM schedules WHERE id = ?").get(String(id)));
}

function saveSchedule(job) {
  q(
    `INSERT INTO schedules
       (id, type, target_jid, message, cron_string, date, status, creator_jid,
        created_at, last_run_at, last_delivery_status, last_error, media)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET
       type        = excluded.type,
       target_jid  = excluded.target_jid,
       message     = excluded.message,
       cron_string = excluded.cron_string,
       date        = excluded.date,
       status      = excluded.status,
       creator_jid = excluded.creator_jid,
       last_run_at = excluded.last_run_at,
       last_delivery_status = excluded.last_delivery_status,
       last_error = excluded.last_error,
       media = excluded.media`,
  ).run(
    String(job.id),
    job.type,
    job.targetJid,
    job.message,
    job.cronString ?? null,
    job.date ?? null,
    job.status || "pending",
    job.creatorJid ?? null,
    job.createdAt ?? Date.now(),
    job.lastRunAt ?? null,
    job.lastDeliveryStatus ?? null,
    job.lastError ?? null,
    job.media ? JSON.stringify(job.media) : null,
  );
  return getSchedule(job.id);
}

function setScheduleStatus(id, status) {
  q("UPDATE schedules SET status = ? WHERE id = ?").run(status, String(id));
}

function setScheduleDelivery(id, status, runAt, error = null) {
  q(
    `UPDATE schedules
        SET last_delivery_status = ?, last_run_at = ?, last_error = ?
      WHERE id = ?`,
  ).run(status, runAt, error, String(id));
  return getSchedule(id);
}

function deleteSchedule(id) {
  const { changes } = q("DELETE FROM schedules WHERE id = ?").run(String(id));
  return changes > 0;
}

/** Keep old jobs visible after unlink, but never arm them for a new account. */
function pauseAllSchedules() {
  // 'paused_restored' is included so unlink revokes resume eligibility.
  return q(
    "UPDATE schedules SET status = 'paused' WHERE status IN ('active', 'pending', 'paused_restored')",
  ).run().changes;
}

function countSchedules() {
  return q("SELECT COUNT(*) AS n FROM schedules").get().n;
}

// ===================================================================
// --- AI conversation history ---
// ===================================================================
//
// One row per chat, no expiry. `!del` clears one chat, `!delall` clears the
// table. The callers are async (they always were, back when this was a
// separate database), so storage-hub keeps the async signatures.
//
// `history` is a JSON array of Gemini turns, the same shape 5.0.0 stored.
// Rows written by the short-lived `{ history, provider, model }` wrapper still
// load; every write stores an array only.

function historyTurnsFromStored(raw) {
  if (Array.isArray(raw)) return raw;
  if (raw && typeof raw === "object") {
    if (Array.isArray(raw.history)) return raw.history;
    if (Array.isArray(raw.turns)) return raw.turns;
    if (Array.isArray(raw.entries)) return raw.entries;
  }
  return [];
}

function historyTurnsFromInput(historyArray) {
  if (Array.isArray(historyArray)) return historyArray;
  if (historyArray && typeof historyArray === "object") {
    if (Array.isArray(historyArray.history)) return historyArray.history;
    if (Array.isArray(historyArray.turns)) return historyArray.turns;
    if (Array.isArray(historyArray.entries)) return historyArray.entries;
  }
  return [];
}

// Drop thought signatures and thought parts. Function calls and responses stay,
// because a signature is valid only for the model and endpoint that issued it.
function stripThoughtPart(part) {
  if (!part || typeof part !== "object" || Array.isArray(part)) return part;
  const call = part.functionCall || part.functionResponse;
  if (part.thought === true && !call) return null;
  const dropThought = part.thought === true;
  const dropSignature = Object.hasOwn(part, "thoughtSignature");
  if (!dropThought && !dropSignature) return part;
  const copy = { ...part };
  if (dropThought) delete copy.thought;
  if (dropSignature) delete copy.thoughtSignature;
  return copy;
}

function stripThoughtTurns(turns) {
  if (!Array.isArray(turns)) return [];
  const out = [];
  for (const turn of turns) {
    if (!turn || typeof turn !== "object" || !Array.isArray(turn.parts)) {
      out.push(turn);
      continue;
    }
    let changed = false;
    const parts = [];
    for (const part of turn.parts) {
      const next = stripThoughtPart(part);
      if (next !== part) changed = true;
      if (next) parts.push(next);
    }
    if (!changed) out.push(turn);
    else if (parts.length) out.push({ ...turn, parts });
  }
  return out;
}

function getChatHistory(chatId) {
  const row = q("SELECT history FROM ai_history WHERE chat_id = ?").get(chatId);
  return row ? [...historyTurnsFromStored(parseJson(row.history, []))] : [];
}

function saveChatHistory(chatId, historyArray) {
  const turns = historyTurnsFromInput(historyArray);
  q(
    `INSERT INTO ai_history (chat_id, history, updated_at) VALUES (?, ?, ?)
     ON CONFLICT(chat_id) DO UPDATE SET
       history = excluded.history,
       updated_at = excluded.updated_at`,
  ).run(chatId, JSON.stringify(turns), Date.now());
}

/** Drop thought signatures and thought parts from one history value. Calls stay. */
function stripThoughtSignaturesFromHistory(historyArray) {
  return stripThoughtTurns(historyTurnsFromInput(historyArray));
}

function rewriteStoredThoughtSignatures() {
  const rows = q("SELECT chat_id, history FROM ai_history").all();
  let updated = 0;
  for (const row of rows) {
    let raw;
    try {
      raw = JSON.parse(row.history);
    } catch {
      continue;
    }
    const next = stripThoughtTurns(historyTurnsFromStored(raw));
    const serialized = JSON.stringify(next);
    if (serialized === row.history) continue;
    q("UPDATE ai_history SET history = ? WHERE chat_id = ?").run(serialized, row.chat_id);
    updated += 1;
  }
  return updated;
}

// In-memory only. Moves on every gemini_model, gemini_base_url or
// gemini_api_key change, including a change that lands back on the value a
// turn already pinned. The turn captures this before its first request and
// drops thought signatures when it has moved.
let geminiSignatureGeneration = 0;
let geminiSignatureSweepPending = false;

function geminiSignatureGenerationNow() {
  return geminiSignatureGeneration;
}

function bumpGeminiSignatureGeneration() {
  geminiSignatureGeneration += 1;
  return geminiSignatureGeneration;
}

function isGeminiSignatureSweepPending() {
  return geminiSignatureSweepPending;
}

function markGeminiSignatureSweepPending() {
  geminiSignatureSweepPending = true;
}

function clearGeminiSignatureSweepPending() {
  geminiSignatureSweepPending = false;
}

// One transaction for every stored chat. Called when gemini_model,
// gemini_base_url or gemini_api_key changes — not on each message.
// Joins a transaction that is already open (backup restore) instead of
// issuing a nested BEGIN IMMEDIATE. A failure is logged, leaves a pending
// sweep flag for the next Gemini turn, and is rethrown.
function stripGeminiThoughtSignatures() {
  // node:sqlite reports whether a transaction is open on this connection.
  const nested = db.isTransaction === true;
  const savepoint = "levix_strip_thoughts";
  try {
    db.exec(nested ? `SAVEPOINT ${savepoint}` : "BEGIN IMMEDIATE");
  } catch (error) {
    geminiSignatureSweepPending = true;
    logger.error({ err: error }, "[ai_history] thought-signature sweep could not start");
    throw error;
  }
  try {
    const updated = rewriteStoredThoughtSignatures();
    db.exec(nested ? `RELEASE ${savepoint}` : "COMMIT");
    if (!nested) {
      geminiSignatureSweepPending = false;
    }
    return updated;
  } catch (error) {
    geminiSignatureSweepPending = true;
    try {
      if (nested) {
        db.exec(`ROLLBACK TO ${savepoint}`);
        db.exec(`RELEASE ${savepoint}`);
      } else {
        db.exec("ROLLBACK");
      }
    } catch (rollbackError) {
      logger.error({ err: rollbackError }, "[ai_history] thought-signature sweep rollback failed");
    }
    logger.error({ err: error }, "[ai_history] thought-signature sweep failed");
    throw error;
  }
}

function deleteChatHistory(chatId) {
  const { changes } = q("DELETE FROM ai_history WHERE chat_id = ?").run(chatId);
  return changes > 0;
}

function deleteAllChatHistories() {
  q("DELETE FROM ai_history").run();
}

// Read-only views for the dashboard's conversation inspector: which chats
// have stored history (no message content), and one chat's history with its
// last-updated stamp. `json_array_length` counts the stored turns without
// parsing the blob in JavaScript.
function listChatHistories() {
  return q(
    `SELECT chat_id AS chatId,
            updated_at AS updatedAt,
            CASE
              WHEN json_type(history) = 'object' THEN COALESCE(json_array_length(history, '$.history'), 0)
              ELSE COALESCE(json_array_length(history), 0)
            END AS turns
     FROM ai_history
     ORDER BY updated_at DESC`,
  ).all();
}

function getChatHistoryWithMeta(chatId) {
  const row = q("SELECT history, updated_at AS updatedAt FROM ai_history WHERE chat_id = ?").get(
    chatId,
  );
  if (!row) return null;
  return {
    history: [...historyTurnsFromStored(parseJson(row.history, []))],
    updatedAt: row.updatedAt,
  };
}

// ===================================================================
// --- Baileys auth ---
// ===================================================================
//
// Values arrive already serialized by BufferJSON (see auth-storage.cjs), so
// they are stored as text and handed back as text.

function authRead(key) {
  const row = q("SELECT value FROM baileys_auth WHERE key = ?").get(key);
  if (!row) return null;
  const vault = require("../config/vault.cjs");
  return vault.open(row.value);
}

function authWrite(key, serialized) {
  const vault = require("../config/vault.cjs");
  const payload = serialized == null ? "" : String(serialized);
  const stored = vault.isSealed(payload) ? payload : vault.seal(payload);
  q(
    `INSERT INTO baileys_auth (key, value) VALUES (?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
  ).run(key, stored);
}

function authRemove(key) {
  q("DELETE FROM baileys_auth WHERE key = ?").run(key);
}

// Listing rows by key prefix, which is what Baileys' `list` and `listIds`
// need. Baileys 7.1.0 added them to SignalKeyStore and 7.2.0 relies on them:
// without `listIds` the `message-secret` record of a cleared or deleted chat
// is never removed, and the table grows by about 100 bytes per message for
// good.
//
// Paged with a keyset cursor rather than one open cursor. `q()` hands out
// shared cached statements, and the caller deletes rows while it walks the
// ids, so a statement held open across a yield would be reading the table
// that the same loop is writing.
const AUTH_LIST_PAGE = 500;

const AUTH_LIST_IDS_SQL = `SELECT key FROM baileys_auth
   WHERE key >= ? AND key < ? AND key > ?
   ORDER BY key LIMIT ${AUTH_LIST_PAGE}`;

const AUTH_LIST_ROWS_SQL = `SELECT key, value FROM baileys_auth
   WHERE key >= ? AND key < ? AND key > ?
   ORDER BY key LIMIT ${AUTH_LIST_PAGE}`;

// The exclusive end of a prefix range, so the scan is an index range on the
// primary key instead of a LIKE whose index use depends on collation.
function authPrefixEnd(prefix) {
  if (typeof prefix !== "string" || prefix.length === 0) {
    throw new TypeError("auth key prefix must be a non-empty string");
  }
  const last = prefix.charCodeAt(prefix.length - 1);
  if (last >= 0xd7ff) {
    throw new RangeError("auth key prefix must end below the surrogate range");
  }
  return prefix.slice(0, -1) + String.fromCharCode(last + 1);
}

/**
 * Yield `[id, serializedValue]` for every row whose key starts with `prefix`,
 * id being the key with the prefix removed. With `values: false` yield the id
 * alone and never read or unseal a value.
 */
function* authListPrefix(prefix, { values = true } = {}) {
  const end = authPrefixEnd(prefix);
  const sql = values ? AUTH_LIST_ROWS_SQL : AUTH_LIST_IDS_SQL;
  let after = "";
  for (;;) {
    const rows = q(sql).all(prefix, end, after);
    if (rows.length === 0) return;
    for (const row of rows) {
      const id = row.key.slice(prefix.length);
      if (!values) {
        yield id;
        continue;
      }
      const vault = require("../config/vault.cjs");
      yield [id, vault.open(row.value)];
    }
    after = rows[rows.length - 1].key;
  }
}

// Baileys' `keys.clear()`: every typed record goes, the credentials stay.
// `creds` is not part of the key store (it is the other half of
// AuthenticationState), so unlink still goes through authClearAll.
function authClearKeys() {
  return withImmediateTransaction(() => {
    q("DELETE FROM baileys_auth WHERE key <> 'creds'").run();
  });
}

// One transaction. SQLITE_FULL / SQLITE_BUSY throw and the delete rolls back,
// so the rows stay. The session writes `auth:unlink-pending` before calling
// this; that row is outside this transaction and survives the rollback.
function authClearAll() {
  return withImmediateTransaction(() => {
    q("DELETE FROM baileys_auth").run();
  });
}

// Set before the credential wipe. `auth:*` is already excluded from backups
// (src/db/copy.cjs isSecretBotKey) and from settings export.
const UNLINK_PENDING_KEY = "auth:unlink-pending";

function isUnlinkPending() {
  return !!q("SELECT 1 AS x FROM bot_settings WHERE key = ?").get(UNLINK_PENDING_KEY);
}

function markUnlinkPending() {
  saveBotSetting(UNLINK_PENDING_KEY, Date.now());
}

function clearUnlinkPending() {
  q("DELETE FROM bot_settings WHERE key = ?").run(UNLINK_PENDING_KEY);
}

// One keys.set is one IMMEDIATE transaction. `value == null` deletes the row
// (Baileys passes null to remove a key). A throw rolls the whole batch back
// and is rethrown unchanged; nothing here logs the key or the payload.
function authApply(entries) {
  if (!Array.isArray(entries)) throw new TypeError("authApply expects an array");
  return withImmediateTransaction(() => {
    for (const entry of entries) {
      if (!entry || typeof entry.key !== "string") {
        throw new TypeError("authApply entry needs a string key");
      }
      if (entry.value == null) authRemove(entry.key);
      else authWrite(entry.key, entry.value);
    }
  });
}

function hasCredentials() {
  return !!q("SELECT 1 AS x FROM baileys_auth WHERE key = 'creds'").get();
}

/** A finished pairing, not merely that a creds row exists. See linkedCreds.cjs. */
function isPairedSession() {
  const text = authRead("creds");
  if (!text) return false;
  try {
    return require("../utils/linkedCreds.cjs").isLinkedCreds(JSON.parse(text));
  } catch {
    return false;
  }
}

function resolveUserPhone(jid) {
  if (!jid || String(jid).endsWith("@g.us")) return null;
  const raw = String(jid).trim();
  const isLid = raw.endsWith("@lid");
  const local = raw.split("@")[0].split(":")[0];

  if (isLid) {
    const normLid = roleJid(raw);
    for (const candidate of [raw, normLid, `${local}@lid`].filter(Boolean)) {
      const pn = getPnForLid(candidate);
      if (pn) {
        const pnJid = roleJid(pn);
        if (pnJid?.endsWith("@s.whatsapp.net")) {
          const current = currentRoleMapping(pnJid);
          const currentLid = current && roleJid(current.lid);
          const targetLid = roleJid(candidate);
          if (currentLid && targetLid && currentLid === targetLid) {
            const digits = pnJid.split("@")[0].replace(/\D/g, "");
            if (digits && /^\d{8,15}$/.test(digits)) return digits;
          }
        }
      }
    }
    return null;
  }

  const exact = userRow(raw) || userRow(`${local}@s.whatsapp.net`);
  if (exact) {
    if (exact.user_lid) {
      const lidLocal = exact.user_lid.split("@")[0].split(":")[0];
      const pnLocal = exact.user_jid?.split("@")[0].split(":")[0] || exact.phone_number;
      if (lidLocal && pnLocal && lidLocal === pnLocal) {
        const verifiedPn = getPnForLid(exact.user_lid);
        if (!verifiedPn || verifiedPn.split("@")[0].split(":")[0] !== pnLocal) {
          return null;
        }
      }
    }
    if (exact.phone_number && /^\d{8,15}$/.test(exact.phone_number)) {
      return exact.phone_number;
    }
  }

  if (/^\d{8,15}$/.test(local)) return local;
  return null;
}

function describePeer(jid) {
  const id = String(jid || "");
  if (!id) {
    return {
      jid: "",
      kind: "unknown",
      label: "",
      phone: null,
      savedName: null,
      pushName: null,
      memberCount: null,
      nameSource: "none",
    };
  }
  if (id.endsWith("@g.us")) {
    const dir = getGroupDirectory(id);
    const subject = personName(dir?.subject);
    // "Group" stays for older clients. nameSource says it was not a real subject.
    const label = subject || "Group";
    return {
      jid: id,
      kind: "group",
      label,
      phone: null,
      savedName: null,
      pushName: null,
      memberCount: dir?.participant_count ?? null,
      nameSource: subject ? "subject" : "none",
    };
  }
  const phone = resolveUserPhone(id);
  const meta = getUserMetadata(id);
  const savedName = personName(meta?.savedName);
  const pushName = personName(meta?.displayName);
  const phoneLabel = phone ? `+${phone}` : null;
  let nameSource = "none";
  if (savedName) nameSource = "saved";
  else if (pushName) nameSource = "push";
  else if (phoneLabel) nameSource = "phone";
  // "Contact" stays for older clients. nameSource says it was not a real name.
  const label = savedName || pushName || phoneLabel || "Contact";
  return {
    jid: id,
    kind: "contact",
    label,
    phone: phoneLabel,
    savedName,
    pushName,
    memberCount: null,
    nameSource,
  };
}

// ===================================================================
// --- Sticker Studio ---
// ===================================================================
//
// Every statement the library uses lives here. Multi-row changes run inside
// withImmediateTransaction so a crash cannot leave a pack half-merged or a
// sticker deleted while its pack positions still have a hole. The WebP files
// themselves are not in SQLite — the library writes them beside the row, on
// the same thread, with no await in between.

function withImmediateTransaction(fn) {
  db.exec("BEGIN IMMEDIATE");
  try {
    const result = fn();
    db.exec("COMMIT");
    return result;
  } catch (error) {
    try {
      db.exec("ROLLBACK");
    } catch {
      // The statement that failed may already have rolled the transaction back.
    }
    throw error;
  }
}

function sqlIn(values) {
  return values.map(() => "?").join(", ");
}

function newStickerOwnerId() {
  return crypto.randomBytes(8).toString("hex");
}

function stickerOwnerInsert(id, kind, account) {
  q(
    `INSERT INTO sticker_owners (id, kind, account, legacy_key, created_at)
     VALUES (?, ?, ?, NULL, ?)`,
  ).run(id, kind, account, Date.now());
}

/**
 * The panel library. `pairedAccount` is the linked account's normalized LID,
 * or its normalized phone JID when the credentials carry no lid, or null when
 * nothing is paired. One IMMEDIATE transaction when a row has to change; a
 * plain read when it does not.
 *
 * The partial unique index allows one `self` row, so an old self is demoted
 * before another row is promoted. A missing self whose account is already
 * taken promotes that row: a second insert would violate UNIQUE(account).
 *
 * `pairedPhone` is set only when the account is a LID: the same pairing's
 * phone JID. A self row still bound to it was bound before the credentials
 * carried a lid, so it moves onto the LID. A stray row already holding that
 * LID loses its account; it is kept, unreachable, and the panel keeps the
 * library it had.
 * @param {string|null} pairedAccount
 * @param {string|null} [pairedPhone]
 * @returns {{ key: string }}
 */
function stickerOwnerReconcileSelf(pairedAccount, pairedPhone = null) {
  const account = pairedAccount || null;
  const self = q("SELECT id, account FROM sticker_owners WHERE kind = 'self'").get();
  if (self && (account == null || self.account === account)) return { key: self.id };

  return withImmediateTransaction(() => {
    const current = q("SELECT id, account FROM sticker_owners WHERE kind = 'self'").get() || null;
    if (current && (account == null || current.account === account)) return { key: current.id };

    if (current && account && pairedPhone && current.account === pairedPhone) {
      q("UPDATE sticker_owners SET account = NULL WHERE account = ? AND id <> ?").run(
        account,
        current.id,
      );
      q("UPDATE sticker_owners SET account = ? WHERE id = ?").run(account, current.id);
      return { key: current.id };
    }

    if (!current) {
      if (account) {
        const existing = q("SELECT id FROM sticker_owners WHERE account = ?").get(account);
        if (existing) {
          q("UPDATE sticker_owners SET kind = 'self' WHERE id = ?").run(existing.id);
          return { key: existing.id };
        }
      }
      const id = newStickerOwnerId();
      stickerOwnerInsert(id, "self", account);
      return { key: id };
    }

    if (current.account == null) {
      const existing = account
        ? q("SELECT id FROM sticker_owners WHERE account = ?").get(account)
        : null;
      if (!existing) {
        q("UPDATE sticker_owners SET account = ? WHERE id = ?").run(account, current.id);
        return { key: current.id };
      }
      q("UPDATE sticker_owners SET kind = 'user', account = NULL WHERE id = ?").run(current.id);
      q("UPDATE sticker_owners SET kind = 'self' WHERE id = ?").run(existing.id);
      return { key: existing.id };
    }

    // Bound to A, and the paired account is a different B. A keeps the old
    // library. B must not see it.
    q("UPDATE sticker_owners SET kind = 'user' WHERE id = ?").run(current.id);
    const existing = q("SELECT id FROM sticker_owners WHERE account = ?").get(account);
    if (existing) {
      q("UPDATE sticker_owners SET kind = 'self' WHERE id = ?").run(existing.id);
      return { key: existing.id };
    }
    const id = newStickerOwnerId();
    stickerOwnerInsert(id, "self", account);
    return { key: id };
  });
}

/** The row whose account is this LID, created on first use. May be `self`. */
function stickerOwnerEnsure(account) {
  if (!account) return { key: null };
  const existing = q("SELECT id FROM sticker_owners WHERE account = ?").get(account);
  if (existing) return { key: existing.id };
  const id = newStickerOwnerId();
  q(
    `INSERT INTO sticker_owners (id, kind, account, legacy_key, created_at)
     VALUES (?, 'user', ?, NULL, ?)
     ON CONFLICT(account) DO NOTHING`,
  ).run(id, account, Date.now());
  const row = q("SELECT id FROM sticker_owners WHERE account = ?").get(account);
  if (!row) throw new Error("sticker owner was not created");
  return { key: row.id };
}

function stickerCount(owner) {
  if (!owner) return 0;
  return q("SELECT COUNT(*) AS n FROM stickers WHERE owner = ?").get(owner).n;
}

// Total sticker libraries on this install (security audit X-846e36ca7a).
function stickerOwnerCount() {
  return q("SELECT COUNT(*) AS n FROM sticker_owners").get().n;
}

function stickerFindBySha(owner, sha) {
  if (!owner) return null;
  return q("SELECT * FROM stickers WHERE sha256 = ? AND owner = ?").get(sha, owner) || null;
}

function stickerGet(owner, id) {
  if (!owner) return null;
  return q("SELECT * FROM stickers WHERE id = ? AND owner = ?").get(id, owner) || null;
}

function stickerInsert(row) {
  q(
    `INSERT INTO stickers (
       id, owner, sha256, name, animated, width, height, duration_ms, file_size,
       source, source_mime, is_favorite, created_at, updated_at, last_used_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    row.id,
    row.owner,
    row.sha256,
    row.name,
    row.animated ? 1 : 0,
    row.width,
    row.height,
    row.durationMs,
    row.fileSize,
    row.source,
    row.sourceMime,
    row.favorite ? 1 : 0,
    row.createdAt,
    row.updatedAt,
    row.lastUsedAt,
  );
}

function stickerUpdate(id, fields) {
  const sets = [];
  const params = [];
  if (fields.name !== undefined) {
    sets.push("name = ?");
    params.push(fields.name);
  }
  if (fields.isFavorite !== undefined) {
    sets.push("is_favorite = ?");
    params.push(fields.isFavorite ? 1 : 0);
  }
  if (fields.updatedAt !== undefined) {
    sets.push("updated_at = ?");
    params.push(fields.updatedAt);
  }
  if (fields.lastUsedAt !== undefined) {
    sets.push("last_used_at = ?");
    params.push(fields.lastUsedAt);
  }
  if (!sets.length) return;
  params.push(id);
  q(`UPDATE stickers SET ${sets.join(", ")} WHERE id = ?`).run(...params);
}

function stickerDelete(id) {
  q("DELETE FROM stickers WHERE id = ?").run(id);
}

function stickerShaCount(sha) {
  return q("SELECT COUNT(*) AS n FROM stickers WHERE sha256 = ?").get(sha).n;
}

function stickerOwnersBySha(sha) {
  return q("SELECT owner FROM stickers WHERE sha256 = ? ORDER BY owner")
    .all(sha)
    .map((row) => row.owner);
}

const STICKER_SORTS = {
  newest: "s.created_at DESC, s.id DESC",
  oldest: "s.created_at ASC, s.id ASC",
  name: "s.name COLLATE NOCASE ASC, s.id ASC",
  recent: "COALESCE(s.last_used_at, s.created_at) DESC, s.id DESC",
};

function stickerQuery(owner, filter) {
  if (!owner) return { rows: [], total: 0 };
  const clauses = ["s.owner = ?"];
  const params = [owner];

  const text = String(filter.q || "")
    .trim()
    .toLowerCase();
  if (text) {
    const escaped = text.replace(/[\\%_]/g, (ch) => `\\${ch}`);
    clauses.push("LOWER(s.name) LIKE ? ESCAPE '\\'");
    params.push(`%${escaped}%`);
  }
  if (filter.filter === "favorites") clauses.push("s.is_favorite = 1");
  if (filter.filter === "animated") clauses.push("s.animated = 1");
  if (filter.filter === "static") clauses.push("s.animated = 0");
  if (filter.filter === "recent") {
    clauses.push("COALESCE(s.last_used_at, s.created_at) >= ?");
    params.push(Date.now() - 30 * 24 * 60 * 60 * 1000);
  }
  if (filter.pack === "none") {
    clauses.push(
      `NOT EXISTS (
         SELECT 1 FROM sticker_pack_items i
         JOIN sticker_packs p ON p.id = i.pack_id
         WHERE i.sticker_id = s.id AND p.owner = ?
       )`,
    );
    params.push(owner);
  } else if (filter.pack) {
    clauses.push(
      `EXISTS (
         SELECT 1 FROM sticker_pack_items i
         JOIN sticker_packs p ON p.id = i.pack_id
         WHERE i.sticker_id = s.id AND i.pack_id = ? AND p.owner = ?
       )`,
    );
    params.push(filter.pack, owner);
  }

  const where = clauses.join(" AND ");
  const total = q(`SELECT COUNT(*) AS n FROM stickers s WHERE ${where}`).get(...params).n;
  const sort =
    filter.filter === "recent"
      ? STICKER_SORTS.recent
      : STICKER_SORTS[filter.sort] || STICKER_SORTS.newest;
  const limit = Math.min(200, Math.max(1, Number(filter.limit) || 60));
  const offset = Math.max(0, Number(filter.offset) || 0);
  const rows = q(`SELECT s.* FROM stickers s WHERE ${where} ORDER BY ${sort} LIMIT ? OFFSET ?`).all(
    ...params,
    limit,
    offset,
  );
  return { rows, total };
}

function stickerPackMembership(owner, stickerIds) {
  const map = new Map();
  if (!owner || !stickerIds.length) return map;
  const rows = q(
    `SELECT i.sticker_id, i.pack_id
     FROM sticker_pack_items i
     JOIN sticker_packs p ON p.id = i.pack_id
     WHERE i.sticker_id IN (${sqlIn(stickerIds)}) AND p.owner = ?
     ORDER BY i.added_at ASC, i.pack_id ASC`,
  ).all(...stickerIds, owner);
  for (const row of rows) {
    const list = map.get(row.sticker_id);
    if (list) list.push(row.pack_id);
    else map.set(row.sticker_id, [row.pack_id]);
  }
  return map;
}

function stickerPacksUsing(owner, stickerId) {
  if (!owner) return [];
  return q(
    `SELECT p.id, p.name
     FROM sticker_pack_items i
     JOIN sticker_packs p ON p.id = i.pack_id
     WHERE i.sticker_id = ? AND p.owner = ?
     ORDER BY LOWER(p.name) ASC, p.id ASC`,
  ).all(stickerId, owner);
}

function stickerPackIdsOf(stickerId) {
  return q("SELECT pack_id FROM sticker_pack_items WHERE sticker_id = ?").all(stickerId);
}

function stickerClearAll() {
  return withImmediateTransaction(() => {
    const shas = q("SELECT DISTINCT sha256 FROM stickers")
      .all()
      .map((row) => row.sha256);
    q("DELETE FROM stickers").run();
    q("DELETE FROM sticker_packs").run();
    q("DELETE FROM sticker_owners").run();
    return shas;
  });
}

function stickerPackCount(owner) {
  if (!owner) return 0;
  return q("SELECT COUNT(*) AS n FROM sticker_packs WHERE owner = ?").get(owner).n;
}

function stickerPackList(owner) {
  if (!owner) return [];
  return q(
    `SELECT p.*,
       (SELECT COUNT(*) FROM sticker_pack_items i WHERE i.pack_id = p.id) AS item_count,
       (SELECT i.sticker_id FROM sticker_pack_items i
         WHERE i.pack_id = p.id ORDER BY i.position ASC, i.added_at ASC LIMIT 1) AS cover_id,
       (SELECT s.sha256 FROM sticker_pack_items i
         JOIN stickers s ON s.id = i.sticker_id
         WHERE i.pack_id = p.id ORDER BY i.position ASC, i.added_at ASC LIMIT 1) AS cover_sha
     FROM sticker_packs p
     WHERE p.owner = ?
     ORDER BY p.name COLLATE NOCASE ASC, p.id ASC`,
  ).all(owner);
}

function stickerPackGet(owner, id) {
  if (!owner) return null;
  return (
    q(
      `SELECT p.*,
         (SELECT COUNT(*) FROM sticker_pack_items i WHERE i.pack_id = p.id) AS item_count,
         (SELECT i.sticker_id FROM sticker_pack_items i
           WHERE i.pack_id = p.id ORDER BY i.position ASC, i.added_at ASC LIMIT 1) AS cover_id,
         (SELECT s.sha256 FROM sticker_pack_items i
           JOIN stickers s ON s.id = i.sticker_id
           WHERE i.pack_id = p.id ORDER BY i.position ASC, i.added_at ASC LIMIT 1) AS cover_sha
       FROM sticker_packs p
       WHERE p.id = ? AND p.owner = ?`,
    ).get(id, owner) || null
  );
}

function stickerPackByKey(owner, nameKey) {
  if (!owner) return null;
  return (
    q(
      `SELECT p.*,
         (SELECT COUNT(*) FROM sticker_pack_items i WHERE i.pack_id = p.id) AS item_count,
         (SELECT i.sticker_id FROM sticker_pack_items i
           WHERE i.pack_id = p.id ORDER BY i.position ASC, i.added_at ASC LIMIT 1) AS cover_id,
         (SELECT s.sha256 FROM sticker_pack_items i
           JOIN stickers s ON s.id = i.sticker_id
           WHERE i.pack_id = p.id ORDER BY i.position ASC, i.added_at ASC LIMIT 1) AS cover_sha
       FROM sticker_packs p
       WHERE p.name_key = ? AND p.owner = ?`,
    ).get(nameKey, owner) || null
  );
}

function stickerPackInsert(row) {
  q(
    `INSERT INTO sticker_packs (id, owner, name, name_key, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?)`,
  ).run(row.id, row.owner, row.name, row.nameKey, row.createdAt, row.updatedAt);
}

function stickerPackRename(id, name, nameKey, updatedAt) {
  q("UPDATE sticker_packs SET name = ?, name_key = ?, updated_at = ? WHERE id = ?").run(
    name,
    nameKey,
    updatedAt,
    id,
  );
}

function stickerPackDelete(id) {
  q("DELETE FROM sticker_packs WHERE id = ?").run(id);
}

function stickerPackItems(packId) {
  return q(
    `SELECT s.* FROM sticker_pack_items i
     JOIN stickers s ON s.id = i.sticker_id
     WHERE i.pack_id = ?
     ORDER BY i.position ASC, i.added_at ASC, s.id ASC`,
  ).all(packId);
}

// The first `limit` stickers of every pack the owner has, in pack order, as a
// Map of pack id -> [{ sticker_id, sha256 }]. One query for the whole list.
function stickerPackPreviews(owner, limit = 4) {
  const out = new Map();
  if (!owner) return out;
  const rows = q(
    `SELECT i.pack_id, i.sticker_id, s.sha256
       FROM sticker_pack_items i
       JOIN sticker_packs p ON p.id = i.pack_id
       JOIN stickers s ON s.id = i.sticker_id
      WHERE p.owner = ?
      ORDER BY i.pack_id ASC, i.position ASC, i.added_at ASC, s.id ASC`,
  ).all(owner);
  for (const row of rows) {
    const list = out.get(row.pack_id) || [];
    if (list.length < limit) list.push({ sticker_id: row.sticker_id, sha256: row.sha256 });
    out.set(row.pack_id, list);
  }
  return out;
}

function stickerPackAdd(packId, stickerId, now) {
  const exists = q(
    "SELECT 1 AS x FROM sticker_pack_items WHERE pack_id = ? AND sticker_id = ?",
  ).get(packId, stickerId);
  if (exists) return false;
  const count = q("SELECT COUNT(*) AS n FROM sticker_pack_items WHERE pack_id = ?").get(packId).n;
  q(
    `INSERT INTO sticker_pack_items (pack_id, sticker_id, position, added_at)
     VALUES (?, ?, ?, ?)`,
  ).run(packId, stickerId, count, now);
  return true;
}

function stickerPackRemoveItem(packId, stickerId) {
  const result = q("DELETE FROM sticker_pack_items WHERE pack_id = ? AND sticker_id = ?").run(
    packId,
    stickerId,
  );
  if (result.changes) stickerPackRenumber(packId);
  return result.changes > 0;
}

function stickerPackRenumber(packId) {
  const rows = q(
    `SELECT sticker_id FROM sticker_pack_items
     WHERE pack_id = ?
     ORDER BY position ASC, added_at ASC, sticker_id ASC`,
  ).all(packId);
  for (let index = 0; index < rows.length; index += 1) {
    q("UPDATE sticker_pack_items SET position = ? WHERE pack_id = ? AND sticker_id = ?").run(
      index,
      packId,
      rows[index].sticker_id,
    );
  }
}

function stickerPackReorder(packId, ids) {
  const current = q(
    "SELECT sticker_id FROM sticker_pack_items WHERE pack_id = ? ORDER BY position ASC, added_at ASC",
  )
    .all(packId)
    .map((row) => row.sticker_id);
  if (current.length !== ids.length || new Set(ids).size !== ids.length) return false;
  const have = new Set(current);
  if (ids.some((id) => !have.has(id))) return false;
  for (let index = 0; index < ids.length; index += 1) {
    q("UPDATE sticker_pack_items SET position = ? WHERE pack_id = ? AND sticker_id = ?").run(
      index,
      packId,
      ids[index],
    );
  }
  return true;
}

function stickerPackExclusive(packId) {
  return q(
    `SELECT i.sticker_id AS id, s.sha256 AS sha256
     FROM sticker_pack_items i
     JOIN stickers s ON s.id = i.sticker_id
     WHERE i.pack_id = ?
       AND (SELECT COUNT(*) FROM sticker_pack_items j WHERE j.sticker_id = i.sticker_id) = 1
     ORDER BY i.position ASC`,
  ).all(packId);
}

function stickerPackItemCount(packId) {
  return q("SELECT COUNT(*) AS n FROM sticker_pack_items WHERE pack_id = ?").get(packId).n;
}

// ===================================================================
// --- Keyword auto-delete ---
// ===================================================================
//
// Rules are operator configuration. The per-message matcher reads an in-memory
// copy so it does not JSON-parse every rule on every incoming message. Any
// write invalidates that copy. Kept copies (keepCopy) are account-scoped and
// wiped on unlink; the rules themselves stay.

const AUTO_DELETE_LOG_CAP = 5000;

let autoDeleteRuleCache = null;

function invalidateAutoDeleteRuleCache() {
  autoDeleteRuleCache = null;
}

function autoDeleteRuleRow(row) {
  if (!row) return null;
  return {
    id: row.id,
    name: row.name || null,
    enabled: Boolean(row.enabled),
    keywords: parseJson(row.keywords, []),
    match: row.match_mode,
    chatScope: row.chat_scope,
    senders: {
      mode: row.senders_mode,
      list: parseJson(row.senders_list, []),
    },
    includeOwn: Boolean(row.include_own),
    forEveryone: Boolean(row.for_everyone),
    keepCopy: Boolean(row.keep_copy),
    deletedCount: row.deleted_count || 0,
    lastDeletedAt: row.last_deleted_at ?? null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function listAutoDeleteRules() {
  if (!autoDeleteRuleCache) {
    autoDeleteRuleCache = q("SELECT * FROM auto_delete_rules ORDER BY id ASC")
      .all()
      .map(autoDeleteRuleRow);
  }
  return autoDeleteRuleCache;
}

function listEnabledAutoDeleteRules() {
  return listAutoDeleteRules().filter((rule) => rule.enabled);
}

function getAutoDeleteRule(id) {
  return autoDeleteRuleRow(q("SELECT * FROM auto_delete_rules WHERE id = ?").get(Number(id)));
}

function countAutoDeleteRules() {
  return q("SELECT COUNT(*) AS n FROM auto_delete_rules").get().n;
}

function insertAutoDeleteRule(rule) {
  const now = Date.now();
  const { lastInsertRowid } = q(
    `INSERT INTO auto_delete_rules
       (name, enabled, keywords, match_mode, chat_scope, senders_mode, senders_list,
        include_own, for_everyone, keep_copy, deleted_count, last_deleted_at,
        created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, NULL, ?, ?)`,
  ).run(
    rule.name ?? null,
    bool(rule.enabled !== false),
    JSON.stringify(rule.keywords || []),
    rule.match || "contains",
    rule.chatScope || "all",
    rule.senders?.mode || "everyone",
    JSON.stringify(rule.senders?.list || []),
    bool(rule.includeOwn),
    bool(rule.forEveryone !== false),
    bool(rule.keepCopy),
    now,
    now,
  );
  invalidateAutoDeleteRuleCache();
  return getAutoDeleteRule(Number(lastInsertRowid));
}

function updateAutoDeleteRule(id, fields) {
  const current = getAutoDeleteRule(id);
  if (!current) return null;
  const next = {
    name: fields.name !== undefined ? fields.name : current.name,
    enabled: fields.enabled !== undefined ? fields.enabled : current.enabled,
    keywords: fields.keywords !== undefined ? fields.keywords : current.keywords,
    match: fields.match !== undefined ? fields.match : current.match,
    chatScope: fields.chatScope !== undefined ? fields.chatScope : current.chatScope,
    senders: fields.senders !== undefined ? fields.senders : current.senders,
    includeOwn: fields.includeOwn !== undefined ? fields.includeOwn : current.includeOwn,
    forEveryone: fields.forEveryone !== undefined ? fields.forEveryone : current.forEveryone,
    keepCopy: fields.keepCopy !== undefined ? fields.keepCopy : current.keepCopy,
  };
  q(
    `UPDATE auto_delete_rules
     SET name = ?, enabled = ?, keywords = ?, match_mode = ?, chat_scope = ?,
         senders_mode = ?, senders_list = ?, include_own = ?, for_everyone = ?,
         keep_copy = ?, updated_at = ?
     WHERE id = ?`,
  ).run(
    next.name ?? null,
    bool(next.enabled),
    JSON.stringify(next.keywords || []),
    next.match,
    next.chatScope,
    next.senders?.mode || "everyone",
    JSON.stringify(next.senders?.list || []),
    bool(next.includeOwn),
    bool(next.forEveryone),
    bool(next.keepCopy),
    Date.now(),
    Number(id),
  );
  invalidateAutoDeleteRuleCache();
  return getAutoDeleteRule(id);
}

function deleteAutoDeleteRule(id) {
  const { changes } = q("DELETE FROM auto_delete_rules WHERE id = ?").run(Number(id));
  invalidateAutoDeleteRuleCache();
  return changes > 0;
}

function incrementAutoDeleteCounter(id) {
  const now = Date.now();
  const { changes } = q(
    `UPDATE auto_delete_rules
     SET deleted_count = deleted_count + 1, last_deleted_at = ?, updated_at = ?
     WHERE id = ?`,
  ).run(now, now, Number(id));
  invalidateAutoDeleteRuleCache();
  return changes > 0;
}

function resetAutoDeleteCounter(id) {
  q(
    `UPDATE auto_delete_rules
     SET deleted_count = 0, last_deleted_at = NULL, updated_at = ?
     WHERE id = ?`,
  ).run(Date.now(), Number(id));
  invalidateAutoDeleteRuleCache();
  return getAutoDeleteRule(id);
}

function autoDeleteLogRow(row) {
  if (!row) return null;
  return {
    id: row.id,
    ruleId: row.rule_id,
    chatJid: row.chat_jid,
    sender: row.sender || null,
    text: row.text || "",
    mediaType: row.media_type || "",
    mode: row.mode,
    createdAt: row.created_at,
  };
}

function capAutoDeleteLog(max = AUTO_DELETE_LOG_CAP) {
  const limit = Math.max(0, Number(max) || 0);
  q(
    `DELETE FROM auto_delete_log WHERE id NOT IN (
       SELECT id FROM auto_delete_log ORDER BY created_at DESC, id DESC LIMIT ?
     )`,
  ).run(limit);
}

function insertAutoDeleteLog(entry) {
  const now = entry.createdAt ?? Date.now();
  const { lastInsertRowid } = q(
    `INSERT INTO auto_delete_log
       (rule_id, chat_jid, sender, text, media_type, mode, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    Number(entry.ruleId),
    entry.chatJid,
    entry.sender ?? null,
    entry.text ?? "",
    entry.mediaType ?? "",
    entry.mode,
    now,
  );
  capAutoDeleteLog();
  return autoDeleteLogRow(
    q("SELECT * FROM auto_delete_log WHERE id = ?").get(Number(lastInsertRowid)),
  );
}

function listAutoDeleteLog({ ruleId, limit = 50, offset = 0 } = {}) {
  if (ruleId != null) {
    return q(
      `SELECT * FROM auto_delete_log WHERE rule_id = ?
       ORDER BY created_at DESC, id DESC LIMIT ? OFFSET ?`,
    )
      .all(Number(ruleId), Number(limit), Number(offset))
      .map(autoDeleteLogRow);
  }
  return q("SELECT * FROM auto_delete_log ORDER BY created_at DESC, id DESC LIMIT ? OFFSET ?")
    .all(Number(limit), Number(offset))
    .map(autoDeleteLogRow);
}

function countAutoDeleteLog({ ruleId } = {}) {
  if (ruleId != null) {
    return q("SELECT COUNT(*) AS n FROM auto_delete_log WHERE rule_id = ?").get(Number(ruleId)).n;
  }
  return q("SELECT COUNT(*) AS n FROM auto_delete_log").get().n;
}

function clearAutoDeleteLog(ruleId) {
  if (ruleId != null) {
    const { changes } = q("DELETE FROM auto_delete_log WHERE rule_id = ?").run(Number(ruleId));
    return changes;
  }
  const { changes } = q("DELETE FROM auto_delete_log").run();
  return changes;
}

function clearAutoDeleteOnUnlink() {
  q("DELETE FROM auto_delete_log").run();
  q("UPDATE auto_delete_rules SET deleted_count = 0, last_deleted_at = NULL").run();
  invalidateAutoDeleteRuleCache();
}

module.exports = {
  isReactionChatEnabled,
  isReactionChatConfigured,
  reactionIdentityAliases,
  invalidateReactionLookup,
  isReactionLookupInvalidated,
  clearReactionAccountState,
  getReactionAutomation,
  claimReactionEvent,
  resetReactionSlots,
  subscribeReactionChanges,
  saveReactionRule,
  listReactionRules,
  getReactionRule,
  setReactionRuleEnabled,
  deleteReactionRule,
  setReactionAutomationEnabled,
  setReactionWindow,
  reactionRulesForChats,
  reactionMissReason,
  verifiedUserRoles,
  claimReactionExecution,
  claimDestructiveReaction,
  admitReactionAttempt,
  isReactionLedgerSaturated,
  REACTION_LEDGER_CAP,
  REACTION_ALIAS_CAP,
  // Lifecycle
  initStore,
  flushStore,
  isStoreReady,
  pendingWrites,
  // Bot settings
  getBotSetting,
  saveBotSetting,
  deleteBotSetting,
  listBotSettingsByPrefix,
  getExtStorage,
  setExtStorage,
  deleteExtStorage,
  listExtStorage,
  wipeExtStorage,
  // Group settings
  getGroupSettings,
  saveGroupSettings,
  getAllGroupSettings,
  countGroups,
  upsertGroupDirectory,
  getGroupDirectory,
  getAllGroupDirectory,
  clearGroupDirectory,
  clearGroupSettings,
  clearUserMetadata,
  clearLidMappings,
  clearPermissionProfiles,
  accountEpoch,
  advanceAccountEpoch,
  clearWhatsAppDirectory,
  // Warnings
  getUserWarnings,
  saveUserWarnings,
  clearUserWarnings,
  getAllWarnings,
  countWarnings,
  getModerationFlag,
  upsertModerationFlag,
  clearModerationFlag,
  listModerationFlags,
  clearAllModerationFlags,
  clearAccountUserRows,
  getModerationApplied,
  commitModerationDecision,
  markModerationNotice,
  markModerationKicked,
  // Shared data limits
  MAX_TASKS,
  MAX_TASK_CHARS,
  MAX_DEBTS_PER_CHAT,
  MAX_DESCRIPTION_CHARS,
  MAX_CURRENCY_CHARS,
  MAX_NOTE_KEYWORD_CHARS,
  MAX_NOTE_TEXT_CHARS,
  // Todos
  getUserTodos,
  saveUserTodos,
  countTodos,
  getAllTodos,
  // Notes
  saveNote,
  getNote,
  getAllNotes,
  deleteNote,
  updateNote,
  getAllNotesFlat,
  countNotes,
  // QR
  saveQrCode,
  getQrCode,
  deleteQrCode,
  // LID mapping
  storeLidPnMapping,
  storeLidPnMappings,
  lidMappingsFromUpdate,
  latestReactionEmoji,
  latestReactionSlot,
  getLidForPn,
  getLidsForPn,
  getLidsForPns,
  getPnForLid,
  getAllLidMappings,
  // User metadata & roles
  roleIdentityAliases,
  canonicalWarningUserId,
  saveUserMetadata,
  rememberSavedName,
  applyContactRecord,
  getUserMetadata,
  getUserMetadataExact,
  isUserOwner,
  isUserBotAdmin,
  getAllOwners,
  getAllBotAdmins,
  getAllUsers,
  countUsers,
  setUserRole,
  updateUserLastSeen,
  // Forward scores
  incrementForwardScore,
  getForwardScore,
  getTopForwardedMessages,
  // Debts
  addDebt,
  getDebt,
  updateDebt,
  deleteDebt,
  listDebts,
  getRecentDebts,
  getUnsettledDebtTotals,
  getRecentUnsettledDebts,
  countDebts,
  // Schedules
  getSchedules,
  getSchedule,
  saveSchedule,
  setScheduleStatus,
  setScheduleDelivery,
  deleteSchedule,
  pauseAllSchedules,
  countSchedules,
  // AI history
  getChatHistory,
  getChatHistoryWithMeta,
  listChatHistories,
  saveChatHistory,
  stripThoughtSignaturesFromHistory,
  stripGeminiThoughtSignatures,
  geminiSignatureGeneration: geminiSignatureGenerationNow,
  bumpGeminiSignatureGeneration,
  isGeminiSignatureSweepPending,
  markGeminiSignatureSweepPending,
  clearGeminiSignatureSweepPending,
  deleteChatHistory,
  deleteAllChatHistories,
  // Baileys auth
  authRead,
  authWrite,
  authRemove,
  authListPrefix,
  authClearKeys,
  authClearAll,
  authApply,
  UNLINK_PENDING_KEY,
  isUnlinkPending,
  markUnlinkPending,
  clearUnlinkPending,
  hasCredentials,
  isPairedSession,
  resolveUserPhone,
  describePeer,
  migrateSecretsAtRest,
  // Sticker Studio
  withImmediateTransaction,
  stickerOwnerReconcileSelf,
  stickerOwnerEnsure,
  stickerCount,
  stickerOwnerCount,
  stickerFindBySha,
  stickerGet,
  stickerInsert,
  stickerUpdate,
  stickerDelete,
  stickerShaCount,
  stickerOwnersBySha,
  stickerQuery,
  stickerPackMembership,
  stickerPacksUsing,
  stickerPackIdsOf,
  stickerClearAll,
  stickerPackCount,
  stickerPackList,
  stickerPackGet,
  stickerPackByKey,
  stickerPackInsert,
  stickerPackRename,
  stickerPackDelete,
  stickerPackItems,
  stickerPackPreviews,
  stickerPackAdd,
  stickerPackRemoveItem,
  stickerPackRenumber,
  stickerPackReorder,
  stickerPackExclusive,
  stickerPackItemCount,
  // Keyword auto-delete
  AUTO_DELETE_LOG_CAP,
  listAutoDeleteRules,
  listEnabledAutoDeleteRules,
  getAutoDeleteRule,
  countAutoDeleteRules,
  insertAutoDeleteRule,
  updateAutoDeleteRule,
  deleteAutoDeleteRule,
  incrementAutoDeleteCounter,
  resetAutoDeleteCounter,
  insertAutoDeleteLog,
  listAutoDeleteLog,
  countAutoDeleteLog,
  clearAutoDeleteLog,
  capAutoDeleteLog,
  clearAutoDeleteOnUnlink,
  invalidateAutoDeleteRuleCache,
};
