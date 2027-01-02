import { userErrorMessage } from "../utils/userError";
// file: frontend/src/views/SchedulesView.tsx

import {
  AlertCircle,
  BookUser,
  Calendar,
  CheckCircle2,
  Eye,
  Paperclip,
  Play,
  Plus,
  Radio,
  RefreshCw,
  RotateCcw,
  Trash2,
  User,
  Users,
  X,
} from "lucide-react";
import type React from "react";
import { useEffect, useMemo, useRef, useState } from "react";
import { api } from "../api/client";
import { BidiText } from "../components/RecipientPicker";
import type { ViewTab } from "../components/Sidebar";
import { useToast } from "../components/Toasts";
import {
  Badge,
  Button,
  Callout,
  Card,
  CardGridSkeleton,
  Chip,
  CodeText,
  Dialog,
  DialogActions,
  EmptyState,
  Field,
  FieldLabel,
  FileInput,
  FilterButton,
  IconButton,
  Input,
  ListRow,
  MenuItem,
  OverflowMenu,
  PageHeader,
  Pagination,
  RadioGroup,
  SearchList,
  SegmentedControl,
  Select,
  SortMenu,
  Spinner,
  StatusPill,
  StatusText,
  Textarea,
  UserText,
  usePagination,
} from "../components/ui";
import { useI18n } from "../context/I18nContext";
import { intlLocale, pickLocalized } from "../i18n/locale";
import type { Language, MessageKey } from "../i18n/translations";
import type {
  DashboardRecipient,
  RecipientNameSource,
  ScheduleItem,
  StatusAudienceMode,
} from "../types";
import { fill } from "../utils/fill";
import {
  canHostUploadForm,
  type HostSource,
  pickHostFile,
  uploadHostForm,
} from "../utils/hostBridge";
import {
  formatInstantInZone,
  labelRecipients,
  type RecipientLike,
  type RecipientParts,
  recipientMatches,
  recipientParts,
  timezoneLongName,
} from "../utils/recipientLabel";
import { consumeScheduleShareDraft } from "../utils/shareHandoff";
import {
  EMPTY_MEDIA_TOOLS,
  MediaTools,
  mediaToolFields,
  mediaToolType,
} from "./schedules/MediaTools";
import { StatusAudienceFields } from "./schedules/StatusFields";

type RepeatKind = "daily" | "weekly" | "monthly" | "hourly";

type RecipientItem = DashboardRecipient;

const WEEKDAY_KEYS = [
  "weekdaySun",
  "weekdayMon",
  "weekdayTue",
  "weekdayWed",
  "weekdayThu",
  "weekdayFri",
  "weekdaySat",
] as const;

const WEEKDAY_FULL_KEYS = [
  "schedulesWeekdaySunday",
  "schedulesWeekdayMonday",
  "schedulesWeekdayTuesday",
  "schedulesWeekdayWednesday",
  "schedulesWeekdayThursday",
  "schedulesWeekdayFriday",
  "schedulesWeekdaySaturday",
] as const satisfies readonly MessageKey[];

const HOURLY_INTERVALS = [1, 2, 3, 4, 6, 8, 12];
const STATUS_JID = "status@broadcast";

type ScheduleCopy = (key: MessageKey) => string;

function hasPhoneBookPicker() {
  const host = (window as { LevixHost?: { pickContact?: () => void } }).LevixHost;
  return Boolean(host && typeof host.pickContact === "function");
}

function digitsToWhatsAppJid(phone: string): string | null {
  let digits = String(phone || "").replace(/\D/g, "");
  if (digits.startsWith("00")) digits = digits.slice(2);
  if (digits.length < 8 || digits.length > 15) return null;
  return `${digits}@s.whatsapp.net`;
}

function personName(value?: string | null): string | null {
  const text = String(value || "").trim();
  if (!text || text.includes("@")) return null;
  // A bare long number is an id (a LID the mapping never resolved), not a
  // name — fall through to the phone display or the generic label instead.
  if (/^\d{8,}$/.test(text)) return null;
  return text;
}

function pad2(n: number) {
  return String(n).padStart(2, "0");
}

function joinWeekdayNames(days: number[], t: ScheduleCopy) {
  const names = days.map((day) => t(WEEKDAY_FULL_KEYS[day]));
  if (names.length <= 1) return names[0] || "";
  const and = t("schedulesWeekdayAnd");
  if (names.length === 2) return `${names[0]}${and}${names[1]}`;
  return `${names.slice(0, -1).join(t("schedulesWeekdaySep"))}${and}${names[names.length - 1]}`;
}

function scheduleWhen(item: ScheduleItem, language: Language): string {
  if (item.whenByLocale) return pickLocalized(item.whenByLocale, language);
  return pickLocalized({ en: item.when || undefined, ar: item.whenAr || undefined }, language);
}

function mediaKindLabel(
  t: (key: "mediaKindImage" | "mediaKindVideo" | "mediaKindAudio" | "mediaKindDocument") => string,
  kind: string,
): string {
  if (kind === "image") return t("mediaKindImage");
  if (kind === "video") return t("mediaKindVideo");
  if (kind === "audio") return t("mediaKindAudio");
  if (kind === "document") return t("mediaKindDocument");
  return kind;
}

/** One label + value line of the details modal. */
const DetailRow: React.FC<{ label: string; children: React.ReactNode }> = ({ label, children }) => (
  <div className="flex flex-col sm:flex-row sm:items-start gap-1 sm:gap-3">
    <span className="sm:w-32 shrink-0 font-bold text-muted">{label}</span>
    <div className="min-w-0">{children}</div>
  </div>
);

function scheduleMessagePreview(item: ScheduleItem): string {
  return item.media ? `${item.media.fileName || ""} ${item.message}`.trim() : item.message || "—";
}

function RecipientKindIcon({
  kind,
  size = "sm",
}: {
  kind: RecipientParts["kind"];
  size?: "sm" | "md";
}) {
  const Icon = kind === "group" ? Users : kind === "status" ? Radio : User;
  const tone = kind === "group" ? "bg-brand-blue/10 text-brand-cyan" : "bg-ok/10 text-ok";
  const box = size === "md" ? "size-10" : "size-9";
  return (
    <span
      className={`flex ${box} shrink-0 items-center justify-center rounded-xl ${tone}`}
      aria-hidden
    >
      <Icon size={size === "md" ? 18 : 16} />
    </span>
  );
}

