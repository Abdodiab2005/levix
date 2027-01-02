import { userErrorMessage } from "../utils/userError";
// file: frontend/src/views/GroupsView.tsx

import { Eraser, RotateCcw, ShieldAlert, Undo2, Users, UserX } from "lucide-react";
import type React from "react";
import { cloneElement, useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { api } from "../api/client";
import { useToast } from "../components/Toasts";
import {
  Avatar,
  Badge,
  Button,
  Callout,
  CardGridSkeleton,
  Checkbox,
  CodeText,
  ConfirmDialog,
  Dialog,
  Disclosure,
  EmptyState,
  Field,
  FilterButton,
  FormActions,
  Input,
  ListRow,
  MenuItem,
  MenuSeparator,
  OverflowMenu,
  PageHeader,
  Pagination,
  RadioGroup,
  RelativeTime,
  SearchList,
  Section,
  Select,
  SortMenu,
  Textarea,
  Toggle,
  UserText,
  useDirtyForm,
  usePagination,
} from "../components/ui";
import { useI18n } from "../context/I18nContext";
import { pickLocalized } from "../i18n/locale";
import type { MessageKey } from "../i18n/translations";
import type {
  CommandItem,
  FlaggedMember,
  GroupItem,
  ModerationPolicy,
  ModerationPolicyFieldError,
  ModerationPolicyVisibility,
} from "../types";
import { fill } from "../utils/fill";
import {
  buildWarningsExplanation,
  describePresetPolicy,
  formatGroupMembers,
  type ModerationActionCode,
  moderationActionKey,
  moderationActionTone,
  parseWhatsAppMarkdown,
  shouldWarnPresetReplace,
} from "../utils/moderationText";
import { CommandStatusBadge } from "./commands/CommandDetails";
import { useCommandLabels } from "./commands/shared";

type Tri = "any" | "on" | "off";
type MediaFilter = "any" | "none" | "block_all" | "custom";
type TFn = (key: string) => string;

/** Every schema default; a group with no policy behaves exactly like this. */
const DEFAULT_POLICY: ModerationPolicy = {
  mode: "simple",
  limit: 3,
  limitAction: "KICK",
  features: { antilink: null, media: null, antiforward: "DELETE", forbidden: null, antispam: null },
  hitMerge: "max",
  weights: { antilink: 1, media: 1, antiforward: 1, forbidden: 1, antispam: 1, manual: 1 },
  flagAt: 3,
  kickAt: 5,
  decay: { mode: "off", days: 30 },
  membership: "clear",
  flag: {
    notify: "group",
    mentionAdmins: true,
    cooldownMinutes: 0,
    whileFlagged: "record",
    escalateAfter: 3,
  },
};

type PresetKey = "relaxed" | "standard" | "strict";

/** Section 6: presets replace the enforcement policy, detector config stays alone. */
const PRESET_POLICIES: Record<PresetKey, ModerationPolicy> = {
  relaxed: {
    ...DEFAULT_POLICY,
    limit: 5,
    limitAction: "FLAG",
    decay: { mode: "expire", days: 14 },
    flag: { ...DEFAULT_POLICY.flag, cooldownMinutes: 60, whileFlagged: "hold" },
  },
  standard: DEFAULT_POLICY,
  strict: {
    ...DEFAULT_POLICY,
    limit: 2,
    features: {
      antilink: "KICK",
      media: "WARN",
      antiforward: "WARN",
      forbidden: "WARN",
      antispam: "KICK",
    },
  },
};

/** The policy keys as flat dirty-form fields (the form saves them together). */
interface PolicyDraft {
  policyMode: ModerationPolicy["mode"];
  policyLimit: number;
  policyLimitAction: ModerationPolicy["limitAction"];
  policyLinkAction: ModerationPolicy["features"]["antilink"];
  policyMediaAction: ModerationPolicy["features"]["media"];
  policyForwardAction: ModerationPolicy["features"]["antiforward"];
  policyForbiddenAction: ModerationPolicy["features"]["forbidden"];
  policySpamAction: ModerationPolicy["features"]["antispam"];
  policyHitMerge: ModerationPolicy["hitMerge"];
  policyWeightLink: number;
  policyWeightMedia: number;
  policyWeightForward: number;
  policyWeightForbidden: number;
  policyWeightSpam: number;
  policyWeightManual: number;
  policyFlagAt: number;
  policyKickAt: number;
  policyDecayMode: ModerationPolicy["decay"]["mode"];
  policyDecayDays: number;
  policyMembership: ModerationPolicy["membership"];
  policyNotify: ModerationPolicy["flag"]["notify"];
  policyMentionAdmins: boolean;
  policyCooldown: number;
  policyWhileFlagged: ModerationPolicy["flag"]["whileFlagged"];
  policyEscalateAfter: number;
}

function draftFromPolicy(policy: ModerationPolicy): PolicyDraft {
  return {
    policyMode: policy.mode,
    policyLimit: policy.limit,
    policyLimitAction: policy.limitAction,
    policyLinkAction: policy.features.antilink,
    policyMediaAction: policy.features.media,
    policyForwardAction: policy.features.antiforward,
    policyForbiddenAction: policy.features.forbidden,
    policySpamAction: policy.features.antispam,
    policyHitMerge: policy.hitMerge,
    policyWeightLink: policy.weights.antilink,
    policyWeightMedia: policy.weights.media,
    policyWeightForward: policy.weights.antiforward,
    policyWeightForbidden: policy.weights.forbidden,
    policyWeightSpam: policy.weights.antispam,
    policyWeightManual: policy.weights.manual,
    policyFlagAt: policy.flagAt,
    policyKickAt: policy.kickAt,
    policyDecayMode: policy.decay.mode,
    policyDecayDays: policy.decay.days,
    policyMembership: policy.membership,
    policyNotify: policy.flag.notify,
    policyMentionAdmins: policy.flag.mentionAdmins,
    policyCooldown: policy.flag.cooldownMinutes,
    policyWhileFlagged: policy.flag.whileFlagged,
    policyEscalateAfter: policy.flag.escalateAfter,
  };
}

function policyFromDraft(draft: PolicyDraft): ModerationPolicy {
  return {
    mode: draft.policyMode,
    limit: draft.policyLimit,
    limitAction: draft.policyLimitAction,
    features: {
      antilink: draft.policyLinkAction,
      media: draft.policyMediaAction,
      antiforward: draft.policyForwardAction,
      forbidden: draft.policyForbiddenAction,
      antispam: draft.policySpamAction,
    },
    hitMerge: draft.policyHitMerge,
    weights: {
      antilink: draft.policyWeightLink,
      media: draft.policyWeightMedia,
      antiforward: draft.policyWeightForward,
      forbidden: draft.policyWeightForbidden,
      antispam: draft.policyWeightSpam,
      manual: draft.policyWeightManual,
    },
    flagAt: draft.policyFlagAt,
    kickAt: draft.policyKickAt,
    decay: { mode: draft.policyDecayMode, days: draft.policyDecayDays },
    membership: draft.policyMembership,
    flag: {
      notify: draft.policyNotify,
      mentionAdmins: draft.policyMentionAdmins,
      cooldownMinutes: draft.policyCooldown,
      whileFlagged: draft.policyWhileFlagged,
      escalateAfter: draft.policyEscalateAfter,
    },
  };
}

/** Canonical objects are built by these two functions, so JSON order is stable. */
function samePolicy(a: ModerationPolicy, b: ModerationPolicy): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

function presetOf(policy: ModerationPolicy): PresetKey | "custom" {
  if (samePolicy(policy, PRESET_POLICIES.relaxed)) return "relaxed";
  if (samePolicy(policy, PRESET_POLICIES.standard)) return "standard";
  if (samePolicy(policy, PRESET_POLICIES.strict)) return "strict";
  return "custom";
}

type PolicyPatch = Record<string, unknown> & {
  features?: Record<string, unknown>;
  weights?: Record<string, unknown>;
  decay?: Record<string, unknown>;
  flag?: Record<string, unknown>;
};

/**
 * The save body: every field the current visibility allows, nested back into
 * the sparse shape the PATCH route accepts. Hidden fields are never sent, so a
 * simple+KICK draft never touches `flag.*` and a simple draft never sends
 * weights.
 */
function policyPatchForSave(
  draft: PolicyDraft,
  visibility: ModerationPolicyVisibility,
): PolicyPatch | undefined {
  const policy = policyFromDraft(draft);
  const entries: Array<[string, unknown]> = [
    ["mode", policy.mode],
    ["limit", policy.limit],
    ["limitAction", policy.limitAction],
    ["features.antilink", policy.features.antilink],
    ["features.media", policy.features.media],
    ["features.antiforward", policy.features.antiforward],
    ["features.forbidden", policy.features.forbidden],
    ["features.antispam", policy.features.antispam],
    ["hitMerge", policy.hitMerge],
    ["weights.antilink", policy.weights.antilink],
    ["weights.media", policy.weights.media],
    ["weights.antiforward", policy.weights.antiforward],
    ["weights.forbidden", policy.weights.forbidden],
    ["weights.antispam", policy.weights.antispam],
    ["weights.manual", policy.weights.manual],
    ["flagAt", policy.flagAt],
    ["kickAt", policy.kickAt],
    ["decay.mode", policy.decay.mode],
    ["decay.days", policy.decay.days],
    ["membership", policy.membership],
    ["flag.notify", policy.flag.notify],
    ["flag.mentionAdmins", policy.flag.mentionAdmins],
    ["flag.cooldownMinutes", policy.flag.cooldownMinutes],
    ["flag.whileFlagged", policy.flag.whileFlagged],
    ["flag.escalateAfter", policy.flag.escalateAfter],
  ];
  const patch: PolicyPatch = {};
  let touched = false;
  for (const [field, value] of entries) {
    if (visibility[field] === false) continue;
    touched = true;
    const parts = field.split(".");
    let node = patch as Record<string, unknown>;
    for (let i = 0; i < parts.length - 1; i += 1) {
      const next = node[parts[i]];
      if (typeof next !== "object" || next === null) node[parts[i]] = {};
      node = node[parts[i]] as Record<string, unknown>;
    }
    node[parts.at(-1) as string] = value;
  }
  return touched ? patch : undefined;
}

function errorsByKey(
  t: (key: MessageKey) => string,
  errors: ModerationPolicyFieldError[] | undefined,
): Record<string, string> {
  const map: Record<string, string> = {};
  for (const item of errors || []) {
    if (item?.field && !(item.field in map)) {
      map[item.field] = userErrorMessage(t, item, "groupValidationError");
    }
  }
  return map;
}

interface GroupFilters {
  antilink: Tri;
  welcome: Tri;
  media: MediaFilter;
}

const EMPTY_GROUP_FILTERS: GroupFilters = { antilink: "any", welcome: "any", media: "any" };

type GroupSort = "name" | "members";

function matchesGroup(group: GroupItem, query: string, filters: GroupFilters): boolean {
  const needle = query.trim().toLowerCase();
  if (needle) {
    const haystack = `${group.subject || ""} ${group.jid}`.toLowerCase();
    if (!haystack.includes(needle)) return false;
  }
  const antilink = Boolean(group.antilink.enabled);
  if (filters.antilink === "on" && !antilink) return false;
  if (filters.antilink === "off" && antilink) return false;
  const welcome = Boolean(group.welcomeEnabled);
  if (filters.welcome === "on" && !welcome) return false;
  if (filters.welcome === "off" && welcome) return false;
  if (filters.media !== "any" && (group.mediaRestriction || "none") !== filters.media) return false;
  return true;
}

function ActionFieldLabel({
  label,
  action,
  t,
}: {
  label: string;
  action: ModerationActionCode;
  t: TFn;
}) {
  return (
    <span className="flex flex-wrap items-center justify-between gap-2">
      <span>{label}</span>
      <Badge tone={moderationActionTone(action)}>{t(moderationActionKey(action))}</Badge>
    </span>
  );
}

/** A Field wired to its one control: id, description or error, and invalid state. */
function LinkedField({
  label,
  description,
  error,
  children,
}: {
  label: React.ReactNode;
  description?: React.ReactNode;
  error?: string;
  children: React.ReactElement<React.AriaAttributes & { id?: string }>;
}) {
  const id = useId();
  return (
    <Field label={label} description={description} error={error} htmlFor={id}>
      {cloneElement(children, {
        id,
        "aria-describedby": error || description ? `${id}-message` : undefined,
        "aria-invalid": error ? true : undefined,
      })}
    </Field>
  );
}

/** Per-detector action selects. DEFAULT stores null. */
const FEATURE_ACTIONS = [
  {
    field: "features.antilink",
    key: "policyLinkAction",
    label: "policyLinkLabel",
    options: ["DEFAULT", "DELETE", "WARN", "KICK"],
  },
  {
    field: "features.media",
    key: "policyMediaAction",
    label: "policyMediaLabel",
    options: ["DEFAULT", "DELETE", "WARN", "KICK"],
  },
  {
    field: "features.antiforward",
    key: "policyForwardAction",
    label: "policyForwardLabel",
    options: ["DELETE", "WARN", "KICK"],
  },
  {
    field: "features.forbidden",
    key: "policyForbiddenAction",
    label: "policyForbiddenLabel",
    options: ["DEFAULT", "DELETE", "WARN", "KICK"],
  },
  {
    field: "features.antispam",
    key: "policySpamAction",
    label: "policySpamLabel",
    options: ["DEFAULT", "WARN", "KICK"],
  },
] as const;

/** Severity weights. The draft key is also the label key. */
const WEIGHT_FIELDS = [
  ["weights.antilink", "policyWeightLink"],
  ["weights.media", "policyWeightMedia"],
  ["weights.antiforward", "policyWeightForward"],
  ["weights.forbidden", "policyWeightForbidden"],
  ["weights.antispam", "policyWeightSpam"],
  ["weights.manual", "policyWeightManual"],
] as const;

export const GroupsView: React.FC = () => {
  const { t, language } = useI18n();
  const { toast } = useToast();
  const { statusOptions } = useCommandLabels();
  const [groups, setGroups] = useState<GroupItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [reloadToken, setReloadToken] = useState(0);

  const [query, setQuery] = useState("");
  const [sort, setSort] = useState<GroupSort>("name");
  const [filters, setFilters] = useState<GroupFilters>(EMPTY_GROUP_FILTERS);

  const [commands, setCommands] = useState<CommandItem[]>([]);
  const [prefix, setPrefix] = useState("!");
  const inflight = useRef(new Set<string>());
  const [pending, setPending] = useState<Set<string>>(new Set());

  const loadGroups = useCallback(async () => {
    setLoading(true);
    try {
      const res = await api.getGroups();
      if (res?.groups) setGroups(res.groups);
      setError(null);
    } catch (err: any) {
      const message = userErrorMessage(t, err, "groupsLoadError");
      setError(message);
      toast(message, "error");
    } finally {
      setLoading(false);
    }
  }, [t, toast]);

  useEffect(() => {
    void reloadToken;
    void loadGroups();
  }, [reloadToken, loadGroups]);

  useEffect(() => {
    let active = true;
    api
      .getCommands()
      .then((res) => {
        if (!active) return;
        setCommands(res.commands.filter((cmd: CommandItem) => cmd.chat === "group"));
        setPrefix(res.prefix || "!");
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, []);

  const applyGroup = (group: GroupItem) => {
    setGroups((prev) => prev.map((item) => (item.jid === group.jid ? group : item)));
  };

  const handleFlagged = async (
    jid: string,
    userId: string,
    action: "kick" | "clear" | "dismiss",
  ) => {
    if (inflight.current.has(jid)) throw new Error(t("saving"));
    inflight.current.add(jid);
    setPending(new Set(inflight.current));
    try {
      const res =
        action === "kick"
          ? await api.kickFlagged(jid, userId)
          : action === "clear"
            ? await api.clearFlagged(jid, userId)
            : await api.dismissFlagged(jid, userId);
      if (res?.group) applyGroup(res.group);
      toast(t("savedSuccessfully"), "success");
    } catch (err: any) {
      toast(userErrorMessage(t, err, "groupUpdateError"), "error");
      throw err;
    } finally {
      inflight.current.delete(jid);
      setPending(new Set(inflight.current));
    }
  };

  const handleUpdate = async (jid: string, updates: Partial<GroupItem>) => {
    if (inflight.current.has(jid)) throw new Error(t("saving"));
    inflight.current.add(jid);
    setPending(new Set(inflight.current));
    try {
      const res = await api.updateGroup(jid, updates);
      if (res?.group) applyGroup(res.group);
      toast(t("savedSuccessfully"), "success");
    } catch (err: any) {
      toast(userErrorMessage(t, err, "groupUpdateError"), "error");
      throw err;
    } finally {
      inflight.current.delete(jid);
      setPending(new Set(inflight.current));
    }
  };

  const visible = useMemo(() => {
    const list = groups.filter((group) => matchesGroup(group, query, filters));
    list.sort((a, b) => {
      const byName = (a.subject || a.jid).localeCompare(b.subject || b.jid, language, {
        sensitivity: "base",
      });
      if (sort === "members") return (b.memberCount || 0) - (a.memberCount || 0) || byName;
      return byName;
    });
    return list;
  }, [groups, query, filters, sort, language]);

  const resetKey = `${query}|${sort}|${filters.antilink}|${filters.welcome}|${filters.media}`;
  const { page, pageCount, pageItems, setPage, total } = usePagination(visible, 20, resetKey);

  const activeFilters =
    (filters.antilink !== "any" ? 1 : 0) +
    (filters.welcome !== "any" ? 1 : 0) +
    (filters.media !== "any" ? 1 : 0);

  const clearFilters = () => {
    setQuery("");
    setFilters(EMPTY_GROUP_FILTERS);
  };

  return (
    <div className="flex flex-col gap-5">
      <PageHeader
        icon={<Users size={24} />}
        title={
          <span className="inline-flex flex-wrap items-center gap-2">
            {t("groups")}
            <Badge tone="info">{fill(t("groupsCount"), { n: groups.length })}</Badge>
          </span>
        }
        description={t("groupsSubtitle")}
      />

      <SearchList
        query={query}
        onQueryChange={setQuery}
        searchName="group-search"
        searchPlaceholder={t("searchGroups")}
        tour="groups-list"
        surface="plain"
        controls={
          <>
            <SortMenu
              label={t("sort")}
              value={sort}
              onChange={setSort}
              options={[
                { value: "name", label: t("sortByName") },
                { value: "members", label: t("sortByMembers") },
              ]}
            />
            <FilterButton
              label={t("filter")}
              resetLabel={t("reset")}
              activeCount={activeFilters}
              onReset={() => setFilters(EMPTY_GROUP_FILTERS)}
            >
              <RadioGroup
                label={t("thAntiLink")}
                name="group-antilink"
                value={filters.antilink}
                onChange={(antilink) => setFilters((prev) => ({ ...prev, antilink }))}
                options={statusOptions("any")}
              />
              <RadioGroup
                label={t("thWelcome")}
                name="group-welcome"
                value={filters.welcome}
                onChange={(welcome) => setFilters((prev) => ({ ...prev, welcome }))}
                options={statusOptions("any")}
              />
              <RadioGroup
                label={t("thMedia")}
                name="group-media"
                value={filters.media}
                onChange={(media) => setFilters((prev) => ({ ...prev, media }))}
                options={[
                  { value: "any", label: t("statusAny") },
                  { value: "none", label: t("mediaNone") },
                  { value: "block_all", label: t("mediaBlockAll") },
                  { value: "custom", label: t("mediaCustom") },
                ]}
              />
            </FilterButton>
          </>
        }
        footer={
          !loading && !error && visible.length > 0 ? (
            <Pagination page={page} pageCount={pageCount} total={total} onPageChange={setPage} />
          ) : undefined
        }
      >
        {loading && <CardGridSkeleton leading />}

        {!loading && error && (
          <EmptyState
            kind="error"
            className="flex-1"
            icon={<ShieldAlert size={28} />}
            description={error}
            action={
              <Button
                variant="secondary"
                icon={<RotateCcw size={16} />}
                onClick={() => setReloadToken((value) => value + 1)}
              >
                {t("retryLoad")}
              </Button>
            }
          />
        )}

        {!loading && !error && groups.length === 0 && (
          <EmptyState
            kind="empty"
            className="flex-1"
            icon={<ShieldAlert size={28} />}
            title={t("noGroupsTitle")}
            description={t("noGroupsBody")}
          />
        )}

        {!loading && !error && groups.length > 0 && visible.length === 0 && (
          <EmptyState
            kind="no-results"
            className="flex-1"
            action={
              <Button variant="secondary" onClick={clearFilters}>
                {t("clearFilters")}
              </Button>
            }
          />
        )}

        {!loading && !error && visible.length > 0 && (
          <div className="grid grid-cols-1 items-start gap-3 xl:grid-cols-2">
            {pageItems.map((group) => (
              <GroupCard
                key={group.jid}
                group={group}
                pending={pending.has(group.jid)}
                onSave={(patch) => handleUpdate(group.jid, patch)}
                onFlagged={(userId, action) => handleFlagged(group.jid, userId, action)}
                commands={commands}
                prefix={prefix}
              />
            ))}
          </div>
        )}
      </SearchList>
    </div>
  );
};

function GroupCard({
  group,
  pending,
  onSave,
  onFlagged,
  commands,
  prefix,
}: {
  group: GroupItem;
  pending: boolean;
  onSave: (patch: Partial<GroupItem>) => Promise<void>;
  onFlagged: (userId: string, action: "kick" | "clear" | "dismiss") => Promise<void>;
  commands: CommandItem[];
  prefix: string;
}) {
  const { t: tKey, language } = useI18n();
  const t = tKey as TFn;
  const [open, setOpen] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [confirmCloseOpen, setConfirmCloseOpen] = useState(false);
  const name = group.subject || t("unnamedGroup");

  // Closing unmounts the editor, which drops the draft.
  const close = () => {
    setConfirmCloseOpen(false);
    setDirty(false);
    setOpen(false);
  };
  const requestClose = () => {
    if (dirty) setConfirmCloseOpen(true);
    else close();
  };

  return (
    <>
      <ListRow
        variant="card"
        className="min-w-0"
        leading={
          <Avatar
            src={`/dashboard/api/groups/${encodeURIComponent(group.jid)}/photo`}
            name={name}
          />
        }
        title={
          <UserText lines={2} className="block">
            {name}
          </UserText>
        }
        meta={formatGroupMembers(group.memberCount, language, t)}
        onClick={() => setOpen(true)}
      >
        {(group.antilink.enabled ||
          group.antispam.enabled ||
          group.antiduplicate?.enabled ||
          group.antiforward.enabled) && (
          <div className="flex flex-wrap gap-1.5">
            {group.antilink.enabled && <Badge tone="info">{t("thAntiLink")}</Badge>}
            {group.antispam.enabled && <Badge tone="ok">{t("antiSpam")}</Badge>}
            {group.antiduplicate?.enabled && <Badge tone="info">{t("antiDuplicate")}</Badge>}
            {group.antiforward.enabled && <Badge tone="info">{t("antiForward")}</Badge>}
          </div>
        )}
      </ListRow>
      {/* Before the editor so its focus trap releases first when both close. */}
      <ConfirmDialog
        isOpen={confirmCloseOpen}
        onClose={() => setConfirmCloseOpen(false)}
        onConfirm={close}
        title={t("groupUnsavedCloseTitle")}
        description={t("groupUnsavedCloseBody")}
        confirmLabel={t("discard")}
        cancelLabel={t("cancel")}
        variant="danger"
      />
      <Dialog
        isOpen={open}
        onClose={requestClose}
        title={<UserText>{name}</UserText>}
        variant="mobileFullscreen"
        maxWidth="44rem"
      >
        <GroupSettings
          group={group}
          pending={pending}
          onSave={onSave}
          onFlagged={onFlagged}
          commands={commands}
          prefix={prefix}
          onDirtyChange={setDirty}
        />
      </Dialog>
    </>
  );
}

function GroupSettings({
  group,
  pending,
  onSave,
  onFlagged,
  commands,
  prefix,
  onDirtyChange,
}: {
  group: GroupItem;
  pending: boolean;
  onSave: (patch: Partial<GroupItem>) => Promise<void>;
  onFlagged: (userId: string, action: "kick" | "clear" | "dismiss") => Promise<void>;
  commands: CommandItem[];
  prefix: string;
  onDirtyChange: (dirty: boolean) => void;
}) {
  const { t: tKey, language } = useI18n();
  const t = tKey as TFn;
  const { permissionLabel, describe } = useCommandLabels();
  const savedPolicy = { ...DEFAULT_POLICY, ...group.moderation_policy } as ModerationPolicy;
  const form = useDirtyForm(
    {
      linkMode: group.antilink.mode,
      domains: group.antilink.allowed_domains.join("\n"),
      duplicateHours: group.antiduplicate?.hours ?? 6,
      duplicateMinLength: group.antiduplicate?.minLength ?? 50,
      duplicateAction: group.antiduplicate?.action ?? "DELETE",
      spamWindow: group.antispam.time_window,
      spamLimit: group.antispam.message_count,
      rules: group.rules,
      welcome: group.welcome_system.messages.join("\n"),
      ...draftFromPolicy(savedPolicy),
    },
    "groupUpdateError",
  );

  const [customSelected, setCustomSelected] = useState(false);
  const [undoPolicyDraft, setUndoPolicyDraft] = useState<PolicyDraft | null>(null);

  // Progressive disclosure follows the preview's visibility for the draft,
  // falling back to the saved policy's visibility until the preview answers.
  const [policyVisibility, setPolicyVisibility] = useState<ModerationPolicyVisibility>(
    group.moderation_policy_visibility ?? {},
  );
  const [policyErrors, setPolicyErrors] = useState<Record<string, string>>({});

  useEffect(() => {
    setPolicyVisibility(group.moderation_policy_visibility ?? {});
    setPolicyErrors({});
  }, [group.moderation_policy_visibility]);

  const handleDiscard = useCallback(() => {
    form.revert();
    setUndoPolicyDraft(null);
    setCustomSelected(false);
    setPolicyErrors({});
  }, [form.revert]);

  useEffect(() => {
    onDirtyChange(form.dirty);
  }, [form.dirty, onDirtyChange]);

  const fieldVisible = (field: string) => policyVisibility[field] !== false;
  const policyError = (field: string) => policyErrors[field];

  const currentPolicy = useMemo(() => policyFromDraft(form.draft), [form.draft]);
  const naturalPreset = presetOf(currentPolicy);
  const presetValue: PresetKey | "custom" = customSelected ? "custom" : naturalPreset;

  const setPolicyField = <K extends keyof typeof form.draft>(
    key: K,
    value: (typeof form.draft)[K],
  ) => {
    setCustomSelected(false);
    setUndoPolicyDraft(null);
    form.setField(key, value);
  };

  const applyPreset = (value: PresetKey | "custom") => {
    // Choosing a preset fills the form and waits for Save; it does not send.
    if (value === "custom") {
      setCustomSelected(true);
      return;
    }
    const targetPolicy = PRESET_POLICIES[value];
    if (
      shouldWarnPresetReplace(currentPolicy, savedPolicy, targetPolicy, naturalPreset === "custom")
    ) {
      setUndoPolicyDraft(draftFromPolicy(currentPolicy));
    } else {
      setUndoPolicyDraft(null);
    }
    setCustomSelected(false);
    form.setDraft((prev) => ({ ...prev, ...draftFromPolicy(targetPolicy) }));
  };

  const undoPreset = () => {
    if (!undoPolicyDraft) return;
    form.setDraft((prev) => ({ ...prev, ...undoPolicyDraft }));
    setUndoPolicyDraft(null);
    setCustomSelected(false);
  };

  const toggle = (patch: Partial<GroupItem>) => {
    void onSave(patch).catch(() => {});
  };
  const onOff = (
    label: string,
    checked: boolean,
    patch: (value: boolean) => Partial<GroupItem>,
    description?: string,
  ) => (
    <Toggle
      label={label}
      description={description}
      checked={checked}
      disabled={pending}
      onChange={(value) => toggle(patch(value))}
    />
  );

  const previewSettings = useMemo(
    () => ({
      antilink: {
        enabled: group.antilink.enabled,
        mode: form.draft.linkMode,
        allowed_domains: form.draft.domains
          .split("\n")
          .map((line) => line.trim())
          .filter(Boolean),
      },
      antispam: {
        enabled: group.antispam.enabled,
        time_window: form.draft.spamWindow,
        message_count: form.draft.spamLimit,
      },
      antiduplicate: {
        enabled: group.antiduplicate?.enabled ?? false,
        hours: form.draft.duplicateHours,
        minLength: form.draft.duplicateMinLength,
        action: form.draft.duplicateAction,
      },
      antiforward: { enabled: group.antiforward.enabled },
      media_control: {
        enabled: group.media_control.enabled,
        blocked_types: group.media_control.blocked_types,
      },
      forbidden_words: {
        enabled: Boolean(group.forbidden_words?.enabled),
        count: group.forbidden_words?.count || 0,
      },
      moderation_policy: currentPolicy,
    }),
    [
      currentPolicy,
      form.draft.domains,
      form.draft.linkMode,
      group.antiduplicate?.enabled,
      form.draft.duplicateHours,
      form.draft.duplicateMinLength,
      form.draft.duplicateAction,
      form.draft.spamLimit,
      form.draft.spamWindow,
      group.antilink.enabled,
      group.antispam.enabled,
      group.antiforward.enabled,
      group.media_control,
      group.forbidden_words,
    ],
  );

  const savedPreview = pickLocalized(group.moderation_summary, language);
  const [livePreview, setLivePreview] = useState(savedPreview || "");
  const previewKey = JSON.stringify(previewSettings);

  useEffect(() => {
    let cancelled = false;
    const timer = window.setTimeout(() => {
      api
        .previewModeration(previewSettings)
        .then((res) => {
          if (cancelled) return;
          setLivePreview(pickLocalized(res, language));
          if (res.visibility) setPolicyVisibility(res.visibility);
          setPolicyErrors(errorsByKey(t, res.errors));
        })
        .catch((err: any) => {
          if (cancelled) return;
          if (Array.isArray(err?.data?.errors)) setPolicyErrors(errorsByKey(t, err.data.errors));
          else if (savedPreview) setLivePreview(savedPreview);
        });
    }, 200);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [previewKey, language, savedPreview, previewSettings, t]);

  const previewText = livePreview || savedPreview || "";
  const previewSegments = useMemo(() => {
    let offset = 0;
    return parseWhatsAppMarkdown(previewText).map((segment) => {
      const key = `${offset}:${segment.type}`;
      offset += segment.text.length;
      return { ...segment, key };
    });
  }, [previewText]);
  const warningExplanationLines = useMemo(
    () => buildWarningsExplanation(currentPolicy, t),
    [currentPolicy, t],
  );

  return (
    <div className="flex min-w-0 flex-col gap-4">
      <form
        className="flex min-w-0 flex-col gap-4"
        onSubmit={(event) => {
          event.preventDefault();
          void form.save(async (draft) => {
            try {
              const policyPatch = policyPatchForSave(draft, policyVisibility);
              await onSave({
                antilink: {
                  enabled: group.antilink.enabled,
                  mode: draft.linkMode,
                  allowed_domains: draft.domains
                    .split("\n")
                    .map((s) => s.trim())
                    .filter(Boolean),
                },
                antispam: {
                  enabled: group.antispam.enabled,
                  time_window: draft.spamWindow,
                  message_count: draft.spamLimit,
                },
                antiduplicate: {
                  enabled: group.antiduplicate?.enabled ?? false,
                  hours: draft.duplicateHours,
                  minLength: draft.duplicateMinLength,
                  action: draft.duplicateAction,
                },
                antiforward: { enabled: group.antiforward.enabled },
                media_control: {
                  enabled: group.media_control.enabled,
                  blocked_types: group.media_control.blocked_types,
                },
                forbidden_words: {
                  enabled: Boolean(group.forbidden_words?.enabled),
                  count: group.forbidden_words?.count || 0,
                },
                welcome_system: {
                  ...group.welcome_system,
                  messages:
                    draft.welcome === group.welcome_system.messages.join("\n")
                      ? group.welcome_system.messages
                      : draft.welcome.split("\n").filter(Boolean),
                },
                rules: draft.rules,
                // Feature actions and the warn limit ride inside the policy;
                // legacy `action` keys are no longer sent (they would
                // contradict it).
                moderation_policy: policyPatch as unknown as Partial<ModerationPolicy>,
              });
              setPolicyErrors({});
              setUndoPolicyDraft(null);
              setCustomSelected(false);
            } catch (err: any) {
              if (Array.isArray(err?.data?.errors))
                setPolicyErrors(errorsByKey(t, err.data.errors));
              throw err;
            }
          });
        }}
      >
        <fieldset disabled={pending} className="flex min-w-0 flex-col gap-4">
          <Section title={t("groupModeration")} description={t("botAdminHint")}>
            {onOff(t("thAntiLink"), group.antilink.enabled, (enabled) => ({
              antilink: { ...group.antilink, enabled },
            }))}
            <LinkedField label={t("linkMode")}>
              <Select
                value={form.draft.linkMode}
                onChange={(e) => form.setField("linkMode", e.target.value)}
              >
                <option value="ALL">{t("linkAll")}</option>
                <option value="WHITELIST">{t("linkWhitelist")}</option>
                <option value="BLACKLIST">{t("linkBlacklist")}</option>
              </Select>
            </LinkedField>
            <LinkedField label={t("allowedDomains")}>
              <Textarea
                dir="ltr"
                value={form.draft.domains}
                onChange={(e) => form.setField("domains", e.target.value)}
              />
            </LinkedField>

            {onOff(t("antiSpam"), group.antispam.enabled, (enabled) => ({
              antispam: { ...group.antispam, enabled },
            }))}
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <LinkedField label={t("spamWindow")}>
                <Input
                  type="number"
                  min={1}
                  max={600}
                  required
                  value={form.draft.spamWindow}
                  onChange={(e) => form.setField("spamWindow", Number(e.target.value))}
                />
              </LinkedField>
              <LinkedField label={t("spamLimit")}>
                <Input
                  type="number"
                  min={2}
                  max={100}
                  required
                  value={form.draft.spamLimit}
                  onChange={(e) => form.setField("spamLimit", Number(e.target.value))}
                />
              </LinkedField>
            </div>

            {onOff(
              t("antiDuplicate"),
              group.antiduplicate?.enabled ?? false,
              (enabled) => ({
                antiduplicate: { ...group.antiduplicate, enabled },
              }),
              t("duplicateHelp"),
            )}
            {group.antiduplicate?.enabled && (
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <Field label={t("duplicateHours")}>
                  <Input
                    aria-label={t("duplicateHours")}
                    type="number"
                    min={1}
                    max={24}
                    required
                    value={form.draft.duplicateHours}
                    onChange={(e) => form.setField("duplicateHours", Number(e.target.value))}
                  />
                </Field>
                <Field label={t("duplicateMinLength")}>
                  <Input
                    aria-label={t("duplicateMinLength")}
                    type="number"
                    min={1}
                    max={4096}
                    required
                    value={form.draft.duplicateMinLength}
                    onChange={(e) => form.setField("duplicateMinLength", Number(e.target.value))}
                  />
                </Field>
                <Field label={t("duplicateAction")}>
                  <Select
                    aria-label={t("duplicateAction")}
                    value={form.draft.duplicateAction}
                    onChange={(e) =>
                      form.setField("duplicateAction", e.target.value as "DELETE" | "WARN" | "KICK")
                    }
                  >
                    <option value="DELETE">{t("moderationActionDelete")}</option>
                    <option value="WARN">{t("duplicateWarn")}</option>
                    <option value="KICK">{t("duplicateKick")}</option>
                  </Select>
                </Field>
              </div>
            )}

            {onOff(t("forbiddenWords"), Boolean(group.forbidden_words?.enabled), (enabled) => ({
              forbidden_words: {
                ...group.forbidden_words,
                enabled,
                count: group.forbidden_words?.count || 0,
              },
            }))}

            {onOff(t("antiForward"), group.antiforward.enabled, (enabled) => ({
              antiforward: { enabled },
            }))}

            <div className="grid grid-cols-1 gap-x-4 gap-y-1 sm:grid-cols-2">
              {(
                [
                  ["image", "blockImages"],
                  ["video", "blockVideos"],
                  ["audio", "blockAudio"],
                  ["sticker", "blockStickers"],
                ] as const
              ).map(([type, label]) => (
                <Toggle
                  key={type}
                  label={t(label)}
                  disabled={pending}
                  checked={
                    group.media_control.enabled && group.media_control.blocked_types.includes(type)
                  }
                  onChange={(blocked) => {
                    const types = group.media_control.enabled
                      ? group.media_control.blocked_types
                      : [];
                    const blocked_types = blocked
                      ? [...new Set([...types, type])]
                      : types.filter((value) => value !== type);
                    toggle({ media_control: { enabled: blocked_types.length > 0, blocked_types } });
                  }}
                />
              ))}
            </div>
          </Section>

          <Section title={t("policyBlockTitle")} className="border-t border-line pt-4">
            <div className="flex flex-col gap-2">
              <RadioGroup
                label={t("policyPreset")}
                name={`policy-preset-${group.jid}`}
                value={presetValue}
                onChange={applyPreset}
                options={[
                  {
                    value: "relaxed",
                    label: t("presetRelaxed"),
                    description: describePresetPolicy(PRESET_POLICIES.relaxed, t),
                  },
                  {
                    value: "standard",
                    label: t("presetStandard"),
                    description: describePresetPolicy(PRESET_POLICIES.standard, t),
                  },
                  {
                    value: "strict",
                    label: t("presetStrict"),
                    description: describePresetPolicy(PRESET_POLICIES.strict, t),
                  },
                  {
                    value: "custom",
                    label: t("presetCustom"),
                    description: t("presetCustomDesc"),
                  },
                ]}
              />
              {undoPolicyDraft && (
                <Callout
                  tone="warn"
                  action={
                    <Button
                      variant="secondary"
                      size="sm"
                      icon={<Undo2 size={14} />}
                      onClick={undoPreset}
                    >
                      {t("presetUndo")}
                    </Button>
                  }
                >
                  {t("presetReplacedNotice")}
                </Callout>
              )}
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              {FEATURE_ACTIONS.map(({ field, key, label, options }) => {
                if (!fieldVisible(field)) return null;
                const action = form.draft[key];
                return (
                  <LinkedField
                    key={key}
                    label={<ActionFieldLabel label={t(label)} action={action ?? "WARN"} t={t} />}
                    error={policyError(field)}
                  >
                    <Select
                      value={action ?? "DEFAULT"}
                      onChange={(e) =>
                        setPolicyField(
                          key,
                          (e.target.value === "DEFAULT"
                            ? null
                            : e.target.value) as PolicyDraft[typeof key],
                        )
                      }
                    >
                      {options.map((option) => (
                        <option key={option} value={option}>
                          {t(
                            option === "DEFAULT"
                              ? "moderationActionDefault"
                              : moderationActionKey(option),
                          )}
                        </option>
                      ))}
                    </Select>
                  </LinkedField>
                );
              })}
            </div>
          </Section>

          <Section title={t("warnSectionTitle")} className="border-t border-line pt-4">
            <Callout tone="info" role="note">
              {warningExplanationLines.map((line) => (
                <p key={line} dir="auto">
                  {line}
                </p>
              ))}
            </Callout>

            <LinkedField label={t("policyMode")} error={policyError("mode")}>
              <Select
                value={form.draft.policyMode}
                onChange={(e) => {
                  const mode: ModerationPolicy["mode"] =
                    e.target.value === "severity" ? "severity" : "simple";
                  setPolicyField("policyMode", mode);
                  if (mode === "severity" && form.draft.policyWhileFlagged === "escalate") {
                    setPolicyField("policyWhileFlagged", "record");
                  }
                }}
              >
                <option value="simple">{t("policyModeSimple")}</option>
                <option value="severity">{t("policyModeSeverity")}</option>
              </Select>
            </LinkedField>

            {fieldVisible("limit") && (
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <LinkedField label={t("warningLimit")} error={policyError("limit")}>
                  <Input
                    type="number"
                    min={1}
                    max={50}
                    required
                    value={form.draft.policyLimit}
                    onChange={(e) => setPolicyField("policyLimit", Number(e.target.value))}
                  />
                </LinkedField>
                <LinkedField
                  label={
                    <ActionFieldLabel
                      label={t("warningAction")}
                      action={form.draft.policyLimitAction}
                      t={t}
                    />
                  }
                  error={policyError("limitAction")}
                >
                  <Select
                    value={form.draft.policyLimitAction}
                    onChange={(e) =>
                      setPolicyField(
                        "policyLimitAction",
                        e.target.value === "FLAG" ? "FLAG" : "KICK",
                      )
                    }
                  >
                    <option value="KICK">{t("moderationActionKick")}</option>
                    <option value="FLAG">{t("actionFlag")}</option>
                  </Select>
                </LinkedField>
              </div>
            )}

            {fieldVisible("flagAt") && (
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <LinkedField label={t("policyFlagAt")} error={policyError("flagAt")}>
                  <Input
                    type="number"
                    min={1}
                    max={49}
                    required
                    value={form.draft.policyFlagAt}
                    onChange={(e) => setPolicyField("policyFlagAt", Number(e.target.value))}
                  />
                </LinkedField>
                <LinkedField
                  label={<ActionFieldLabel label={t("policyKickAt")} action="KICK" t={t} />}
                  error={policyError("kickAt")}
                >
                  <Input
                    type="number"
                    min={2}
                    max={50}
                    required
                    value={form.draft.policyKickAt}
                    onChange={(e) => setPolicyField("policyKickAt", Number(e.target.value))}
                  />
                </LinkedField>
              </div>
            )}

            {fieldVisible("hitMerge") && (
              <LinkedField label={t("policyHitMerge")} error={policyError("hitMerge")}>
                <Select
                  value={form.draft.policyHitMerge}
                  onChange={(e) =>
                    setPolicyField("policyHitMerge", e.target.value === "sum" ? "sum" : "max")
                  }
                >
                  <option value="max">{t("policyHitMergeMax")}</option>
                  <option value="sum">{t("policyHitMergeSum")}</option>
                </Select>
              </LinkedField>
            )}

            {fieldVisible("weights.antilink") && (
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                {WEIGHT_FIELDS.map(([field, key]) => (
                  <LinkedField key={key} label={t(key)} error={policyError(field)}>
                    <Input
                      type="number"
                      min={1}
                      max={10}
                      required
                      value={form.draft[key]}
                      onChange={(e) => setPolicyField(key, Number(e.target.value))}
                    />
                  </LinkedField>
                ))}
              </div>
            )}

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <LinkedField label={t("policyDecay")} error={policyError("decay.mode")}>
                <Select
                  value={form.draft.policyDecayMode}
                  onChange={(e) =>
                    setPolicyField(
                      "policyDecayMode",
                      e.target.value === "expire"
                        ? "expire"
                        : e.target.value === "step"
                          ? "step"
                          : "off",
                    )
                  }
                >
                  <option value="off">{t("policyDecayOff")}</option>
                  <option value="expire">{t("policyDecayExpire")}</option>
                  <option value="step">{t("policyDecayStep")}</option>
                </Select>
              </LinkedField>
              {fieldVisible("decay.days") && (
                <LinkedField label={t("policyDecayDays")} error={policyError("decay.days")}>
                  <Input
                    type="number"
                    min={1}
                    max={365}
                    required
                    value={form.draft.policyDecayDays}
                    onChange={(e) => setPolicyField("policyDecayDays", Number(e.target.value))}
                  />
                </LinkedField>
              )}
              <LinkedField label={t("policyMembership")} error={policyError("membership")}>
                <Select
                  value={form.draft.policyMembership}
                  onChange={(e) =>
                    setPolicyField(
                      "policyMembership",
                      e.target.value === "clear" ? "clear" : "keep",
                    )
                  }
                >
                  <option value="keep">{t("policyMembershipKeep")}</option>
                  <option value="clear">{t("policyMembershipClear")}</option>
                </Select>
              </LinkedField>
            </div>

            {fieldVisible("flag.notify") && (
              <LinkedField label={t("policyFlagNotify")} error={policyError("flag.notify")}>
                <Select
                  value={form.draft.policyNotify}
                  onChange={(e) =>
                    setPolicyField("policyNotify", e.target.value === "silent" ? "silent" : "group")
                  }
                >
                  <option value="group">{t("policyNotifyGroup")}</option>
                  <option value="silent">{t("policyNotifySilent")}</option>
                </Select>
              </LinkedField>
            )}
            {fieldVisible("flag.mentionAdmins") && (
              <Checkbox
                label={t("policyMentionAdmins")}
                checked={form.draft.policyMentionAdmins}
                disabled={pending}
                onChange={(event) => setPolicyField("policyMentionAdmins", event.target.checked)}
              />
            )}
            {fieldVisible("flag.cooldownMinutes") && (
              <LinkedField
                label={t("policyCooldown")}
                description={t("policyCooldownHint")}
                error={policyError("flag.cooldownMinutes")}
              >
                <Input
                  type="number"
                  min={0}
                  max={10080}
                  required
                  value={form.draft.policyCooldown}
                  onChange={(e) => setPolicyField("policyCooldown", Number(e.target.value))}
                />
              </LinkedField>
            )}
            {fieldVisible("flag.whileFlagged") && (
              <LinkedField label={t("policyWhileFlagged")} error={policyError("flag.whileFlagged")}>
                <Select
                  value={form.draft.policyWhileFlagged}
                  onChange={(e) => {
                    const value =
                      e.target.value === "hold"
                        ? "hold"
                        : e.target.value === "escalate"
                          ? "escalate"
                          : "record";
                    setPolicyField("policyWhileFlagged", value);
                  }}
                >
                  <option value="record">{t("policyWhileFlaggedRecord")}</option>
                  <option value="hold">{t("policyWhileFlaggedHold")}</option>
                  {form.draft.policyMode === "simple" && (
                    <option value="escalate">{t("policyWhileFlaggedEscalate")}</option>
                  )}
                </Select>
              </LinkedField>
            )}
            {fieldVisible("flag.escalateAfter") && form.draft.policyWhileFlagged === "escalate" && (
              <LinkedField
                label={t("policyEscalateAfter")}
                error={policyError("flag.escalateAfter")}
              >
                <Input
                  type="number"
                  min={1}
                  max={50}
                  required
                  value={form.draft.policyEscalateAfter}
                  onChange={(e) => setPolicyField("policyEscalateAfter", Number(e.target.value))}
                />
              </LinkedField>
            )}
          </Section>

          <Section title={t("rulesAndModeration")} className="border-t border-line pt-4">
            <LinkedField label={t("groupRules")}>
              <Textarea
                dir="auto"
                maxLength={4000}
                value={form.draft.rules}
                onChange={(e) => form.setField("rules", e.target.value)}
              />
            </LinkedField>

            <Field label={t("moderationPreview")} description={t("moderationPreviewHint")}>
              <div
                dir="auto"
                className="min-h-10 whitespace-pre-wrap break-words rounded-xl border border-line bg-bg p-3 text-sm text-text-main"
              >
                {previewSegments.map((segment) => {
                  if (segment.type === "bold") {
                    return (
                      <strong key={segment.key} className="font-bold">
                        {segment.text}
                      </strong>
                    );
                  }
                  if (segment.type === "italic") {
                    return (
                      <em key={segment.key} className="italic">
                        {segment.text}
                      </em>
                    );
                  }
                  if (segment.type === "strike") {
                    return (
                      <del key={segment.key} className="line-through">
                        {segment.text}
                      </del>
                    );
                  }
                  if (segment.type === "mono") {
                    return (
                      <code
                        key={segment.key}
                        className="rounded bg-panel px-1 py-0.5 font-mono text-xs"
                      >
                        {segment.text}
                      </code>
                    );
                  }
                  return <span key={segment.key}>{segment.text}</span>;
                })}
              </div>
            </Field>

            <div className="flex flex-col gap-2">
              <p className="text-sm font-bold text-text-main">{t("flaggedMembers")}</p>
              {(group.flagged_members || []).length === 0 ? (
                <p className="text-sm text-muted">{t("flaggedEmpty")}</p>
              ) : (
                <ul className="m-0 flex list-none flex-col p-0">
                  {(group.flagged_members || []).map((member: FlaggedMember) => (
                    <ListRow
                      as="li"
                      key={member.user_id}
                      title={<UserText>{member.name}</UserText>}
                      meta={
                        <>
                          <bdi>{member.warn_count}</bdi> ·{" "}
                          <bdi>
                            {member.last_rule === "duplicate"
                              ? t("antiDuplicate")
                              : member.last_rule === "forward"
                                ? t("antiForward")
                                : member.last_rule || "—"}
                          </bdi>
                          {member.flagged_at ? (
                            <>
                              {" · "}
                              <RelativeTime value={member.flagged_at} />
                            </>
                          ) : null}
                        </>
                      }
                      trailing={
                        <OverflowMenu label={t("moreActions")}>
                          <MenuItem
                            icon={<Eraser size={16} />}
                            disabled={pending}
                            onSelect={() => {
                              void onFlagged(member.user_id, "clear");
                            }}
                          >
                            {t("clearWarnings")}
                          </MenuItem>
                          <MenuItem
                            disabled={pending}
                            onSelect={() => {
                              void onFlagged(member.user_id, "dismiss");
                            }}
                          >
                            {t("dismissFlag")}
                          </MenuItem>
                          <MenuSeparator />
                          <MenuItem
                            danger
                            icon={<UserX size={16} />}
                            disabled={pending}
                            onSelect={() => {
                              void onFlagged(member.user_id, "kick");
                            }}
                          >
                            {t("moderationActionKick")}
                          </MenuItem>
                        </OverflowMenu>
                      }
                    />
                  ))}
                </ul>
              )}
            </div>
          </Section>

          <Section title={t("thWelcome")} className="border-t border-line pt-4">
            {onOff(t("welcomeToggleLabel"), group.welcome_system.enabled, (enabled) => ({
              welcome_system: { ...group.welcome_system, enabled },
            }))}
            {onOff(
              t("autoApprove"),
              group.join_requests.auto_approve_enabled,
              (auto_approve_enabled) => ({ join_requests: { auto_approve_enabled } }),
              t("welcomeAutoApproveHint"),
            )}
            <LinkedField
              label={
                <span className="flex flex-wrap items-center justify-between gap-2">
                  <span>{t("welcomeMessages")}</span>
                  {!group.welcome_system.enabled && (
                    <Badge tone="warn">{t("welcomeOffNotice")}</Badge>
                  )}
                </span>
              }
              description={
                group.welcome_system.enabled
                  ? t("welcomeMessagesHint")
                  : `${t("welcomeOffNotice")} — ${t("welcomeMessagesHint")}`
              }
            >
              <Textarea
                dir="auto"
                value={form.draft.welcome}
                onChange={(e) => form.setField("welcome", e.target.value)}
              />
            </LinkedField>
          </Section>

          <FormActions
            className="sticky -bottom-4 border-t border-line bg-panel py-3"
            dirty={form.dirty}
            saving={pending}
            justSaved={form.status === "saved"}
            error={form.error}
            onDiscard={handleDiscard}
            saveLabel={t("save")}
            discardLabel={t("discard")}
            unsavedLabel={t("unsavedChanges")}
            savedLabel={t("saved")}
          />
        </fieldset>
      </form>
      {commands.length > 0 && (
        <Disclosure summary={t("groupCommands")}>
          <ul className="flex list-none flex-col gap-3 p-0">
            {commands.map((command) => (
              <li key={command.key || command.name} className="flex flex-col gap-1">
                <span className="flex flex-wrap items-center gap-2">
                  <CodeText className="text-sm font-bold text-brand-cyan">
                    {`${prefix}${command.name}`}
                  </CodeText>
                  <Badge>{permissionLabel(command.permission)}</Badge>
                  <CommandStatusBadge enabled={command.enabled} />
                </span>
                <p dir="auto" className="text-xs text-muted">
                  {describe(command)}
                </p>
              </li>
            ))}
          </ul>
        </Disclosure>
      )}
    </div>
  );
}
