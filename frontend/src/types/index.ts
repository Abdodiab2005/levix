// file: frontend/src/types/index.ts

import type { Language } from "../i18n/translations";

export interface BrandInfo {
  name: string;
  tagline: string;
  author: string;
  repo: string;
  version?: string;
}

export type SessionState =
  | "idle"
  | "starting"
  | "waiting_for_qr"
  | "linking"
  | "connected"
  | "reconnecting"
  | "disconnected"
  | "paused"
  | "retry_exhausted"
  | "logged_out"
  | "error"
  | "consent_required";

export type SessionStage =
  | "idle"
  | "starting"
  | "awaiting_qr"
  | "requesting_code"
  | "awaiting_code"
  | "linking"
  | "initializing"
  | "ready"
  | "reconnecting"
  | "paused"
  | "disconnected"
  | "retry_exhausted"
  | "logged_out"
  | "error"
  | "consent_required";

export interface SessionStatus {
  state: SessionState;
  stage?: SessionStage;
  transportConnected?: boolean;
  runtimeReady?: boolean;
  attemptId?: string;
  receivedPendingNotifications?: boolean;
  since?: number | null;
  status?: string;
  qr?: string | null;
  pairingCode?: string | null;
  pairingMethod?: "qr" | "pairing" | null;
  pairingPhone?: string | null;
  retryInSeconds?: number | null;
  error?: string | null;
  proxyChanged?: boolean;
  canStart?: boolean;
  canStop?: boolean;
  canUnlink?: boolean;
  linked?: boolean;
  connected?: boolean;
  consentRequired?: boolean;
  reason?: string | null;
  isOnline?: boolean;
  terminal?: boolean;
  hasQr?: boolean;
  hasPairingCode?: boolean;
  user?: {
    id: string;
    name?: string;
  } | null;
}

export interface LegalPart {
  title: string;
  sections: Array<{ heading: string; paragraphs: string[] }>;
}

export interface LegalTermsResponse {
  success: boolean;
  version: string;
  locale: string;
  requestedLocale: string | null;
  sha256: string;
  effective: string;
  terms: LegalPart;
  privacy: LegalPart;
  links: { privacyPolicy: string; license: string; website: string };
  locales: string[];
  consent: {
    ok: boolean;
    reason: string | null;
    accepted: {
      termsVersion: string;
      locale: string;
      acceptedAt: string;
      appVersion: string;
    } | null;
  };
}

export interface DashboardStats {
  totalGroups: number;
  totalUsers: number;
  totalNotes?: number;
  totalDebts?: number;
  totalTodos?: number;
  totalWarnings?: number;
  commandCount: number;
  uptime: number;
  activeSchedules: number;
  version: string;
}

export interface SettingItem {
  key: string;
  value: any;
  type: "string" | "number" | "boolean" | "json";
  description: string;
  category: "general" | "ai" | "proxy" | "security" | "storage";
  secret?: boolean;
  restart?: boolean;
}

/** The four levels runtime-config.PERMISSION_LEVELS stores. */
export type PermissionLevel = "MEMBERS" | "ADMINS_ONLY" | "ADMINS_OWNER" | "OWNER_ONLY";

export interface CommandItem {
  name: string;
  aliases: string[];
  description: string;
  descriptions?: Partial<Record<Language, string>>;
  usage?: string | null;
  usages?: Partial<Record<Language, string>> | null;
  /** "general", or "group" for a `group/<name>` sub-command. */
  category?: string;
  /** The permissions key: the name, or `group:<name>` for a sub-command. */
  key?: string;
  chat: "all" | "group" | "private";
  permission: PermissionLevel;
  defaultPermission: PermissionLevel;
  /** Declares `userAdminRequired` — a real WhatsApp group admin, so the level is fixed. */
  permissionLocked?: boolean;
  enabled: boolean;
  overridden: boolean;
}

export interface ScheduleMedia {
  kind: "image" | "video" | "audio" | "document" | string;
  mimeType?: string;
  fileName?: string | null;
}

