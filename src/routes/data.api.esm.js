// Control-panel data routes: todos, debts, notes and warnings.
//
// Mounted under /dashboard/api behind requireLoginApi, noStore and dashboardJson.
// Every write goes through the same store functions and limits the commands use,
// checks accountEpoch() so a replaced WhatsApp account rejects stale writes, and
// never sends a WhatsApp message.

import { createRequire } from "node:module";
import { Router } from "express";
import { groupMetadataCache } from "../core/socket.js";
import normalizeJid from "../utils/normalizeJid.esm.js";
import { sameUser } from "../utils/permissions.esm.js";
import {
  accountEpoch,
  addDebt,
  countNotes,
  deleteDebt,
  deleteNote,
  describePeer,
  getAllNotesFlat,
  getAllTodos,
  getAllWarnings,
  getDebt,
  getModerationFlag,
  getNote,
  getRecentDebts,
  getRecentUnsettledDebts,
  getUnsettledDebtTotals,
  getUserTodos,
  getUserWarnings,
  listDebts,
  MAX_CURRENCY_CHARS,
  MAX_DEBTS_PER_CHAT,
  MAX_DESCRIPTION_CHARS,
  MAX_NOTE_KEYWORD_CHARS,
  MAX_NOTE_TEXT_CHARS,
  MAX_TASK_CHARS,
  MAX_TASKS,
  saveNote,
  saveUserTodos,
  saveUserWarnings,
  updateDebt,
  updateNote,
} from "../utils/storage.esm.js";

const require = createRequire(import.meta.url);
const logger = require("../utils/logger.cjs");
const { clearMemberModeration } = require("../utils/moderationAction.cjs");
const { linkedIdentity } = require("../messaging/identity.cjs");

const router = Router();

const GROUP_JID_RE = /^\d+(?:-\d+)?@g\.us$/;
const CONTACT_JID_RE = /^\d+@(?:s\.whatsapp\.net|lid)$/;
const CURRENCY_RE = /^[A-Z0-9$€£¥₹._-]+$/;
const INDEX_RE = /^\d+$/;
const MAX_DEBT_AMOUNT = 1e12;

function fail(res, error, label, status = 500) {
  logger.error({ err: error }, `[Data API] ${label}`);
  res.status(status).json({ success: false, error: "INTERNAL", code: "INTERNAL" });
}

function reject(res, status, code) {
  res.status(status).json({ success: false, error: code, code });
}

function requireJsonObject(req, res) {
  if (!req.body || typeof req.body !== "object" || Array.isArray(req.body)) {
    reject(res, 400, "INVALID_BODY");
    return null;
  }
  return req.body;
}

function checkAccountEpoch(req, res) {
  const fromBody =
    req.body &&
    typeof req.body === "object" &&
    !Array.isArray(req.body) &&
    Object.hasOwn(req.body, "accountEpoch")
      ? req.body.accountEpoch
      : undefined;
  const raw = fromBody !== undefined ? fromBody : req.query?.accountEpoch;
  if (raw === undefined || raw === null || raw === "") {
    reject(res, 400, "ACCOUNT_EPOCH_REQUIRED");
    return false;
  }
  const parsed = typeof raw === "number" ? raw : Number(raw);
  if (!Number.isInteger(parsed) || parsed < 0) {
    reject(res, 400, "INVALID_ACCOUNT_EPOCH");
    return false;
  }
  if (parsed !== accountEpoch()) {
    reject(res, 409, "ACCOUNT_CHANGED");
    return false;
  }
  return true;
}

function selfJid() {
  const linked = linkedIdentity();
  return linked.phone || linked.lid || null;
}

function isSelf(jid) {
  const { phone, lid } = linkedIdentity();
  return [phone, lid].some((own) => own && (own === jid || sameUser(own, jid)));
}

// The text the panel shows for a stored task (frontend extractTodoText).
function taskText(entry) {
  const raw = typeof entry === "string" ? entry : (entry?.text ?? entry?.task ?? entry?.title);
  return typeof raw === "string" ? raw.trim() : null;
}

// A command can change a list between the panel's read and write, so an index
// alone can address another item. The request repeats the value the panel saw.
function isSeen(expected, current) {
  return typeof expected === "string" && expected === current;
}

