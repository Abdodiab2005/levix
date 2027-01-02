import { userErrorMessage } from "../utils/userError";
// file: frontend/src/views/SettingsView.tsx

import {
  CirclePlay,
  Compass,
  Download,
  FileText,
  Globe,
  HardDrive,
  Key,
  Lock,
  Mail,
  MessageSquareHeart,
  Save,
  Share2,
  Shield,
  Sliders,
  Terminal,
  Trash2,
  Upload,
} from "lucide-react";
import type React from "react";
import { useEffect, useRef, useState } from "react";
import { ApiError, api } from "../api/client";
import { FeedbackForm } from "../components/FeedbackForm";
import { useGuidedTour } from "../components/GuidedTour";
import { useToast } from "../components/Toasts";
import {
  Badge,
  Button,
  CodeText,
  ConfirmDialog,
  Field,
  FileInput,
  FormActions,
  IconButton,
  Input,
  LoadingState,
  PasswordInput,
  SaveField,
  Section,
  Select,
  Spinner,
  StatusText,
  Tabs,
  Textarea,
  Toggle,
  UserText,
  useDirtyForm,
  useSavedValue,
} from "../components/ui";
import { useI18n } from "../context/I18nContext";
import { type Language, LOCALES, type translations } from "../i18n/translations";
import { fill } from "../utils/fill";
import { timezoneLabel } from "../utils/timezoneLabel";
import { BackupView } from "./BackupView";
import { DiagnosticsView } from "./DiagnosticsView";
import { AiReplyLanguageField, BotLanguageField } from "./settings/LanguageFields";
import { splitSettings } from "./settings/settingsRows";
import { useSaveLabels } from "./settings/useSaveLabels";

type SettingsTab =
  | "general"
  | "integrations"
  | "proxy"
  | "security"
  | "storage"
  | "backup"
  | "feedback"
  | "diagnostics";

const SETTINGS_TABS: SettingsTab[] = [
  "general",
  "integrations",
  "proxy",
  "security",
  "storage",
  "backup",
  "feedback",
  "diagnostics",
];

