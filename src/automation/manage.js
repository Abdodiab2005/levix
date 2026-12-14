import { createRequire } from "node:module";
import { REACTION_ACTION_LIMITS, reactionActionReadiness } from "./engine.js";
import { REACTION_LIMITS } from "./reactions.js";

const require = createRequire(import.meta.url);
const store = require("../db/store.cjs");
const { emojiKey } = require("./emoji.cjs");
const { MAX_IDENTITY_ALIASES, WINDOW_MINUTES } = require("./limits.cjs");
const { encodeScope, decodeScope } = require("./scope.cjs");
const { definitionIssues, normalizeDefinition } = require("./rules.cjs");
const { listReactionCommands } = require("./commandEligibility.cjs");
const COMMAND_LANGS = new Set(["ar", "en", "pt-BR", "es-419"]);
const { linkedIdentity } = require("../messaging/identity.cjs");
const { getCached } = require("../utils/groupMetadataCache.cjs");
const status = require("./status.cjs");
let session = null;

export function setSession(manager) {
  session = manager;
}

export class ReactionManageError extends Error {
  constructor(status, code, issues) {
    super(code);
    this.name = "ReactionManageError";
    this.status = status;
    this.code = code;
    if (issues) this.issues = issues;
  }
}

function bodyIssues(body, keys) {
  if (!body || typeof body !== "object" || Array.isArray(body))
    return [{ field: "body", code: "invalid" }];
  return Object.keys(body).some((key) => !keys.includes(key))
    ? [{ field: "body", code: "unknown_field" }]
    : [];
}

function draftIssues(body, update = false) {
  const issues = bodyIssues(body, [
    "chatJid",
    "scope",
    "chatJids",
    "priority",
    "definition",
    ...(update ? ["revision"] : []),
  ]);
  if (!body || typeof body !== "object" || Array.isArray(body)) return issues;
  try {
    encodeScope(body);
  } catch {
    issues.push({ field: "chatJid", code: "invalid" });
  }
  if (!Number.isInteger(body.priority) || body.priority < 0 || body.priority > 1000)
    issues.push({ field: "priority", code: "invalid" });
  issues.push(...definitionIssues(body.definition));
  if (update) issues.push(...revisionIssues(body.revision));
  return issues;
}

function revisionIssues(revision) {
  return typeof revision === "string" && revision.length > 0 && revision.length <= 128
    ? []
    : [{ field: "revision", code: "invalid" }];
}

function assertValid(issues) {
  if (issues.length) throw new ReactionManageError(400, "REACTION_RULE_INVALID", issues);
}

function currentRule(id, revision) {
  const row = store.getReactionRule(id);
  if (!row) throw new ReactionManageError(404, "REACTION_RULE_MISSING");
  if (row.revision !== revision) throw new ReactionManageError(409, "REACTION_RULE_CHANGED");
  return row;
}

function write(fn) {
  try {
    return fn();
  } catch (error) {
    if (error instanceof ReactionManageError) throw error;
    if (error.message === "REACTION_RULE_MISSING")
      throw new ReactionManageError(404, "REACTION_RULE_MISSING");
    if (error.message === "REACTION_AUTOMATION_CHANGED")
      throw new ReactionManageError(409, "REACTION_AUTOMATION_CHANGED");
    if (["REACTION_RULE_INVALID", "REACTION_SWITCH_INVALID"].includes(error.message))
      throw new ReactionManageError(400, "REACTION_RULE_INVALID", [
        { field: "definition", code: "invalid" },
      ]);
    throw error;
  }
}

function parsedRule(row) {
  let definition = null;
  let address = {};
  try {
    address = decodeScope(row.chat_jid);
    definition = JSON.parse(row.definition);
  } catch {
    // Corrupt rows remain visible so the operator can replace or delete them.
  }
  return {
    row,
    definition,
    address,
    chats: address.chatJids || (address.chatJid ? [address.chatJid] : []),
    valid: draftIssues({ ...address, priority: row.priority, definition }).length === 0,
  };
}

function compareRules(a, b) {
  return a.priority - b.priority || Buffer.compare(Buffer.from(a.id), Buffer.from(b.id));
}

