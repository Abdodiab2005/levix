// file: frontend/src/views/overview/overviewData.ts
// Pure derivation helpers for the Overview screen. No React import so root Node
// tests can exercise every signal directly.

import type { ViewTab } from "../../components/Sidebar";
import type { MessageKey } from "../../i18n/translations";
import type { ReactionOverview, ScheduleItem, SessionStatus } from "../../types";
import {
  accessFromStatus,
  isPlusSubscribed,
  type PlusStatusInput,
} from "../../utils/plusAccess.ts";

export type OverviewAttentionId =
  | "session"
  | "ai_key"
  | "plus"
  | "schedule_failed"
  | "reactions_switch_off"
  | "reactions_failed";

export interface OverviewAttentionItem {
  id: OverviewAttentionId;
  tone: "warn" | "danger";
  titleKey: MessageKey;
  metaKey: MessageKey;
  metaCount?: number;
  actionKey: MessageKey;
  targetView: ViewTab;
  targetHash: string;
}

export interface OverviewQuickAction {
  id: "pdf" | "stickers" | "schedules" | "commands";
  labelKey: MessageKey;
  view: ViewTab;
  hash: string;
}

export interface OverviewDestination {
  view: ViewTab;
  label: string;
  aliases: readonly string[];
  hash: string;
}

export interface SettingRowLike {
  key: string;
  value?: unknown;
  configured?: boolean;
}

export interface TodoRowLike {
  user_id?: string;
  tasks?: unknown[];
}

export interface OpenTodoItem {
  id: string;
  text: string;
}

export interface DebtCurrencyTotalLike {
  currency: string;
  total: number;
  count: number;
}

export interface DebtRowLike {
  id: number;
  amount: number;
  currency?: string;
  description?: string | null;
  created_at?: number;
  settled?: boolean;
  debtorName?: string | null;
  creditorName?: string | null;
}

export interface HomeDebtItem {
  id: number;
  amount: number;
  currency: string;
  description: string | null;
  createdAt: number | null;
  debtorName: string | null;
}

export interface HomeDebtsSummary {
  totals: DebtCurrencyTotalLike[];
  latest: HomeDebtItem[];
}

function cleanDebtName(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed || /@(?:s\.whatsapp\.net|g\.us|lid)$/i.test(trimmed)) return null;
  return trimmed;
}

export function summarizeHomeDebts(
  debts: readonly DebtRowLike[] | null | undefined,
  serverSummary?: {
    unsettledTotals?: readonly DebtCurrencyTotalLike[];
    latestUnsettled?: readonly DebtRowLike[];
  } | null,
  limit = 3,
): HomeDebtsSummary {
  const sourceLatest = Array.isArray(serverSummary?.latestUnsettled)
    ? serverSummary.latestUnsettled
    : Array.isArray(debts)
      ? debts
          .filter((row) => row && row.settled !== true)
          .sort((a, b) => (b.created_at ?? 0) - (a.created_at ?? 0) || b.id - a.id)
      : [];

  const latest: HomeDebtItem[] = sourceLatest
    .filter((row) => row && row.settled !== true && Number.isFinite(Number(row.amount)))
    .slice(0, Math.max(0, limit))
    .map((row) => ({
      id: row.id,
      amount: Number(row.amount),
      currency:
        String(row.currency || "USD")
          .trim()
          .toUpperCase() || "USD",
      description:
        typeof row.description === "string" && row.description.trim()
          ? row.description.trim()
          : null,
      createdAt:
        typeof row.created_at === "number" && Number.isFinite(row.created_at)
          ? row.created_at
          : null,
      debtorName: cleanDebtName(row.debtorName),
    }));

  if (Array.isArray(serverSummary?.unsettledTotals)) {
    const totals = serverSummary.unsettledTotals
      .filter((entry) => entry && Number.isFinite(Number(entry.total)) && Number(entry.count) > 0)
      .map((entry) => ({
        currency:
          String(entry.currency || "USD")
            .trim()
            .toUpperCase() || "USD",
        total: Number(entry.total),
        count: Number(entry.count),
      }));
    return { totals, latest };
  }

  const byCurrency = new Map<string, DebtCurrencyTotalLike>();
  if (Array.isArray(debts)) {
    for (const row of debts) {
      if (!row || row.settled === true || !Number.isFinite(Number(row.amount))) continue;
      const currency =
        String(row.currency || "USD")
          .trim()
          .toUpperCase() || "USD";
      const entry = byCurrency.get(currency) ?? { currency, total: 0, count: 0 };
      entry.total += Number(row.amount);
      entry.count += 1;
      byCurrency.set(currency, entry);
    }
  }
  const totals = [...byCurrency.values()].sort(
    (a, b) => b.total - a.total || a.currency.localeCompare(b.currency),
  );
  return { totals, latest };
}