/** Where a displayed name came from. "none" means the label is only a fallback. */
export type RecipientNameSource = "saved" | "push" | "subject" | "phone" | "none";

export interface DashboardRecipient {
  id: string;
  name: string;
  type: "group" | "contact";
  phone?: string | null;
  savedName?: string | null;
  pushName?: string | null;
  memberCount?: number | null;
  nameSource?: RecipientNameSource;
}

export type StatusAudienceMode = "all" | "except" | "only";

export interface StatusContact {
  id: string;
  name: string;
  phone: string;
}

export interface ScheduleItem {
  id: string;
  type: "recurring" | "once";
  targetJid: string;
  targetLabel?: string;
  targetKind?: "group" | "contact" | string;
  targetPhone?: string | null;
  targetNameSource?: RecipientNameSource;
  savedName?: string | null;
  pushName?: string | null;
  phone?: string | null;
  message: string;
  cronString?: string;
  scheduledTime?: number;
  when: string;
  whenAr?: string;
  whenByLocale?: Partial<Record<Language, string>>;
  status:
    | "active"
    | "pending"
    | "paused"
    | "paused_restored"
    | "sent"
    | "failed"
    | "expired"
    | "invalid"
    | "completed";
  createdAt?: number;
  lastRunAt?: number;
  lastDeliveryStatus?: "success" | "failed";
  lastError?: string;
  media?: ScheduleMedia;
  /** Status posts only. Null once an unlink removed the audience. */
  audience?: { mode: StatusAudienceMode; count: number } | null;
}

/** The effective per-group moderation policy (POLICY-DESIGN section 1). */
export interface ModerationPolicy {
  mode: "simple" | "severity";
  limit: number;
  limitAction: "KICK" | "FLAG";
  features: {
    antilink: "DELETE" | "WARN" | "KICK" | null;
    media: "DELETE" | "WARN" | "KICK" | null;
    antiforward: "DELETE" | "WARN" | "KICK";
    forbidden: "DELETE" | "WARN" | "KICK" | null;
    antispam: "WARN" | "KICK" | null;
  };
  hitMerge: "max" | "sum";
  weights: {
    antilink: number;
    media: number;
    antiforward: number;
    forbidden: number;
    antispam: number;
    manual: number;
  };
  flagAt: number;
  kickAt: number;
  decay: { mode: "off" | "expire" | "step"; days: number };
  membership: "keep" | "clear";
  flag: {
    notify: "group" | "silent";
    mentionAdmins: boolean;
    cooldownMinutes: number;
    whileFlagged: "record" | "hold" | "escalate";
    escalateAfter: number;
  };
}

/** Dotted field name -> visible. A missing key is visible. */
export type ModerationPolicyVisibility = Record<string, boolean>;

export interface ModerationPolicyFieldError {
  field: string;
  code: "unknown" | "type" | "enum" | "range" | "conflict" | string;
  message: string;
}

export interface GroupItem {
  id: string;
  jid: string;
  subject: string | null;
  memberCount: number | null;
  /**
   * The effective policy from the GET. The panel may also send a sparse patch
   * (Partial) — PATCH /groups/:id accepts both shapes.
   */
  moderation_policy?: Partial<ModerationPolicy>;
  moderation_policy_visibility?: ModerationPolicyVisibility;
  antilink: { enabled: boolean; mode: string; allowed_domains: string[]; action?: string };
  antispam: { enabled: boolean; time_window: number; message_count: number; action?: string };
  media_control: { enabled: boolean; blocked_types: string[]; action?: string };
  antiduplicate: {
    enabled: boolean;
    hours: number;
    minLength: number;
    action: "DELETE" | "WARN" | "KICK";
  };
  antiforward: { enabled: boolean; action?: string };
  welcome_system: { enabled: boolean; messages: string[] };
  warn_system: { max_warnings: number; action: string };
  join_requests: { auto_approve_enabled: boolean };
  rules: string;
  mediaRestriction: string;
  welcomeEnabled: boolean;
  forbidden_words?: { enabled: boolean; count: number; action?: string };
  moderation_summary?: Partial<Record<Language, string>>;
  flagged_members?: FlaggedMember[];
}