function triggerKeys(definition) {
  if (typeof definition?.emoji !== "string") return [];
  // SQL prefiltering runs before definition validation and uses json_each.
  const values = (value) =>
    new Set(
      (value && typeof value === "object" ? Object.values(value) : [value]).filter(
        (item) => typeof item === "string",
      ),
    );
  const keys = [];
  const types = values(definition.originalTypes);
  for (const transition of values(definition.transitions))
    for (const type of types)
      keys.push(JSON.stringify([emojiKey(definition.emoji), transition, type]));
  return keys;
}

function triggerIndex(items) {
  const global = new Map();
  const local = new Map();
  const aliases = new Map();
  function bucket(index, key) {
    if (!index.has(key)) index.set(key, { enabled: 0, first: [] });
    return index.get(key);
  }
  function insert(target, row) {
    if (target.first.includes(row)) return;
    target.first.push(row);
    target.first.sort(compareRules);
    if (target.first.length > 20) target.first.pop();
  }
  for (const item of items) {
    const indexes = new Set();
    if (item.address.scope === "all") indexes.add(global);
    for (const chat of item.chats) {
      if (!aliases.has(chat)) {
        const ids = store.reactionIdentityAliases(chat);
        const key =
          ids.length && ids.length <= MAX_IDENTITY_ALIASES ? JSON.stringify([...ids].sort()) : null;
        if (key && !local.has(key)) local.set(key, new Map());
        aliases.set(chat, local.get(key));
      }
      if (aliases.get(chat)) indexes.add(aliases.get(chat));
    }
    for (const index of indexes)
      for (const key of triggerKeys(item.definition)) {
        const target = bucket(index, key);
        if (item.row.enabled === 1) target.enabled++;
        insert(target, item.row);
      }
  }
  // A global rule competes with the busiest single chat, never the sum of
  // unrelated chats. Keep the earlier overlaps bounded for each trigger.
  const busiest = new Map();
  for (const index of local.values())
    for (const [key, group] of index) {
      const target = bucket(busiest, key);
      target.enabled = Math.max(target.enabled, group.enabled);
      for (const row of group.first) insert(target, row);
    }
  return (item) => {
    const indexes =
      item.address.scope === "all"
        ? [busiest]
        : [...new Set(item.chats.map((chat) => aliases.get(chat)))];
    const result = [];
    for (const key of triggerKeys(item.definition)) {
      const all = global.get(key);
      for (const index of indexes) {
        const group = index?.get(key);
        result.push({
          enabled: (all?.enabled || 0) + (group?.enabled || 0),
          first: [...(all?.first || []), ...(group?.first || [])],
        });
      }
    }
    return result;
  };
}

function shownDefinition(definition) {
  return definition && typeof definition === "object" && !Array.isArray(definition)
    ? normalizeDefinition(definition)
    : definition;
}

function ruleView(item, index, context) {
  const { row, definition, valid } = item;
  const shown = shownDefinition(definition);
  const statuses = [];
  if (!context.automation.enabled) statuses.push("AUTOMATION_OFF");
  if (!row.enabled) statuses.push("RULE_OFF");
  if (!valid) statuses.push("RULE_INVALID");
  if (!context.connection.connected) statuses.push("NOT_CONNECTED");
  if (valid) {
    statuses.push(...reactionActionReadiness(shown?.command?.name || shown?.action));
    if (shown?.destination?.mode === "owner_private" && !context.owner.linked)
      statuses.push("OWNER_NOT_LINKED");
  }
  const buckets = index(item);
  if (buckets.some((bucket) => bucket.enabled > REACTION_ACTION_LIMITS.candidateLimit))
    statuses.push("CANDIDATE_LIMIT");
  if (!statuses.length) statuses.push("READY");
  const earlier = new Map();
  for (const bucket of buckets)
    for (const other of bucket.first)
      if (compareRules(other, row) < 0) earlier.set(other.id, other);
  const overlaps = [...earlier.values()]
    .sort(compareRules)
    .slice(0, 20)
    .map((other) => other.id);
  return {
    id: row.id,
    revision: row.revision,
    scope: item.address.scope === "all" ? "all" : "selected",
    chatJids: item.chats,
    chatJid: item.address.chatJid || "",
    chatName: item.address.chatJid
      ? getCached(row.chat_jid)?.subject || store.describePeer(row.chat_jid).label
      : "",
    priority: row.priority,
    enabled: row.enabled === 1,
    enabledAt: row.enabled_at,
    definition: shown,
    valid,
    statuses,
    overlaps,
    runtime: status.get(row.id) || { lastCode: null, lastAt: null, counts: {} },
  };
}