const PROVIDER_KEY_MAP: Record<string, string> = {
  gemini: "gemini_api_key",
  openai: "openai_api_key",
  anthropic: "anthropic_api_key",
};

const NON_FAILURE_REACTION_CODES = new Set([
  "DELIVERED",
  "NO_MATCH",
  "DUPLICATE",
  "RATE_LIMIT",
  "CAPACITY",
  "REACTION_CAPACITY",
  "BUSY",
  "ADMITTED",
  "REACTION_CANCELLED",
]);

export function isActiveProviderKeyConfigured(
  settings: readonly SettingRowLike[] | null | undefined,
  statsAiConfigured?: boolean | null,
): boolean {
  if (Array.isArray(settings) && settings.length > 0) {
    const providerRow = settings.find((row) => row.key === "ai_provider");
    const provider = String(providerRow?.value || "gemini").toLowerCase();
    const keySetting = PROVIDER_KEY_MAP[provider] || "gemini_api_key";
    const keyRow = settings.find((row) => row.key === keySetting);
    if (keyRow) {
      if (typeof keyRow.configured === "boolean") return keyRow.configured;
      return Boolean(keyRow.value);
    }
  }
  if (typeof statsAiConfigured === "boolean") return statsAiConfigured;
  return true;
}

export function isReactionOutcomeFailure(code: string | null | undefined): boolean {
  if (typeof code !== "string" || !code.trim()) return false;
  return !NON_FAILURE_REACTION_CODES.has(code.trim());
}