function previewRecurrence(
  kind: RepeatKind,
  time: string,
  weekdays: number[],
  dayOfMonth: number,
  everyHours: number,
  minute: number,
  timezone: string,
  t: ScheduleCopy,
): string | null {
  const timeOk = /^\d{1,2}:\d{2}$/.test(time);
  const zone = timezone || "UTC";
  if (kind === "hourly") {
    if (!Number.isInteger(everyHours) || !HOURLY_INTERVALS.includes(everyHours)) return null;
    if (!Number.isInteger(minute) || minute < 0 || minute > 59) return null;
    if (everyHours === 1) return fill(t("schedulesHourlyOne"), { minute, zone });
    if (everyHours === 2) return fill(t("schedulesHourlyTwo"), { minute, zone });
    if (everyHours <= 10) return fill(t("schedulesHourlyFew"), { hours: everyHours, minute, zone });
    return fill(t("schedulesHourlyMany"), { hours: everyHours, minute, zone });
  }
  if (!timeOk) return null;
  const [h, m] = time.split(":").map(Number);
  if (h > 23 || m > 59) return null;
  const hhmm = `${pad2(h)}:${pad2(m)}`;
  if (kind === "daily") return fill(t("schedulesDaily"), { time: hhmm, zone });
  if (kind === "weekly") {
    const days = [...new Set(weekdays.filter((d) => d >= 0 && d <= 6))].sort((a, b) => a - b);
    if (!days.length) return null;
    return fill(t("schedulesWeekly"), { days: joinWeekdayNames(days, t), time: hhmm, zone });
  }
  if (kind === "monthly") {
    if (!Number.isInteger(dayOfMonth) || dayOfMonth < 1 || dayOfMonth > 31) return null;
    return fill(t("schedulesMonthly"), { day: dayOfMonth, time: hhmm, zone });
  }
  return null;
}

type ScheduleSort = "newest" | "oldest" | "target" | "status";
type DeliveryFilter = "any" | "active" | "failed";
type MediaFilter = "any" | "with" | "without";

interface ScheduleFilters {
  type: "any" | "recurring" | "once";
  delivery: DeliveryFilter;
  media: MediaFilter;
}

const EMPTY_SCHEDULE_FILTERS: ScheduleFilters = { type: "any", delivery: "any", media: "any" };

interface LabeledSchedule {
  schedule: ScheduleItem;
  parts: RecipientParts;
}

function scheduleAsRecipient(s: ScheduleItem): RecipientLike {
  return {
    id: s.targetJid,
    name: s.targetLabel,
    type: s.targetKind === "group" ? "group" : "contact",
    phone: s.phone || s.targetPhone,
    savedName: s.savedName,
    pushName: s.pushName,
    nameSource: s.targetNameSource,
    targetJid: s.targetJid,
    targetLabel: s.targetLabel,
    targetKind: s.targetKind,
    targetPhone: s.targetPhone,
    targetNameSource: s.targetNameSource,
  };
}

/** A status post has no chat: its row names the audience instead. */
function statusParts(s: ScheduleItem, t: ScheduleCopy): RecipientParts {
  const audience = s.audience;
  const subtitle = !audience
    ? t("statusAudienceCleared")
    : audience.mode === "all"
      ? t("statusAudienceAll")
      : fill(
          t(audience.mode === "only" ? "statusAudienceOnlyCount" : "statusAudienceExceptCount"),
          { count: audience.count },
        );
  return { title: t("scheduleStatus"), subtitle, kind: "status", distinguisher: "" };
}

function matchesSchedule(s: ScheduleItem, query: string, filters: ScheduleFilters): boolean {
  const needle = query.trim().toLowerCase();
  if (needle) {
    const target = recipientMatches(scheduleAsRecipient(s), query);
    const haystack = [
      s.message,
      s.when,
      s.whenAr,
      ...(s.whenByLocale ? Object.values(s.whenByLocale) : []),
    ]
      .filter(Boolean)
      .join(" ")
      .toLowerCase();
    if (!target && !haystack.includes(needle)) return false;
  }
  if (filters.type !== "any" && s.type !== filters.type) return false;
  if (filters.delivery === "failed" && s.lastDeliveryStatus !== "failed") return false;
  if (filters.delivery === "active" && s.lastDeliveryStatus === "failed") return false;
  if (filters.media === "with" && !s.media) return false;
  if (filters.media === "without" && s.media) return false;
  return true;
}

function sortLabeled(
  list: LabeledSchedule[],
  sort: ScheduleSort,
  language: string,
): LabeledSchedule[] {
  const items = [...list];
  const byTarget = (a: LabeledSchedule, b: LabeledSchedule) =>
    a.parts.title.localeCompare(b.parts.title, language, { sensitivity: "base" }) ||
    a.parts.subtitle.localeCompare(b.parts.subtitle, language, { sensitivity: "base" });
  if (sort === "oldest") {
    items.sort(
      (a, b) => (a.schedule.createdAt ?? 0) - (b.schedule.createdAt ?? 0) || byTarget(a, b),
    );
  } else if (sort === "target") {
    items.sort(byTarget);
  } else if (sort === "status") {
    const rank = (row: LabeledSchedule) => (row.schedule.lastDeliveryStatus === "failed" ? 0 : 1);
    items.sort(
      (a, b) =>
        rank(a) - rank(b) ||
        (b.schedule.createdAt ?? 0) - (a.schedule.createdAt ?? 0) ||
        byTarget(a, b),
    );
  } else {
    items.sort(
      (a, b) => (b.schedule.createdAt ?? 0) - (a.schedule.createdAt ?? 0) || byTarget(a, b),
    );
  }
  return items;
}

function TargetBlock({
  parts,
  kindLabel,
  showIcon = true,
  showKind = false,
  titleClass = "text-sm font-semibold",
}: {
  parts: RecipientParts;
  kindLabel?: string;
  showIcon?: boolean;
  showKind?: boolean;
  titleClass?: string;
}) {
  const numericTitle = parts.title.startsWith("+");
  return (
    <span className="inline-flex min-w-0 items-center gap-2">
      {showIcon ? <RecipientKindIcon kind={parts.kind} /> : null}
      <span className="min-w-0">
        <UserText
          lines={1}
          dir={numericTitle ? "ltr" : "auto"}
          className={`block text-text-main ${titleClass}`}
        >
          {parts.title}
        </UserText>
        {parts.subtitle ? (
          <BidiText text={parts.subtitle} className="block truncate text-xs text-muted" />
        ) : null}
        {showKind && kindLabel ? (
          <span className="block text-xs font-medium text-muted">{kindLabel}</span>
        ) : null}
      </span>
    </span>
  );
}

interface SchedulesViewProps {
  isConnected?: boolean;
  onNavigate?: (view: ViewTab) => void;
}