export interface FlaggedMember {
  user_id: string;
  name: string;
  phone: string | null;
  warn_count: number;
  last_rule: string;
  flagged_at: number;
  reasons: string[];
}

export interface LogItem {
  time: string;
  level: "info" | "warn" | "error" | "debug";
  msg: string;
  context?: any;
}

export interface Sticker {
  id: string;
  name: string;
  animated: boolean;
  width: number;
  height: number;
  durationMs: number;
  fileSize: number;
  sourceMime: string;
  source: string;
  favorite: boolean;
  createdAt: number;
  updatedAt: number;
  lastUsedAt: number | null;
  packIds: string[];
  url: string;
  thumbUrl: string;
  hasAudio?: boolean;
  audioUrl?: string | null;
}

export interface Pack {
  id: string;
  name: string;
  count: number;
  coverUrl: string | null;
  previewUrls?: string[];
  createdAt: number;
  updatedAt: number;
}

export interface EditOptions {
  fit?: "contain" | "cover";
  zoom?: number;
  panX?: number;
  panY?: number;
  rotate?: 0 | 90 | 180 | 270;
  background?: string;
  removeBackground?: { mode: "plain"; tolerance?: number } | null;
  trim?: { start: number; duration: number } | null;
  sound?: boolean;
}

/** Panel create job. `MEDIA_HUB` is the Android handoff; everything else is an upload. */
export type StickerJobSource = "PANEL_UPLOAD" | "MEDIA_HUB";

export interface StickerUpload {
  uploadId: string;
  kind: string;
  mime: string;
  width: number;
  height: number;
  durationMs: number;
  animated: boolean;
  size: number;
}

export interface StickerList {
  items: Sticker[];
  total: number;
}

export interface StickerBulkResult {
  affected: number;
  skipped: Array<{ id: string; code: string }>;
}

export interface StickerFile {
  blob: Blob;
  fileName: string | null;
  /** Set on a PNG export of an animated sticker (X-Levix-Animated: 1). */
  animated: boolean;
}

export interface Job {
  id: string;
  state: "queued" | "running" | "done" | "failed";
  stage: "probing" | "decoding" | "encoding" | "optimizing" | null;
  progress: number;
  error: { code: string; message?: string; packs?: Array<{ id: string; name: string }> } | null;
  sticker: Sticker | null;
  created: boolean | null;
  qualityReduced: boolean | null;
}

export type AutoDeleteMatch = "contains" | "word" | "exact";
export type AutoDeleteChatScope = "all" | "groups" | "private";
export type AutoDeleteSenderMode = "everyone" | "selected";

export interface AutoDeleteSenders {
  mode: AutoDeleteSenderMode;
  list: string[];
}

export interface AutoDeleteRuleInput {
  name?: string | null;
  enabled?: boolean;
  keywords?: string[];
  match?: AutoDeleteMatch;
  chatScope?: AutoDeleteChatScope;
  senders?: AutoDeleteSenders;
  includeOwn?: boolean;
  forEveryone?: boolean;
  keepCopy?: boolean;
}

export interface AutoDeleteRule {
  id: number;
  name: string | null;
  enabled: boolean;
  keywords: string[];
  match: AutoDeleteMatch;
  chatScope: AutoDeleteChatScope;
  senders: AutoDeleteSenders;
  includeOwn: boolean;
  forEveryone: boolean;
  keepCopy: boolean;
  deletedCount: number;
  lastDeletedAt: number | null;
  createdAt: number;
  updatedAt: number;
}

export interface AutoDeleteLogEntry {
  id: number;
  ruleId: number;
  chatJid: string;
  sender: string | null;
  text: string;
  mediaType: string;
  mode: string;
  createdAt: number;
}

export type ReactionTransition = "add" | "change" | "remove";
export type ReactionOriginalType =
  | "text"
  | "voice"
  | "audio"
  | "image"
  | "video"
  | "document"
  | "sticker";
