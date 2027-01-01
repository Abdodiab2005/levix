// What a restore changes on this install. The preview builds the plan from the
// digests in the backup manifest; the restore job builds it again from the
// staged rows, so a crafted manifest cannot hide a change. Both use buildPlan.
//
// A restore only adds and replaces. A setting, an API key or the persona that
// the backup does not contain keeps its current value here. A change that
// overwrites a value this install already has is destructive and needs an
// explicit confirmation from the operator.
const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const { db } = require("../db/db.cjs");
const settings = require("../config/settings.cjs");
const { dataPath } = require("../config/paths.cjs");
const { ACCOUNT_TABLES, RESTORABLE_BOT_KEYS, RESTORABLE_SETTING_KEYS } = require("./content.cjs");
const { readPairedAccount, maskAccount, accountsMatch } = require("./account.cjs");
const extensions = require("./extensions.cjs");

const digest = (text) => crypto.createHash("sha256").update(String(text)).digest("hex");

/**
 * Digests of the restorable bot_settings rows and of the plain API key values.
 * `plus` (Plus config and account rows, keyed `cfg:<name>` / `acct:<name>`) is
 * present only when there is at least one, so an install without Plus data
 * produces the same digests as before.
 */
function digestsFrom(rows, secretValues = {}) {
  const result = { settings: {}, apiKeys: {} };
  const plus = {};
  for (const { key, value } of rows) {
    if (RESTORABLE_BOT_KEYS.includes(key)) result.settings[key] = digest(value);
    else if (extensions.isRestorableExtKey(key)) plus[extensions.shortName(key)] = digest(extensions.canonicalValue(value));
  }
  if (Object.keys(plus).length) result.plus = plus;
  for (const [name, value] of Object.entries(secretValues)) {
    if (settings.SECRET_SETTING_KEYS.includes(name)) result.apiKeys[name] = digest(value);
  }
  return result;
}

function restorableRows(database) {
  const keys = RESTORABLE_BOT_KEYS;
  const rows = database.prepare(
    `SELECT key, value FROM bot_settings WHERE key IN (${keys.map(() => "?").join(",")})`,
  ).all(...keys);
  return [...rows, ...extensions.validRows(database).map(({ key, value }) => ({ key, value }))];
}

function currentDigests() {
  const apiKeys = {};
  for (const name of settings.SECRET_SETTING_KEYS) {
    if (settings.sourceOf(name) !== "dashboard") continue;
    const value = settings.get(name);
    if (value) apiKeys[name] = digest(value);
  }
  // Effective values include the defaults, so a side effect on a setting that
  // has no stored row still shows up.
  const effective = {};
  for (const key of RESTORABLE_SETTING_KEYS) effective[`setting:${key}`] = digest(JSON.stringify(settings.get(key)));
  const rows = digestsFrom(restorableRows(db));
  return { settings: rows.settings, apiKeys, effective, plus: rows.plus ?? {} };
}

// Command permissions decide who may run what, and a provider base URL or the
// WhatsApp proxy decides where an API key, the proxy password and every
// WhatsApp connection go. Even adding one to an install that has none needs
// the operator's confirmation.
const ACCESS_KEYS = Object.freeze([
  "command_permissions",
  ...settings.SECRET_DESTINATION_KEYS.map((key) => `setting:${key}`),
]);
const changesAccess = (part) => part.added.some((key) => ACCESS_KEYS.includes(key));

/**
 * Does the manifest describe the staged data? The preview is built from the
 * manifest before anything is extracted, so a manifest that lies would show
 * the operator one restore and apply another. Keys this build does not restore
 * are left out on both sides, which keeps backups from older builds valid.
 */
function manifestMatches(claimed, staged) {
  const restorable = (key) => RESTORABLE_BOT_KEYS.includes(key);
  const apiKey = (key) => settings.SECRET_SETTING_KEYS.includes(key);
  const same = (a = {}, b = {}, keep = () => true) => {
    const left = Object.entries(a).filter(([key]) => keep(key)).sort(([x], [y]) => x.localeCompare(y));
    const right = Object.entries(b).filter(([key]) => keep(key)).sort(([x], [y]) => x.localeCompare(y));
    return JSON.stringify(left) === JSON.stringify(right);
  };
  return same(claimed.settings, staged.settings, restorable) &&
    same(claimed.apiKeys, staged.apiKeys, apiKey) && same(claimed.plus, staged.plus);
}