// Human-readable name only, using existing identity helpers. Never exposes
// additional identifiers (such as a mapped phone number for an @lid row).
function peerName(jid) {
  if (!jid || typeof jid !== "string") return null;
  const target = jid.startsWith("private-") ? jid.slice("private-".length) : jid;
  const peer = describePeer(target);
  if (peer.kind === "group") {
    const live = groupMetadataCache.get(target)?.subject;
    const subject =
      typeof live === "string" && live.trim() && !live.includes("@") ? live.trim() : null;
    return subject || (peer.nameSource === "subject" ? peer.label : null);
  }
  if (peer.savedName) return peer.savedName;
  if (peer.pushName) return peer.pushName;
  if (target.endsWith("@s.whatsapp.net") && peer.phone) return peer.phone;
  return null;
}

function normalizeContactJid(raw) {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (trimmed.includes("@")) {
    const norm = normalizeJid(trimmed);
    return norm && CONTACT_JID_RE.test(norm) ? norm : null;
  }
  const digits = trimmed.replace(/[\s\-().+]/g, "");
  if (!/^\d{8,15}$/.test(digits)) return null;
  return `${digits}@s.whatsapp.net`;
}

function normalizeGroupJid(raw) {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  return GROUP_JID_RE.test(trimmed) ? trimmed : null;
}

function normalizeDebtChatKey(raw) {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith("private-")) {
    const peer = normalizeContactJid(trimmed.slice("private-".length));
    return peer ? `private-${peer}` : null;
  }
  return normalizeGroupJid(trimmed);
}

function normalizeNoteKeyword(raw) {
  if (typeof raw !== "string") return { ok: false, code: "INVALID_KEYWORD" };
  let kw = raw.trim();
  if (kw.startsWith("#")) kw = kw.slice(1);
  kw = kw.toLowerCase();
  if (!kw || /\s/.test(kw) || kw.includes("#")) {
    return { ok: false, code: "INVALID_KEYWORD" };
  }
  if (kw.length > MAX_NOTE_KEYWORD_CHARS) {
    return { ok: false, code: "TOO_LONG" };
  }
  return { ok: true, value: kw };
}

function parseAmount(raw) {
  if (typeof raw === "number") {
    if (!Number.isFinite(raw) || raw <= 0 || raw > MAX_DEBT_AMOUNT) return null;
    return raw;
  }
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    if (!/^\d+(?:\.\d+)?$/.test(trimmed)) return null;
    const num = Number(trimmed);
    if (!Number.isFinite(num) || num <= 0 || num > MAX_DEBT_AMOUNT) return null;
    return num;
  }
  return null;
}

function parseCurrency(raw) {
  if (raw === undefined || raw === null || raw === "") return { ok: true, value: "USD" };
  if (typeof raw !== "string") return { ok: false, code: "INVALID_CURRENCY" };
  const value = raw.trim().toUpperCase();
  if (!value || value.length > MAX_CURRENCY_CHARS || !CURRENCY_RE.test(value)) {
    return { ok: false, code: "INVALID_CURRENCY" };
  }
  return { ok: true, value };
}

function parseDescription(raw) {
  if (raw === undefined || raw === null) return { ok: true, value: null };
  if (typeof raw !== "string") return { ok: false, code: "INVALID_DESCRIPTION" };
  const value = raw.trim();
  if (value.length > MAX_DESCRIPTION_CHARS) return { ok: false, code: "TOO_LONG" };
  return { ok: true, value: value || null };
}

function parseNonNegativeIndex(raw) {
  if (typeof raw !== "string" || !INDEX_RE.test(raw)) return null;
  const num = Number(raw);
  return Number.isSafeInteger(num) && num >= 0 ? num : null;
}

function parsePositiveId(raw) {
  if (typeof raw !== "string" || !INDEX_RE.test(raw)) return null;
  const num = Number(raw);
  return Number.isSafeInteger(num) && num > 0 ? num : null;
}

function enrichTodoRow(row) {
  return {
    user_id: row.user_id,
    ownerName: peerName(row.user_id),
    tasks: Array.isArray(row.tasks) ? row.tasks : [],
  };
}

function enrichDebtRow(row) {
  return {
    ...row,
    debtorName: peerName(row.debtor_id),
    creditorName: peerName(row.creditor_id),
    chatName: peerName(row.group_id),
  };
}

