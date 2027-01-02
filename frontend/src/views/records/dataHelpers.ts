// Pure helpers for the data pages (todos, debts, notes, warnings).
// No React import so Node unit tests can exercise every rule directly.

import type { DebtCurrencyTotal, DebtItem, NoteItem, TodoRow, WarningRow } from "../../types";

export interface FlatTodoItem {
  key: string;
  userId: string;
  ownerName: string | null;
  index: number;
  text: string;
}

export function isRawJid(value: unknown): boolean {
  if (typeof value !== "string") return false;
  return /@(?:s\.whatsapp\.net|g\.us|lid)$/i.test(value.trim());
}

export function cleanPeerLabel(name: string | null | undefined): string | null {
  if (typeof name !== "string") return null;
  const trimmed = name.trim();
  if (!trimmed || isRawJid(trimmed)) return null;
  return trimmed;
}

export function isPhoneDisplay(label: string | null | undefined): boolean {
  if (!label) return false;
  return /^\+\d[\d\s-]{5,}$/.test(label.trim());
}

export function extractTodoText(entry: TodoRow["tasks"][number]): string | null {
  if (typeof entry === "string") {
    const trimmed = entry.trim();
    return trimmed || null;
  }
  if (entry && typeof entry === "object") {
    if (entry.done === true || entry.completed === true) return null;
    const raw = entry.text ?? entry.task ?? entry.title;
    if (typeof raw === "string") {
      const trimmed = raw.trim();
      return trimmed || null;
    }
  }
  return null;
}

export function flattenTodos(rows: readonly TodoRow[] | null | undefined): FlatTodoItem[] {
  if (!Array.isArray(rows)) return [];
  const out: FlatTodoItem[] = [];
  for (const row of rows) {
    if (!row || !Array.isArray(row.tasks)) continue;
    const ownerName = cleanPeerLabel(row.ownerName);
    for (let index = 0; index < row.tasks.length; index += 1) {
      const text = extractTodoText(row.tasks[index]);
      if (!text) continue;
      out.push({
        key: `${row.user_id}:${index}`,
        userId: row.user_id,
        ownerName,
        index,
        text,
      });
    }
  }
  return out;
}

export function formatMoney(amount: number, currency: string, locale = "en"): string {
  const safeAmount = Number.isFinite(amount) ? amount : 0;
  const formatted = new Intl.NumberFormat(locale, {
    maximumFractionDigits: 2,
  }).format(safeAmount);
  const code =
    String(currency || "USD")
      .trim()
      .toUpperCase() || "USD";
  return `${formatted} ${code}`;
}

export function normalizeKeywordDraft(raw: string): string {
  let kw = raw.trim();
  if (kw.startsWith("#")) kw = kw.slice(1);
  return kw.toLowerCase();
}

export function computeUnsettledTotals(debts: readonly DebtItem[]): DebtCurrencyTotal[] {
  const byCurrency = new Map<string, DebtCurrencyTotal>();
  for (const debt of debts) {
    if (!debt || debt.settled) continue;
    const currency =
      String(debt.currency || "USD")
        .trim()
        .toUpperCase() || "USD";
    const entry = byCurrency.get(currency) ?? { currency, total: 0, count: 0 };
    entry.total += Number(debt.amount) || 0;
    entry.count += 1;
    byCurrency.set(currency, entry);
  }
  return [...byCurrency.values()].sort(
    (a, b) => b.total - a.total || a.currency.localeCompare(b.currency),
  );
}

export function distinctGroupsFromNotes(
  notes: readonly NoteItem[],
): Array<{ id: string; label: string | null }> {
  const map = new Map<string, string | null>();
  for (const note of notes) {
    if (!note?.group_id || map.has(note.group_id)) continue;
    map.set(note.group_id, cleanPeerLabel(note.groupName));
  }
  return [...map.entries()].map(([id, label]) => ({ id, label }));
}

export function distinctGroupsFromWarnings(
  rows: readonly WarningRow[],
): Array<{ id: string; label: string | null }> {
  const map = new Map<string, string | null>();
  for (const row of rows) {
    if (!row?.group_id || map.has(row.group_id)) continue;
    map.set(row.group_id, cleanPeerLabel(row.groupName));
  }
  return [...map.entries()].map(([id, label]) => ({ id, label }));
}