export type ReactionSenderRole =
  | "any"
  | "owner"
  | "bot_admin"
  | "group_admin"
  | "member"
  | "owner_group_admin";
export type ReactionSenderMode =
  | "any"
  | "owner_group_admin"
  | "owner"
  | "group_admin"
  | "selected"
  | "custom";
export type ReactionAction = "stt" | "ping";
export type ReactionCommandMode = "none" | "quote" | "args" | "unsupported";

export interface ReactionCommandField {
  id: string;
  maxLength: number;
  required: boolean;
  pattern?: string;
}

export interface ReactionCommandSpec {
  key: string;
  name: string;
  description: string;
  mode: ReactionCommandMode;
  fields: ReactionCommandField[];
  originalTypes: ReactionOriginalType[];
  destructive: boolean;
  transitions: ReactionTransition[];
  quote: boolean;
  reason: string | null;
}

export type ReactionDestinationMode = "same_chat" | "owner_private";
export type ReactionStatusCode =
  | "AUTOMATION_OFF"
  | "RULE_OFF"
  | "RULE_INVALID"
  | "NOT_CONNECTED"
  | "ACTION_DISABLED"
  | "STT_DISABLED"
  | "STT_KEY_MISSING"
  | "OWNER_NOT_LINKED"
  | "CANDIDATE_LIMIT"
  | "READY";

export interface ReactionCommandRef {
  name: string;
  args: string[];
}

export interface ReactionDefinition {
  version: 1 | 2;
  emoji: string;
  transitions: ReactionTransition[];
  originalTypes: ReactionOriginalType[];
  senders: {
    role: ReactionSenderRole;
    ids: string[];
  };
  action?: ReactionAction;
  command?: ReactionCommandRef;
  destination: {
    mode: ReactionDestinationMode;
  };
  allowOthersOnLinkedMessages?: boolean;
}

export interface ReactionRuntime {
  lastCode: string | null;
  lastAt: number | null;
  counts: Record<string, number>;
}

/** Keys match the 07b action-limit literals the management facade exports. */
export interface ReactionLimits {
  perReactor: number;
  perChat: number;
  perRule: number;
  windowMs: number;
  globalJobs: number;
  candidateLimit: number;
}

export interface ReactionRule {
  scope: "all" | "selected";
  chatJids: string[];
  id: string;
  revision: string;
  chatJid: string;
  chatName: string;
  priority: number;
  enabled: boolean;
  enabledAt: number | null;
  definition: ReactionDefinition;
  valid: boolean;
  statuses: ReactionStatusCode[];
  overlaps: string[];
  runtime: ReactionRuntime;
}

export interface ReactionIssue {
  field: string;
  code: string;
}

export type ReactionRuleWrite = ({ scope: "all" } | { scope: "selected"; chatJids: string[] }) & {
  priority: number;
  definition: ReactionDefinition;
};

export interface ReactionOverview {
  latest?: { code: string; at: number; reason: string | null } | null;
  success: boolean;
  automation: { enabled: boolean; revision: string; windowMinutes: number };
  connection: { connected: boolean };
  owner: { linked: boolean };
  limits: ReactionLimits;
  rules: ReactionRule[];
}

export interface Capabilities {
  webp: boolean;
  animated: boolean;
  gif: boolean;
  mp4: boolean;
  backgroundRemoval: string[];
  limits: {
    uploadBytes: number;
    videoSeconds: number;
    stickerSeconds: number;
    maxSide: number;
    libraryMax: number;
    packsMax: number;
  };
}

export interface ClientDiagnostics {
  schema?: number;
  nativeApp?: string;
  android?: string;
  device?: string;
  abi?: string;
  webview?: string;
  screen?: string;
  language?: Language;
  theme?: "light" | "dark";
  connectivity?: "wifi" | "cellular" | "ethernet" | "vpn" | "none" | "unknown";
  memory?: "ok" | "low" | "unknown";
  storage?: "ok" | "low" | "unknown";
  [key: string]: any;
}