function enrichNoteRow(row) {
  return {
    group_id: row.group_id,
    groupName: peerName(row.group_id),
    keyword: row.keyword,
    note_text: row.note_text,
  };
}

function enrichWarningRow(row) {
  const items = Array.isArray(row.warnings) ? row.warnings : [];
  return {
    group_id: row.group_id,
    groupName: peerName(row.group_id),
    user_id: row.user_id,
    userName: peerName(row.user_id),
    warnings: items.map((entry) => ({
      ...entry,
      byName: typeof entry?.by === "string" && entry.by.includes("@") ? peerName(entry.by) : null,
    })),
  };
}

// ===========================================================================
// Todos
// ===========================================================================

router.get("/todos", (_req, res) => {
  try {
    res.json({
      success: true,
      accountEpoch: accountEpoch(),
      selfLinked: Boolean(selfJid()),
      limits: {
        maxTasks: MAX_TASKS,
        maxTaskChars: MAX_TASK_CHARS,
      },
      todos: getAllTodos().map(enrichTodoRow),
    });
  } catch (error) {
    fail(res, error, "Error fetching todos");
  }
});

router.post("/todos", (req, res) => {
  const body = requireJsonObject(req, res);
  if (!body) return;
  if (!checkAccountEpoch(req, res)) return;

  const rawUser = body.userId;
  let userId;
  if (rawUser === undefined || rawUser === null || rawUser === "" || rawUser === "self") {
    userId = selfJid();
  } else {
    userId = normalizeContactJid(rawUser);
  }
  if (!userId) return reject(res, 400, "INVALID_USER");

  if (typeof body.text !== "string") return reject(res, 400, "INVALID_TEXT");
  const text = body.text.trim();
  if (!text) return reject(res, 400, "INVALID_TEXT");
  if (text.length > MAX_TASK_CHARS) return reject(res, 400, "TOO_LONG");

  try {
    const tasks = getUserTodos(userId);
    if (tasks.length >= MAX_TASKS) return reject(res, 400, "LIMIT");
    const next = [...tasks, text];
    saveUserTodos(userId, next);
    res.status(201).json({
      success: true,
      accountEpoch: accountEpoch(),
      user_id: userId,
      ownerName: peerName(userId),
      index: next.length - 1,
      text,
      tasks: next,
    });
  } catch (error) {
    fail(res, error, "Error creating todo");
  }
});

router.patch("/todos/:userId/:index", (req, res) => {
  const body = requireJsonObject(req, res);
  if (!body) return;
  if (!checkAccountEpoch(req, res)) return;

  const rawUser = String(req.params.userId || "").trim();
  if (!rawUser) return reject(res, 400, "INVALID_USER");
  const index = parseNonNegativeIndex(req.params.index);
  if (index === null) return reject(res, 400, "INVALID_INDEX");

  if (typeof body.text !== "string") return reject(res, 400, "INVALID_TEXT");
  const text = body.text.trim();
  if (!text) return reject(res, 400, "INVALID_TEXT");
  if (text.length > MAX_TASK_CHARS) return reject(res, 400, "TOO_LONG");

  try {
    const tasks = getUserTodos(rawUser);
    if (!isSeen(body.expected, taskText(tasks[index]))) return reject(res, 409, "CHANGED");
    const next = tasks.slice();
    next[index] = text;
    saveUserTodos(rawUser, next);
    res.json({
      success: true,
      accountEpoch: accountEpoch(),
      user_id: rawUser,
      ownerName: peerName(rawUser),
      index,
      text,
      tasks: next,
    });
  } catch (error) {
    fail(res, error, "Error updating todo");
  }
});

router.delete("/todos/:userId/:index", (req, res) => {
  if (!checkAccountEpoch(req, res)) return;

  const rawUser = String(req.params.userId || "").trim();
  if (!rawUser) return reject(res, 400, "INVALID_USER");
  const index = parseNonNegativeIndex(req.params.index);
  if (index === null) return reject(res, 400, "INVALID_INDEX");

  try {
    const tasks = getUserTodos(rawUser);
    if (!isSeen(req.body?.expected, taskText(tasks[index]))) return reject(res, 409, "CHANGED");
    const next = tasks.slice();
    next.splice(index, 1);
    saveUserTodos(rawUser, next);
    res.json({
      success: true,
      accountEpoch: accountEpoch(),
      user_id: rawUser,
      tasks: next,
    });
  } catch (error) {
    fail(res, error, "Error deleting todo");
  }
});

