import { userErrorMessage } from "../../utils/userError";
import { CircleHelp, Pencil, Plus, RotateCcw, SmilePlus, Trash2 } from "lucide-react";
import type React from "react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api } from "../../api/client";
import { useToast } from "../../components/Toasts";
import {
  Badge,
  Button,
  Callout,
  Card,
  CodeText,
  ConfirmDialog,
  EmptyState,
  FilterButton,
  InfoTip,
  MenuItem,
  OverflowMenu,
  PageHeader,
  Pagination,
  RadioGroup,
  RelativeTime,
  SaveField,
  Select,
  Skeleton,
  SortMenu,
  StatusPill,
  Toggle,
  Toolbar,
  UserText,
  usePagination,
  useSavedValue,
} from "../../components/ui";
import { useI18n } from "../../context/I18nContext";
import type {
  ReactionOverview,
  ReactionCommandSpec,
  ReactionRule,
  ReactionSenderMode,
} from "../../types";
import { fill } from "../../utils/fill";
import {
  DEFAULT_REACTION_COMMANDS,
  EMPTY_REACTION_FILTERS,
  activeFilterCount,
  createAutomationWriter,
  displayRuleMeta,
  formatCommandToken,
  isRawJid,
  reactionApiCode,
  reactionOutcomeKey,
  readLimits,
  ruleChatLabel,
  ruleMatchesFilters,
  shouldShowAutomationOffCallout,
  sortReactionRules,
  statusTone,
  type ReactionFilters,
  type ReactionSort,
} from "../../utils/reactionRules";
import { ReactionRuleEditor } from "./ReactionRuleEditor";

type TFn = (key: string) => string;
type RefreshOutcome = "discarded" | "failed";
type AutomationSnapshot = { automation?: { enabled?: boolean; revision?: string } };

function failureMessage(t: TFn, err: unknown, fallbackKey: string): string {
  const code = reactionApiCode(err);
  if (code === "REACTION_RULE_INVALID") return t("reactionErrorRuleInvalid");
  if (code === "REACTION_RULE_MISSING") return t("reactionErrorRuleMissing");
  if (code === "REACTION_RULE_CHANGED") return t("reactionErrorRuleChanged");
  if (code === "REACTION_SWITCH_INVALID") return t("reactionErrorSwitchInvalid");
  if (code === "INTERNAL") return t("reactionErrorInternal");
  return userErrorMessage(t, err, fallbackKey);
}

function statusCopy(t: TFn, code: string): { label: string; hint: string } {
  switch (code) {
    case "READY":
      return { label: t("reactionStatusReady"), hint: t("reactionStatusReadyHint") };
    case "AUTOMATION_OFF":
      return {
        label: t("reactionStatusAutomationOff"),
        hint: t("reactionStatusAutomationOffHint"),
      };
    case "RULE_OFF":
      return { label: t("reactionStatusRuleOff"), hint: t("reactionStatusRuleOffHint") };
    case "RULE_INVALID":
      return { label: t("reactionStatusRuleInvalid"), hint: t("reactionStatusRuleInvalidHint") };
    case "NOT_CONNECTED":
      return { label: t("reactionStatusNotConnected"), hint: t("reactionStatusNotConnectedHint") };
    case "ACTION_DISABLED":
      return {
        label: t("reactionStatusActionDisabled"),
        hint: t("reactionStatusActionDisabledHint"),
      };
    case "STT_DISABLED":
      return { label: t("reactionStatusSttDisabled"), hint: t("reactionStatusSttDisabledHint") };
    case "STT_KEY_MISSING":
      return {
        label: t("reactionStatusSttKeyMissing"),
        hint: t("reactionStatusSttKeyMissingHint"),
      };
    case "OWNER_NOT_LINKED":
      return {
        label: t("reactionStatusOwnerNotLinked"),
        hint: t("reactionStatusOwnerNotLinkedHint"),
      };
    case "CANDIDATE_LIMIT":
      return {
        label: t("reactionStatusCandidateLimit"),
        hint: t("reactionStatusCandidateLimitHint"),
      };
    default:
      return { label: t("reactionStatusUnknown"), hint: t("reactionStatusUnknown") };
  }
}