function compare(source, target) {
  const result = { added: [], replaced: [], removed: [], unchanged: [], kept: [] };
  for (const [key, hash] of Object.entries(source)) {
    if (!Object.hasOwn(target, key)) result.added.push(key);
    else if (target[key] === hash) result.unchanged.push(key);
    else result.replaced.push(key);
  }
  for (const key of Object.keys(target)) if (!Object.hasOwn(source, key)) result.kept.push(key);
  for (const list of Object.values(result)) list.sort();
  return result;
}

const emptyPlus = () => ({ messages: { total: 0, added: 0, replaced: 0, unchanged: 0 },
  presets: "none", visibility: "none", autoReply: "none", autoReplyWaits: false });

/**
 * What the backup's Plus data does here. Message overrides are counted; presets,
 * visibility and Auto Reply are each added, replaced, unchanged or none (the
 * backup lacks it, so the current value stays). Auto Reply is account data: it
 * waits for the matching account to pair and is never written by the restore.
 */
function plusPlan(source = {}, current = {}) {
  const result = emptyPlus();
  const status = (name) => !Object.hasOwn(source, name) ? "none" : !Object.hasOwn(current, name) ? "added" :
    source[name] === current[name] ? "unchanged" : "replaced";
  for (const name of Object.keys(source)) {
    if (!name.startsWith("cfg:") || ["cfg:presets", "cfg:visibility"].includes(name)) continue;
    const state = status(name);
    result.messages.total += 1;
    result.messages[state] += 1;
  }
  result.presets = status("cfg:presets");
  result.visibility = status("cfg:visibility");
  result.autoReply = status("acct:autoReply");
  result.autoReplyWaits = result.autoReply !== "none";
  return result;
}
// Replacing a message override, the presets or the visibility overwrites a value this install has.
const plusReplaces = (plus) => plus.messages.replaced > 0 || plus.presets === "replaced" || plus.visibility === "replaced";

function personaChange(backupSha) {
  let current = null;
  try { current = digest(fs.readFileSync(dataPath("ai-persona.md"))); }
  catch (error) { if (error.code !== "ENOENT") throw error; }
  if (!backupSha) return current ? "kept" : "none";
  if (!current) return "added";
  return current === backupSha ? "unchanged" : "replaced";
}

function hasAccountData() {
  for (const table of ACCOUNT_TABLES) {
    if (db.prepare(`SELECT 1 AS x FROM "${table}" LIMIT 1`).get()) return true;
  }
  const memoryRoot = dataPath("memory");
  const walk = (folder) => {
    let entries;
    try { entries = fs.readdirSync(folder, { withFileTypes: true }); }
    catch (error) { if (error.code === "ENOENT") return false; throw error; }
    return entries.some((entry) => entry.isDirectory()
      ? walk(path.join(folder, entry.name)) : entry.name.endsWith(".md"));
  };
  return walk(memoryRoot);
}

function waitingAccount() {
  try {
    return JSON.parse(fs.readFileSync(dataPath("restore", "pending", "pending.json"), "utf8")).account ?? null;
  } catch (error) {
    if (error.code === "ENOENT") return null;
    throw error;
  }
}

/**
 * @param {object} input
 * @param {{settings: object, apiKeys: object} | null} input.digests source digests, null when unknown
 * @param {string[]} input.apiKeyNames names of the API keys in the backup
 * @param {string | null} input.personaSha sha256 of the backup's persona.md, null when absent
 * @param {{lid: string|null, pn: string|null} | null} input.account the backup's WhatsApp account
 */