// ===========================================================================
// Debts
// ===========================================================================

router.get("/debts", (_req, res) => {
  try {
    res.json({
      success: true,
      accountEpoch: accountEpoch(),
      selfLinked: Boolean(selfJid()),
      limits: {
        maxDebtsPerChat: MAX_DEBTS_PER_CHAT,
        maxDescriptionChars: MAX_DESCRIPTION_CHARS,
        maxCurrencyChars: MAX_CURRENCY_CHARS,
      },
      debts: getRecentDebts(200).map(enrichDebtRow),
      summary: {
        unsettledTotals: getUnsettledDebtTotals(),
        latestUnsettled: getRecentUnsettledDebts(3).map(enrichDebtRow),
      },
    });
  } catch (error) {
    fail(res, error, "Error fetching debts");
  }
});

router.post("/debts", (req, res) => {
  const body = requireJsonObject(req, res);
  if (!body) return;
  if (!checkAccountEpoch(req, res)) return;

  const debtorId = body.debtorId === "self" ? selfJid() : normalizeContactJid(body.debtorId);
  if (!debtorId) return reject(res, 400, "INVALID_DEBTOR");

  const rawCreditor = body.creditorId;
  const creditorId =
    rawCreditor === undefined ||
    rawCreditor === null ||
    rawCreditor === "" ||
    rawCreditor === "self"
      ? selfJid()
      : normalizeContactJid(rawCreditor);
  if (!creditorId) return reject(res, 400, "INVALID_CREDITOR");
  if (sameUser(debtorId, creditorId) || (isSelf(debtorId) && isSelf(creditorId))) {
    return reject(res, 400, "SAME_PARTY");
  }

  // !debt keys a private chat by the other party, never by the linked account.
  const otherParty = isSelf(debtorId) ? creditorId : debtorId;
  const groupId =
    body.groupId === undefined || body.groupId === null || body.groupId === ""
      ? `private-${otherParty}`
      : normalizeDebtChatKey(body.groupId);
  if (!groupId) return reject(res, 400, "INVALID_CHAT");

  const amount = parseAmount(body.amount);
  if (amount === null) return reject(res, 400, "INVALID_AMOUNT");

  const currency = parseCurrency(body.currency);
  if (!currency.ok) return reject(res, 400, currency.code);

  const description = parseDescription(body.description);
  if (!description.ok) return reject(res, 400, description.code);

  try {
    const existing = listDebts(groupId, { settled: false });
    if (existing.length >= MAX_DEBTS_PER_CHAT) return reject(res, 400, "LIMIT");

    const debt = addDebt({
      groupId,
      debtorId,
      creditorId,
      amount,
      currency: currency.value,
      description: description.value,
    });
    res.status(201).json({
      success: true,
      accountEpoch: accountEpoch(),
      debt: enrichDebtRow(debt),
    });
  } catch (error) {
    fail(res, error, "Error creating debt");
  }
});

