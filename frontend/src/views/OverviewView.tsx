// file: frontend/src/views/OverviewView.tsx

import {
  AlertCircle,
  AlertTriangle,
  Calendar,
  CalendarPlus,
  CheckSquare,
  Clock,
  Command,
  Files,
  RefreshCw,
  SmilePlus,
  StickyNote,
  Terminal,
  Users,
  Wallet,
} from "lucide-react";
import type { FC, KeyboardEvent, MutableRefObject, ReactNode, RefObject } from "react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api } from "../api/client";
import type { ViewTab } from "../components/Sidebar";
import { useToast } from "../components/Toasts";
import {
  Badge,
  Button,
  Card,
  CodeText,
  EmptyState,
  IconButton,
  Input,
  LevixHomeScene,
  LinkButton,
  ListRow,
  LoadingState,
  RelativeTime,
  Section,
  StatTile,
  UserText,
} from "../components/ui";
import { useI18n } from "../context/I18nContext";
import { usePlusStatus } from "../hooks/usePlusStatus";
import type {
  DashboardStats,
  ReactionOverview,
  ScheduleItem,
  SessionStatus,
  SettingItem,
} from "../types";
import { cn } from "../utils/cn";
import { fill } from "../utils/fill";
import { userErrorMessage } from "../utils/userError";
import { ConnectedAccountCard } from "./ConnectedAccountCard";
import {
  buildAttentionItems,
  buildOverviewDestinations,
  buildQuickActions,
  countActiveSchedules,
  countOpenTodos,
  filterOverviewDestinations,
  type HomeDebtsSummary,
  type OpenTodoItem,
  type OverviewQuickAction,
  selectOpenTodos,
  selectUpcomingSchedules,
  summarizeHomeDebts,
  type TodoRowLike,
} from "./overview/overviewData";
import { formatMoney, isPhoneDisplay } from "./records/dataHelpers";

interface OverviewViewProps {
  status: SessionStatus | null;
  viewTitles: Record<ViewTab, string>;
  onNavigate: (view: ViewTab) => void;
}

const QUICK_ACTION_ICON = {
  pdf: <Files size={20} />,
  stickers: <SmilePlus size={20} />,
  schedules: <CalendarPlus size={20} />,
  commands: <Command size={20} />,
} as const;

const QUICK_ACTION_TINT = {
  pdf: "bg-selected text-brand-cyan",
  stickers: "bg-selected text-brand-purple",
  schedules: "bg-bg-soft text-ok",
  commands: "bg-bg-soft text-warn",
} as const;

const quickActionClass =
  "flex h-auto min-w-0 flex-col items-center justify-start gap-1.5 rounded-xl p-1 text-center text-xs";