function buildPlan({ digests, apiKeyNames = [], personaSha = null, account = null }) {
  const current = currentDigests();
  const exact = Boolean(digests);
  const keep = (map = {}, allow) =>
    Object.fromEntries(Object.entries(map).filter(([key]) => allow.includes(key)));
  const settingsPlan = exact
    ? compare(keep(digests.settings, RESTORABLE_BOT_KEYS), current.settings)
    : { added: [], replaced: [], removed: [], unchanged: [], kept: [] };
  const apiKeySource = exact
    ? keep(digests.apiKeys, settings.SECRET_SETTING_KEYS)
    : Object.fromEntries(
        apiKeyNames
          .filter((name) => settings.SECRET_SETTING_KEYS.includes(name))
          .map((name) => [name, null]),
      );
  const apiKeys = compare(apiKeySource, current.apiKeys);
  const persona = personaChange(personaSha);
  let accountData = null;
  if (account) {
    const paired = readPairedAccount();
    const waiting = waitingAccount();
    accountData = {
      replacesCurrent: Boolean(paired && accountsMatch(account, paired) && hasAccountData()),
      replacesWaiting: waiting ? maskAccount(waiting) : null,
    };
  }
  const plus = plusPlan(exact ? digests.plus : {}, current.plus);
  const destructive = !exact || settingsPlan.replaced.length > 0 || apiKeys.replaced.length > 0 || plusReplaces(plus) ||
    settingsPlan.removed.length > 0 || apiKeys.removed.length > 0 || changesAccess(settingsPlan) ||
    persona === "replaced" || Boolean(accountData?.replacesCurrent || accountData?.replacesWaiting);
  return { exact, destructive, settings: settingsPlan, apiKeys, persona, accountData, plus };
}

/**
 * The plan of a restore that has run inside an open transaction: before and
 * after are currentDigests() on each side of it, source the backup's digests.
 * A value that changed only as a side effect (a capability guard that turns
 * speech or vision off) counts as replaced, so it needs confirmation too.
 */
function appliedPlan({ before, after, source, base }) {
  const section = (was, now, from, effectiveWas = {}, effectiveNow = {}) => {
    const result = { added: [], replaced: [], removed: [], unchanged: [], kept: [] };
    const keys = new Set([...Object.keys(was), ...Object.keys(now), ...Object.keys(effectiveWas)]);
    for (const key of keys) {
      const had = Object.hasOwn(was, key);
      const has = Object.hasOwn(now, key);
      if (!Object.hasOwn(from, key)) {
        // Not in the backup: any change is a side effect and replaces a value.
        const moved = had !== has || was[key] !== now[key] ||
          (Object.hasOwn(effectiveWas, key) && effectiveWas[key] !== effectiveNow[key]);
        if (moved) (has || !had ? result.replaced : result.removed).push(key);
        else if (had) result.kept.push(key);
        continue;
      }
      if (!had) result.added.push(key);
      else if (!has) result.removed.push(key);
      else if (was[key] !== now[key]) result.replaced.push(key);
      else result.unchanged.push(key);
    }
    for (const list of Object.values(result)) list.sort();
    return result;
  };
  const settingsPlan = section(before.settings, after.settings, source.settings, before.effective, after.effective);
  const apiKeys = section(before.apiKeys, after.apiKeys, source.apiKeys);
  const plus = plusPlan(source.plus, before.plus);
  const destructive = [settingsPlan, apiKeys].some((part) => part.replaced.length + part.removed.length > 0) ||
    changesAccess(settingsPlan) || plusReplaces(plus) ||
    base.persona === "replaced" || Boolean(base.accountData?.replacesCurrent || base.accountData?.replacesWaiting);
  return { exact: true, destructive, settings: settingsPlan, apiKeys, persona: base.persona,
    accountData: base.accountData, plus };
}

/** The plan as the panel sees it: names only, never a value or a digest. */
function publicPlan(plan) {
  const names = (list) => list.map((key) => key.startsWith("setting:") ? key.slice(8) : key);
  const section = (part) => ({ added: names(part.added), replaced: names(part.replaced),
    removed: names(part.removed), unchanged: part.unchanged.length, kept: names(part.kept) });
  return { exact: plan.exact, destructive: plan.destructive, settings: section(plan.settings),
    apiKeys: section(plan.apiKeys), persona: plan.persona, accountData: plan.accountData,
    plus: plan.plus ?? emptyPlus() };
}

module.exports = { digest, digestsFrom, restorableRows, currentDigests, buildPlan, appliedPlan, publicPlan,
  manifestMatches };