export function buildAttentionItems(input: {
  status: SessionStatus | null;
  settings?: readonly SettingRowLike[] | null;
  statsAiConfigured?: boolean | null;
  plusStatus?: PlusStatusInput | null;
  plusAvailable?: boolean | null;
  schedules?: readonly ScheduleItem[] | null;
  reactions?: Partial<ReactionOverview> | null;
}): OverviewAttentionItem[] {
  const items: OverviewAttentionItem[] = [];
  const { status, settings, statsAiConfigured, plusStatus, plusAvailable, schedules, reactions } =
    input;

  // 1. Session state
  if (status) {
    const isLinked = Boolean(status.linked || status.user?.id);
    if (status.state === "consent_required") {
      items.push({
        id: "session",
        tone: "warn",
        titleKey: "overviewAttentionConsentTitle",
        metaKey: "overviewAttentionConsentMeta",
        actionKey: "overviewAttentionReviewAction",
        targetView: "connection",
        targetHash: "#connection",
      });
    } else if (status.state === "logged_out") {
      items.push({
        id: "session",
        tone: "danger",
        titleKey: "overviewAttentionLoggedOutTitle",
        metaKey: "overviewAttentionLoggedOutMeta",
        actionKey: "overviewAttentionPairAction",
        targetView: "connection",
        targetHash: "#connection",
      });
    } else if (status.state === "retry_exhausted" || status.state === "error") {
      items.push({
        id: "session",
        tone: "danger",
        titleKey: "overviewAttentionSessionErrorTitle",
        metaKey: "overviewAttentionSessionErrorMeta",
        actionKey: "overviewAttentionReconnectAction",
        targetView: "connection",
        targetHash: "#connection",
      });
    } else if (isLinked && status.state === "disconnected") {
      // Warn on actionable unexpected disconnect while the operator wants it running.
      // Intentional pauses (idle) or transient in-flight states raise nothing.
      items.push({
        id: "session",
        tone: "warn",
        titleKey: "overviewAttentionDisconnectedTitle",
        metaKey: "overviewAttentionDisconnectedMeta",
        actionKey: "overviewAttentionConnectAction",
        targetView: "connection",
        targetHash: "#connection",
      });
    }
  }

  // 2. Active AI provider has no API key
  if ((Array.isArray(settings) && settings.length > 0) || typeof statsAiConfigured === "boolean") {
    if (!isActiveProviderKeyConfigured(settings, statsAiConfigured)) {
      items.push({
        id: "ai_key",
        tone: "warn",
        titleKey: "overviewAttentionAiKeyTitle",
        metaKey: "overviewAttentionAiKeyMeta",
        actionKey: "overviewAttentionAiKeyAction",
        targetView: "ai",
        targetHash: "#ai",
      });
    }
  }

  // 3. Plus entitlement expired / grace / unavailable ONLY where Plus is offered
  const plusAccess = accessFromStatus(plusStatus, plusAvailable ?? null);
  if (plusAvailable === true && plusAccess !== "unavailable" && plusStatus) {
    const entState = plusStatus.entitlement?.state;
    const extState = plusStatus.extension?.state;
    if (entState === "grace") {
      items.push({
        id: "plus",
        tone: "warn",
        titleKey: "overviewAttentionPlusGraceTitle",
        metaKey: "overviewAttentionPlusGraceMeta",
        actionKey: "overviewAttentionPlusAction",
        targetView: "plus",
        targetHash: "#plus",
      });
    } else if (entState === "on_hold" || entState === "billing_retry") {
      // A payment problem on a subscription the operator still wants. An expired
      // or canceled subscription is the operator's choice and raises nothing.
      items.push({
        id: "plus",
        tone: "warn",
        titleKey: "overviewAttentionPlusPaymentTitle",
        metaKey: "overviewAttentionPlusPaymentMeta",
        actionKey: "overviewAttentionPlusAction",
        targetView: "plus",
        targetHash: "#plus",
      });
    } else if (
      entState === "clock" ||
      entState === "unverified" ||
      // Plus switched off in Settings is intentional; only a paid runtime that
      // failed to start needs attention.
      (isPlusSubscribed(entState) && extState !== "active" && extState !== "disabled")
    ) {
      items.push({
        id: "plus",
        tone: "warn",
        titleKey: "overviewAttentionPlusUnavailableTitle",
        metaKey: "overviewAttentionPlusUnavailableMeta",
        actionKey: "overviewAttentionPlusAction",
        targetView: "plus",
        targetHash: "#plus",
      });
    }
  }

  // 4. Schedules whose last delivery failed
  if (Array.isArray(schedules)) {
    const failedCount = schedules.filter(
      (s) => s.lastDeliveryStatus === "failed" || Boolean(s.lastError),
    ).length;
    if (failedCount > 0) {
      items.push({
        id: "schedule_failed",
        tone: "danger",
        titleKey: "overviewAttentionScheduleFailedTitle",
        metaKey: "overviewAttentionScheduleFailedMeta",
        metaCount: failedCount,
        actionKey: "overviewAttentionScheduleFailedAction",
        targetView: "schedules",
        targetHash: "#schedules",
      });
    }
  }

  // 5. Rules whose last outcome failed (real execution failures).
  // Intentional pauses (automation switch off) raise nothing.
  if (reactions && Array.isArray(reactions.rules)) {
    const failedRules = reactions.rules.filter((rule) =>
      isReactionOutcomeFailure(rule.runtime?.lastCode),
    ).length;
    if (failedRules > 0) {
      items.push({
        id: "reactions_failed",
        tone: "danger",
        titleKey: "overviewAttentionReactionsFailedTitle",
        metaKey: "overviewAttentionReactionsFailedMeta",
        metaCount: failedRules,
        actionKey: "overviewAttentionReactionsAction",
        targetView: "reactions",
        targetHash: "#reactions",
      });
    }
  }

  return items;
}

// The four phone quick actions. Every one navigates to a real screen.
export function buildQuickActions(): OverviewQuickAction[] {
  return [
    { id: "pdf", labelKey: "pdfMerge", view: "pdf", hash: "#pdf" },
    { id: "stickers", labelKey: "overviewQuickStickers", view: "stickers", hash: "#stickers" },
    { id: "schedules", labelKey: "overviewQuickAutomation", view: "schedules", hash: "#schedules" },
    { id: "commands", labelKey: "navCommands", view: "commands", hash: "#commands" },
  ];
}