export interface DiagnosticsObject {
  schema: number;
  levix?: string;
  node?: string;
  platform?: string;
  nativeApp?: string;
  android?: string;
  device?: string;
  abi?: string;
  webview?: string;
  screen?: string;
  language?: Language;
  theme?: "light" | "dark";
  connectivity?: "wifi" | "cellular" | "ethernet" | "vpn" | "none" | "unknown";
  memory?: "ok" | "low" | "unknown";
  storage?: "ok" | "low" | "unknown";
  [key: string]: any;
}

export type CrashReportCategory =
  | "android-crash"
  | "android-anr"
  | "android-native"
  | "web-error"
  | "web-rejection"
  | "react-render"
  | "node-uncaught"
  | "node-rejection";

export interface Breadcrumb {
  at: string;
  kind: "nav" | "lifecycle" | "action";
  name: string;
}

export interface CrashReportInput {
  category: CrashReportCategory;
  error: {
    type: string;
    message: string;
    stack: string[] | string;
  };
  screen: string;
  breadcrumbs: Breadcrumb[];
  device: Record<string, any>;
}

export interface CrashReportItem {
  schema: 1;
  id: string;
  fingerprint: string;
  createdAt: string;
  category: CrashReportCategory;
  error: {
    type: string;
    message: string;
    stack: string[];
  };
  screen: string;
  app?: {
    levix?: string;
    nativeApp?: string;
    node?: string;
    platform?: string;
  };
  device?: Record<string, any>;
  breadcrumbs: Breadcrumb[];
  /** The sanitized technical log tail that the send uploads. */
  debugLog?: string;
  /** Server id of that frozen tail. Send passes it back; the panel does not show it. */
  debugLogId?: string;
  status?: "pending" | "failed";
  lastError?: string | null;
}

export interface SentCrashReportItem {
  id: string;
  sentAt: string;
  category: string;
  type: string;
}

export interface TodoRow {
  user_id: string;
  ownerName?: string | null;
  tasks: Array<
    string | { text?: string; task?: string; title?: string; done?: boolean; completed?: boolean }
  >;
}

export interface TodosResponse {
  success: boolean;
  accountEpoch: number;
  selfLinked: boolean;
  limits: {
    maxTasks: number;
    maxTaskChars: number;
  };
  todos: TodoRow[];
}

export interface DebtItem {
  id: number;
  group_id: string;
  debtor_id: string;
  creditor_id: string;
  debtorName?: string | null;
  creditorName?: string | null;
  chatName?: string | null;
  amount: number;
  currency: string;
  description: string | null;
  created_at: number;
  settled: boolean;
  settled_at: number | null;
}

export interface DebtCurrencyTotal {
  currency: string;
  total: number;
  count: number;
}

export interface DebtsResponse {
  success: boolean;
  accountEpoch: number;
  selfLinked: boolean;
  limits: {
    maxDebtsPerChat: number;
    maxDescriptionChars: number;
    maxCurrencyChars: number;
  };
  debts: DebtItem[];
  summary?: {
    unsettledTotals: DebtCurrencyTotal[];
    latestUnsettled: DebtItem[];
  };
}

export interface NoteItem {
  group_id: string;
  groupName?: string | null;
  keyword: string;
  note_text: string;
}

export interface NotesResponse {
  success: boolean;
  accountEpoch: number;
  total: number;
  limits: {
    maxKeywordChars: number;
    maxTextChars: number;
  };
  notes: NoteItem[];
}

export interface WarningEntry {
  reason?: string;
  by?: string;
  byName?: string | null;
  date?: string;
  points?: number;
  rules?: string[];
  messageId?: string;
}

export interface WarningRow {
  group_id: string;
  groupName?: string | null;
  user_id: string;
  userName?: string | null;
  warnings: WarningEntry[];
}

export interface WarningsResponse {
  success: boolean;
  accountEpoch: number;
  warnings: WarningRow[];
}