function outcomeLabel(t: TFn, code: string | null | undefined): string {
  return t(reactionOutcomeKey(code));
}

function latestLabel(t: TFn, latest: ReactionOverview["latest"]): string {
  if (!latest) return t("reactionWaiting");
  switch (latest.reason ?? latest.code) {
    case "emoji":
      return t("reactionMissEmoji");
    case "transition":
      return t("reactionMissTransition");
    case "transition_change":
      return t("reactionMissChange");
    case "transition_remove":
      return t("reactionMissRemove");
    case "message_type":
      return t("reactionMissType");
    case "sender":
      return t("reactionMissSender");
    case "linked_messages":
      return t("reactionMissLinked");
    case "before_connection":
      return t("reactionMissConnection");
    case "before_activation":
    case "arrival_before_activation":
      return t("reactionMissActivation");
    case "clock_unverified":
      return t("reactionMissTime");
    case "arrival_unknown":
    case "arrival_ambiguous":
    case "REACTION_NOT_LIVE":
      return t("reactionMissLive");
    case "REACTION_ORIGINAL_UNAVAILABLE":
    case "REACTION_INVALIDATED":
      return t("reactionMissOriginal");
    case "unsupported":
      return t("reactionOutcomeReactionCommandUnsupported");
    case "config_changed":
      return t("reactionErrorRuleChanged");
    default:
      return outcomeLabel(t, latest.code);
  }
}

function destinationLabel(t: TFn, mode: string): string {
  if (mode === "owner_private") return t("reactionDestOwner");
  if (mode === "same_chat") return t("reactionDestSame");
  return "?";
}

function senderModeLabel(t: TFn, mode: ReactionSenderMode): string {
  switch (mode) {
    case "any":
      return t("reactionRoleEveryone");
    case "owner_group_admin":
      return t("reactionRoleOwnerGroupAdmin");
    case "owner":
      return t("reactionRoleOwnerOnly");
    case "group_admin":
      return t("reactionRoleGroupAdminOnly");
    case "selected":
      return t("reactionRoleSelected");
    case "custom":
      return t("reactionRoleCustom");
  }
}

function fallbackChatLabel(t: TFn, chatJid: string): string {
  return chatJid.endsWith("@g.us") ? t("recipientUnnamedGroup") : t("recipientUnknownContact");
}

function scopeLabel(t: TFn, rule: ReactionRule, names: ReadonlyMap<string, string>): string {
  if (rule.scope === "all") return t("reactionAllChats");
  if (rule.chatJids?.length > 1) return fill(t("reactionChatCount"), { n: rule.chatJids.length });
  return ruleChatLabel(rule, names, fallbackChatLabel(t, rule.chatJid));
}

function ruleTitle(t: TFn, rule: ReactionRule, names: ReadonlyMap<string, string>): string {
  const meta = displayRuleMeta(rule);
  const chat = scopeLabel(t, rule, names);
  return `${meta.emoji} ${chat}`.trim();
}