/** Real destinations: the screens in viewTitles, with quick-action labels as aliases. */
export function buildOverviewDestinations(
  viewTitles: Record<ViewTab, string>,
  quickActions: readonly { view: ViewTab; label: string }[],
): OverviewDestination[] {
  const aliases = new Map<ViewTab, string[]>();
  for (const action of quickActions) {
    const list = aliases.get(action.view) ?? [];
    if (action.label && !list.includes(action.label)) list.push(action.label);
    aliases.set(action.view, list);
  }
  return (Object.entries(viewTitles) as [ViewTab, string][]).map(([view, label]) => ({
    view,
    label,
    aliases: aliases.get(view) ?? [],
    hash: `#${view}`,
  }));
}

/** Pure case-insensitive search over translated destination names and aliases. */
export function filterOverviewDestinations(
  destinations: readonly OverviewDestination[],
  query: string,
): OverviewDestination[] {
  const needle = query.trim().toLocaleLowerCase();
  if (!needle) return [];
  return destinations.filter((dest) =>
    [dest.label, ...dest.aliases].some((name) => name.toLocaleLowerCase().includes(needle)),
  );
}

function scheduleTimestamp(item: ScheduleItem & { date?: string }): number | null {
  if (typeof item.scheduledTime === "number" && Number.isFinite(item.scheduledTime)) {
    return item.scheduledTime;
  }
  if (typeof item.date === "string" && item.date) {
    const parsed = Date.parse(item.date);
    if (Number.isFinite(parsed)) return parsed;
  }
  return null;
}

export function countActiveSchedules(
  schedules: readonly ScheduleItem[] | null | undefined,
): number {
  if (!Array.isArray(schedules)) return 0;
  return schedules.filter((item) => item && item.status === "active").length;
}

export function selectUpcomingSchedules(
  schedules: readonly ScheduleItem[] | null | undefined,
  limit = 3,
): ScheduleItem[] {
  if (!Array.isArray(schedules) || limit <= 0) return [];
  const active = schedules.filter((item) => item && item.status === "active");
  return [...active]
    .sort((a, b) => {
      const aTime = scheduleTimestamp(a);
      const bTime = scheduleTimestamp(b);
      if (aTime !== null && bTime !== null) return aTime - bTime;
      if (aTime !== null) return -1;
      if (bTime !== null) return 1;
      return (a.createdAt ?? 0) - (b.createdAt ?? 0);
    })
    .slice(0, limit);
}

export function countOpenTodos(rows: readonly TodoRowLike[] | null | undefined): number {
  if (!Array.isArray(rows)) return 0;
  let count = 0;
  for (const row of rows) {
    const tasks = row?.tasks;
    if (!Array.isArray(tasks)) continue;
    for (const item of tasks) {
      if (typeof item === "string") {
        if (item.trim()) count++;
      } else if (item && typeof item === "object") {
        const record = item as {
          text?: unknown;
          task?: unknown;
          title?: unknown;
          done?: unknown;
          completed?: unknown;
        };
        if (record.done === true || record.completed === true) continue;
        const raw = record.text ?? record.task ?? record.title;
        if (typeof raw === "string" && raw.trim()) count++;
      }
    }
  }
  return count;
}

export function selectOpenTodos(
  rows: readonly TodoRowLike[] | null | undefined,
  limit = 5,
): OpenTodoItem[] {
  if (!Array.isArray(rows) || limit <= 0) return [];
  const out: OpenTodoItem[] = [];
  for (let r = 0; r < rows.length && out.length < limit; r++) {
    const tasks = rows[r]?.tasks;
    if (!Array.isArray(tasks)) continue;
    for (let i = 0; i < tasks.length && out.length < limit; i++) {
      const item = tasks[i];
      if (typeof item === "string") {
        const text = item.trim();
        if (text) out.push({ id: `${r}-${i}`, text });
      } else if (item && typeof item === "object") {
        const record = item as {
          text?: unknown;
          task?: unknown;
          title?: unknown;
          done?: unknown;
          completed?: unknown;
        };
        if (record.done === true || record.completed === true) continue;
        const raw = record.text ?? record.task ?? record.title;
        const text = typeof raw === "string" ? raw.trim() : "";
        if (text) out.push({ id: `${r}-${i}`, text });
      }
    }
  }
  return out;
}