router.patch("/debts/:id", (req, res) => {
  const body = requireJsonObject(req, res);
  if (!body) return;
  if (!checkAccountEpoch(req, res)) return;

  const id = parsePositiveId(req.params.id);
  if (id === null) return reject(res, 400, "INVALID_ID");

  const patch = {};
  let hasField = false;

  if (Object.hasOwn(body, "debtorId")) {
    const debtorId = body.debtorId === "self" ? selfJid() : normalizeContactJid(body.debtorId);
    if (!debtorId) return reject(res, 400, "INVALID_DEBTOR");
    patch.debtorId = debtorId;
    hasField = true;
  }
  if (Object.hasOwn(body, "creditorId")) {
    const creditorId =
      body.creditorId === "self" ? selfJid() : normalizeContactJid(body.creditorId);
    if (!creditorId) return reject(res, 400, "INVALID_CREDITOR");
    patch.creditorId = creditorId;
    hasField = true;
  }
  if (Object.hasOwn(body, "amount")) {
    const amount = parseAmount(body.amount);
    if (amount === null) return reject(res, 400, "INVALID_AMOUNT");
    patch.amount = amount;
    hasField = true;
  }
  if (Object.hasOwn(body, "currency")) {
    const currency = parseCurrency(body.currency);
    if (!currency.ok) return reject(res, 400, currency.code);
    patch.currency = currency.value;
    hasField = true;
  }
  if (Object.hasOwn(body, "description")) {
    const description = parseDescription(body.description);
    if (!description.ok) return reject(res, 400, description.code);
    patch.description = description.value;
    hasField = true;
  }
  if (Object.hasOwn(body, "settled")) {
    if (typeof body.settled !== "boolean") return reject(res, 400, "INVALID_SETTLED");
    patch.settled = body.settled;
    hasField = true;
  }

  if (!hasField) return reject(res, 400, "INVALID_PATCH");

  try {
    const existing = getDebt(id);
    if (!existing) return reject(res, 404, "NOT_FOUND");
    // The form resends both parties, so only a real change is checked: a debt
    // added by the peer with !debt names the peer on both sides.
    const debtor = patch.debtorId ?? existing.debtor_id;
    const creditor = patch.creditorId ?? existing.creditor_id;
    if (debtor !== existing.debtor_id || creditor !== existing.creditor_id) {
      if (sameUser(debtor, creditor) || (isSelf(debtor) && isSelf(creditor))) {
        return reject(res, 400, "SAME_PARTY");
      }
      if (existing.group_id.startsWith("private-")) {
        patch.groupId = `private-${isSelf(debtor) ? creditor : debtor}`;
      }
    }
    const chat = patch.groupId ?? existing.group_id;
    const opens = !(patch.settled ?? existing.settled);
    if (opens && (existing.settled || chat !== existing.group_id)) {
      if (listDebts(chat, { settled: false }).length >= MAX_DEBTS_PER_CHAT) {
        return reject(res, 400, "LIMIT");
      }
    }
    const updated = updateDebt(id, patch);
    res.json({
      success: true,
      accountEpoch: accountEpoch(),
      debt: enrichDebtRow(updated),
    });
  } catch (error) {
    fail(res, error, "Error updating debt");
  }
});

router.delete("/debts/:id", (req, res) => {
  if (!checkAccountEpoch(req, res)) return;

  const id = parsePositiveId(req.params.id);
  if (id === null) return reject(res, 400, "INVALID_ID");

  try {
    if (!deleteDebt(id)) return reject(res, 404, "NOT_FOUND");
    res.json({ success: true, accountEpoch: accountEpoch() });
  } catch (error) {
    fail(res, error, "Error deleting debt");
  }
});

// ===========================================================================
// Notes
// ===========================================================================

router.get("/notes", (_req, res) => {
  try {
    res.json({
      success: true,
      accountEpoch: accountEpoch(),
      total: countNotes(),
      limits: {
        maxKeywordChars: MAX_NOTE_KEYWORD_CHARS,
        maxTextChars: MAX_NOTE_TEXT_CHARS,
      },
      notes: getAllNotesFlat(300).map(enrichNoteRow),
    });
  } catch (error) {
    fail(res, error, "Error fetching notes");
  }
});

router.post("/notes", (req, res) => {
  const body = requireJsonObject(req, res);
  if (!body) return;
  if (!checkAccountEpoch(req, res)) return;

  const groupId = normalizeGroupJid(body.groupId);
  if (!groupId) return reject(res, 400, "INVALID_GROUP");

  const kw = normalizeNoteKeyword(body.keyword);
  if (!kw.ok) return reject(res, 400, kw.code);

  if (typeof body.text !== "string") return reject(res, 400, "INVALID_TEXT");
  const text = body.text.trim();
  if (!text) return reject(res, 400, "INVALID_TEXT");
  if (text.length > MAX_NOTE_TEXT_CHARS) return reject(res, 400, "TOO_LONG");

  try {
    if (getNote(groupId, kw.value) !== null) return reject(res, 409, "NOTE_EXISTS");
    saveNote(groupId, kw.value, text);
    res.status(201).json({
      success: true,
      accountEpoch: accountEpoch(),
      note: enrichNoteRow({ group_id: groupId, keyword: kw.value, note_text: text }),
    });
  } catch (error) {
    fail(res, error, "Error creating note");
  }
});