function context() {
  return {
    automation: store.getReactionAutomation(),
    connection: { connected: session?.getState().connected === true },
    owner: { linked: linkedIdentity().selfJids.length > 0 },
  };
}

function view(id) {
  const items = store.listReactionRules().map(parsedRule);
  return ruleView(
    items.find((item) => item.row.id === id),
    triggerIndex(items),
    context(),
  );
}

export function overview() {
  const state = context();
  const items = store.listReactionRules().map(parsedRule);
  const index = triggerIndex(items);
  return {
    ...state,
    latest: status.latest(),
    limits: {
      ...REACTION_LIMITS,
      ...REACTION_ACTION_LIMITS,
      ttlMs: state.automation.windowMinutes * 60_000,
    },
    rules: items.map((item) => ruleView(item, index, state)),
  };
}

function prepareWrite(definition) {
  if (!definition || typeof definition !== "object" || Array.isArray(definition)) return definition;
  let clone;
  try {
    clone = structuredClone(definition);
  } catch {
    return definition;
  }
  if (!Object.hasOwn(clone, "transitions")) clone.transitions = ["add"];
  if (definitionIssues(clone).length) return clone;
  return normalizeDefinition(clone);
}

function prepareBody(body) {
  if (!body || typeof body !== "object" || Array.isArray(body)) return body;
  let clone;
  try {
    clone = structuredClone(body);
  } catch {
    return body;
  }
  clone.definition = prepareWrite(clone.definition);
  return clone;
}

export function listCommands(lang) {
  return listReactionCommands(null, COMMAND_LANGS.has(lang) ? lang : "en");
}

export function checkDraft(body) {
  return { issues: draftIssues(body) };
}

export function createRule(body) {
  const prepared = prepareBody(body);
  assertValid(draftIssues(prepared));
  return write(() => {
    const row = store.saveReactionRule(prepared);
    return view(row.id);
  });
}

export function updateRule(id, body) {
  const prepared = prepareBody(body);
  assertValid(draftIssues(prepared, true));
  const { revision, ...input } = prepared;
  currentRule(id, revision);
  return write(() => {
    const row = store.saveReactionRule({ id, ...input });
    return view(row.id);
  });
}

export function setRuleEnabled(id, body) {
  const issues = bodyIssues(body, ["revision", "enabled"]);
  issues.push(...revisionIssues(body?.revision));
  if (typeof body?.enabled !== "boolean") issues.push({ field: "enabled", code: "invalid" });
  assertValid(issues);
  const row = currentRule(id, body.revision);
  if (body.enabled === true) {
    const parsed = parsedRule(row);
    assertValid(
      draftIssues({ ...parsed.address, priority: row.priority, definition: parsed.definition }),
    );
  }
  return write(() => view(store.setReactionRuleEnabled(id, body.enabled).id));
}

export function deleteRule(id, revision) {
  assertValid(revisionIssues(revision));
  currentRule(id, revision);
  return write(() => store.deleteReactionRule(id));
}

export function setAutomation(body) {
  if (body && Object.hasOwn(body, "windowMinutes")) {
    const issues = bodyIssues(body, ["windowMinutes", "revision"]);
    if (!WINDOW_MINUTES.includes(body.windowMinutes))
      issues.push({ field: "windowMinutes", code: "invalid" });
    issues.push(...revisionIssues(body.revision));
    assertValid(issues);
    return write(() => store.setReactionWindow(body.windowMinutes, body.revision));
  }
  const issues = bodyIssues(body, ["enabled", "revision"]);
  if (typeof body?.enabled !== "boolean") issues.push({ field: "enabled", code: "invalid" });
  issues.push(...revisionIssues(body?.revision));
  assertValid(issues);
  return write(() => store.setReactionAutomationEnabled(body.enabled, body.revision));
}