export const ReactionRulesView: React.FC = () => {
  const { t: tKey, language } = useI18n();
  const t = tKey as TFn;
  const { toast } = useToast();
  const [rules, setRules] = useState<ReactionRule[]>([]);
  const [commands, setCommands] =
    useState<readonly ReactionCommandSpec[]>(DEFAULT_REACTION_COMMANDS);
  const [prefix, setPrefix] = useState("!");
  const [automation, setAutomation] = useState(false);
  const [windowMinutes, setWindowMinutes] = useState(30);
  const recovery = useSavedValue(windowMinutes);
  const [automationBusy, setAutomationBusy] = useState(false);
  const [connected, setConnected] = useState(true);
  const [ownerLinked, setOwnerLinked] = useState(false);
  const [latest, setLatest] = useState<ReactionOverview["latest"]>(null);
  const [limitsText, setLimitsText] = useState("");
  const [names, setNames] = useState<ReadonlyMap<string, string>>(() => new Map());
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [reloadToken, setReloadToken] = useState(0);
  const [sort, setSort] = useState<ReactionSort>("priority");
  const [filters, setFilters] = useState<ReactionFilters>(EMPTY_REACTION_FILTERS);
  const [editorOpen, setEditorOpen] = useState(false);
  const [editing, setEditing] = useState<ReactionRule | null>(null);
  const [pendingDelete, setPendingDelete] = useState<ReactionRule | null>(null);
  const [deleting, setDeleting] = useState(false);
  const inflight = useRef(new Set<string>());
  const [toggling, setToggling] = useState<ReadonlySet<string>>(() => new Set());
  const listSeq = useRef(0);
  const appliedSeq = useRef(0);
  const alive = useRef(true);
  const written = useRef(0);
  const automationRevision = useRef("0");
  const refreshRef = useRef<() => Promise<AutomationSnapshot | RefreshOutcome>>(
    async () => "discarded",
  );
  const tRef = useRef(t);
  const toastRef = useRef(toast);
  tRef.current = t;
  toastRef.current = toast;

  const rememberRecipient = useCallback((jid: string, label: string) => {
    if (!jid || !label || isRawJid(label)) return;
    setNames((prev) => {
      if (prev.get(jid) === label) return prev;
      const next = new Map(prev);
      next.set(jid, label);
      return next;
    });
  }, []);

  const applyOverview = useCallback(
    (res: {
      automation?: Partial<ReactionOverview["automation"]>;
      connection?: { connected?: boolean };
      owner?: { linked?: boolean };
      latest?: ReactionOverview["latest"];
      limits?: unknown;
      rules?: ReactionRule[];
    }) => {
      const nextRevision = res.automation?.revision;
      if (typeof nextRevision === "string" && nextRevision) {
        automationRevision.current = nextRevision;
      }
      setAutomation(Boolean(res.automation?.enabled));
      setWindowMinutes(res.automation?.windowMinutes ?? 30);
      setConnected(Boolean(res.connection?.connected));
      setOwnerLinked(Boolean(res.owner?.linked));
      setLatest(res.latest ?? null);
      const limits = readLimits(res.limits);
      setLimitsText(
        fill(t("reactionLimits"), {
          perReactor: limits.perReactor,
          perChat: limits.perChat,
          perRule: limits.perRule,
          windowSeconds: Math.max(1, Math.round(limits.windowMs / 1000)),
          globalJobs: limits.globalJobs,
          candidateLimit: limits.candidateLimit,
        }),
      );
      const next = res.rules ?? [];
      setRules((prev) =>
        next.map((rule) => {
          if (!inflight.current.has(rule.id)) return rule;
          const local = prev.find((item) => item.id === rule.id);
          return local ? { ...rule, enabled: local.enabled } : rule;
        }),
      );
      appliedSeq.current += 1;
    },
    [t],
  );

  useEffect(() => {
    const token = ++listSeq.current;
    const seenWritten = written.current;
    void reloadToken;
    setLoading(true);
    api
      .getReactions()
      .then((res) => {
        if (!alive.current || listSeq.current !== token) return;
        applyOverview(res);
        setError(null);
        if (written.current === seenWritten) return;
        setLoading(false);
        void refreshRef.current();
      })
      .catch((err) => {
        if (!alive.current || listSeq.current !== token) return;
        const message = failureMessage(t, err, "reactionLoadFailed");
        setError(message);
        toast(message, "error");
      })
      .finally(() => {
        if (alive.current && listSeq.current === token) setLoading(false);
      });
    return () => {
      listSeq.current += 1;
    };
  }, [reloadToken, t, toast, applyOverview]);

  useEffect(() => {
    let cancelled = false;
    api
      .get<{ success: boolean; commands?: ReactionCommandSpec[] }>(
        `/reactions/commands?lang=${encodeURIComponent(language)}`,
      )
      .then((res) => {
        if (cancelled) return;
        if (Array.isArray(res.commands) && res.commands.length > 0) {
          setCommands(res.commands);
        }
      })
      .catch((err) => {
        if (!cancelled) toast(failureMessage(t, err, "reactionCommandsLoadFailed"), "error");
      });
    api
      .getCommands()
      .then((res) => {
        if (cancelled) return;
        if (typeof res.prefix === "string" && res.prefix.trim()) {
          setPrefix(res.prefix.trim());
        }
      })
      .catch(() => {
        // Default prefix "!" remains active if commands metadata fails.
      });
    return () => {
      cancelled = true;
    };
  }, [language, t, toast]);

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  const refresh = useCallback(async (): Promise<AutomationSnapshot | RefreshOutcome> => {
    const token = ++listSeq.current;
    const seen = written.current;
    try {
      const res = await api.getReactions();
      if (!alive.current || listSeq.current !== token || written.current !== seen)
        return "discarded";
      applyOverview(res);
      setError(null);
      return res;
    } catch {
      // A background refresh must not toast or replace the list with an error.
      if (!alive.current || listSeq.current !== token || written.current !== seen)
        return "discarded";
      return "failed";
    }
  }, [applyOverview]);
  refreshRef.current = refresh;

  const toggleAutomation = useMemo(
    () =>
      createAutomationWriter({
        send: (enabled, revision) => api.setReactionAutomation(enabled, revision),
        revision: () => automationRevision.current,
        remember: (revision) => {
          automationRevision.current = revision;
        },
        reconcile: () => refreshRef.current(),
        show: (enabled) => setAutomation(enabled),
        busy: (pending) => setAutomationBusy(pending),
        failed: (err) => {
          const tNow = tRef.current;
          toastRef.current(failureMessage(tNow, err, "reactionSwitchFailed"), "error");
        },
        conflict: () => {
          toastRef.current(tRef.current("reactionAutomationChanged"), "warning");
        },
        alive: () => alive.current,
        written: () => {
          written.current += 1;
        },
      }),
    [],
  );

  useEffect(() => {
    if (loading) return;
    const pull = () => {
      if (document.visibilityState === "hidden") return;
      void refresh();
    };
    window.addEventListener("focus", pull);
    document.addEventListener("visibilitychange", pull);
    const timer = window.setInterval(pull, 30_000);
    return () => {
      window.removeEventListener("focus", pull);
      document.removeEventListener("visibilitychange", pull);
      window.clearInterval(timer);
    };
  }, [loading, refresh]);

  useEffect(() => {
    let cancelled = false;
    api
      .getRecipients()
      .then((res) => {
        if (cancelled) return;
        const map = new Map<string, string>();
        for (const item of res.recipients) {
          if (item.name && !isRawJid(item.name)) map.set(item.id, item.name);
        }
        setNames(map);
      })
      .catch((err) => {
        if (!cancelled) toast(failureMessage(t, err, "reactionRecipientsFailed"), "error");
      });
    return () => {
      cancelled = true;
    };
  }, [t, toast]);

  const filterActionOptions = useMemo(() => {
    const seen = new Set<string>(["stt", "ping"]);
    for (const rule of rules) {
      const meta = displayRuleMeta(rule);
      if (meta.action) seen.add(meta.action);
    }
    return [
      { value: "any", label: t("reactionStatusAny") },
      ...[...seen].map((actionKey) => ({
        value: actionKey,
        label:
          actionKey === "stt"
            ? t("reactionActionStt")
            : actionKey === "ping"
              ? t("reactionActionPing")
              : formatCommandToken(actionKey, prefix),
      })),
    ];
  }, [rules, prefix, t]);

  const visible = useMemo(
    () =>
      sortReactionRules(
        rules.filter((rule) => ruleMatchesFilters(rule, filters)),
        sort,
        language,
      ),
    [rules, filters, sort, language],
  );

  const resetKey = `${sort}|${filters.status}|${filters.action}`;
  const { page, pageCount, pageItems, setPage, total } = usePagination(visible, 20, resetKey);

  const editorRule = editing ? (rules.find((rule) => rule.id === editing.id) ?? editing) : null;

  const handleConflict = async () => {
    toast(t("reactionErrorRuleChanged"), "warning");
    setPendingDelete(null);
    await refresh();
  };

  const toggleRule = async (rule: ReactionRule, enabled: boolean) => {
    if (inflight.current.has(rule.id)) return;
    written.current += 1;
    const startedWritten = written.current;
    const startedApplied = appliedSeq.current;
    const previous = rule.enabled;
    inflight.current.add(rule.id);
    setToggling((prev) => {
      const next = new Set(prev);
      next.add(rule.id);
      return next;
    });
    setRules((list) => list.map((item) => (item.id === rule.id ? { ...item, enabled } : item)));
    try {
      const res = await api.setReactionRuleEnabled(rule.id, { revision: rule.revision, enabled });
      setLatest(null);
      setRules((list) => list.map((item) => (item.id === rule.id ? res.rule : item)));
    } catch (err) {
      inflight.current.delete(rule.id);
      const outcome = await refresh();
      if (
        outcome === "failed" &&
        written.current === startedWritten &&
        appliedSeq.current === startedApplied
      ) {
        setRules((list) =>
          list.map((item) => (item.id === rule.id ? { ...item, enabled: previous } : item)),
        );
      }
      if (reactionApiCode(err) === "REACTION_RULE_CHANGED") {
        toast(t("reactionErrorRuleChanged"), "warning");
      } else {
        toast(failureMessage(t, err, "reactionToggleFailed"), "error");
      }
    } finally {
      written.current += 1;
      inflight.current.delete(rule.id);
      setToggling((prev) => {
        if (!prev.has(rule.id)) return prev;
        const next = new Set(prev);
        next.delete(rule.id);
        return next;
      });
    }
  };

  const removeRule = async () => {
    if (!pendingDelete) return;
    written.current += 1;
    setDeleting(true);
    try {
      await api.deleteReactionRule(pendingDelete.id, pendingDelete.revision);
      setRules((list) => list.filter((item) => item.id !== pendingDelete.id));
      toast(t("reactionDeleted"), "success");
      setPendingDelete(null);
    } catch (err) {
      if (reactionApiCode(err) === "REACTION_RULE_CHANGED") {
        toast(t("reactionErrorRuleChanged"), "warning");
        setPendingDelete(null);
        await refresh();
      } else {
        toast(failureMessage(t, err, "ruleDeleteError"), "error");
      }
    } finally {
      written.current += 1;
      setDeleting(false);
    }
  };

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        icon={<SmilePlus size={24} />}
        title={t("reaction")}
        description={t("reactionSubtitle")}
        actions={
          rules.length > 0 ? (
            <Button
              variant="primary"
              icon={<Plus size={16} />}
              onClick={() => {
                setEditing(null);
                setEditorOpen(true);
              }}
            >
              {t("reactionNew")}
            </Button>
          ) : undefined
        }
      />

      {!loading && (
        <Card className="flex flex-col gap-3">
          <Toggle
            checked={automation}
            aria-busy={automationBusy}
            onChange={(enabled) => void toggleAutomation(enabled, automation)}
            label={t("reactionAutomation")}
            description={t("reactionAutomationHint")}
          />
          <SaveField
            label={t("recoveryWindow")}
            description={t("recoveryWindowHint")}
            htmlFor="recovery-window"
            dirty={recovery.dirty && !automationBusy}
            saving={recovery.status === "saving"}
            justSaved={recovery.status === "saved"}
            error={recovery.error}
            onSave={() => recovery.save(async (minutes) => {
              try {
                const res = await api.setRecoveryWindow(minutes, automationRevision.current);
                written.current += 1;
                automationRevision.current = res.automation.revision;
                setWindowMinutes(res.automation.windowMinutes);
              } catch (err) {
                await refresh();
                throw err;
              }
            })}
            onRevert={recovery.revert}
            saveLabel={t("save")}
            savedLabel={t("saved")}
          >
            <Select
              id="recovery-window"
              disabled={automationBusy || recovery.status === "saving"}
              value={recovery.value}
              onChange={(event) => recovery.setValue(Number(event.target.value))}
            >
              {[5, 10, 30, 60].map((minutes) => (
                <option key={minutes} value={minutes}>{minutes}</option>
              ))}
            </Select>
          </SaveField>
          {limitsText ? <p className="text-xs text-muted">{limitsText}</p> : null}
          {automation && connected && rules.some((rule) => rule.enabled) && (
            <div className="flex items-center justify-between gap-3">
              <div role="status" className="flex flex-col gap-1 text-sm">
                <div className="flex flex-wrap items-center gap-2">
                  <strong>{t("reactionLatest")}</strong>
                  {latest && <RelativeTime value={latest.at} className="text-xs text-muted" />}
                </div>
                <span>{latestLabel(t, latest)}</span>
              </div>
              <Button
                variant="secondary"
                icon={<RotateCcw size={16} />}
                onClick={async () => {
                  if ((await refresh()) === "failed") toast(t("reactionLoadFailed"), "error");
                }}
              >
                {t("refresh")}
              </Button>
            </div>
          )}
          {!connected && (
            <div className="flex items-center gap-1.5">
              <Badge tone="warn">{t("reactionStatusNotConnected")}</Badge>
              <InfoTip
                label={t("reactionStatusNotConnected")}
                content={t("reactionStatusNotConnectedHint")}
              >
                <CircleHelp size={16} />
              </InfoTip>
            </div>
          )}
        </Card>
      )}

      {!loading && shouldShowAutomationOffCallout(automation, rules) && (
        <Callout tone="warn" title={t("reactionAutomationOffCalloutTitle")}>
          {t("reactionAutomationOffCalloutBody")}
        </Callout>
      )}

      <div className="flex flex-col gap-3">
        {!loading && !error && rules.length > 0 && (
          <Toolbar>
            <SortMenu
              label={t("reactionSort")}
              value={sort}
              onChange={setSort}
              options={[
                { value: "priority", label: t("reactionSortPriority") },
                { value: "chat", label: t("reactionSortChat") },
                { value: "recent", label: t("reactionSortRecent") },
              ]}
            />
            <FilterButton
              label={t("reactionFilter")}
              resetLabel={t("reactionReset")}
              activeCount={activeFilterCount(filters)}
              onReset={() => setFilters(EMPTY_REACTION_FILTERS)}
            >
              <RadioGroup
                label={t("reactionFilterStatus")}
                name="rx-status"
                value={filters.status}
                onChange={(status) => setFilters((prev) => ({ ...prev, status }))}
                options={[
                  { value: "any", label: t("reactionStatusAny") },
                  { value: "ready", label: t("reactionFilterReady") },
                  { value: "off", label: t("reactionFilterOff") },
                  { value: "attention", label: t("reactionFilterAttention") },
                ]}
              />
              <RadioGroup
                label={t("reactionFilterAction")}
                name="rx-action"
                value={filters.action}
                onChange={(action) => setFilters((prev) => ({ ...prev, action }))}
                options={filterActionOptions}
              />
            </FilterButton>
          </Toolbar>
        )}

        {loading && (
          <div className="grid grid-cols-1 gap-3 md:grid-cols-2" aria-busy="true">
            {["s1", "s2", "s3", "s4"].map((id) => (
              <Card key={id} className="flex flex-col gap-3">
                <Skeleton className="h-5 w-40" />
                <Skeleton className="h-6 w-full" />
                <Skeleton className="h-8 w-24" />
              </Card>
            ))}
          </div>
        )}

        {!loading && error && rules.length === 0 && (
          <EmptyState
            kind="error"
            icon={<SmilePlus size={28} />}
            description={error}
            action={
              <Button
                variant="secondary"
                icon={<RotateCcw size={16} />}
                onClick={() => setReloadToken((value) => value + 1)}
              >
                {t("reactionRetry")}
              </Button>
            }
          />
        )}

        {!loading && !error && rules.length === 0 && (
          <EmptyState
            kind="empty"
            icon={<SmilePlus size={28} />}
            title={t("reactionEmptyTitle")}
            description={t("reactionEmptyBody")}
            action={
              <Button
                variant="primary"
                icon={<Plus size={16} />}
                onClick={() => {
                  setEditing(null);
                  setEditorOpen(true);
                }}
              >
                {t("reactionNew")}
              </Button>
            }
          />
        )}

        {!loading && !error && rules.length > 0 && visible.length === 0 && (
          <EmptyState
            kind="no-results"
            title={t("reactionNoResults")}
            action={
              <Button variant="secondary" onClick={() => setFilters(EMPTY_REACTION_FILTERS)}>
                {t("reactionClearFilters")}
              </Button>
            }
          />
        )}

        {!loading && !error && visible.length > 0 && (
          <>
            <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
              {pageItems.map((rule) => {
                const statuses = Array.isArray(rule.statuses) ? (rule.statuses as string[]) : [];
                const lastCode = rule.runtime?.lastCode ?? null;
                const lastAt = rule.runtime?.lastAt ?? null;
                const meta = displayRuleMeta(rule);
                const commandToken = formatCommandToken(meta.action, prefix);
                const chatTitle = scopeLabel(t, rule, names);
                const overlaps = Array.isArray(rule.overlaps) ? rule.overlaps : [];
                return (
                  <Card key={rule.id} className="flex flex-col gap-3">
                    <div className="flex items-start gap-2">
                      <span className="text-2xl leading-none" aria-hidden>
                        {meta.emoji}
                      </span>
                      <UserText as="strong" className="min-w-0 flex-1 text-sm font-bold">
                        {chatTitle}
                      </UserText>
                      <Toggle
                        checked={rule.enabled}
                        disabled={toggling.has(rule.id)}
                        aria-label={t("reactionEnabled")}
                        onChange={(enabled) => void toggleRule(rule, enabled)}
                      />
                      <OverflowMenu label={t("reactionMore")}>
                        <MenuItem
                          icon={<Pencil size={16} />}
                          onSelect={() => {
                            setEditing(rule);
                            setEditorOpen(true);
                          }}
                        >
                          {t("reactionEdit")}
                        </MenuItem>
                        <MenuItem
                          danger
                          icon={<Trash2 size={16} />}
                          onSelect={() => setPendingDelete(rule)}
                        >
                          {t("reactionDelete")}
                        </MenuItem>
                      </OverflowMenu>
                    </div>

                    <div className="flex flex-wrap gap-1.5">
                      <Badge>{commandToken ? <CodeText>{commandToken}</CodeText> : "?"}</Badge>
                      <Badge>{destinationLabel(t, meta.destination)}</Badge>
                      <Badge>{senderModeLabel(t, meta.senderMode)}</Badge>
                      <Badge>{fill(t("reactionPriorityBadge"), { n: rule.priority })}</Badge>
                    </div>

                    {statuses.length > 0 && (
                      <div className="flex flex-wrap items-center gap-1.5">
                        {statuses.map((code) => {
                          const copy = statusCopy(t, code);
                          return (
                            <span key={code} className="inline-flex items-center gap-0.5">
                              <StatusPill tone={statusTone(code)}>{copy.label}</StatusPill>
                              <InfoTip label={copy.label} content={copy.hint}>
                                <CircleHelp size={16} />
                              </InfoTip>
                            </span>
                          );
                        })}
                      </div>
                    )}

                    {overlaps.length > 0 && (
                      <p className="text-xs text-muted">
                        {fill(t("reactionOverlaps"), { n: overlaps.length })}
                      </p>
                    )}

                    <p className="text-xs text-muted">
                      {lastCode ? (
                        <>
                          {t("reactionLastOutcome")} {outcomeLabel(t, lastCode)}
                          {lastAt ? (
                            <>
                              {" "}
                              <RelativeTime value={lastAt} className="text-xs text-muted" />
                            </>
                          ) : null}
                        </>
                      ) : (
                        t("reactionNeverRan")
                      )}
                    </p>
                  </Card>
                );
              })}
            </div>
            <Pagination page={page} pageCount={pageCount} total={total} onPageChange={setPage} />
          </>
        )}
      </div>

      <ReactionRuleEditor
        open={editorOpen}
        rule={editorRule}
        names={names}
        commands={commands}
        prefix={prefix}
        ownerLinked={ownerLinked}
        onRememberRecipient={rememberRecipient}
        onClose={() => setEditorOpen(false)}
        onConflict={() => void handleConflict()}
        onSaved={(rule, edited) => {
          written.current += 1;
          setRules((list) => {
            const index = list.findIndex((item) => item.id === rule.id);
            if (index === -1) return [rule, ...list];
            const next = list.slice();
            next[index] = rule;
            return next;
          });
          toast(edited ? t("reactionEditedOff") : t("reactionCreated"), "success");
          setEditorOpen(false);
        }}
      />

      <ConfirmDialog
        isOpen={pendingDelete !== null}
        onClose={() => setPendingDelete(null)}
        onConfirm={() => void removeRule()}
        title={t("reactionDeleteTitle")}
        description={
          <span dir="auto">
            {fill(t("reactionDeleteBody"), {
              name: pendingDelete ? ruleTitle(t, pendingDelete, names) : "",
            })}
          </span>
        }
        confirmLabel={t("reactionDelete")}
        cancelLabel={t("reactionCancel")}
        loading={deleting}
      />
    </div>
  );
};