function HomeGreeting({
  search,
  onSearchChange,
  onSearchKeyDown,
  onSelectDestination,
  searchRef,
  resultRefs,
  results,
  showResults,
}: {
  search: string;
  onSearchChange: (value: string) => void;
  onSearchKeyDown: (event: KeyboardEvent<HTMLInputElement>) => void;
  onSelectDestination: (view: ViewTab) => void;
  searchRef: RefObject<HTMLInputElement | null>;
  resultRefs: MutableRefObject<(HTMLAnchorElement | null)[]>;
  results: { view: ViewTab; label: string; hash: string }[];
  showResults: boolean;
}) {
  const { t, language } = useI18n();
  const [now, setNow] = useState(() => new Date());
  const hour = now.getHours();
  const greeting = hour < 12 ? t("goodMorning") : hour < 18 ? t("goodAfternoon") : t("goodEvening");

  useEffect(() => {
    const next = new Date(now);
    next.setHours(hour < 5 ? 5 : hour < 12 ? 12 : hour < 17 ? 17 : hour < 18 ? 18 : 24, 0, 0, 0);
    const timer = window.setTimeout(() => setNow(new Date()), next.getTime() - Date.now());
    return () => window.clearTimeout(timer);
  }, [now, hour]);

  return (
    <Card className="relative p-4 sm:flex sm:min-h-44 sm:items-center sm:p-6 md:p-8">
      <div className="pointer-events-none absolute inset-0 overflow-hidden rounded-2xl">
        <LevixHomeScene hour={hour} />
      </div>
      <div className="relative w-full min-w-0">
        <time
          className="text-xs font-semibold text-text-main sm:text-sm"
          dateTime={now.toISOString()}
        >
          {now.toLocaleDateString(language, { weekday: "long", month: "long", day: "numeric" })}
        </time>
        <h1 className="mt-1 text-2xl font-extrabold tracking-tight text-text-main lg:text-4xl">
          {greeting}
        </h1>
        <div className="relative mt-4 max-w-md">
          <Input
            ref={searchRef}
            type="search"
            value={search}
            onChange={(event) => onSearchChange(event.target.value)}
            onKeyDown={onSearchKeyDown}
            placeholder={t("overviewSearchPlaceholder")}
            aria-label={t("overviewSearchPlaceholder")}
          />
          {showResults && (
            <div className="absolute inset-x-0 top-full z-20 mt-1.5">
              {results.length > 0 ? (
                <ul className="flex max-h-56 flex-col divide-y divide-line-soft overflow-y-auto rounded-xl border border-line bg-panel-solid">
                  {results.map((dest, index) => (
                    <li key={dest.view}>
                      <LinkButton
                        ref={(node) => {
                          resultRefs.current[index] = node;
                        }}
                        variant="ghost"
                        href={dest.hash}
                        className="w-full justify-start rounded-none text-sm font-semibold"
                        onClick={(event) => {
                          event.preventDefault();
                          onSelectDestination(dest.view);
                        }}
                        onKeyDown={(event) => {
                          if (event.key === "ArrowDown" || event.key === "ArrowUp") {
                            event.preventDefault();
                            const step = event.key === "ArrowDown" ? 1 : -1;
                            const next = resultRefs.current[index + step];
                            if (next) next.focus();
                            else if (step < 0) searchRef.current?.focus();
                          } else if (event.key === "Escape") {
                            event.preventDefault();
                            onSearchChange("");
                            searchRef.current?.focus();
                          }
                        }}
                      >
                        {dest.label}
                      </LinkButton>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="rounded-xl border border-line bg-panel-solid px-3.5 py-2.5 text-sm text-muted">
                  {t("emptyMatches")}
                </p>
              )}
            </div>
          )}
        </div>
      </div>
    </Card>
  );
}

/** One column of Up next: eyebrow heading, total and flat rows directly on the page. */
function UpcomingGroup({
  title,
  total,
  children,
}: {
  title: string;
  total: number | null;
  children: ReactNode;
}) {
  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-center justify-between">
        <h3 className="text-xs font-bold uppercase tracking-wider text-faint">{title}</h3>
        {Boolean(total) && <Badge tone="neutral">{total}</Badge>}
      </div>
      {children}
    </div>
  );
}

export const OverviewView: FC<OverviewViewProps> = ({ status, viewTitles, onNavigate }) => {
  const { t, language } = useI18n();
  const { toast } = useToast();
  const { status: plusStatus, available: plusAvailable } = usePlusStatus();

  const [stats, setStats] = useState<(DashboardStats & { aiConfigured?: boolean }) | null>(null);
  const [settings, setSettings] = useState<SettingItem[] | null>(null);
  const [schedules, setSchedules] = useState<ScheduleItem[] | null>(null);
  const [reactions, setReactions] = useState<ReactionOverview | null>(null);
  const [openTodos, setOpenTodos] = useState<OpenTodoItem[]>([]);
  const [debtsSummary, setDebtsSummary] = useState<HomeDebtsSummary | null>(null);
  const [totalActiveSchedules, setTotalActiveSchedules] = useState<number | null>(null);
  const [totalOpenTodos, setTotalOpenTodos] = useState<number | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [starting, setStarting] = useState(false);
  const [search, setSearch] = useState("");
  const summaryGenerationRef = useRef(0);
  const searchRef = useRef<HTMLInputElement>(null);
  const resultRefs = useRef<(HTMLAnchorElement | null)[]>([]);

  const isStartable = Boolean(
    status && ["idle", "disconnected", "retry_exhausted", "error"].includes(status.state),
  );
  const isLinked = Boolean(status?.user?.id || status?.linked);
  const canQuickStart = isStartable && isLinked;

  const handleStart = async () => {
    if (!canQuickStart || starting) return;
    setStarting(true);
    try {
      await api.startSession();
      toast(t("starting"), "info");
    } catch (err: unknown) {
      toast(userErrorMessage(t, err, "sessionStartError"), "error");
    } finally {
      setStarting(false);
    }
  };

  // Fetch summaries once on mount and on explicit refresh.
  const loadSummaries = useCallback(
    async (isRefresh = false) => {
      const generation = ++summaryGenerationRef.current;
      if (isRefresh) setRefreshing(true);
      try {
        const [statsRes, settingsRes, schedulesRes, reactionsRes, todosRes, debtsRes] =
          await Promise.allSettled([
            api.getStats(),
            api.getSettings(),
            api.getSchedules(),
            api.getReactions(),
            api.get<{ todos?: TodoRowLike[] }>("/todos"),
            api.getDebts(),
          ]);

        if (summaryGenerationRef.current !== generation) return;

        if (statsRes.status === "fulfilled" && statsRes.value?.stats) {
          setStats(statsRes.value.stats);
        } else if (statsRes.status === "rejected") {
          toast(userErrorMessage(t, statsRes.reason, "overviewLoadError"), "error");
        }
        if (settingsRes.status === "fulfilled" && Array.isArray(settingsRes.value?.settings)) {
          setSettings(settingsRes.value.settings);
        }
        if (schedulesRes.status === "fulfilled" && Array.isArray(schedulesRes.value?.schedules)) {
          const allSchedules = schedulesRes.value.schedules;
          setTotalActiveSchedules(countActiveSchedules(allSchedules));
          const upcoming = selectUpcomingSchedules(allSchedules, 3);
          const failed = allSchedules.filter(
            (s) => s.lastDeliveryStatus === "failed" || Boolean(s.lastError),
          );
          const bounded = new Map<string, ScheduleItem>();
          for (const s of [...upcoming, ...failed]) {
            bounded.set(s.id, s);
          }
          setSchedules([...bounded.values()]);
        }
        if (reactionsRes.status === "fulfilled" && reactionsRes.value) {
          setReactions(reactionsRes.value);
        }
        if (todosRes.status === "fulfilled" && Array.isArray(todosRes.value?.todos)) {
          const allTodos = todosRes.value.todos;
          setTotalOpenTodos(countOpenTodos(allTodos));
          setOpenTodos(selectOpenTodos(allTodos, 5));
        }
        if (debtsRes.status === "fulfilled" && debtsRes.value) {
          setDebtsSummary(summarizeHomeDebts(debtsRes.value.debts, debtsRes.value.summary, 3));
        }
      } finally {
        if (summaryGenerationRef.current === generation) {
          setLoading(false);
          setRefreshing(false);
        }
      }
    },
    [t, toast],
  );

  useEffect(() => {
    void loadSummaries(false);
  }, [loadSummaries]);

  // Refetch summaries when the session becomes connected after not being connected (a reconnect),
  // not on every session state transition.
  const isConnected = Boolean(status?.connected || status?.state === "connected");
  const prevConnectedRef = useRef<boolean | null>(null);

  useEffect(() => {
    if (prevConnectedRef.current !== null) {
      if (!prevConnectedRef.current && isConnected) {
        void loadSummaries(false);
      }
    }
    prevConnectedRef.current = isConnected;
  }, [isConnected, loadSummaries]);

  const formatUptime = (seconds: number) => {
    const days = Math.floor(seconds / 86400);
    const hours = Math.floor((seconds % 86400) / 3600);
    const mins = Math.floor((seconds % 3600) / 60);
    if (days) return `${days} ${t("uptimeDayUnit")} ${hours} ${t("uptimeHourUnit")}`;
    if (hours) return `${hours} ${t("uptimeHourUnit")} ${mins} ${t("uptimeMinuteUnit")}`;
    return `${mins} ${t("uptimeMinuteUnit")}`;
  };

  const activeSchedulesCount = useMemo(() => {
    if (typeof totalActiveSchedules === "number") {
      return totalActiveSchedules;
    }
    if (Array.isArray(schedules)) {
      return schedules.filter((item) => item.status === "active").length;
    }
    return stats?.activeSchedules ?? 0;
  }, [totalActiveSchedules, schedules, stats?.activeSchedules]);

  const attentionItems = useMemo(
    () =>
      buildAttentionItems({
        status,
        settings,
        statsAiConfigured: stats?.aiConfigured ?? null,
        plusStatus,
        plusAvailable,
        schedules,
        reactions,
      }),
    [status, settings, stats?.aiConfigured, plusStatus, plusAvailable, schedules, reactions],
  );

  const quickActions = useMemo<OverviewQuickAction[]>(() => buildQuickActions(), []);
  const destinations = useMemo(
    () =>
      buildOverviewDestinations(
        viewTitles,
        quickActions.map((action) => ({ view: action.view, label: t(action.labelKey) })),
      ),
    [viewTitles, quickActions, t],
  );
  const searchResults = useMemo(
    () => filterOverviewDestinations(destinations, search),
    [destinations, search],
  );
  const showResults = search.trim().length > 0;

  const onSearchKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "Escape") {
      setSearch("");
    } else if (event.key === "ArrowDown" && searchResults.length > 0) {
      event.preventDefault();
      resultRefs.current[0]?.focus();
    }
  };

  const selectDestination = (view: ViewTab) => {
    setSearch("");
    onNavigate(view);
  };

  const upcomingSchedules = useMemo(() => selectUpcomingSchedules(schedules, 3), [schedules]);
  const hasUpcoming = upcomingSchedules.length > 0 || openTodos.length > 0;

  const resolveScheduleTarget = (item: ScheduleItem) => {
    if (item.targetNameSource === "none" || !item.targetLabel) {
      return item.targetKind === "group" ? t("recipientGroup") : t("recipientContact");
    }
    return item.targetLabel;
  };

  // What matters now first (live uptime + active schedules), then counts.
  // Every tile is tappable to its owning screen.
  const primaryStats = [
    {
      id: "uptime",
      label: t("uptime"),
      value: loading ? "—" : formatUptime(stats?.uptime || 0),
      icon: <Clock size={16} />,
      onClick: () => onNavigate("connection"),
    },
    {
      id: "schedules",
      label: t("activeSchedules"),
      value: loading ? "—" : activeSchedulesCount,
      icon: <Calendar size={16} />,
      onClick: () => onNavigate("schedules"),
    },
  ];

  const secondaryStats = [
    {
      id: "groups",
      label: t("totalGroups"),
      value: loading ? "—" : (stats?.totalGroups ?? 0),
      icon: <Users size={16} />,
      onClick: () => onNavigate("groups"),
    },
    {
      id: "commands",
      label: t("commandCount"),
      value: loading ? "—" : (stats?.commandCount ?? 0),
      icon: <Terminal size={16} />,
      onClick: () => onNavigate("commands"),
    },
    {
      id: "notes",
      label: t("notesTitle"),
      value: loading ? "—" : (stats?.totalNotes ?? 0),
      icon: <StickyNote size={16} />,
      onClick: () => onNavigate("notes"),
    },
  ];

  return (
    <div className="flex flex-col gap-5 sm:gap-6">
      <HomeGreeting
        search={search}
        onSearchChange={setSearch}
        onSearchKeyDown={onSearchKeyDown}
        onSelectDestination={selectDestination}
        searchRef={searchRef}
        resultRefs={resultRefs}
        results={searchResults}
        showResults={showResults}
      />

      <nav aria-label={t("shortcuts")} className="grid grid-cols-4 gap-2">
        {quickActions.map((action) => (
          <LinkButton
            key={action.id}
            href={action.hash}
            variant="ghost"
            className={quickActionClass}
          >
            <span
              aria-hidden
              className={cn(
                "flex size-11 items-center justify-center rounded-xl",
                QUICK_ACTION_TINT[action.id],
              )}
            >
              {QUICK_ACTION_ICON[action.id]}
            </span>
            <span className="text-center text-xs font-semibold leading-tight">
              {t(action.labelKey)}
            </span>
          </LinkButton>
        ))}
      </nav>

      {attentionItems.length > 0 && (
        <Section title={t("overviewNeedsAttentionTitle")}>
          <div className="flex flex-col">
            {attentionItems.map((item) => {
              const metaText =
                typeof item.metaCount === "number"
                  ? fill(t(item.metaKey), { n: item.metaCount })
                  : t(item.metaKey);
              return (
                <ListRow
                  key={item.id}
                  leading={
                    item.tone === "danger" ? (
                      <AlertCircle size={18} className="text-danger" />
                    ) : (
                      <AlertTriangle size={18} className="text-warn" />
                    )
                  }
                  title={t(item.titleKey)}
                  meta={metaText}
                  trailing={
                    <Button
                      variant="secondary"
                      size="sm"
                      onClick={() => onNavigate(item.targetView)}
                    >
                      {t(item.actionKey)}
                    </Button>
                  }
                />
              );
            })}
          </div>
        </Section>
      )}

      <ConnectedAccountCard
        status={status}
        variant="compact"
        onManage={() => onNavigate("connection")}
        onStart={canQuickStart ? handleStart : undefined}
        starting={starting}
      />

      <Section title={t("overviewUpcomingTitle")}>
        {hasUpcoming ? (
          <div className="grid grid-cols-1 gap-4 lg:grid-cols-2 lg:[&>:only-child]:col-span-2">
            {upcomingSchedules.length > 0 && (
              <UpcomingGroup
                title={t("overviewUpcomingSchedulesHeading")}
                total={totalActiveSchedules}
              >
                {upcomingSchedules.map((item) => {
                  const whenText = item.whenByLocale?.[language] || item.when;
                  const targetText = resolveScheduleTarget(item);
                  const isPhone =
                    item.targetNameSource === "phone" ||
                    targetText.startsWith("+") ||
                    /^\+?\d+$/.test(targetText);
                  return (
                    <ListRow
                      key={item.id}
                      leading={<Calendar size={16} className="text-brand-purple" />}
                      title={
                        <UserText lines={1}>
                          {item.message || item.media?.fileName || t("schedules")}
                        </UserText>
                      }
                      meta={
                        <span className="inline-flex min-w-0 items-center gap-1.5 text-xs text-muted">
                          {isPhone ? (
                            <CodeText className="text-xs text-muted">{targetText}</CodeText>
                          ) : (
                            <UserText lines={1}>{targetText}</UserText>
                          )}
                          <span aria-hidden="true">·</span>
                          <span>{whenText}</span>
                        </span>
                      }
                      onClick={() => onNavigate("schedules")}
                    />
                  );
                })}
              </UpcomingGroup>
            )}

            {openTodos.length > 0 && (
              <UpcomingGroup title={t("overviewOpenTodosHeading")} total={totalOpenTodos}>
                {openTodos.map((todo) => (
                  <ListRow
                    key={todo.id}
                    leading={<CheckSquare size={16} className="text-brand-cyan" />}
                    title={<UserText lines={2}>{todo.text}</UserText>}
                    onClick={() => onNavigate("todos")}
                  />
                ))}
              </UpcomingGroup>
            )}
          </div>
        ) : loading ? (
          <LoadingState text={t("loading")} className="py-6" />
        ) : totalActiveSchedules === null || totalOpenTodos === null ? (
          <EmptyState kind="error" className="py-6 sm:py-8" />
        ) : (
          <EmptyState
            visual="allclear"
            text={t("overviewUpcomingEmpty")}
            className="py-6 sm:py-8"
          />
        )}
      </Section>

      <Section
        title={t("overviewDebtsTitle")}
        actions={
          <Button variant="ghost" size="sm" onClick={() => onNavigate("debts")}>
            {t("overviewViewAll")}
          </Button>
        }
      >
        {loading && !debtsSummary ? (
          <LoadingState text={t("loading")} className="py-6" />
        ) : !debtsSummary ? (
          <EmptyState kind="error" className="py-6" />
        ) : debtsSummary.totals.length === 0 ? (
          <p className="text-sm text-muted">{t("overviewDebtsEmpty")}</p>
        ) : (
          <div className="flex flex-col gap-3">
            <div className="flex flex-wrap items-center gap-2">
              {debtsSummary.totals.map((entry) => (
                <Badge key={entry.currency} tone="warn">
                  <CodeText>{formatMoney(entry.total, entry.currency, language)}</CodeText>
                </Badge>
              ))}
            </div>
            {debtsSummary.latest.length > 0 && (
              <div className="flex flex-col">
                {debtsSummary.latest.map((debt) => {
                  const debtor = debt.debtorName;
                  const debtorIsPhone = isPhoneDisplay(debtor);
                  return (
                    <ListRow
                      key={debt.id}
                      leading={<Wallet size={16} className="text-warn" />}
                      title={
                        <CodeText>{formatMoney(debt.amount, debt.currency, language)}</CodeText>
                      }
                      meta={
                        <span className="inline-flex min-w-0 flex-wrap items-center gap-1.5 text-xs text-muted">
                          {debtor ? (
                            debtorIsPhone ? (
                              <CodeText className="text-xs text-muted">{debtor}</CodeText>
                            ) : (
                              <UserText lines={1}>{debtor}</UserText>
                            )
                          ) : (
                            <span>{t("recipientContact")}</span>
                          )}
                          {debt.description && (
                            <>
                              <span aria-hidden="true">·</span>
                              <UserText lines={1}>{debt.description}</UserText>
                            </>
                          )}
                          {debt.createdAt !== null && (
                            <>
                              <span aria-hidden="true">·</span>
                              <RelativeTime value={debt.createdAt} />
                            </>
                          )}
                        </span>
                      }
                      onClick={() => onNavigate("debts")}
                    />
                  );
                })}
              </div>
            )}
          </div>
        )}
      </Section>

      <Section
        title={t("overviewStatsTitle")}
        actions={
          <IconButton
            label={t("overviewRefresh")}
            icon={<RefreshCw size={16} className={refreshing ? "animate-spin" : undefined} />}
            onClick={() => void loadSummaries(true)}
            disabled={loading || refreshing}
          />
        }
      >
        <div data-tour="overview-stats" className="flex flex-col gap-2.5">
          <div className="grid grid-cols-2 gap-2.5">
            {primaryStats.map((row) => (
              <StatTile
                key={row.id}
                label={row.label}
                value={row.value}
                icon={row.icon}
                onClick={row.onClick}
              />
            ))}
          </div>
          <div className="grid grid-cols-3 gap-2 sm:gap-2.5">
            {secondaryStats.map((row) => (
              <StatTile
                key={row.id}
                variant="raised"
                className="p-2.5 sm:p-3.5"
                label={row.label}
                value={row.value}
                icon={row.icon}
                onClick={row.onClick}
              />
            ))}
          </div>
        </div>
      </Section>
    </div>
  );
};