export const SchedulesView: React.FC<SchedulesViewProps> = ({
  isConnected = false,
  onNavigate,
}) => {
  const { t, language } = useI18n();
  const { toast } = useToast();
  const [schedules, setSchedules] = useState<ScheduleItem[]>([]);
  const [timezone, setTimezone] = useState("UTC");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [reloadToken, setReloadToken] = useState(0);
  const [query, setQuery] = useState("");
  const [sort, setSort] = useState<ScheduleSort>("newest");
  const [filters, setFilters] = useState<ScheduleFilters>(EMPTY_SCHEDULE_FILTERS);

  // Recipients state
  const [recipients, setRecipients] = useState<RecipientItem[]>([]);
  const [loadingRecipients, setLoadingRecipients] = useState(false);
  const [selectedRecipient, setSelectedRecipient] = useState<RecipientItem | null>(null);
  const [searchRecipient, setSearchRecipient] = useState("");

  // One-time and recurring inputs both stay in state. Switching type keeps them.
  const [showAddModal, setShowAddModal] = useState(false);
  const [message, setMessage] = useState("");
  const [scheduleType, setScheduleType] = useState<"recurring" | "once">("recurring");
  const [repeatKind, setRepeatKind] = useState<RepeatKind>("daily");
  const [sendTime, setSendTime] = useState("09:00");
  const [weekdays, setWeekdays] = useState<number[]>([1]);
  const [dayOfMonth, setDayOfMonth] = useState(1);
  const [everyHours, setEveryHours] = useState(1);
  const [hourlyMinute, setHourlyMinute] = useState(0);
  const [oneOffTime, setOneOffTime] = useState("");
  const [creating, setCreating] = useState(false);

  // Optional media that travels with the scheduled message
  const [scheduleMedia, setScheduleMedia] = useState<File | null>(null);
  const [scheduleMediaHost, setScheduleMediaHost] = useState<HostSource | null>(null);
  const mediaInputRef = useRef<HTMLInputElement>(null);

  // A status post replaces the recipient with an audience.
  const [toStatus, setToStatus] = useState(false);
  const [audienceMode, setAudienceMode] = useState<StatusAudienceMode>("all");
  const [audienceIds, setAudienceIds] = useState<string[]>([]);
  const [mediaTools, setMediaTools] = useState(EMPTY_MEDIA_TOOLS);

  // Row details modal
  const [detailSchedule, setDetailSchedule] = useState<ScheduleItem | null>(null);

  const MAX_SCHEDULES = 3;
  const mediaMime = scheduleMediaHost?.mime || scheduleMedia?.type || "";
  const mediaType = mediaMime.split("/")[0];
  const mediaSize = scheduleMediaHost?.size ?? scheduleMedia?.size ?? 0;
  const hasMedia = Boolean(scheduleMedia || scheduleMediaHost);
  const toolType = mediaToolType(mediaMime);
  const toolFields = mediaToolFields(mediaTools, toolType, toStatus);
  // The stored file is 20 MB at most. A larger upload is accepted only when it
  // will be converted: a status, or a file with a chosen tool.
  const STORED_MAX_MB = 20;
  const UPLOAD_MAX_MB = 64;
  const uploadLimitMb = (mime: string) =>
    toStatus || mediaToolType(mime) ? UPLOAD_MAX_MB : STORED_MAX_MB;
  const needsTool =
    !toStatus && mediaSize > STORED_MAX_MB * 1024 * 1024 && !Object.keys(toolFields).length;
  const voiceStatus = toStatus && mediaType === "audio";
  const isLimitReached = schedules.length >= MAX_SCHEDULES;

  const zoneName = timezoneLongName(timezone || "UTC", intlLocale(language));

  const recurrencePreview = useMemo(
    () =>
      previewRecurrence(
        repeatKind,
        sendTime,
        weekdays,
        dayOfMonth,
        everyHours,
        hourlyMinute,
        zoneName,
        t,
      ),
    [repeatKind, sendTime, weekdays, dayOfMonth, everyHours, hourlyMinute, zoneName, t],
  );

  const onceLabel = useMemo(() => {
    if (!oneOffTime) return null;
    const ms = new Date(oneOffTime).getTime();
    if (!Number.isFinite(ms)) return null;
    return formatInstantInZone(ms, timezone || "UTC", intlLocale(language));
  }, [oneOffTime, timezone, language]);

  const loadSchedules = async () => {
    setLoading(true);
    try {
      const res = await api.getSchedules();
      if (res?.schedules) {
        setSchedules(res.schedules);
        if (res.timezone) setTimezone(res.timezone);
      }
      setError(null);
    } catch (err: any) {
      const message = userErrorMessage(t, err, "schedulesLoadError");
      setError(message);
      toast(message, "error");
    } finally {
      setLoading(false);
    }
  };

  const loadRecipients = async () => {
    setLoadingRecipients(true);
    try {
      const res = await api.getRecipients();
      if (res?.recipients) {
        setRecipients(res.recipients);
      }
    } catch {
      // silently handle, user can retry
    } finally {
      setLoadingRecipients(false);
    }
  };

  useEffect(() => {
    loadSchedules();
    if (isConnected) {
      loadRecipients();
    }
  }, [isConnected, reloadToken]);

  useEffect(() => {
    const draft = consumeScheduleShareDraft();
    if (!draft) return;
    resetForm();
    setToStatus(draft.toStatus);
    setMessage(draft.text);
    setScheduleMediaHost(draft.file);
    setShowAddModal(true);
    if (isConnected && !recipients.length) loadRecipients();
  }, []);

  const visible = useMemo(() => {
    const filtered = schedules.filter((s) => matchesSchedule(s, query, filters));
    const parts = labelRecipients(
      filtered.map(scheduleAsRecipient),
      (key) => t(key as MessageKey),
      language,
    );
    const rows = filtered.map((schedule, index) => ({
      schedule,
      parts: schedule.targetKind === "status" ? statusParts(schedule, t) : parts[index],
    }));
    return sortLabeled(rows, sort, language);
  }, [schedules, query, filters, sort, language, t]);

  const resetKey = `${query}|${sort}|${filters.type}|${filters.delivery}|${filters.media}`;
  const { page, pageCount, pageItems, setPage, total } = usePagination(visible, 20, resetKey);

  const activeFilters =
    (filters.type !== "any" ? 1 : 0) +
    (filters.delivery !== "any" ? 1 : 0) +
    (filters.media !== "any" ? 1 : 0);

  const clearFilters = () => {
    setQuery("");
    setFilters(EMPTY_SCHEDULE_FILTERS);
  };

  const handleDelete = async (id: string) => {
    try {
      await api.deleteSchedule(id);
      toast(t("savedSuccessfully"), "success");
      setSchedules((prev) => prev.filter((s) => s.id !== id));
    } catch (err: any) {
      toast(userErrorMessage(t, err, "scheduleDeleteError"), "error");
    }
  };

  const handleRetry = async (id: string) => {
    if (!isConnected) {
      toast(t("schedulesRetryDisconnected"), "warning");
      return;
    }
    try {
      await api.retrySchedule(id);
      toast(t("schedulesRetryTriggered"), "info");
      loadSchedules();
    } catch (err: any) {
      toast(userErrorMessage(t, err, "scheduleRetryError"), "error");
    }
  };

  const handleResume = async (id: string) => {
    if (!isConnected) {
      toast(t("schedulesRetryDisconnected"), "warning");
      return;
    }
    try {
      await api.resumeSchedule(id);
      toast(t("schedulesResumed"), "success");
    } catch (err: any) {
      toast(userErrorMessage(t, err, "scheduleResumeError"), "error");
    }
    loadSchedules();
  };

  const canRetry = (s: ScheduleItem) =>
    s.status === "failed" ||
    (s.type === "recurring" && s.status === "active" && s.lastDeliveryStatus === "failed");

  const deliveryStatus = (s: ScheduleItem) => {
    const failed = canRetry(s);
    const active = s.status === "active" || s.status === "pending";
    const paused = s.status === "paused" || s.status === "paused_restored";
    const label =
      s.status === "paused_restored"
        ? t("schedulesStatusRestored")
        : paused
          ? t("paused")
          : failed
            ? t("deliveryFailed")
            : active
              ? t("deliveryActive")
              : s.status;
    return (
      <StatusPill tone={failed ? "danger" : active ? "ok" : "neutral"}>
        {failed ? <AlertCircle size={13} /> : paused ? null : <CheckCircle2 size={13} />}
        <span>{label}</span>
      </StatusPill>
    );
  };

  const handlePickPhoneContact = async () => {
    const host = (window as { LevixHost?: { pickContact?: () => void } }).LevixHost;
    if (!host?.pickContact) {
      toast(t("schedulesPhoneBookAndroid"), "info");
      return;
    }
    const picked = await new Promise<{ name: string; phone: string } | null>((resolve) => {
      const onPicked = (ev: Event) => {
        window.removeEventListener("levix-contact", onPicked);
        const detail = (ev as CustomEvent).detail as { name?: string; phone?: string } | null;
        if (!detail?.phone) {
          resolve(null);
          return;
        }
        resolve({ name: String(detail.name || ""), phone: String(detail.phone) });
      };
      window.addEventListener("levix-contact", onPicked);
      try {
        host.pickContact?.();
      } catch {
        window.removeEventListener("levix-contact", onPicked);
        resolve(null);
      }
    });
    if (!picked) return;
    const jid = digitsToWhatsAppJid(picked.phone);
    if (!jid) {
      toast(t("schedulesInvalidNumber"), "error");
      return;
    }
    const phone = `+${jid.split("@")[0]}`;
    const saved = personName(picked.name);
    setSelectedRecipient({
      id: jid,
      name: saved || phone,
      savedName: saved,
      pushName: null,
      phone,
      type: "contact",
      nameSource: saved ? "saved" : "phone",
    });
  };

  const resetForm = () => {
    setSelectedRecipient(null);
    setSearchRecipient("");
    setMessage("");
    setScheduleType("recurring");
    setRepeatKind("daily");
    setSendTime("09:00");
    setWeekdays([1]);
    setDayOfMonth(1);
    setEveryHours(1);
    setHourlyMinute(0);
    setOneOffTime("");
    setScheduleMedia(null);
    setScheduleMediaHost(null);
    setToStatus(false);
    setAudienceMode("all");
    setAudienceIds([]);
    setMediaTools(EMPTY_MEDIA_TOOLS);
  };

  const clearScheduleMedia = () => {
    setScheduleMedia(null);
    setScheduleMediaHost(null);
    setMediaTools(EMPTY_MEDIA_TOOLS);
  };

  const pickHostMedia = async () => {
    try {
      const picked = await pickHostFile();
      if (!picked) return;
      const limit = uploadLimitMb(picked.mime || "");
      if (picked.size > limit * 1024 * 1024) {
        toast(t("feedbackFileTooLarge").replace("{max}", String(limit)), "error");
        return;
      }
      setScheduleMediaHost(picked);
    } catch (err: any) {
      toast(userErrorMessage(t, err, "attachmentError"), "error");
    }
  };

  const handleOpenAddModal = () => {
    if (!isConnected) {
      toast(t("schedulesNeedConnection"), "warning");
      return;
    }
    if (isLimitReached) {
      toast(t("maxSchedulesReached"), "warning");
      return;
    }
    resetForm();
    setShowAddModal(true);
    if (!recipients.length) loadRecipients();
  };

  const toggleWeekday = (day: number) => {
    setWeekdays((prev) =>
      prev.includes(day) ? prev.filter((d) => d !== day) : [...prev, day].sort((a, b) => a - b),
    );
  };

  const collectMissing = () => {
    const items: string[] = [];
    if (toStatus) {
      if (!hasMedia) items.push(t("statusMissingMedia"));
      if (audienceMode !== "all" && !audienceIds.length) items.push(t("statusMissingContacts"));
    } else {
      if (!selectedRecipient) items.push(t("schedulesMissingRecipient"));
      if (!message.trim() && !hasMedia) items.push(t("schedulesMissingMessage"));
    }
    if (needsTool) items.push(t("mediaMissingTool"));
    if (scheduleType === "once") {
      const when = oneOffTime ? new Date(oneOffTime).getTime() : 0;
      if (!when || when <= Date.now()) items.push(t("schedulesMissingWhen"));
    } else if (!recurrencePreview) {
      items.push(t("schedulesMissingRecurrence"));
    }
    return items;
  };

  const handleCreateSchedule = async () => {
    const missing = collectMissing();
    if (missing.length) {
      toast(
        fill(t("schedulesMissingHint"), { items: missing.join(t("schedulesMissingSep")) }),
        "warning",
      );
      return;
    }
    const targetJid = toStatus ? STATUS_JID : selectedRecipient?.id;
    if (!targetJid) return;

    setCreating(true);
    const payload: Record<string, unknown> = {
      targetJid,
      message: voiceStatus ? "" : message.trim(),
      type: scheduleType,
    };

    if (toStatus) {
      payload.audience = { mode: audienceMode, jids: audienceMode === "all" ? [] : audienceIds };
    } else if (selectedRecipient?.type === "contact") {
      const source: RecipientNameSource | undefined = selectedRecipient.nameSource;
      const targetName =
        personName(selectedRecipient.savedName) ||
        (source === "push"
          ? personName(selectedRecipient.pushName) || personName(selectedRecipient.name)
          : null) ||
        (source === "saved" ? personName(selectedRecipient.name) : null);
      if (targetName && !targetName.startsWith("+")) payload.targetName = targetName;
    }

    if (scheduleType === "recurring") {
      const recurrence: Record<string, unknown> = { kind: repeatKind };
      if (repeatKind === "hourly") {
        recurrence.everyHours = everyHours;
        recurrence.time = `00:${pad2(hourlyMinute)}`;
      } else {
        recurrence.time = sendTime;
        if (repeatKind === "weekly") recurrence.weekdays = weekdays;
        if (repeatKind === "monthly") recurrence.dayOfMonth = dayOfMonth;
      }
      payload.recurrence = recurrence;
    } else {
      payload.scheduledTime = new Date(oneOffTime).getTime();
    }

    Object.assign(payload, toolFields);

    try {
      // Multipart fields arrive as text parts: plain strings, except the
      // structured objects which the backend JSON-parses.
      const fields: Record<string, string> = {};
      for (const [key, value] of Object.entries(payload)) {
        fields[key] = typeof value === "object" ? JSON.stringify(value) : String(value);
      }
      if (scheduleMediaHost) {
        // Android host: the native bridge streams the file; the fields ride
        // along as text parts of the same multipart body.
        await uploadHostForm<{ success: boolean }>(
          "/dashboard/api/schedules",
          fields,
          scheduleMediaHost.token,
          UPLOAD_MAX_MB * 1024 * 1024 + 1024 * 1024,
        );
      } else if (scheduleMedia) {
        await api.postMultipart("/schedules", fields, scheduleMedia);
      } else {
        await api.createSchedule(payload);
      }
      toast(t("savedSuccessfully"), "success");
      setShowAddModal(false);
      resetForm();
      loadSchedules();
    } catch (err: any) {
      toast(userErrorMessage(t, err, "scheduleCreateError"), "error");
    } finally {
      setCreating(false);
    }
  };

  const filteredRecipients = useMemo(
    () => recipients.filter((item) => recipientMatches(item, searchRecipient)),
    [recipients, searchRecipient],
  );
  const filteredParts = useMemo(
    () => labelRecipients(filteredRecipients, (key) => t(key as MessageKey), language),
    [filteredRecipients, language, t],
  );
  const selectedParts = selectedRecipient
    ? recipientParts(selectedRecipient, (key) => t(key as MessageKey), language)
    : null;
  const summaryParts: RecipientParts | null = toStatus
    ? { title: t("scheduleStatus"), subtitle: "", kind: "status", distinguisher: "" }
    : selectedParts;
  const formMissing = collectMissing();
  const whenText = scheduleType === "recurring" ? recurrencePreview : onceLabel;
  const clockLabel = (() => {
    if (scheduleType === "once") return onceLabel;
    if (repeatKind === "hourly") {
      if (!Number.isInteger(hourlyMinute) || hourlyMinute < 0 || hourlyMinute > 59) return null;
      return fill(t("schedulesLocalTime"), {
        time: `00:${pad2(hourlyMinute)}`,
        zone: zoneName,
      });
    }
    if (!/^\d{1,2}:\d{2}$/.test(sendTime)) return null;
    const [hour, minute] = sendTime.split(":").map(Number);
    if (hour > 23 || minute > 59) return null;
    return fill(t("schedulesLocalTime"), { time: `${pad2(hour)}:${pad2(minute)}`, zone: zoneName });
  })();
  const detailParts = detailSchedule
    ? (visible.find((row) => row.schedule.id === detailSchedule.id)?.parts ??
      (detailSchedule.targetKind === "status"
        ? statusParts(detailSchedule, t)
        : recipientParts(
            scheduleAsRecipient(detailSchedule),
            (key) => t(key as MessageKey),
            language,
          )))
    : null;
  const kindWord = (kind: RecipientParts["kind"]) =>
    kind === "group"
      ? t("recipientGroup")
      : kind === "status"
        ? t("scheduleStatus")
        : t("recipientContact");

  const renderRowActions = (s: ScheduleItem, includeDetails: boolean) => (
    <>
      {s.status === "paused_restored" && (
        <IconButton
          label={t("schedulesResume")}
          icon={<Play size={16} />}
          onClick={() => {
            void handleResume(s.id);
          }}
        />
      )}
      {canRetry(s) && (
        <IconButton
          label={t("retryDelivery")}
          icon={<RefreshCw size={16} />}
          onClick={() => {
            void handleRetry(s.id);
          }}
        />
      )}
      {includeDetails && (
        <IconButton
          label={t("scheduleDetails")}
          variant="ghost"
          icon={<Eye size={16} />}
          onClick={() => setDetailSchedule(s)}
        />
      )}
      <OverflowMenu label={t("moreActions")}>
        <MenuItem
          danger
          icon={<Trash2 size={16} />}
          onSelect={() => {
            void handleDelete(s.id);
          }}
        >
          {t("delete")}
        </MenuItem>
      </OverflowMenu>
    </>
  );

  return (
    <div className="flex flex-col gap-5 sm:gap-6">
      {/* Offline Alert Banner */}
      {!isConnected && (
        <Callout
          tone="warn"
          title={t("schedulesDisconnectedTitle")}
          action={
            <Button variant="secondary" size="sm" onClick={() => onNavigate?.("connection")}>
              {t("schedulesGoToConnection")}
            </Button>
          }
        >
          {t("schedulesDisconnectedBody")}
        </Callout>
      )}

      <PageHeader
        icon={<Calendar size={24} />}
        title={
          <span className="inline-flex flex-wrap items-center gap-2">
            {t("schedules")}
            <Badge tone={isLimitReached ? "warn" : "info"}>
              {schedules.length} / {MAX_SCHEDULES} {t("scheduledCount")}
            </Badge>
          </span>
        }
        description={
          <>
            {t("timezoneLabel")}:{" "}
            <CodeText className="rounded border border-line bg-bg-soft px-1.5 py-0.5 font-semibold text-brand-cyan">
              {timezone}
            </CodeText>
          </>
        }
        actions={
          schedules.length > 0 ? (
            <Button
              variant="primary"
              size="lg"
              className="w-full sm:w-auto"
              icon={<Plus size={18} />}
              onClick={handleOpenAddModal}
              disabled={isLimitReached || !isConnected}
            >
              {!isConnected
                ? t("schedulesConnectionRequired")
                : isLimitReached
                  ? t("limitReached")
                  : t("scheduleNewMsg")}
            </Button>
          ) : undefined
        }
      />

      <SearchList
        query={query}
        onQueryChange={setQuery}
        searchName="schedule-search"
        searchPlaceholder={t("searchSchedules")}
        tour="schedules-list"
        surface="plain"
        controls={
          <>
            <SortMenu
              label={t("sort")}
              value={sort}
              onChange={setSort}
              options={[
                { value: "newest", label: t("sortNewest") },
                { value: "oldest", label: t("sortOldest") },
                { value: "target", label: t("thTarget") },
                { value: "status", label: t("thDelivery") },
              ]}
            />
            <FilterButton
              label={t("filter")}
              resetLabel={t("reset")}
              activeCount={activeFilters}
              onReset={() => setFilters(EMPTY_SCHEDULE_FILTERS)}
            >
              <RadioGroup
                label={t("thType")}
                name="schedule-type-filter"
                value={filters.type}
                onChange={(type) => setFilters((prev) => ({ ...prev, type }))}
                options={[
                  { value: "any", label: t("statusAny") },
                  { value: "recurring", label: t("typeRecurring") },
                  { value: "once", label: t("typeOnce") },
                ]}
              />
              <RadioGroup
                label={t("thDelivery")}
                name="schedule-delivery-filter"
                value={filters.delivery}
                onChange={(delivery) => setFilters((prev) => ({ ...prev, delivery }))}
                options={[
                  { value: "any", label: t("statusAny") },
                  { value: "active", label: t("deliveryActive") },
                  { value: "failed", label: t("deliveryFailed") },
                ]}
              />
              <RadioGroup
                label={t("thMedia")}
                name="schedule-media-filter"
                value={filters.media}
                onChange={(media) => setFilters((prev) => ({ ...prev, media }))}
                options={[
                  { value: "any", label: t("statusAny") },
                  { value: "with", label: t("mediaWith") },
                  { value: "without", label: t("mediaWithout") },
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

        {!loading && !error && schedules.length === 0 && (
          <EmptyState
            kind="empty"
            className="flex-1"
            visual="schedule"
            text={t("noSchedules")}
            action={
              <Button
                variant="primary"
                icon={<Plus size={16} />}
                onClick={handleOpenAddModal}
                disabled={!isConnected || isLimitReached}
              >
                {t("scheduleNewMsg")}
              </Button>
            }
          />
        )}

        {!loading && !error && schedules.length > 0 && visible.length === 0 && (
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
          <>
            <div className="grid grid-cols-1 gap-3 md:hidden">
              {pageItems.map(({ schedule: s, parts }) => (
                <Card key={s.id} className="flex flex-col gap-3">
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex min-w-0 items-start gap-3">
                      <RecipientKindIcon kind={parts.kind} size="md" />
                      <div className="min-w-0">
                        <TargetBlock
                          parts={parts}
                          showIcon={false}
                          titleClass="text-sm font-bold"
                        />
                        <p className="mt-0.5 truncate text-xs text-muted" dir="auto">
                          {scheduleWhen(s, language) || t("schedulesCustomWhen")}
                        </p>
                      </div>
                    </div>
                    <div className="flex shrink-0 items-center gap-1">
                      {renderRowActions(s, true)}
                    </div>
                  </div>

                  <UserText lines={2} className="text-sm text-text-main">
                    {scheduleMessagePreview(s)}
                  </UserText>

                  <div className="flex flex-wrap items-center gap-1.5">
                    {s.media && (
                      <Badge tone="info">
                        <Paperclip size={12} />
                        {mediaKindLabel(t, s.media.kind)}
                      </Badge>
                    )}
                    <Badge tone={s.type === "recurring" ? "info" : "neutral"}>
                      {s.type === "recurring" ? t("typeRecurring") : t("typeOnce")}
                    </Badge>
                    {deliveryStatus(s)}
                  </div>
                </Card>
              ))}
            </div>

            <Card padded={false} className="hidden overflow-hidden md:block">
              <div className="overflow-x-auto">
                <table className="w-full table-fixed border-collapse text-start text-sm">
                  <thead>
                    <tr className="bg-panel-raised border-b border-line text-xs font-bold text-muted uppercase tracking-wider">
                      <th className="w-[22%] px-4 py-4 text-start">{t("thTarget")}</th>
                      <th className="w-[30%] px-4 py-4 text-start">{t("thMessage")}</th>
                      <th className="w-[16%] px-4 py-4 text-start">{t("thSchedule")}</th>
                      <th className="w-[9%] px-4 py-4 text-start">{t("thType")}</th>
                      <th className="w-[13%] px-4 py-4 text-start">{t("thDelivery")}</th>
                      <th className="w-[10%] px-4 py-4 text-center">{t("thActions")}</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-line/40">
                    {pageItems.map(({ schedule: s, parts }) => (
                      <tr
                        key={s.id}
                        onClick={() => setDetailSchedule(s)}
                        className="cursor-pointer transition-colors hover:bg-panel-hover/50"
                      >
                        <td className="px-4 py-4 text-xs text-text-main">
                          <TargetBlock
                            parts={parts}
                            titleClass="text-xs font-semibold sm:text-sm"
                          />
                        </td>
                        <td className="px-4 py-4 text-xs text-text-main sm:text-sm">
                          <UserText lines={2}>{scheduleMessagePreview(s)}</UserText>
                        </td>
                        <td className="px-4 py-4 text-xs text-muted">
                          <span dir="auto">
                            {scheduleWhen(s, language) || t("schedulesCustomWhen")}
                          </span>
                        </td>
                        <td className="px-4 py-4">
                          <Badge tone={s.type === "recurring" ? "info" : "neutral"}>
                            {s.type === "recurring" ? t("typeRecurring") : t("typeOnce")}
                          </Badge>
                        </td>
                        <td className="px-4 py-4">{deliveryStatus(s)}</td>
                        <td className="px-4 py-4 text-center">
                          <div
                            className="flex items-center justify-center gap-1"
                            onClick={(event) => event.stopPropagation()}
                          >
                            {renderRowActions(s, false)}
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </Card>
          </>
        )}
      </SearchList>

      <Dialog
        isOpen={showAddModal}
        onClose={() => setShowAddModal(false)}
        title={t("scheduleNewMsg")}
        variant="mobileFullscreen"
        maxWidth="560px"
        footer={
          <DialogActions
            cancelLabel={t("cancel")}
            onCancel={() => setShowAddModal(false)}
            confirmLabel={creating ? t("saving") : t("scheduleAction")}
            onConfirm={handleCreateSchedule}
            loading={creating}
            disabled={creating || formMissing.length > 0}
          />
        }
      >
        <div className="flex flex-col gap-4 py-1">
          {/* Target Recipient Selector (No raw JIDs!) */}
          <div className="space-y-1.5">
            <FieldLabel>{t("scheduleDestination")}</FieldLabel>
            <SegmentedControl
              aria-label={t("scheduleDestination")}
              value={toStatus ? "status" : "chat"}
              onChange={(next) => {
                setToStatus(next === "status");
                // The two accept different files and sizes.
                clearScheduleMedia();
              }}
              options={[
                { value: "chat", label: t("scheduleDestinationChat") },
                { value: "status", label: t("scheduleStatus") },
              ]}
            />
          </div>

          {toStatus ? (
            <StatusAudienceFields
              mode={audienceMode}
              onModeChange={setAudienceMode}
              selected={audienceIds}
              onSelectedChange={setAudienceIds}
            />
          ) : (
            <div className="space-y-1.5">
              <FieldLabel>
                {t("selectRecipient")} <span className="text-danger">*</span>
              </FieldLabel>

              {selectedParts ? (
                <ListRow
                  variant="raised"
                  className="border border-brand-cyan/30 bg-selected"
                  leading={<RecipientKindIcon kind={selectedParts.kind} />}
                  title={
                    <UserText lines={1} dir={selectedParts.title.startsWith("+") ? "ltr" : "auto"}>
                      {selectedParts.title}
                    </UserText>
                  }
                  titleLines={1}
                  meta={
                    selectedParts.subtitle ? (
                      <span className="flex flex-wrap items-center gap-x-1.5">
                        <BidiText text={selectedParts.subtitle} />
                        <span>· {kindWord(selectedParts.kind)}</span>
                      </span>
                    ) : (
                      kindWord(selectedParts.kind)
                    )
                  }
                  trailing={
                    <IconButton
                      label={t("changeChat")}
                      variant="ghost"
                      icon={<X size={16} />}
                      onClick={() => setSelectedRecipient(null)}
                    />
                  }
                />
              ) : (
                <SearchList
                  query={searchRecipient}
                  onQueryChange={setSearchRecipient}
                  searchPlaceholder={t("searchRecipients")}
                  surface="scroll"
                  resultsClassName="h-72 px-2"
                  controls={
                    hasPhoneBookPicker() ? (
                      <Button
                        variant="secondary"
                        size="sm"
                        className="shrink-0"
                        icon={<BookUser size={15} />}
                        onClick={handlePickPhoneContact}
                        title={t("pickPhoneContactHint")}
                      >
                        <span className="sr-only sm:not-sr-only">{t("pickPhoneContact")}</span>
                      </Button>
                    ) : undefined
                  }
                  meta={
                    <span aria-live="polite">
                      {!loadingRecipients
                        ? fill(t("recipientResultCount"), { count: filteredRecipients.length })
                        : ""}
                    </span>
                  }
                >
                  {loadingRecipients ? (
                    <div className="m-auto flex justify-center p-4">
                      <Spinner label={t("loading")} />
                    </div>
                  ) : filteredRecipients.length === 0 ? (
                    <EmptyState
                      className="flex-1 bg-transparent px-4 py-4"
                      text={t("noRecipientsFound")}
                    />
                  ) : (
                    filteredRecipients.map((rec, index) => {
                      const row = filteredParts[index];
                      return (
                        <ListRow
                          key={rec.id}
                          variant="default"
                          selected={false}
                          onClick={() => setSelectedRecipient(rec)}
                          leading={<RecipientKindIcon kind={row.kind} />}
                          title={
                            <UserText lines={1} dir={row.title.startsWith("+") ? "ltr" : "auto"}>
                              {row.title}
                            </UserText>
                          }
                          titleLines={1}
                          meta={row.subtitle ? <BidiText text={row.subtitle} /> : undefined}
                        />
                      );
                    })
                  )}
                </SearchList>
              )}
            </div>
          )}

          <Field label={t("scheduleType")} htmlFor="schedule-type">
            <Select
              id="schedule-type"
              value={scheduleType}
              onChange={(e) => setScheduleType(e.target.value as "recurring" | "once")}
            >
              <option value="recurring">{t("scheduleRecurring")}</option>
              <option value="once">{t("scheduleOnce")}</option>
            </Select>
          </Field>

          {scheduleType === "recurring" ? (
            <div className="space-y-3 rounded-xl border border-line bg-panel-raised/40 p-3.5">
              <Field label={t("repeat")} htmlFor="repeat-kind">
                <Select
                  id="repeat-kind"
                  value={repeatKind}
                  onChange={(e) => setRepeatKind(e.target.value as RepeatKind)}
                >
                  <option value="daily">{t("repeatDaily")}</option>
                  <option value="weekly">{t("repeatWeekly")}</option>
                  <option value="monthly">{t("repeatMonthly")}</option>
                  <option value="hourly">{t("repeatHourly")}</option>
                </Select>
              </Field>

              {repeatKind === "weekly" && (
                <fieldset className="space-y-1.5">
                  <legend className="block text-xs font-bold text-text-main">
                    {t("weekdays")}
                  </legend>
                  <div className="flex flex-wrap gap-1.5">
                    {WEEKDAY_KEYS.map((key, day) => {
                      const selected = weekdays.includes(day);
                      return (
                        <Button
                          key={key}
                          size="sm"
                          variant={selected ? "primary" : "secondary"}
                          aria-pressed={selected}
                          onClick={() => toggleWeekday(day)}
                        >
                          {t(key)}
                        </Button>
                      );
                    })}
                  </div>
                </fieldset>
              )}

              {repeatKind === "monthly" && (
                <Field
                  label={t("dayOfMonth")}
                  htmlFor="day-of-month"
                  description={t("monthDayHint")}
                >
                  <Input
                    id="day-of-month"
                    type="number"
                    min={1}
                    max={31}
                    inputMode="numeric"
                    value={dayOfMonth}
                    onChange={(e) => setDayOfMonth(Number(e.target.value))}
                  />
                </Field>
              )}

              {repeatKind === "hourly" ? (
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <Field label={t("everyHours")} htmlFor="every-hours">
                    <Select
                      id="every-hours"
                      value={everyHours}
                      onChange={(e) => setEveryHours(Number(e.target.value))}
                    >
                      {HOURLY_INTERVALS.map((n) => (
                        <option key={n} value={n}>
                          {n}
                        </option>
                      ))}
                    </Select>
                  </Field>
                  <Field label={t("atMinute")} htmlFor="hourly-minute">
                    <Input
                      id="hourly-minute"
                      type="number"
                      min={0}
                      max={59}
                      inputMode="numeric"
                      value={hourlyMinute}
                      onChange={(e) => setHourlyMinute(Number(e.target.value))}
                      dir="ltr"
                    />
                  </Field>
                </div>
              ) : (
                <Field
                  label={
                    <>
                      {t("sendTime")}
                      <span className="ms-1.5 font-semibold text-muted">
                        (<CodeText>{timezone}</CodeText>)
                      </span>
                    </>
                  }
                  htmlFor="send-time"
                >
                  <Input
                    id="send-time"
                    type="time"
                    value={sendTime}
                    onChange={(e) => setSendTime(e.target.value)}
                    dir="ltr"
                  />
                </Field>
              )}

              {clockLabel && scheduleType === "recurring" ? (
                <p className="text-xs text-muted" dir="auto">
                  {clockLabel}
                </p>
              ) : null}
              <p className="rounded-lg border border-line bg-bg-soft px-3 py-2 text-xs text-text-main/90">
                <span className="font-bold text-muted">{t("recurrencePreview")}: </span>
                <span dir="auto">{recurrencePreview || "—"}</span>
              </p>
            </div>
          ) : (
            <Field label={t("deliveryDateTime")} htmlFor="one-off-time">
              <Input
                id="one-off-time"
                type="datetime-local"
                value={oneOffTime}
                onChange={(e) => setOneOffTime(e.target.value)}
                dir="ltr"
              />
              {clockLabel ? (
                <p className="mt-1.5 text-xs text-muted" dir="auto">
                  {clockLabel}
                </p>
              ) : null}
            </Field>
          )}

          {summaryParts && whenText ? (
            <p
              className="rounded-lg border border-line bg-bg-soft px-3 py-2 text-xs text-text-main"
              dir="auto"
            >
              <span>{t("schedulesSummaryTo")}</span>{" "}
              <UserText
                dir={summaryParts.title.startsWith("+") ? "ltr" : "auto"}
                className="font-semibold"
              >
                {summaryParts.title}
              </UserText>
              {summaryParts.subtitle ? (
                <>
                  {" "}
                  <BidiText text={`(${summaryParts.subtitle})`} />
                </>
              ) : null}
              <span>{t("schedulesSummarySep")}</span>
              <span dir="auto">{whenText}</span>
            </p>
          ) : null}

          {formMissing.length > 0 && (
            <StatusText id="schedule-missing" tone="muted" className="text-xs">
              {fill(t("schedulesMissingHint"), {
                items: formMissing.join(t("schedulesMissingSep")),
              })}
            </StatusText>
          )}

          {!voiceStatus && (
            <Field
              label={
                <>
                  {toStatus ? t("statusCaption") : t("messageText")}{" "}
                  {!toStatus && !hasMedia && <span className="text-danger">*</span>}
                </>
              }
              htmlFor="schedule-message"
            >
              <Textarea
                id="schedule-message"
                rows={3}
                placeholder={toStatus ? undefined : t("messagePlaceholder")}
                value={message}
                onChange={(e) => setMessage(e.target.value)}
              />
            </Field>
          )}

          {/* Optional media — image, video, audio or document */}
          <div className="space-y-1.5">
            <FieldLabel>
              {t("scheduleAttachMedia")} {toStatus && <span className="text-danger">*</span>}
            </FieldLabel>
            <div className="flex flex-wrap items-center gap-2">
              {scheduleMediaHost || scheduleMedia ? (
                <Chip removeLabel={t("scheduleRemoveMedia")} onRemove={clearScheduleMedia}>
                  <span className="inline-flex max-w-full items-center gap-1.5">
                    <Paperclip size={14} className="shrink-0 text-brand-cyan" aria-hidden />
                    <span className="truncate">
                      {scheduleMediaHost?.name ?? scheduleMedia?.name}
                    </span>
                  </span>
                </Chip>
              ) : (
                <Button
                  variant="secondary"
                  size="sm"
                  icon={<Paperclip size={14} className="text-brand-cyan" />}
                  onClick={() =>
                    canHostUploadForm() ? void pickHostMedia() : mediaInputRef.current?.click()
                  }
                >
                  {t("scheduleAttachMedia")}
                </Button>
              )}
              <span className="text-xs text-muted">
                {t(toStatus ? "statusMediaHint" : "scheduleMediaHint").replace(
                  "{max}",
                  String(toStatus ? UPLOAD_MAX_MB : STORED_MAX_MB),
                )}
              </span>
            </div>
            {!canHostUploadForm() && (
              <FileInput
                ref={mediaInputRef}
                aria-label={t("scheduleAttachMedia")}
                accept={toStatus ? "image/*,video/*,audio/*" : undefined}
                onFiles={([file]) => {
                  if (!file) return;
                  const limit = uploadLimitMb(file.type);
                  if (file.size > limit * 1024 * 1024) {
                    toast(t("feedbackFileTooLarge").replace("{max}", String(limit)), "error");
                    return;
                  }
                  setScheduleMedia(file);
                }}
              />
            )}
          </div>

          {needsTool && (
            <StatusText tone="warn" className="text-xs">
              {t("mediaTooLarge")}
            </StatusText>
          )}
          {toolType && (
            <MediaTools
              type={toolType}
              toStatus={toStatus}
              values={mediaTools}
              onChange={setMediaTools}
            />
          )}
        </div>
      </Dialog>

      <Dialog
        isOpen={!!detailSchedule}
        onClose={() => setDetailSchedule(null)}
        title={t("scheduleDetails")}
        maxWidth="560px"
        footer={
          <div className="flex w-full items-center justify-between gap-2">
            {detailSchedule?.status === "paused_restored" ? (
              <IconButton
                label={t("schedulesResume")}
                icon={<Play size={16} />}
                onClick={() => {
                  const id = detailSchedule.id;
                  setDetailSchedule(null);
                  void handleResume(id);
                }}
              />
            ) : detailSchedule && canRetry(detailSchedule) ? (
              <IconButton
                label={t("retryDelivery")}
                icon={<RefreshCw size={16} />}
                onClick={() => {
                  const id = detailSchedule.id;
                  setDetailSchedule(null);
                  void handleRetry(id);
                }}
              />
            ) : (
              <span />
            )}
            <div className="flex items-center gap-2">
              <Button variant="secondary" onClick={() => setDetailSchedule(null)}>
                {t("close")}
              </Button>
              <OverflowMenu label={t("moreActions")}>
                <MenuItem
                  danger
                  icon={<Trash2 size={16} />}
                  onSelect={() => {
                    const id = detailSchedule?.id;
                    setDetailSchedule(null);
                    if (id) void handleDelete(id);
                  }}
                >
                  {t("delete")}
                </MenuItem>
              </OverflowMenu>
            </div>
          </div>
        }
      >
        {detailSchedule && (
          <div className="flex flex-col gap-3.5 py-1 text-xs sm:text-sm">
            <DetailRow label={t("thTarget")}>
              {detailParts ? (
                <TargetBlock
                  parts={detailParts}
                  showIcon={false}
                  showKind
                  kindLabel={kindWord(detailParts.kind)}
                  titleClass="font-semibold"
                />
              ) : null}
            </DetailRow>
            <DetailRow label={t("thMessage")}>
              {detailSchedule.message ? (
                <UserText className="whitespace-pre-wrap">{detailSchedule.message}</UserText>
              ) : (
                <span className="text-muted">—</span>
              )}
            </DetailRow>
            {detailSchedule.media && (
              <DetailRow label={t("detailMedia")}>
                <span className="inline-flex items-center gap-1.5 min-w-0">
                  <Paperclip size={13} className="text-brand-cyan shrink-0" />
                  <UserText lines={1}>
                    {mediaKindLabel(t, detailSchedule.media.kind)}
                    {detailSchedule.media.fileName ? ` · ${detailSchedule.media.fileName}` : ""}
                  </UserText>
                </span>
              </DetailRow>
            )}
            <DetailRow label={t("thSchedule")}>
              <span dir="auto">
                {scheduleWhen(detailSchedule, language) || t("schedulesCustomWhen")}
              </span>
            </DetailRow>
            <DetailRow label={t("thType")}>
              {detailSchedule.type === "recurring" ? t("typeRecurring") : t("typeOnce")}
            </DetailRow>
            <DetailRow label={t("thDelivery")}>{deliveryStatus(detailSchedule)}</DetailRow>
            {detailSchedule.lastRunAt && (
              <DetailRow label={t("detailLastRun")}>
                {new Date(detailSchedule.lastRunAt).toLocaleString(
                  intlLocale(language, { ar: "ar-EG", en: "en-GB" }),
                )}
              </DetailRow>
            )}
            {detailSchedule.lastError && (
              <DetailRow label={t("detailError")}>
                <span className="text-danger break-words" dir="auto">
                  {userErrorMessage(t, { code: detailSchedule.lastError }, "scheduleDeliveryError")}
                </span>
              </DetailRow>
            )}
            {detailSchedule.createdAt && (
              <DetailRow label={t("detailCreated")}>
                {new Date(detailSchedule.createdAt).toLocaleString(
                  intlLocale(language, { ar: "ar-EG", en: "en-GB" }),
                )}
              </DetailRow>
            )}
          </div>
        )}
      </Dialog>
    </div>
  );
};