router.patch("/notes/:groupId/:keyword", (req, res) => {
  const body = requireJsonObject(req, res);
  if (!body) return;
  if (!checkAccountEpoch(req, res)) return;

  const groupId = normalizeGroupJid(req.params.groupId);
  if (!groupId) return reject(res, 400, "INVALID_GROUP");

  // The stored keyword is used as is: !save accepts keywords the panel would
  // refuse to create. Only a renamed keyword is validated.
  const oldKeyword = req.params.keyword;
  let nextKeyword = oldKeyword;
  if (Object.hasOwn(body, "keyword") && body.keyword !== oldKeyword) {
    const renamed = normalizeNoteKeyword(body.keyword);
    if (!renamed.ok) return reject(res, 400, renamed.code);
    nextKeyword = renamed.value;
  }

  if (typeof body.text !== "string") return reject(res, 400, "INVALID_TEXT");
  const text = body.text.trim();
  if (!text) return reject(res, 400, "INVALID_TEXT");
  if (text.length > MAX_NOTE_TEXT_CHARS) return reject(res, 400, "TOO_LONG");

  try {
    const result = updateNote(groupId, oldKeyword, nextKeyword, text);
    if (!result.ok) {
      return reject(
        res,
        result.reason === "CONFLICT" ? 409 : 404,
        result.reason === "CONFLICT" ? "NOTE_EXISTS" : "NOT_FOUND",
      );
    }
    res.json({
      success: true,
      accountEpoch: accountEpoch(),
      note: enrichNoteRow({ group_id: groupId, keyword: nextKeyword, note_text: text }),
    });
  } catch (error) {
    fail(res, error, "Error updating note");
  }
});

router.delete("/notes/:groupId/:keyword", (req, res) => {
  if (!checkAccountEpoch(req, res)) return;

  const groupId = normalizeGroupJid(req.params.groupId);
  if (!groupId) return reject(res, 400, "INVALID_GROUP");

  try {
    if (!deleteNote(groupId, req.params.keyword)) return reject(res, 404, "NOT_FOUND");
    res.json({ success: true, accountEpoch: accountEpoch() });
  } catch (error) {
    fail(res, error, "Error deleting note");
  }
});

// ===========================================================================
// Warnings (clear and delete only)
// ===========================================================================

router.get("/warnings", (_req, res) => {
  try {
    const warnings = getAllWarnings()
      .sort((a, b) => a.group_id.localeCompare(b.group_id) || a.user_id.localeCompare(b.user_id))
      .map(enrichWarningRow);
    res.json({
      success: true,
      accountEpoch: accountEpoch(),
      warnings,
    });
  } catch (error) {
    fail(res, error, "Error fetching warnings");
  }
});

router.delete("/warnings/:groupId/:userId/:index", (req, res) => {
  if (!checkAccountEpoch(req, res)) return;

  const groupId = normalizeGroupJid(req.params.groupId);
  if (!groupId) return reject(res, 400, "INVALID_GROUP");

  const userId = normalizeContactJid(req.params.userId);
  if (!userId) return reject(res, 400, "INVALID_USER");

  const index = parseNonNegativeIndex(req.params.index);
  if (index === null) return reject(res, 400, "INVALID_INDEX");

  try {
    const list = getUserWarnings(groupId, userId);
    if (!isSeen(req.body?.expected, list[index]?.date)) return reject(res, 409, "CHANGED");
    const next = list.slice();
    next.splice(index, 1);
    if (next.length === 0) {
      clearMemberModeration(groupId, userId);
    } else {
      saveUserWarnings(groupId, userId, next);
    }
    res.json({
      success: true,
      accountEpoch: accountEpoch(),
      warnings: next,
    });
  } catch (error) {
    fail(res, error, "Error deleting warning");
  }
});

router.delete("/warnings/:groupId/:userId", (req, res) => {
  if (!checkAccountEpoch(req, res)) return;

  const groupId = normalizeGroupJid(req.params.groupId);
  if (!groupId) return reject(res, 400, "INVALID_GROUP");

  const userId = normalizeContactJid(req.params.userId);
  if (!userId) return reject(res, 400, "INVALID_USER");

  try {
    const hasWarnings = getUserWarnings(groupId, userId).length > 0;
    const hasFlag = getModerationFlag(groupId, userId) !== null;
    if (!hasWarnings && !hasFlag) return reject(res, 404, "NOT_FOUND");
    clearMemberModeration(groupId, userId);
    res.json({ success: true, accountEpoch: accountEpoch() });
  } catch (error) {
    fail(res, error, "Error clearing warnings");
  }
});

export default router;