function tabFromHash(): SettingsTab {
  const parts = window.location.hash.replace(/^#\/?/, "").split("/");
  if (parts[0] === "settings" && parts[1]) {
    // #settings/plus moved to #plus and #settings/about opens the About dialog; App.tsx rewrites both.
    if (parts[1] === "plus" || parts[1] === "about") return "general";
    if (SETTINGS_TABS.includes(parts[1] as SettingsTab)) {
      return parts[1] as SettingsTab;
    }
  }
  return "general";
}

function isPrefixHash(): boolean {
  const parts = window.location.hash.replace(/^#\/?/, "").split("/");
  return parts[0] === "settings" && parts[1] === "general" && parts[2] === "prefix";
}

const PREFIX_PRESETS = ["!", "/", ".", "#", "$", "?"];

// Marker written by the backend's settingsTransfer service — anything else is
// not a settings file and is refused before it can touch anything.
const EXPORT_FORMAT = "levix-settings";

// UTF-8-safe base64 for handing the export to the Android host bridge.
function toBase64(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

type RecoveryPhase = "email" | "code";
type TranslationKey = keyof (typeof translations)["en"];

/** Stable relay/route codes become sentences. `backToEmail` means the code is dead. */
function recoveryMessage(
  t: (key: TranslationKey, fallback?: string) => string,
  err: unknown,
): { text: string; backToEmail: boolean } {
  const data = err instanceof ApiError ? err.data : null;
  const code = typeof data?.error === "string" ? data.error : "";
  const backToEmail = code === "expired" || code === "no_pending" || code === "too_many_attempts";
  switch (code) {
    case "invalid_email":
      return { text: t("recoveryErrInvalidEmail"), backToEmail };
    case "wrong_password":
      return { text: t("recoveryErrWrongPassword"), backToEmail };
    case "throttled":
      return {
        text: fill(t("recoveryErrThrottled"), { n: Number(data?.retryAfter) || 60 }),
        backToEmail,
      };
    case "rate_limited":
      return {
        text: data?.retryAfter
          ? fill(t("recoveryErrThrottled"), { n: data.retryAfter })
          : t("recoveryErrRateLimited"),
        backToEmail,
      };
    case "":
    case "unavailable":
      return { text: t("recoveryErrUnavailable"), backToEmail };
    case "invalid":
      return { text: t("recoveryErrInvalid"), backToEmail };
    case "wrong_code": {
      const left =
        data?.attemptsLeft == null
          ? ""
          : ` ${fill(t("recoveryErrAttemptsLeft"), { n: data.attemptsLeft })}`;
      return { text: `${t("recoveryErrWrongCode")}${left}`, backToEmail };
    }
    case "expired":
    case "no_pending":
    case "too_many_attempts":
      return { text: t("recoveryErrExpired"), backToEmail };
    default:
      return { text: userErrorMessage(t, err, "recoveryErrFailed"), backToEmail: false };
  }
}

/**
 * Recovery email lives on the security tab, beside the password. The address
 * is verified with its own code and is never shown in full — the API returns
 * a mask. A replacement stays pending until that code is verified.
 */
function RecoveryEmailCard() {
  const { t, language } = useI18n();
  const { toast } = useToast();
  const [loaded, setLoaded] = useState(false);
  const [loadError, setLoadError] = useState(false);
  const [verified, setVerified] = useState(false);
  const [needsVerification, setNeedsVerification] = useState(false);
  const [masked, setMasked] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);
  const [phase, setPhase] = useState<RecoveryPhase>("email");
  const [draft, setDraft] = useState("");
  const [current, setCurrent] = useState("");
  const [code, setCode] = useState("");
  const [sending, setSending] = useState(false);
  const [emailError, setEmailError] = useState<string | null>(null);
  const [codeError, setCodeError] = useState<string | null>(null);
  const [confirmRemove, setConfirmRemove] = useState(false);
  const [removing, setRemoving] = useState(false);
  // Removing the address re-verifies the panel password, like binding does.
  const [removePassword, setRemovePassword] = useState("");
  const [removeError, setRemoveError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    api
      .getRecoveryEmail()
      .then((res) => {
        if (cancelled) return;
        setVerified(Boolean(res.verified));
        setNeedsVerification(Boolean(res.needsVerification));
        setMasked(typeof res.masked === "string" ? res.masked : null);
        setLoaded(true);
      })
      .catch(() => {
        if (cancelled) return;
        setLoadError(true);
        setLoaded(true);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  function resetDraft() {
    setPhase("email");
    setDraft("");
    setCurrent("");
    setCode("");
    setEmailError(null);
    setCodeError(null);
  }

  function startChange() {
    setEditing(true);
    resetDraft();
  }

  function cancelEdit() {
    setEditing(false);
    resetDraft();
  }

  async function onSubmit(event: React.FormEvent) {
    event.preventDefault();
    if (sending) return;
    setSending(true);
    if (phase === "email") {
      setEmailError(null);
      try {
        await api.startRecoveryEmail(draft.trim(), current, language);
        setPhase("code");
        setCurrent("");
        setCode("");
        setCodeError(null);
      } catch (err) {
        setEmailError(recoveryMessage(t, err).text);
      } finally {
        setSending(false);
      }
      return;
    }

    setCodeError(null);
    try {
      const res = await api.verifyRecoveryEmail(code.trim());
      setVerified(true);
      setNeedsVerification(false);
      setMasked(res.masked);
      setEditing(false);
      resetDraft();
      toast(t("recoveryEmailVerified"), "success");
    } catch (err) {
      const mapped = recoveryMessage(t, err);
      if (mapped.backToEmail) {
        setPhase("email");
        setCode("");
        setCodeError(null);
        setEmailError(mapped.text);
      } else {
        setCodeError(mapped.text);
      }
    } finally {
      setSending(false);
    }
  }

  async function onRemove() {
    if (!removePassword) {
      setRemoveError(t("currentPasswordRequired"));
      return;
    }
    setRemoving(true);
    setRemoveError(null);
    try {
      await api.deleteRecoveryEmail(removePassword);
      setVerified(false);
      setNeedsVerification(false);
      setMasked(null);
      setEditing(false);
      resetDraft();
      setConfirmRemove(false);
      setRemovePassword("");
      toast(t("recoveryEmailRemoved"), "success");
    } catch (err) {
      setRemoveError(recoveryMessage(t, err).text);
    } finally {
      setRemoving(false);
    }
  }

  const showForm = !loadError && loaded && (!verified || editing || phase === "code");

  return (
    <Section
      divided
      icon={<Mail size={20} />}
      title={t("recoveryEmailTitle")}
      description={t("recoveryEmailDesc")}
      className="max-w-xl"
    >
      <p className="text-xs text-muted">{t("recoveryEmailTokenPolicy")}</p>
      {needsVerification && <StatusText tone="warn">{t("recoveryEmailReverify")}</StatusText>}

      {loadError ? (
        <StatusText>{t("recoveryErrFailed")}</StatusText>
      ) : !loaded ? (
        <Spinner className="size-5" label={t("loading")} />
      ) : masked && !editing && phase === "email" ? (
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div className="min-w-0">
            <p className="text-xs font-bold text-text-main">{t("recoveryEmailCurrent")}</p>
            <UserText dir="ltr" className="font-mono text-sm text-text-main">
              {masked}
            </UserText>
          </div>
          <div className="flex items-center gap-2">
            {verified && (
              <Button variant="secondary" onClick={startChange}>
                {t("recoveryEmailChange")}
              </Button>
            )}
            <IconButton
              label={t("recoveryEmailRemove")}
              variant="danger"
              icon={<Trash2 size={16} />}
              onClick={() => setConfirmRemove(true)}
            />
          </div>
        </div>
      ) : null}

      {showForm && (
        <form onSubmit={onSubmit} className="flex flex-col gap-3.5">
          {verified && masked && (
            <div className="flex flex-col gap-1">
              <p className="text-xs text-muted">{t("recoveryEmailStays")}</p>
              <UserText dir="ltr" className="font-mono text-sm text-text-main">
                {masked}
              </UserText>
            </div>
          )}

          {phase === "email" ? (
            <>
              <Field label={t("recoveryEmailLabel")} htmlFor="recovery-email" error={emailError}>
                <Input
                  id="recovery-email"
                  type="text"
                  inputMode="email"
                  autoComplete="email"
                  technical
                  spellCheck={false}
                  autoCapitalize="off"
                  autoCorrect="off"
                  required
                  value={draft}
                  onChange={(event) => setDraft(event.target.value)}
                />
              </Field>
              <Field
                label={t("currentPassword")}
                description={t("recoveryEmailPasswordHint")}
                htmlFor="recovery-current-password"
              >
                <PasswordInput
                  id="recovery-current-password"
                  autoComplete="current-password"
                  required
                  value={current}
                  onChange={(event) => setCurrent(event.target.value)}
                />
              </Field>
            </>
          ) : (
            <Field
              label={t("recoveryEmailCode")}
              description={t("recoveryEmailCodeSent")}
              htmlFor="recovery-code"
              error={codeError}
            >
              <Input
                id="recovery-code"
                type="text"
                inputMode="numeric"
                autoComplete="one-time-code"
                technical
                className="font-mono"
                maxLength={6}
                required
                value={code}
                onChange={(event) => setCode(event.target.value)}
              />
            </Field>
          )}

          <div className="flex flex-wrap items-center gap-2">
            <Button type="submit" variant="primary" loading={sending}>
              {phase === "email" ? t("recoveryEmailSendCode") : t("recoveryEmailVerify")}
            </Button>
            {phase === "code" ? (
              <Button
                variant="ghost"
                onClick={() => {
                  setPhase("email");
                  setCode("");
                  setCodeError(null);
                }}
                disabled={sending}
              >
                {t("cancel")}
              </Button>
            ) : (
              editing && (
                <Button variant="ghost" onClick={cancelEdit} disabled={sending}>
                  {t("cancel")}
                </Button>
              )
            )}
          </div>
        </form>
      )}

      <ConfirmDialog
        isOpen={confirmRemove}
        onClose={() => {
          if (!removing) {
            setConfirmRemove(false);
            setRemovePassword("");
            setRemoveError(null);
          }
        }}
        onConfirm={onRemove}
        title={t("recoveryEmailRemoveTitle")}
        description={t("recoveryEmailRemoveDesc")}
        confirmLabel={t("delete")}
        cancelLabel={t("cancel")}
        variant="danger"
        loading={removing}
      >
        <Field
          label={t("currentPassword")}
          description={t("recoveryEmailRemovePasswordHint")}
          htmlFor="recovery-remove-password"
          error={removeError}
        >
          <PasswordInput
            id="recovery-remove-password"
            autoComplete="current-password"
            required
            value={removePassword}
            onChange={(event) => setRemovePassword(event.target.value)}
          />
        </Field>
      </ConfirmDialog>
    </Section>
  );
}

export const SettingsView: React.FC = () => {
  const { t, language, setLanguage } = useI18n();
  const { toast } = useToast();
  const guided = useGuidedTour();
  const labels = useSaveLabels();
  const [activeTab, setActiveTab] = useState<SettingsTab>(() => tabFromHash());

  useEffect(() => {
    const handleHash = () => {
      const tab = tabFromHash();
      setActiveTab((prev) => (prev !== tab ? tab : prev));
    };
    window.addEventListener("hashchange", handleHash);
    return () => window.removeEventListener("hashchange", handleHash);
  }, []);

  const handleTabChange = (tab: SettingsTab) => {
    setActiveTab(tab);
    window.location.hash = `settings/${tab}`;
  };
  const [settings, setSettings] = useState<Record<string, any>>({});
  const [pdfLimitMeta, setPdfLimitMeta] = useState({ min: 10, max: 200, default: 40 });
  const [configuredKeys, setConfiguredKeys] = useState<Record<string, boolean>>({});
  const [loading, setLoading] = useState(true);
  const prefixInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (loading || activeTab !== "general" || !isPrefixHash()) return;
    prefixInputRef.current?.scrollIntoView?.({ behavior: "smooth", block: "center" });
    prefixInputRef.current?.focus();
    window.history.replaceState(null, "", "#settings/general");
  }, [loading, activeTab]);

  // Prefix management state
  const [prefix, setPrefix] = useState<string>("!");
  const [prefixInput, setPrefixInput] = useState<string>("!");
  const [savingPrefix, setSavingPrefix] = useState(false);
  const livePrefix = prefixInput || prefix;

  // Password visibility & changes
  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [changingPass, setChangingPass] = useState(false);

  // Settings export / import
  const [exportingSettings, setExportingSettings] = useState(false);
  const [applyingImport, setApplyingImport] = useState(false);
  const [importPreview, setImportPreview] = useState<any>(null);
  const importFileRef = useRef<HTMLInputElement>(null);

  const persistSetting = async (key: string, value: any) => {
    await api.updateSetting(key, value);
    const secret = key.endsWith("_api_key") || key === "whatsapp_proxy_password";
    if (secret) {
      setSettings((prev) => ({ ...prev, [key]: "" }));
      setConfiguredKeys((prev) => ({ ...prev, [key]: Boolean(String(value || "").trim()) }));
    } else {
      setSettings((prev) => ({ ...prev, [key]: value }));
    }
  };

  const persistToggle = async (key: string, value: boolean) => {
    setSettings((prev) => ({ ...prev, [key]: value }));
    try {
      await api.updateSetting(key, value);
      toast(t("savedSuccessfully"), "success");
    } catch (err: any) {
      toast(userErrorMessage(t, err, "saveFailed"), "error");
      await loadSettings();
    }
  };

  const panelLang = useSavedValue<Language>(language);
  const botLang = useSavedValue(String(settings["bot_language"] || "auto"));
  const aiReplyLang = useSavedValue(String(settings["ai_reply_language"] || "follow_bot"));
  const timezone = useSavedValue(String(settings["bot_timezone"] || "Africa/Cairo"));
  const zoneLabel = timezoneLabel(timezone.value, language);
  const replyRoute = useSavedValue(String(settings["reply_route"] || "same_chat"));
  const replyChat = useSavedValue(String(settings["reply_route_chat"] || ""));
  const replyOverrides = useSavedValue(String(settings["reply_route_overrides"] || ""));
  const progressStyle = useSavedValue(String(settings["progress_style"] || "reaction"));
  const connectionLogLevel = useSavedValue(String(settings["connection_log_level"] || "info"));
  const weatherKey = useSavedValue(String(settings["openweathermap_api_key"] || ""));
  const forwardTtl = useSavedValue(Number(settings["forward_score_ttl_days"] || 30));
  const maxFetch = useSavedValue(Number(settings["max_fetch_bytes"] || 524288));
  const stickerLimit = useSavedValue(Number(settings["sticker_library_limit"] || 1000));
  const pdfMergeMaxMb = useSavedValue(Number(settings.pdf_merge_max_mb || pdfLimitMeta.default));
  const pdfSplitMaxFiles = useSavedValue(Number(settings.pdf_split_max_files || 5));
  const pdfSplitDelivery = useSavedValue(String(settings.pdf_split_delivery || "files"));
  const autoDeleteKeep = useSavedValue(Number(settings["auto_delete_keep_days"] || 30));
  const delayForm = useDirtyForm({
    min: Number(settings["bot_min_delay_ms"] ?? 400),
    max: Number(settings["bot_max_delay_ms"] ?? 900),
  });
  const proxyForm = useDirtyForm({
    protocol: String(settings["whatsapp_proxy_protocol"] || "http"),
    host: String(settings["whatsapp_proxy_host"] || ""),
    port: Number(settings["whatsapp_proxy_port"] || 0),
    username: String(settings["whatsapp_proxy_username"] || ""),
    password: String(settings["whatsapp_proxy_password"] || ""),
  });

  const handleExportSettings = async () => {
    setExportingSettings(true);
    try {
      const payload = await api.exportSettings();
      const json = JSON.stringify(payload, null, 2);
      const fileName = `levix-settings-${payload.exportedAt?.slice(0, 10) || "export"}.json`;

      // Inside the Android host a blob download is a dead end — the WebView
      // has no download manager wired for blob: URLs, so the file would just
      // vanish. Hand the bytes to the host instead: it saves into
      // Downloads/Levix and answers with the location to show.
      const host = (window as any).LevixHost;
      if (host && typeof host.saveExportFile === "function") {
        const result = JSON.parse(host.saveExportFile(fileName, toBase64(json)));
        if (!result?.ok) throw new Error(result?.error || t("exportSettingsError"));
        toast(`${t("exportSettingsSuccess")} — ${t("exportSavedTo")} ${result.dir}`, "success");
        return;
      }

      const blob = new Blob([json], { type: "application/json" });
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = fileName;
      link.click();
      URL.revokeObjectURL(url);
      toast(t("exportSettingsSuccess"), "success");
    } catch (err: any) {
      toast(userErrorMessage(t, err, "exportSettingsError"), "error");
    } finally {
      setExportingSettings(false);
    }
  };

  const handleImportFile = async (file: File) => {
    let payload: any;
    try {
      payload = JSON.parse(await file.text());
    } catch {
      toast(t("importSettingsError"), "error");
      return;
    }
    if (payload?.format !== EXPORT_FORMAT) {
      toast(t("importSettingsError"), "error");
      return;
    }
    setImportPreview(payload);
  };

  const handleImportApply = async () => {
    if (!importPreview) return;
    setApplyingImport(true);
    try {
      const report = await api.importSettings(importPreview);
      const bits = [`${report.applied?.length || 0} ${t("importSettingsCount")}`];
      if (report.skipped?.length) {
        bits.push(`${t("importSkipped")}: ${report.skipped.length}`);
      }
      if (report.restartNeeded?.length) {
        bits.push(`${t("importRestartNeeded")}: ${report.restartNeeded.length}`);
      }
      if (report.reenabledCommands?.length) {
        bits.push(`${t("importReenabled")}: ${report.reenabledCommands.join(", ")}`);
      }
      toast(
        `${t("importSuccess")} — ${bits.join(" · ")}`,
        report.reenabledCommands?.length ? "info" : "success",
      );
      setImportPreview(null);
      await loadSettings();
    } catch (err: any) {
      toast(userErrorMessage(t, err, "importSettingsApplyError"), "error");
    } finally {
      setApplyingImport(false);
    }
  };

  const loadSettings = async () => {
    try {
      const res = await api.getSettings();
      if (res?.settings) {
        const { values, configured } = splitSettings(res.settings);
        setSettings(values);
        setConfiguredKeys(configured);
        const pdfMeta = res.settings.find((row: any) => row.key === "pdf_merge_max_mb");
        if (pdfMeta) {
          setPdfLimitMeta({
            min: Number(pdfMeta.min) || 10,
            max: Number(pdfMeta.max) || 200,
            default: Number(pdfMeta.default) || 40,
          });
        }
      }
      if (res?.prefix) {
        setPrefix(res.prefix);
        setPrefixInput(res.prefix);
      }
    } catch (err: any) {
      toast(userErrorMessage(t, err, "settingsLoadError"), "error");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadSettings();
  }, []);

  const handleSavePrefix = async (valToSave?: string) => {
    const target = (valToSave !== undefined ? valToSave : prefixInput).trim();
    if (!target || target.length > 3) {
      toast(t("prefixValidation"), "error");
      return;
    }

    setSavingPrefix(true);
    try {
      await api.updatePrefix(target);
      setPrefix(target);
      setPrefixInput(target);
      toast(`${t("prefixUpdated")} (${target})`, "success");
    } catch (err: any) {
      toast(userErrorMessage(t, err, "prefixSaveError"), "error");
    } finally {
      setSavingPrefix(false);
    }
  };

  const handlePasswordChange = async (e: React.FormEvent) => {
    e.preventDefault();
    if (newPassword !== confirmPassword) {
      toast(t("passwordMatchError"), "error");
      return;
    }
    if (newPassword.length < 8) {
      toast(t("passwordMinLength"), "error");
      return;
    }

    setChangingPass(true);
    try {
      await api.changePassword(currentPassword, newPassword);
      toast(t("passwordChangedSuccess"), "success");
      setCurrentPassword("");
      setNewPassword("");
      setConfirmPassword("");
    } catch (err: any) {
      toast(userErrorMessage(t, err, "passwordChangeError"), "error");
    } finally {
      setChangingPass(false);
    }
  };

  if (loading) {
    return <LoadingState text={t("loading")} />;
  }

  return (
    <div className="flex flex-col gap-5 sm:gap-6">
      <Tabs
        value={activeTab}
        onChange={(v) => handleTabChange(v as SettingsTab)}
        aria-label={t("settings")}
        className="overflow-x-auto no-scrollbar"
        options={[
          { value: "general", label: t("tabGeneral"), icon: <Sliders size={17} /> },
          { value: "integrations", label: t("tabIntegrations"), icon: <Key size={17} /> },
          { value: "proxy", label: t("tabProxy"), icon: <Globe size={17} /> },
          { value: "security", label: t("tabSecurity"), icon: <Shield size={17} /> },
          { value: "storage", label: t("tabStorage"), icon: <HardDrive size={17} /> },
          { value: "backup", label: t("tabBackup"), icon: <HardDrive size={17} /> },
          { value: "feedback", label: t("tabFeedback"), icon: <MessageSquareHeart size={17} /> },
          { value: "diagnostics", label: t("tabDiagnostics"), icon: <FileText size={17} /> },
        ]}
      />

      {activeTab === "general" && (
        <div className="flex flex-col gap-6">
          <Section
            icon={<Terminal size={22} />}
            title={t("prefixTitle")}
            description={t("prefixDesc")}
            actions={
              <div className="flex items-center gap-2">
                <span className="text-xs font-semibold text-muted">{t("activePrefix")}:</span>
                <Badge tone="info">
                  <CodeText>{prefix}</CodeText>
                </Badge>
              </div>
            }
            data-tour="settings-general"
          >
            <div className="flex flex-col items-stretch gap-4 sm:flex-row sm:items-center">
              <div className="flex min-w-0 flex-col gap-1.5 sm:max-w-72">
                <span className="text-xs font-semibold text-muted">{t("prefixPresets")}</span>
                <div className="flex max-w-full flex-wrap items-center gap-2">
                  {PREFIX_PRESETS.map((p) => {
                    const isCurrent = prefix === p;
                    return (
                      <IconButton
                        key={p}
                        label={p}
                        size="md"
                        pressed={isCurrent}
                        className="shrink-0"
                        onClick={() => {
                          setPrefixInput(p);
                          handleSavePrefix(p);
                        }}
                      >
                        <CodeText>{p}</CodeText>
                      </IconButton>
                    );
                  })}
                </div>
              </div>

              <Field label={t("changePrefix")} htmlFor="command-prefix" className="flex-1">
                <div className="flex flex-wrap items-center gap-2">
                  <Input
                    ref={prefixInputRef}
                    id="command-prefix"
                    technical
                    type="text"
                    className="w-20 text-center font-mono sm:w-24"
                    maxLength={3}
                    placeholder={t("prefixPlaceholder")}
                    value={prefixInput}
                    onChange={(e) => setPrefixInput(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") handleSavePrefix();
                    }}
                  />
                  <Button
                    variant="primary"
                    icon={<Save size={16} />}
                    onClick={() => handleSavePrefix()}
                    disabled={savingPrefix || prefixInput.trim() === prefix}
                    loading={savingPrefix}
                  >
                    {savingPrefix ? t("saving") : t("prefixSaveBtn")}
                  </Button>
                </div>
              </Field>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <span className="text-xs font-semibold text-muted sm:text-sm">
                {t("prefixPreview")}
              </span>
              <Badge tone="info">
                <CodeText>{`${livePrefix}help`}</CodeText>
              </Badge>
              <Badge tone="info">
                <CodeText>{`${livePrefix}lang ar`}</CodeText>
              </Badge>
              <Badge tone="info">
                <CodeText>{`${livePrefix}sticker`}</CodeText>
              </Badge>
            </div>
          </Section>

          <Section divided title={t("settingsBehaviorTitle")}>
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
              <SaveField
                label={t("interfaceLanguage")}
                description={t("interfaceLanguageDesc")}
                htmlFor="panel-language"
                dirty={panelLang.dirty}
                saving={panelLang.status === "saving"}
                justSaved={panelLang.status === "saved"}
                error={panelLang.error}
                onSave={() => panelLang.save(async (next) => setLanguage(next))}
                onRevert={panelLang.revert}
                {...labels.field}
              >
                <Select
                  id="panel-language"
                  value={panelLang.value}
                  onChange={(e) => {
                    const next = e.target.value;
                    const locale = LOCALES.find((item) => item.code === next);
                    if (locale) panelLang.setValue(locale.code);
                  }}
                >
                  {LOCALES.map((locale) => (
                    <option key={locale.code} value={locale.code}>
                      {`${locale.name} (${t(locale.dir === "rtl" ? "settingsDirRtl" : "settingsDirLtr")})`}
                    </option>
                  ))}
                </Select>
              </SaveField>

              <BotLanguageField id="bot-language" field={botLang} persist={persistSetting} />
              <AiReplyLanguageField
                id="ai-reply-language"
                field={aiReplyLang}
                persist={persistSetting}
              />

              <div className="flex min-w-0 flex-col gap-1.5">
                <SaveField
                  label={t("botTimezone")}
                  description={t("botTimezoneDesc")}
                  htmlFor="bot-timezone"
                  dirty={timezone.dirty}
                  saving={timezone.status === "saving"}
                  justSaved={timezone.status === "saved"}
                  error={timezone.error}
                  onSave={() => timezone.save((next) => persistSetting("bot_timezone", next))}
                  onRevert={timezone.revert}
                  {...labels.field}
                >
                  <Input
                    id="bot-timezone"
                    type="text"
                    technical
                    className="font-mono"
                    placeholder="Africa/Cairo"
                    value={timezone.value}
                    onChange={(e) => timezone.setValue(e.target.value)}
                  />
                </SaveField>
                {zoneLabel && <p className="text-sm text-text-main">{zoneLabel}</p>}
                {timezone.value.trim() && (
                  <CodeText className="text-xs text-muted">{timezone.value.trim()}</CodeText>
                )}
              </div>
            </div>

            <form
              className="flex flex-col gap-3"
              onSubmit={(event) => {
                event.preventDefault();
                void delayForm.save(async (draft) => {
                  if (draft.min > draft.max)
                    throw new ApiError(400, "DELAY_RANGE_INVALID", { code: "DELAY_RANGE_INVALID" });
                  await persistSetting("bot_min_delay_ms", draft.min);
                  await persistSetting("bot_max_delay_ms", draft.max);
                });
              }}
              onKeyDown={(event) => {
                if (event.key === "Escape") delayForm.revert();
              }}
            >
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <Field
                  label={t("botMinDelay")}
                  description={t("delaysDesc")}
                  htmlFor="bot-min-delay"
                >
                  <Input
                    id="bot-min-delay"
                    type="number"
                    value={delayForm.draft.min}
                    onChange={(e) => delayForm.setField("min", Number(e.target.value))}
                  />
                </Field>
                <Field label={t("botMaxDelay")} htmlFor="bot-max-delay">
                  <Input
                    id="bot-max-delay"
                    type="number"
                    value={delayForm.draft.max}
                    onChange={(e) => delayForm.setField("max", Number(e.target.value))}
                  />
                </Field>
              </div>
              <FormActions
                dirty={delayForm.dirty}
                saving={delayForm.status === "saving"}
                justSaved={delayForm.status === "saved"}
                error={delayForm.error}
                onDiscard={delayForm.revert}
                {...labels.form}
              />
            </form>
          </Section>

          <Section
            divided
            icon={<MessageSquareHeart size={20} />}
            title={t("replyRoute")}
            description={t("replyRouteDesc")}
          >
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <SaveField
                label={t("replyRoute")}
                htmlFor="reply-route"
                dirty={replyRoute.dirty}
                saving={replyRoute.status === "saving"}
                justSaved={replyRoute.status === "saved"}
                error={replyRoute.error}
                onSave={() => replyRoute.save((next) => persistSetting("reply_route", next))}
                onRevert={replyRoute.revert}
                {...labels.field}
              >
                <Select
                  id="reply-route"
                  value={replyRoute.value}
                  onChange={(e) => replyRoute.setValue(e.target.value)}
                >
                  <option value="same_chat">{t("replyRouteSame")}</option>
                  <option value="owner_private">{t("replyRouteOwner")}</option>
                  <option value="authorized_chat">{t("replyRouteAuthorized")}</option>
                </Select>
              </SaveField>
              <SaveField
                label={t("replyRouteChat")}
                description={t("replyRouteChatDesc")}
                htmlFor="reply-route-chat"
                dirty={replyChat.dirty}
                saving={replyChat.status === "saving"}
                justSaved={replyChat.status === "saved"}
                error={replyChat.error}
                onSave={() =>
                  replyChat.save((next) => persistSetting("reply_route_chat", next.trim()))
                }
                onRevert={replyChat.revert}
                {...labels.field}
              >
                <Input
                  id="reply-route-chat"
                  type="text"
                  technical
                  dir="auto"
                  className="font-mono"
                  value={replyChat.value}
                  onChange={(e) => replyChat.setValue(e.target.value)}
                />
              </SaveField>
            </div>
            <SaveField
              label={t("replyRouteOverrides")}
              description={t("replyRouteOverridesDesc")}
              htmlFor="reply-route-overrides"
              dirty={replyOverrides.dirty}
              saving={replyOverrides.status === "saving"}
              justSaved={replyOverrides.status === "saved"}
              error={replyOverrides.error}
              onSave={() =>
                replyOverrides.save((next) => persistSetting("reply_route_overrides", next.trim()))
              }
              onRevert={replyOverrides.revert}
              {...labels.field}
            >
              <Textarea
                id="reply-route-overrides"
                dir="auto"
                rows={3}
                className="font-mono"
                value={replyOverrides.value}
                onChange={(e) => replyOverrides.setValue(e.target.value)}
              />
            </SaveField>
            <SaveField
              label={t("progressStyle")}
              description={t("progressStyleDesc")}
              htmlFor="progress-style"
              dirty={progressStyle.dirty}
              saving={progressStyle.status === "saving"}
              justSaved={progressStyle.status === "saved"}
              error={progressStyle.error}
              onSave={() => progressStyle.save((next) => persistSetting("progress_style", next))}
              onRevert={progressStyle.revert}
              {...labels.field}
            >
              <Select
                id="progress-style"
                value={progressStyle.value}
                onChange={(e) => progressStyle.setValue(e.target.value)}
              >
                <option value="reaction">{t("progressStyleReaction")}</option>
                <option value="text">{t("progressStyleText")}</option>
                <option value="private">{t("progressStylePrivate")}</option>
              </Select>
            </SaveField>
            <Toggle
              label={t("scheduleAdminOnly")}
              description={t("scheduleAdminOnlyDesc")}
              checked={Boolean(settings["schedule_group_admin_only"])}
              onChange={(val) => persistToggle("schedule_group_admin_only", val)}
            />
            <Toggle
              label={t("replyHideProgress")}
              description={t("replyHideProgressDesc")}
              checked={Boolean(settings["reply_hide_progress"])}
              onChange={(val) => persistToggle("reply_hide_progress", val)}
            />
            <Toggle
              label={t("messageWatermark")}
              description={t("messageWatermarkDesc")}
              checked={Boolean(settings["message_watermark"])}
              onChange={(val) => persistToggle("message_watermark", val)}
            />
          </Section>

          <Section
            divided
            icon={<Share2 size={20} />}
            title={t("shareSettingsTitle")}
            description={t("shareSettingsDesc")}
          >
            <div className="flex flex-wrap items-center gap-2">
              <Button
                variant="secondary"
                icon={<Upload size={16} />}
                onClick={handleExportSettings}
                loading={exportingSettings}
              >
                {t("exportAction")}
              </Button>
              <Button
                variant="secondary"
                icon={<Download size={16} />}
                onClick={() => importFileRef.current?.click()}
              >
                {t("importSettings")}
              </Button>
            </div>
            <FileInput
              ref={importFileRef}
              accept="application/json,.json"
              aria-label={t("importSettings")}
              tabIndex={-1}
              onFiles={([file]) => void handleImportFile(file)}
            />
          </Section>

          <Section
            divided
            icon={<Compass size={20} />}
            title={t("tourReplayTitle")}
            description={t("tourReplayDesc")}
          >
            <div className="flex flex-wrap items-center gap-2">
              <Button
                variant="secondary"
                icon={<CirclePlay size={16} />}
                onClick={() => guided?.startMainTour()}
              >
                {t("tourReplayAction")}
              </Button>
            </div>
          </Section>
        </div>
      )}

      {activeTab === "integrations" && (
        <Section className="gap-5">
          <p className="text-sm text-muted">{t("integrationsDesc")}</p>

          <div className="grid grid-cols-1 gap-5 md:grid-cols-2">
            <SaveField
              label={t("weatherApiKey")}
              description={t("settingsWeatherDesc")}
              htmlFor="weather-api-key"
              dirty={weatherKey.dirty}
              saving={weatherKey.status === "saving"}
              justSaved={weatherKey.status === "saved"}
              error={weatherKey.error}
              onSave={() =>
                weatherKey.save(async (next) => {
                  await persistSetting("openweathermap_api_key", next);
                  weatherKey.setValue("");
                })
              }
              onRevert={weatherKey.revert}
              {...labels.field}
            >
              <PasswordInput
                id="weather-api-key"
                className="font-mono"
                placeholder={
                  configuredKeys.openweathermap_api_key ? "••••••••••••" : "OpenWeatherMap API Key"
                }
                value={weatherKey.value}
                onChange={(e) => weatherKey.setValue(e.target.value)}
              />
            </SaveField>
          </div>
        </Section>
      )}

      {activeTab === "proxy" && (
        <Section
          icon={<Globe size={22} />}
          title={t("proxyTitle")}
          description={t("proxyDesc")}
          actions={
            <Toggle
              className="shrink-0"
              aria-label={t("proxyTitle")}
              checked={Boolean(settings["whatsapp_proxy_enabled"])}
              onChange={(val) => persistToggle("whatsapp_proxy_enabled", val)}
            />
          }
          className="gap-5"
        >
          <form
            className="flex flex-col gap-4"
            onSubmit={(event) => {
              event.preventDefault();
              void proxyForm.save(async (draft) => {
                await persistSetting("whatsapp_proxy_protocol", draft.protocol);
                await persistSetting("whatsapp_proxy_host", draft.host);
                await persistSetting("whatsapp_proxy_port", draft.port);
                await persistSetting("whatsapp_proxy_username", draft.username);
                if (draft.password.trim()) {
                  await persistSetting("whatsapp_proxy_password", draft.password);
                }
                proxyForm.setDraft({ ...draft, password: "" });
              });
            }}
            onKeyDown={(event) => {
              if (event.key === "Escape") proxyForm.revert();
            }}
          >
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
              <Field label={t("proxyProtocol")} htmlFor="proxy-protocol">
                <Select
                  id="proxy-protocol"
                  value={proxyForm.draft.protocol}
                  onChange={(e) => proxyForm.setField("protocol", e.target.value)}
                >
                  <option value="http">HTTP</option>
                  <option value="https">HTTPS</option>
                  <option value="socks5">SOCKS5</option>
                </Select>
              </Field>

              <Field label={t("proxyHost")} htmlFor="proxy-host">
                <Input
                  id="proxy-host"
                  type="text"
                  technical
                  className="font-mono"
                  placeholder="proxy.example.com"
                  value={proxyForm.draft.host}
                  onChange={(e) => proxyForm.setField("host", e.target.value)}
                />
              </Field>

              <Field label={t("proxyPort")} htmlFor="proxy-port">
                <Input
                  id="proxy-port"
                  type="number"
                  placeholder="1080"
                  value={proxyForm.draft.port}
                  onChange={(e) => proxyForm.setField("port", Number(e.target.value))}
                />
              </Field>

              <Field label={t("proxyUsername")} htmlFor="proxy-username">
                <Input
                  id="proxy-username"
                  type="text"
                  technical
                  className="font-mono"
                  value={proxyForm.draft.username}
                  onChange={(e) => proxyForm.setField("username", e.target.value)}
                />
              </Field>

              <Field label={t("proxyPassword")} htmlFor="proxy-password">
                <PasswordInput
                  id="proxy-password"
                  placeholder={configuredKeys.whatsapp_proxy_password ? "••••••••••••" : undefined}
                  value={proxyForm.draft.password}
                  onChange={(e) => proxyForm.setField("password", e.target.value)}
                />
              </Field>
            </div>
            <FormActions
              dirty={proxyForm.dirty}
              saving={proxyForm.status === "saving"}
              justSaved={proxyForm.status === "saved"}
              error={proxyForm.error}
              onDiscard={proxyForm.revert}
              {...labels.form}
            />
          </form>
        </Section>
      )}

      {activeTab === "security" && (
        <div className="flex flex-col gap-6">
          <Section
            icon={<Lock size={20} />}
            title={t("changePassword")}
            className="max-w-xl"
            data-tour="settings-password"
          >
            <form onSubmit={handlePasswordChange} className="flex flex-col gap-3.5">
              <Field label={t("currentPassword")} htmlFor="current-password">
                <PasswordInput
                  id="current-password"
                  required
                  value={currentPassword}
                  onChange={(e) => setCurrentPassword(e.target.value)}
                />
              </Field>

              <Field
                label={t("newPassword")}
                description={t("passwordMinLength")}
                htmlFor="new-password"
              >
                <PasswordInput
                  id="new-password"
                  required
                  minLength={8}
                  value={newPassword}
                  onChange={(e) => setNewPassword(e.target.value)}
                />
              </Field>

              <Field label={t("confirmPassword")} htmlFor="confirm-password">
                <PasswordInput
                  id="confirm-password"
                  required
                  minLength={8}
                  value={confirmPassword}
                  onChange={(e) => setConfirmPassword(e.target.value)}
                />
              </Field>

              <Button
                type="submit"
                variant="primary"
                className="mt-2 w-full self-start sm:w-auto"
                icon={<Save size={16} />}
                disabled={changingPass}
                loading={changingPass}
              >
                {changingPass ? t("saving") : t("save")}
              </Button>
            </form>
          </Section>

          <RecoveryEmailCard />
        </div>
      )}

      {activeTab === "storage" && (
        <Section
          icon={<HardDrive size={22} />}
          title={t("storageTitle")}
          description={t("storageDesc")}
          className="gap-5"
        >
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <SaveField
              label={t("forwardTtl")}
              description={t("forwardTtlDesc")}
              htmlFor="forward-ttl"
              dirty={forwardTtl.dirty}
              saving={forwardTtl.status === "saving"}
              justSaved={forwardTtl.status === "saved"}
              error={forwardTtl.error}
              onSave={() =>
                forwardTtl.save((next) => persistSetting("forward_score_ttl_days", next))
              }
              onRevert={forwardTtl.revert}
              {...labels.field}
            >
              <Input
                id="forward-ttl"
                type="number"
                value={forwardTtl.value}
                onChange={(e) => forwardTtl.setValue(Number(e.target.value))}
              />
            </SaveField>

            <SaveField
              label={t("maxFetchBytes")}
              description={t("maxFetchBytesDesc")}
              htmlFor="max-fetch-bytes"
              dirty={maxFetch.dirty}
              saving={maxFetch.status === "saving"}
              justSaved={maxFetch.status === "saved"}
              error={maxFetch.error}
              onSave={() => maxFetch.save((next) => persistSetting("max_fetch_bytes", next))}
              onRevert={maxFetch.revert}
              {...labels.field}
            >
              <Input
                id="max-fetch-bytes"
                type="number"
                value={maxFetch.value}
                onChange={(e) => maxFetch.setValue(Number(e.target.value))}
              />
            </SaveField>

            <SaveField
              label={t("stickerLibraryLimit")}
              htmlFor="sticker-library-limit"
              description={t("stickerLibraryLimitDesc")}
              dirty={stickerLimit.dirty}
              saving={stickerLimit.status === "saving"}
              justSaved={stickerLimit.status === "saved"}
              error={stickerLimit.error}
              onSave={() =>
                stickerLimit.save((next) => persistSetting("sticker_library_limit", next))
              }
              onRevert={stickerLimit.revert}
              {...labels.field}
            >
              <Input
                id="sticker-library-limit"
                type="number"
                min={1}
                max={100000}
                value={stickerLimit.value}
                onChange={(e) => stickerLimit.setValue(Number(e.target.value))}
              />
            </SaveField>

            <SaveField
              label={t("pdfMergeMaxMb")}
              htmlFor="pdf-merge-max-mb"
              description={fill(t("pdfMergeMaxMbDesc"), {
                min: pdfLimitMeta.min,
                max: pdfLimitMeta.max,
              })}
              dirty={pdfMergeMaxMb.dirty}
              saving={pdfMergeMaxMb.status === "saving"}
              justSaved={pdfMergeMaxMb.status === "saved"}
              error={pdfMergeMaxMb.error}
              onSave={() => pdfMergeMaxMb.save((next) => persistSetting("pdf_merge_max_mb", next))}
              onRevert={pdfMergeMaxMb.revert}
              {...labels.field}
            >
              <Input
                id="pdf-merge-max-mb"
                type="number"
                min={pdfLimitMeta.min}
                max={pdfLimitMeta.max}
                value={pdfMergeMaxMb.value}
                onChange={(e) => pdfMergeMaxMb.setValue(Number(e.target.value))}
              />
            </SaveField>

            <SaveField
              label={t("pdfSplitMaxFiles")}
              htmlFor="pdf-split-max-files"
              description={t("pdfSplitMaxFilesDesc")}
              dirty={pdfSplitMaxFiles.dirty}
              saving={pdfSplitMaxFiles.status === "saving"}
              justSaved={pdfSplitMaxFiles.status === "saved"}
              error={pdfSplitMaxFiles.error}
              onSave={() =>
                pdfSplitMaxFiles.save((next) => persistSetting("pdf_split_max_files", next))
              }
              onRevert={pdfSplitMaxFiles.revert}
              {...labels.field}
            >
              <Input
                id="pdf-split-max-files"
                type="number"
                min={1}
                max={20}
                value={pdfSplitMaxFiles.value}
                onChange={(e) => pdfSplitMaxFiles.setValue(Number(e.target.value))}
              />
            </SaveField>

            <SaveField
              label={t("pdfSplitDelivery")}
              htmlFor="pdf-split-delivery"
              description={t("pdfSplitDeliveryDesc")}
              dirty={pdfSplitDelivery.dirty}
              saving={pdfSplitDelivery.status === "saving"}
              justSaved={pdfSplitDelivery.status === "saved"}
              error={pdfSplitDelivery.error}
              onSave={() =>
                pdfSplitDelivery.save((next) => persistSetting("pdf_split_delivery", next))
              }
              onRevert={pdfSplitDelivery.revert}
              {...labels.field}
            >
              <Select
                id="pdf-split-delivery"
                value={pdfSplitDelivery.value}
                onChange={(e) => pdfSplitDelivery.setValue(e.target.value)}
              >
                <option value="files">{t("pdfSplitDeliveryFiles")}</option>
                <option value="zip">{t("pdfSplitDeliveryZip")}</option>
              </Select>
            </SaveField>

            <SaveField
              label={t("autoDeleteKeepDays")}
              htmlFor="auto-delete-keep-days"
              description={t("autoDeleteKeepDaysDesc")}
              dirty={autoDeleteKeep.dirty}
              saving={autoDeleteKeep.status === "saving"}
              justSaved={autoDeleteKeep.status === "saved"}
              error={autoDeleteKeep.error}
              onSave={() =>
                autoDeleteKeep.save((next) => persistSetting("auto_delete_keep_days", next))
              }
              onRevert={autoDeleteKeep.revert}
              {...labels.field}
            >
              <Input
                id="auto-delete-keep-days"
                type="number"
                min={1}
                max={365}
                value={autoDeleteKeep.value}
                onChange={(e) => autoDeleteKeep.setValue(Number(e.target.value))}
              />
            </SaveField>
          </div>
        </Section>
      )}

      {activeTab === "feedback" && (
        <div data-tour="settings-feedback">
          <FeedbackForm />
        </div>
      )}

      {activeTab === "backup" && <BackupView />}

      {activeTab === "diagnostics" && (
        <div data-tour="settings-diagnostics" className="flex flex-col gap-6">
          <Section className="max-w-xl">
            <SaveField
              label={t("connectionLogLevel")}
              description={t("connectionLogLevelDesc")}
              htmlFor="connection-log-level"
              dirty={connectionLogLevel.dirty}
              saving={connectionLogLevel.status === "saving"}
              justSaved={connectionLogLevel.status === "saved"}
              error={connectionLogLevel.error}
              onSave={() =>
                connectionLogLevel.save((next) => persistSetting("connection_log_level", next))
              }
              onRevert={connectionLogLevel.revert}
              {...labels.field}
            >
              <Select
                id="connection-log-level"
                value={connectionLogLevel.value}
                onChange={(e) => connectionLogLevel.setValue(e.target.value)}
              >
                <option value="silent">{t("connectionLogOff")}</option>
                <option value="error">{t("connectionLogError")}</option>
                <option value="warn">{t("connectionLogWarn")}</option>
                <option value="info">{t("connectionLogInfo")}</option>
                <option value="debug">{t("connectionLogDebug")}</option>
                <option value="trace">{t("connectionLogTrace")}</option>
              </Select>
            </SaveField>
          </Section>
          <DiagnosticsView />
        </div>
      )}

      {/* Import confirmation: the file is about to overwrite this install's
          settings, so the operator sees what is in it before it lands. */}
      <ConfirmDialog
        isOpen={!!importPreview}
        onClose={() => setImportPreview(null)}
        onConfirm={handleImportApply}
        title={t("importTitle")}
        confirmLabel={t("importApply")}
        cancelLabel={t("cancel")}
        variant="danger"
        loading={applyingImport}
      >
        {importPreview && (
          <div className="flex flex-col gap-3 text-xs text-text-main sm:text-sm">
            <p className="text-muted">{t("importSummary")}</p>
            <ul className="flex flex-col gap-1.5 rounded-xl border border-line bg-panel-raised p-4">
              <li>
                {t("importPrefix")}:{" "}
                <CodeText className="font-bold">
                  {String(importPreview.commands?.prefix ?? "")}
                </CodeText>
              </li>
              <li>
                {Object.keys(importPreview.settings || {}).length} {t("importSettingsCount")}
              </li>
              <li>
                {Object.keys(importPreview.commands?.permissions || {}).length}{" "}
                {t("importPermissionsCount")}
              </li>
              <li>
                {Object.keys(importPreview.commands?.aliases || {}).length}{" "}
                {t("importAliasesCount")}
              </li>
              <li>
                {(importPreview.commands?.disabled || []).length} {t("importDisabledCount")}
              </li>
            </ul>
          </div>
        )}
      </ConfirmDialog>
    </div>
  );
};
