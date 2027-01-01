import {
  Bot,
  CheckCircle2,
  ChevronLeft,
  Database,
  Eye,
  FileText,
  Globe,
  History,
  MessageSquare,
  Mic,
  RefreshCw,
  Sparkles,
} from "lucide-react";
import type React from "react";
import { useEffect, useState } from "react";
import { api, type NormalizedModel } from "../api/client";
import { useToast } from "../components/Toasts";
import {
  Badge,
  Button,
  Callout,
  Card,
  CardHeader,
  CodeText,
  Dialog,
  DialogActions,
  EmptyState,
  Field,
  FieldLabel,
  FormActions,
  IconButton,
  Input,
  ListRow,
  LoadingState,
  PageHeader,
  PasswordInput,
  PlusFeatureRow,
  SaveField,
  SegmentedControl,
  Select,
  Spinner,
  StatusText,
  Textarea,
  Toggle,
  UserText,
  useDirtyForm,
  useSavedValue,
} from "../components/ui";
import { useI18n } from "../context/I18nContext";
import { intlLocale } from "../i18n/locale";
import type { translations } from "../i18n/translations";
import { userErrorMessage } from "../utils/userError";
import { ModelCapabilityIndicators } from "./ai/ModelCapabilityIndicators";
import { AiReplyLanguageField, BotLanguageField } from "./settings/LanguageFields";
import { splitSettings } from "./settings/settingsRows";
import { useSaveLabels } from "./settings/useSaveLabels";

interface ProviderPreset {
  id: string;
  name: string;
  descKey: keyof (typeof translations)["en"];
  provider: "gemini" | "openai" | "anthropic";
  defaultModel: string;
  defaultBaseUrl: string;
  keySetting: string;
  modelSetting: string;
  baseUrlSetting?: string;
}

const PRESETS: ProviderPreset[] = [
  {
    id: "gemini",
    name: "Google Gemini",
    descKey: "providerGeminiDesc",
    provider: "gemini",
    defaultModel: "gemini-3.7-flash",
    defaultBaseUrl: "",
    keySetting: "gemini_api_key",
    modelSetting: "gemini_model",
    baseUrlSetting: "gemini_base_url",
  },
  {
    id: "groq",
    name: "Groq Cloud",
    descKey: "providerGroqDesc",
    provider: "openai",
    defaultModel: "llama-3.3-70b-versatile",
    defaultBaseUrl: "https://api.groq.com/openai/v1",
    keySetting: "openai_api_key",
    modelSetting: "openai_model",
    baseUrlSetting: "openai_base_url",
  },
  {
    id: "openai",
    name: "OpenAI",
    descKey: "providerOpenAIDesc",
    provider: "openai",
    defaultModel: "gpt-4o-mini",
    defaultBaseUrl: "https://api.openai.com/v1",
    keySetting: "openai_api_key",
    modelSetting: "openai_model",
    baseUrlSetting: "openai_base_url",
  },
  {
    id: "ollama",
    name: "Ollama (Local)",
    descKey: "providerOllamaDesc",
    provider: "openai",
    defaultModel: "llama3.2",
    defaultBaseUrl: "http://localhost:11434/v1",
    keySetting: "openai_api_key",
    modelSetting: "openai_model",
    baseUrlSetting: "openai_base_url",
  },
  {
    id: "anthropic",
    name: "Anthropic Claude",
    descKey: "providerAnthropicDesc",
    provider: "anthropic",
    defaultModel: "claude-sonnet-4-5",
    defaultBaseUrl: "https://api.anthropic.com",
    keySetting: "anthropic_api_key",
    modelSetting: "anthropic_model",
    baseUrlSetting: "anthropic_base_url",
  },
];

function presetFromSettings(settings: Record<string, any>): ProviderPreset {
  const currentProvider = settings["ai_provider"] || "gemini";
  return (
    PRESETS.find((p) => {
      if (p.provider !== currentProvider) return false;
      if (p.id === "gemini") return true;
      if (p.id === "anthropic") return true;
      if (p.id === "groq" && settings["openai_base_url"]?.includes("groq.com")) return true;
      if (p.id === "ollama" && settings["openai_base_url"]?.includes("11434")) return true;
      if (
        p.id === "openai" &&
        (!settings["openai_base_url"] || settings["openai_base_url"].includes("api.openai.com"))
      )
        return true;
      return false;
    }) || PRESETS[0]
  );
}

export const AIAssistantView: React.FC = () => {
  const { t, language } = useI18n();
  const { toast } = useToast();
  const labels = useSaveLabels();

  const [settings, setSettings] = useState<Record<string, any>>({});
  const [configuredKeys, setConfiguredKeys] = useState<Record<string, boolean>>({});
  const [loading, setLoading] = useState(true);

  const [discoveryState, setDiscoveryState] = useState<
    Record<
      string,
      {
        live: boolean;
        requiresApiKey: boolean;
        fallback?: boolean;
        models: NormalizedModel[];
        error?: string;
        cached?: boolean;
      }
    >
  >({});
  const [fetchingModels, setFetchingModels] = useState(false);
  const [isCustomModel, setIsCustomModel] = useState(false);

  const [personaModalOpen, setPersonaModalOpen] = useState(false);
  const [personaText, setPersonaText] = useState("");
  const [personaLoading, setPersonaLoading] = useState(false);
  const [memoryScopes, setMemoryScopes] = useState<
    Array<{ scope: string; label: string; entries: number }>
  >([]);
  const [selectedMemoryFile, setSelectedMemoryFile] = useState<string | null>(null);
  const [memoryContent, setMemoryContent] = useState("");
  const [memoryLoading, setMemoryLoading] = useState(false);

  const [inspectorOpen, setInspectorOpen] = useState(false);
  const [conversations, setConversations] = useState<
    Awaited<ReturnType<typeof api.getAiConversations>>["conversations"]
  >([]);
  const [selectedConversation, setSelectedConversation] = useState<string | null>(null);
  const [conversation, setConversation] = useState<{
    chatId: string;
    name: string | null;
    kind: string;
    updatedAt: number | null;
    truncated: boolean;
    messages: Array<{
      role: "user" | "model";
      kind: "text" | "media" | "tool" | "toolResult";
      text?: string;
      mimeType?: string | null;
      name?: string;
    }>;
  } | null>(null);
  const [inspectorLoading, setInspectorLoading] = useState(false);

  const savedPreset = presetFromSettings(settings);
  const providerForm = useDirtyForm({
    presetId: savedPreset.id,
    apiKey: "",
    baseUrl: savedPreset.baseUrlSetting
      ? String(settings[savedPreset.baseUrlSetting] || savedPreset.defaultBaseUrl)
      : "",
    model: String(settings[savedPreset.modelSetting] || savedPreset.defaultModel),
  });
  const sttProvider = useSavedValue(String(settings["ai_stt_provider"] || "auto"));
  const botLang = useSavedValue(String(settings["bot_language"] || "auto"));
  const aiReplyLang = useSavedValue(String(settings["ai_reply_language"] || "follow_bot"));
  const translateEngine = useSavedValue(String(settings["translate_engine"] || "ai"));
  const googleTranslateKey = useSavedValue(String(settings["google_translate_api_key"] || ""));
  const globalMemoryRead = useSavedValue(String(settings["ai_global_memory_read"] || "privileged"));
  const globalMemoryWrite = useSavedValue(String(settings["ai_global_memory_write"] || "off"));
  const globalMemoryWhere = useSavedValue(String(settings["ai_global_memory_where"] || "own_chat"));

  const selectedPreset = PRESETS.find((p) => p.id === providerForm.draft.presetId) || savedPreset;

  const loadSettings = async () => {
    try {
      const res = await api.getSettings();
      if (res?.settings) {
        const { values, configured } = splitSettings(res.settings);
        setSettings(values);
        setConfiguredKeys(configured);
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

  const updateSetting = async (key: string, value: any, quiet = false) => {
    setSettings((prev) => ({ ...prev, [key]: value }));
    try {
      await api.updateSetting(key, value);
      if (!quiet) toast(t("savedSuccessfully"), "success");
    } catch (err: any) {
      toast(userErrorMessage(t, err, "saveFailed"), "error");
    }
  };

  const persistSetting = async (key: string, value: any) => {
    await api.updateSetting(key, value);
    if (key.endsWith("_api_key")) {
      setSettings((prev) => ({ ...prev, [key]: "" }));
      setConfiguredKeys((prev) => ({ ...prev, [key]: Boolean(value) }));
    } else {
      setSettings((prev) => ({ ...prev, [key]: value }));
    }
  };

  const applyPreset = (id: string) => {
    const next = PRESETS.find((p) => p.id === id);
    if (!next) return;
    const current = PRESETS.find((p) => p.id === providerForm.draft.presetId) || savedPreset;
    providerForm.setDraft({
      presetId: next.id,
      apiKey: next.keySetting === current.keySetting ? providerForm.draft.apiKey : "",
      baseUrl: next.defaultBaseUrl,
      model: next.defaultModel,
    });
  };

  const handleFetchModels = async (forceRefresh = false, cacheOnly = false) => {
    setFetchingModels(true);
    const typedKey = String(providerForm.draft.apiKey || "").trim();
    const hasStoredKey = Boolean(configuredKeys[selectedPreset.keySetting]);

    try {
      const payload: {
        provider: string;
        apiKey?: string;
        baseUrl?: string;
        refresh?: boolean;
        cacheOnly?: boolean;
      } = {
        provider: selectedPreset.provider,
        refresh: forceRefresh,
        cacheOnly,
      };
      if (typedKey) payload.apiKey = typedKey;
      if (selectedPreset.baseUrlSetting && providerForm.draft.baseUrl) {
        payload.baseUrl = providerForm.draft.baseUrl;
      }

      const res = await api.fetchAiModels(payload);

      if (res && (res.success || res.fallback)) {
        setDiscoveryState((prev) => ({
          ...prev,
          [selectedPreset.id]: {
            live: Boolean(res.live),
            requiresApiKey: Boolean(res.requiresApiKey),
            fallback: Boolean(res.fallback),
            models: res.models || [],
            cached: Boolean(res.cached),
            error: res.success ? undefined : userErrorMessage(t, res.error, "aiModelsLoadError"),
          },
        }));

        if (!res.live && res.requiresApiKey && forceRefresh) {
          toast(t("connectKeyFirstPrompt"), "info");
        } else if (!res.success && res.error) {
          toast(userErrorMessage(t, res.error, "aiModelsLoadError"), "error");
        }
      } else if (res && !res.success && res.error) {
        setDiscoveryState((prev) => ({
          ...prev,
          [selectedPreset.id]: {
            live: false,
            requiresApiKey: !(hasStoredKey || typedKey),
            fallback: true,
            models: res.models || [],
            error: userErrorMessage(t, res.error, "aiModelsLoadError"),
          },
        }));

        toast(userErrorMessage(t, res.error, "aiModelsLoadError"), "error");
      }
    } catch (err: any) {
      if (!cacheOnly) toast(userErrorMessage(t, err, "aiModelsLoadError"), "error");
    } finally {
      setFetchingModels(false);
    }
  };

  useEffect(() => {
    if (!loading) handleFetchModels(false, true);
  }, [selectedPreset.id, loading]);

  const currentModelList: NormalizedModel[] = discoveryState[selectedPreset.id]?.models || [];
  const isLiveVerified = Boolean(discoveryState[selectedPreset.id]?.live);
  const requiresApiKey = Boolean(
    discoveryState[selectedPreset.id]?.requiresApiKey ?? !configuredKeys[selectedPreset.keySetting],
  );

  const savedModelVal = settings[savedPreset.modelSetting] || savedPreset.defaultModel;
  const currentModelVal = providerForm.draft.model || selectedPreset.defaultModel;

  const modelForCaps = (id: string): NormalizedModel =>
    currentModelList.find((m) => m.id.toLowerCase() === id.toLowerCase()) || {
      id,
      displayName: id,
      provider: selectedPreset.provider,
      recommended: false,
      capabilities: {
        textInput: true,
        textOutput: true,
        vision: false,
        audioInput: false,
        stt: false,
        videoInput: false,
        pdfInput: false,
      },
      capabilitySource: "unknown",
    };

  const currentModelObj = modelForCaps(currentModelVal);
  const savedModelObj = modelForCaps(savedModelVal);

  const savedSupportsVision = Boolean(savedModelObj.capabilities.vision);
  const savedSupportsStt = Boolean(savedModelObj.capabilities.stt);

  const savedCapsKnown =
    savedModelObj.capabilitySource === "provider" || savedModelObj.capabilitySource === "seed";
  const autoDetect = settings["ai_auto_detect_capabilities"] !== false;
  const visionLocked = savedCapsKnown && autoDetect && !savedSupportsVision;
  const sttLocked = savedCapsKnown && autoDetect && !savedSupportsStt;

  useEffect(() => {
    if (loading) return;

    if (visionLocked && settings["ai_vision_enabled"]) {
      updateSetting("ai_vision_enabled", false, true);
    }

    if (sttLocked && settings["ai_stt_enabled"]) {
      updateSetting("ai_stt_enabled", false, true);
    }
  }, [savedModelVal, visionLocked, sttLocked, loading]);

  const openPersonaEditor = async () => {
    setPersonaModalOpen(true);
    setPersonaLoading(true);
    try {
      const res = await api.getPersona();
      const persona = res?.persona;
      setPersonaText(typeof persona === "string" ? persona : persona?.body || "");
    } catch (err: any) {
      toast(userErrorMessage(t, err, "aiPersonaLoadError"), "error");
    } finally {
      setPersonaLoading(false);
    }
  };

  const savePersona = async () => {
    try {
      await api.updatePersona(personaText);
      toast(t("aiPersonaUpdated"), "success");
      setPersonaModalOpen(false);
    } catch (err: any) {
      toast(userErrorMessage(t, err, "aiPersonaSaveError"), "error");
    }
  };

  const loadMemoryFiles = async () => {
    try {
      const res = await api.getMemoryFiles();
      const scopes = (res?.scopes || []).map((s) => ({
        scope: s.scope,
        label: s.label,
        entries: s.entries ?? 0,
      }));
      setMemoryScopes(
        scopes.some((s) => s.scope === "global")
          ? scopes
          : [{ scope: "global", label: "Global memory", entries: 0 }, ...scopes],
      );
    } catch (err: any) {
      setMemoryScopes([{ scope: "global", label: "Global memory", entries: 0 }]);
      toast(userErrorMessage(t, err, "aiMemoryLoadError"), "error");
    }
  };

  const openMemoryScope = async (scope: string) => {
    setSelectedMemoryFile(scope);
    setMemoryContent("");
    setMemoryLoading(true);
    try {
      const res = await api.getMemoryFile(scope);
      setMemoryContent(res?.content || "");
    } catch (err: any) {
      toast(userErrorMessage(t, err, "aiMemoryLoadError"), "error");
    } finally {
      setMemoryLoading(false);
    }
  };

  const openMemoryManager = async () => {
    setSelectedMemoryFile("global");
    setMemoryLoading(true);
    await loadMemoryFiles();
    try {
      const res = await api.getMemoryFile("global");
      setMemoryContent(res?.content || "");
    } catch (err: any) {
      toast(userErrorMessage(t, err, "aiMemoryLoadError"), "error");
    } finally {
      setMemoryLoading(false);
    }
  };

  const saveMemoryFile = async () => {
    if (!selectedMemoryFile) return;
    try {
      await api.updateMemoryFile(selectedMemoryFile, memoryContent);
      toast(t("aiMemoryUpdated"), "success");
      loadMemoryFiles();
      setSelectedMemoryFile(null);
    } catch (err: any) {
      toast(userErrorMessage(t, err, "aiMemorySaveError"), "error");
    }
  };

  const openInspector = async () => {
    setInspectorOpen(true);
    setSelectedConversation(null);
    setConversation(null);
    setInspectorLoading(true);
    try {
      const res = await api.getAiConversations();
      setConversations(res?.conversations || []);
    } catch (err: any) {
      toast(userErrorMessage(t, err, "aiConversationsLoadError"), "error");
    } finally {
      setInspectorLoading(false);
    }
  };

  const openConversation = async (chatId: string) => {
    setSelectedConversation(chatId);
    setConversation(null);
    setInspectorLoading(true);
    try {
      const res = await api.getAiConversation(chatId);
      setConversation(res || null);
    } catch (err: any) {
      toast(userErrorMessage(t, err, "aiConversationLoadError"), "error");
    } finally {
      setInspectorLoading(false);
    }
  };

  const formatStamp = (ts: number | null) =>
    ts
      ? new Date(ts).toLocaleString(intlLocale(language, { ar: "ar-EG", en: "en-GB" }), {
          dateStyle: "medium",
          timeStyle: "short",
        })
      : "—";

  const pageHeader = (
    <PageHeader icon={<Bot size={20} />} title={t("aiTitle")} description={t("aiSubtitle")} />
  );

  if (loading) {
    return (
      <>
        {pageHeader}
        <LoadingState text={t("starting")} />
      </>
    );
  }

  const agentOn = Boolean(settings["ai_agent"]);

  return (
    <div className="flex flex-col gap-3 sm:gap-4">
      {pageHeader}

      <PlusFeatureRow
        tab="autoReply"
        title={t("plusRowAutoReplyTitle")}
        benefit={t("plusRowAutoReplyBenefit")}
      />

      <Card data-tour="ai-agent">
        <Toggle
          label={t("aiAgentEnabled")}
          description={agentOn ? t("toggleOn") : t("toggleOff")}
          checked={agentOn}
          onChange={(val) => updateSetting("ai_agent", val)}
        />
      </Card>

      <Card className="flex flex-col gap-3" data-tour="ai-provider">
        <CardHeader icon={<Sparkles size={18} />} title={t("aiProvider")} />

        <SegmentedControl
          aria-label={t("aiProvider")}
          value={providerForm.draft.presetId}
          onChange={(val) => applyPreset(val)}
          options={PRESETS.map((p) => ({
            value: p.id,
            label: p.name,
          }))}
          className="w-full"
        />
        <p className="text-xs text-muted">{t(selectedPreset.descKey)}</p>

        {requiresApiKey && <StatusText tone="warn">{t("connectKeyFirstPrompt")}</StatusText>}

        <form
          className="flex flex-col gap-3"
          onSubmit={(event) => {
            event.preventDefault();
            void providerForm.save(async (draft) => {
              const p = PRESETS.find((item) => item.id === draft.presetId) || selectedPreset;
              await persistSetting("ai_provider", p.provider);
              if (p.baseUrlSetting) {
                await persistSetting(p.baseUrlSetting, draft.baseUrl);
              }
              await persistSetting(p.modelSetting, draft.model);
              if (draft.apiKey.trim()) {
                await persistSetting(p.keySetting, draft.apiKey.trim());
              }
              providerForm.setDraft({ ...draft, apiKey: "" });
            });
          }}
          onKeyDown={(event) => {
            if (event.key === "Escape") providerForm.revert();
          }}
        >
          <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
            <Field
              className="min-w-0"
              htmlFor="input-api-key"
              label={
                <span className="flex w-full items-center justify-between gap-2">
                  <span>{t("apiKey")}</span>
                  {configuredKeys[selectedPreset.keySetting] && (
                    <Badge tone="ok">
                      <CheckCircle2 size={11} />
                      {t("saved")}
                    </Badge>
                  )}
                </span>
              }
            >
              <PasswordInput
                id="input-api-key"
                className="font-mono"
                value={providerForm.draft.apiKey}
                onChange={(e) => providerForm.setField("apiKey", e.target.value)}
                placeholder={
                  configuredKeys[selectedPreset.keySetting] ? "••••••••••••" : t("enterApiKey")
                }
              />
            </Field>

            {selectedPreset.baseUrlSetting && (
              <Field className="min-w-0" label={t("baseUrl")} htmlFor="input-base-url">
                <Input
                  id="input-base-url"
                  technical
                  className="font-mono"
                  value={providerForm.draft.baseUrl}
                  onChange={(e) => providerForm.setField("baseUrl", e.target.value)}
                  placeholder={selectedPreset.defaultBaseUrl}
                />
              </Field>
            )}

            <div className="flex min-w-0 flex-col gap-1.5">
              <div className="flex flex-wrap items-center justify-between gap-1.5">
                <div className="flex items-center gap-1.5">
                  <FieldLabel htmlFor="input-model-name">{t("modelName")}</FieldLabel>
                  <Badge tone={isLiveVerified ? "ok" : "info"}>
                    {isLiveVerified ? t("sourceLive") : t("sourceSeed")}
                  </Badge>
                </div>
                <div className="flex items-center gap-1">
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    onClick={() => setIsCustomModel(!isCustomModel)}
                  >
                    {isCustomModel ? t("modelListToggle") : t("modelCustomToggle")}
                  </Button>
                  <IconButton
                    type="button"
                    variant="ghost"
                    label={t("refreshModels")}
                    icon={<RefreshCw size={16} />}
                    onClick={() => handleFetchModels(true)}
                    loading={fetchingModels}
                  />
                </div>
              </div>

              {discoveryState[selectedPreset.id]?.error && (
                <Callout tone="danger">
                  <p className="break-words">{discoveryState[selectedPreset.id]?.error}</p>
                  <Button
                    variant="ghost"
                    size="sm"
                    icon={<RefreshCw size={14} />}
                    onClick={() => handleFetchModels(true)}
                    loading={fetchingModels}
                  >
                    {t("retry")}
                  </Button>
                </Callout>
              )}

              {fetchingModels ? (
                <div className="flex min-h-10 items-center gap-2 rounded-xl border border-line bg-panel-raised px-3">
                  <Spinner label={t("fetchingModels")} />
                </div>
              ) : isCustomModel ? (
                <Input
                  id="input-model-name"
                  technical
                  className="font-mono"
                  value={providerForm.draft.model}
                  onChange={(e) => providerForm.setField("model", e.target.value)}
                  placeholder={selectedPreset.defaultModel}
                />
              ) : currentModelList.length === 0 ? (
                <Callout tone="info">
                  <p>{requiresApiKey ? t("connectKeyFirstPrompt") : t("noModelsFound")}</p>
                  <Button
                    variant="ghost"
                    size="sm"
                    icon={<RefreshCw size={14} />}
                    onClick={() => handleFetchModels(true)}
                    loading={fetchingModels}
                  >
                    {t("retry")}
                  </Button>
                </Callout>
              ) : (
                <Select
                  id="input-model-name"
                  dir="ltr"
                  className="font-mono text-start"
                  value={currentModelVal}
                  onChange={(e) => providerForm.setField("model", e.target.value)}
                >
                  <optgroup
                    label={isLiveVerified ? t("modelsAvailableLive") : t("modelsRecommendedSeed")}
                  >
                    {currentModelList.map((m) => (
                      <option key={m.id} value={m.id} dir="ltr">
                        {m.displayName && m.displayName !== m.id ? m.displayName : m.id}
                        {m.recommended ? " ★" : ""}
                      </option>
                    ))}
                  </optgroup>
                  {!currentModelList.some(
                    (m) => m.id.toLowerCase() === currentModelVal.toLowerCase(),
                  ) && (
                    <option value={currentModelVal} dir="ltr">
                      {currentModelVal}
                    </option>
                  )}
                </Select>
              )}

              <div className="min-w-0" title={currentModelVal}>
                <CodeText className="break-all text-xs text-muted">{currentModelVal}</CodeText>
              </div>
            </div>
          </div>
          <FormActions
            dirty={providerForm.dirty}
            saving={providerForm.status === "saving"}
            justSaved={providerForm.status === "saved"}
            error={providerForm.error}
            onDiscard={providerForm.revert}
            {...labels.form}
          />
        </form>

        <ModelCapabilityIndicators
          capabilities={currentModelObj.capabilities}
          capabilitySource={currentModelObj.capabilitySource}
        />
      </Card>

      <Card className="flex flex-col gap-3">
        <CardHeader title={t("capabilities")} />
        <div className="flex flex-col divide-y divide-line">
          <div className="py-2">
            <Toggle
              checked={visionLocked ? false : Boolean(settings["ai_vision_enabled"])}
              disabled={visionLocked}
              onChange={(val) => {
                if (!visionLocked) updateSetting("ai_vision_enabled", val);
              }}
              label={
                <span className="inline-flex items-center gap-2">
                  <Eye
                    size={17}
                    className={visionLocked ? "shrink-0 text-muted" : "shrink-0 text-brand-cyan"}
                  />
                  {t("aiVision")}
                </span>
              }
              description={t("aiVisionDesc")}
            />
            {visionLocked && (
              <Callout tone="warn" className="mt-2">
                {t("visionUnsupportedNotice")}
              </Callout>
            )}
          </div>

          <div className="py-2">
            <Toggle
              checked={sttLocked ? false : Boolean(settings["ai_stt_enabled"] ?? true)}
              disabled={sttLocked}
              onChange={(val) => {
                if (!sttLocked) updateSetting("ai_stt_enabled", val);
              }}
              label={
                <span className="inline-flex items-center gap-2">
                  <Mic
                    size={17}
                    className={sttLocked ? "shrink-0 text-muted" : "shrink-0 text-brand-purple"}
                  />
                  {t("aiSttEnabled")}
                </span>
              }
              description={t("aiSttEnabledDesc")}
            />
            {sttLocked && (
              <Callout tone="warn" className="mt-2">
                {t("sttUnsupportedNotice")}
              </Callout>
            )}
          </div>

          <div className="py-2">
            <SaveField
              label={t("aiStt")}
              description={t("sttDesc")}
              htmlFor="ai-stt-provider"
              dirty={sttProvider.dirty}
              saving={sttProvider.status === "saving"}
              justSaved={sttProvider.status === "saved"}
              error={sttProvider.error}
              onSave={() => sttProvider.save((next) => persistSetting("ai_stt_provider", next))}
              onRevert={sttProvider.revert}
              {...labels.field}
            >
              <Select
                id="ai-stt-provider"
                aria-label={t("aiStt")}
                value={sttProvider.value}
                disabled={sttLocked}
                onChange={(e) => sttProvider.setValue(e.target.value)}
              >
                <option value="auto">{t("sttAuto")}</option>
                <option value="gemini">{t("sttGemini")}</option>
                <option value="openai">{t("sttOpenAI")}</option>
              </Select>
            </SaveField>
          </div>

          <div className="py-2">
            <BotLanguageField id="ai-bot-language" field={botLang} persist={persistSetting} />
          </div>

          <div className="py-2">
            <AiReplyLanguageField
              id="ai-reply-language"
              field={aiReplyLang}
              persist={persistSetting}
            />
          </div>

          <div className="py-2">
            <SaveField
              label={t("translateEngine")}
              description={t("translateEngineDesc")}
              htmlFor="ai-translate-engine"
              dirty={translateEngine.dirty}
              saving={translateEngine.status === "saving"}
              justSaved={translateEngine.status === "saved"}
              error={translateEngine.error}
              onSave={() =>
                translateEngine.save((next) => persistSetting("translate_engine", next))
              }
              onRevert={translateEngine.revert}
              {...labels.field}
            >
              <Select
                id="ai-translate-engine"
                aria-label={t("translateEngine")}
                value={translateEngine.value}
                onChange={(e) => translateEngine.setValue(e.target.value)}
              >
                <option value="ai">{t("translateEngineAi")}</option>
                <option value="google">{t("translateEngineGoogle")}</option>
              </Select>
            </SaveField>
          </div>

          <div className="py-2">
            <SaveField
              label={t("googleTranslateApiKey")}
              description={t("googleTranslateApiKeyDesc")}
              htmlFor="ai-google-translate-key"
              dirty={googleTranslateKey.dirty}
              saving={googleTranslateKey.status === "saving"}
              justSaved={googleTranslateKey.status === "saved"}
              error={googleTranslateKey.error}
              onSave={() =>
                googleTranslateKey.save(async (next) => {
                  await persistSetting("google_translate_api_key", next);
                  googleTranslateKey.setValue("");
                })
              }
              onRevert={googleTranslateKey.revert}
              {...labels.field}
            >
              <PasswordInput
                id="ai-google-translate-key"
                className="font-mono"
                placeholder={
                  configuredKeys.google_translate_api_key ? "••••••••••••" : t("enterApiKey")
                }
                value={googleTranslateKey.value}
                onChange={(e) => googleTranslateKey.setValue(e.target.value)}
              />
            </SaveField>
          </div>
        </div>
      </Card>

      <Card className="grid grid-cols-1 gap-2 sm:grid-cols-2" data-tour="ai-memory">
        <Button
          variant="secondary"
          icon={<FileText size={16} />}
          onClick={openPersonaEditor}
          title={t("personaDesc")}
        >
          {t("editPersona")}
        </Button>
        <Button
          variant="secondary"
          icon={<Database size={16} />}
          onClick={openMemoryManager}
          title={t("memoryDesc")}
        >
          {t("manageMemory")}
        </Button>
        <Button
          variant="secondary"
          icon={<History size={16} />}
          onClick={openInspector}
          title={t("aiInspectorDesc")}
        >
          {t("openInspector")}
        </Button>
      </Card>

      <Card className="flex flex-col gap-3">
        <CardHeader
          icon={<Database size={18} />}
          title={t("aiGlobalMemoryAccess")}
          description={t("aiGlobalMemoryAccessDesc")}
        />
        <div className="flex flex-col divide-y divide-line">
          <div className="py-2">
            <SaveField
              label={t("aiGlobalMemoryRead")}
              description={t("aiGlobalMemoryReadDesc")}
              htmlFor="ai-global-memory-read"
              dirty={globalMemoryRead.dirty}
              saving={globalMemoryRead.status === "saving"}
              justSaved={globalMemoryRead.status === "saved"}
              error={globalMemoryRead.error}
              onSave={() =>
                globalMemoryRead.save((next) => persistSetting("ai_global_memory_read", next))
              }
              onRevert={globalMemoryRead.revert}
              {...labels.field}
            >
              <Select
                id="ai-global-memory-read"
                aria-label={t("aiGlobalMemoryRead")}
                value={globalMemoryRead.value}
                onChange={(e) => globalMemoryRead.setValue(e.target.value)}
              >
                <option value="off">{t("aiGlobalMemoryOff")}</option>
                <option value="owner">{t("aiGlobalMemoryOwner")}</option>
                <option value="privileged">{t("aiGlobalMemoryPrivileged")}</option>
                <option value="everyone">{t("aiGlobalMemoryEveryone")}</option>
              </Select>
            </SaveField>
          </div>

          <div className="py-2">
            <SaveField
              label={t("aiGlobalMemoryWrite")}
              description={t("aiGlobalMemoryWriteDesc")}
              htmlFor="ai-global-memory-write"
              dirty={globalMemoryWrite.dirty}
              saving={globalMemoryWrite.status === "saving"}
              justSaved={globalMemoryWrite.status === "saved"}
              error={globalMemoryWrite.error}
              onSave={() =>
                globalMemoryWrite.save((next) => persistSetting("ai_global_memory_write", next))
              }
              onRevert={globalMemoryWrite.revert}
              {...labels.field}
            >
              <Select
                id="ai-global-memory-write"
                aria-label={t("aiGlobalMemoryWrite")}
                value={globalMemoryWrite.value}
                onChange={(e) => globalMemoryWrite.setValue(e.target.value)}
              >
                <option value="off">{t("aiGlobalMemoryOff")}</option>
                <option value="owner">{t("aiGlobalMemoryOwner")}</option>
                <option value="privileged">{t("aiGlobalMemoryPrivileged")}</option>
              </Select>
            </SaveField>
          </div>

          <div className="py-2">
            <SaveField
              label={t("aiGlobalMemoryWhere")}
              description={t("aiGlobalMemoryWhereDesc")}
              htmlFor="ai-global-memory-where"
              dirty={globalMemoryWhere.dirty}
              saving={globalMemoryWhere.status === "saving"}
              justSaved={globalMemoryWhere.status === "saved"}
              error={globalMemoryWhere.error}
              onSave={() =>
                globalMemoryWhere.save((next) => persistSetting("ai_global_memory_where", next))
              }
              onRevert={globalMemoryWhere.revert}
              {...labels.field}
            >
              <Select
                id="ai-global-memory-where"
                aria-label={t("aiGlobalMemoryWhere")}
                value={globalMemoryWhere.value}
                onChange={(e) => globalMemoryWhere.setValue(e.target.value)}
              >
                <option value="own_chat">{t("aiGlobalMemoryWhereOwnChat")}</option>
                <option value="private">{t("aiGlobalMemoryWherePrivate")}</option>
                <option value="all">{t("aiGlobalMemoryWhereAll")}</option>
              </Select>
            </SaveField>
          </div>
        </div>
      </Card>

      <Dialog
        isOpen={personaModalOpen}
        onClose={() => setPersonaModalOpen(false)}
        title={t("personaPrompt")}
        maxWidth="750px"
        variant="mobileFullscreen"
        footer={
          <DialogActions
            cancelLabel={t("cancel")}
            onCancel={() => setPersonaModalOpen(false)}
            confirmLabel={t("save")}
            onConfirm={savePersona}
            disabled={personaLoading}
          />
        }
      >
        {personaLoading ? (
          <LoadingState text={t("starting")} />
        ) : (
          <Textarea
            className="font-mono"
            aria-label={t("personaPrompt")}
            rows={12}
            value={personaText}
            onChange={(e) => setPersonaText(e.target.value)}
          />
        )}
      </Dialog>

      <Dialog
        isOpen={Boolean(selectedMemoryFile)}
        onClose={() => setSelectedMemoryFile(null)}
        title={t("memoryFiles")}
        maxWidth="900px"
        variant="mobileFullscreen"
        footer={
          <DialogActions
            cancelLabel={t("cancel")}
            onCancel={() => setSelectedMemoryFile(null)}
            confirmLabel={t("save")}
            onConfirm={saveMemoryFile}
            disabled={memoryLoading}
          />
        }
      >
        <div className="flex flex-col gap-4 md:flex-row">
          <div className="flex shrink-0 flex-col gap-1.5 md:max-h-[420px] md:w-60 md:overflow-y-auto">
            {memoryScopes.length === 0 ? (
              <EmptyState kind="empty" text={t("noMemoryFiles")} className="py-6" />
            ) : (
              <ul className="flex flex-col gap-1.5">
                {memoryScopes.map((s) => {
                  const isGlobal = s.scope === "global";
                  const ScopeIcon = isGlobal ? Globe : MessageSquare;
                  return (
                    <ListRow
                      key={s.scope}
                      as="li"
                      variant="raised"
                      leading={<ScopeIcon size={16} />}
                      title={
                        isGlobal ? (
                          t("memoryGlobalScope")
                        ) : (
                          <UserText>
                            {s.label ||
                              t(s.scope.endsWith("@g.us") ? "unnamedGroup" : "unknownContact")}
                          </UserText>
                        )
                      }
                      meta={`${isGlobal ? t("memoryGlobalScopeHint") : t("memoryChatScopeHint")} · ${t(
                        "memoryEntriesCount",
                      ).replace("{n}", String(s.entries))}`}
                      selected={selectedMemoryFile === s.scope}
                      onClick={() => openMemoryScope(s.scope)}
                    />
                  );
                })}
              </ul>
            )}
          </div>
          <div className="flex min-w-0 flex-1 flex-col gap-2">
            <p className="text-xs leading-relaxed text-muted">{t("memoryProseHint")}</p>
            {memoryLoading ? (
              <LoadingState text={t("starting")} />
            ) : (
              <Textarea
                aria-label={t("memoryFiles")}
                className="min-h-[340px] flex-1 font-mono"
                rows={12}
                value={memoryContent}
                onChange={(e) => setMemoryContent(e.target.value)}
                placeholder={t("memoryEditorPlaceholder")}
              />
            )}
          </div>
        </div>
      </Dialog>

      <Dialog
        isOpen={inspectorOpen}
        onClose={() => setInspectorOpen(false)}
        title={t("aiInspector")}
        maxWidth="750px"
        footer={
          <Button variant="secondary" onClick={() => setInspectorOpen(false)}>
            {t("cancel")}
          </Button>
        }
      >
        {inspectorLoading ? (
          <LoadingState text={t("starting")} />
        ) : !selectedConversation ? (
          conversations.length === 0 ? (
            <EmptyState
              kind="empty"
              icon={<MessageSquare size={20} />}
              text={t("noConversations")}
              className="py-8"
            />
          ) : (
            <ul className="flex flex-col gap-1.5">
              {conversations.map((row) => (
                <ListRow
                  key={row.chatId}
                  as="li"
                  variant="raised"
                  leading={<MessageSquare size={16} className="text-brand-cyan" />}
                  title={
                    <UserText lines={2}>
                      {row.name || t(row.kind === "group" ? "unnamedGroup" : "unknownContact")}
                    </UserText>
                  }
                  meta={`${t("convTurns").replace("{n}", String(row.turns))} · ${formatStamp(
                    row.updatedAt,
                  )}`}
                  onClick={() => openConversation(row.chatId)}
                />
              ))}
            </ul>
          )
        ) : (
          <div className="flex flex-col gap-2.5">
            <div className="flex items-center justify-between gap-2">
              <Button
                variant="ghost"
                size="sm"
                icon={<ChevronLeft size={16} className="rtl:rotate-180" />}
                onClick={() => setSelectedConversation(null)}
              >
                {t("backToList")}
              </Button>
              <UserText lines={2} className="text-xs text-muted">
                {conversation?.name ||
                  conversations.find((row) => row.chatId === selectedConversation)?.name ||
                  t(conversation?.kind === "group" ? "unnamedGroup" : "unknownContact")}
              </UserText>
            </div>
            {conversation?.truncated && <StatusText tone="warn">{t("convTruncated")}</StatusText>}
            <div className="flex max-h-[420px] flex-col gap-1.5 overflow-y-auto">
              {conversation?.messages.length === 0 && (
                <EmptyState kind="empty" text={t("noConversations")} className="py-6" />
              )}
              {conversation?.messages.map((m, i) => (
                <div
                  key={i}
                  className={`rounded-xl border p-2.5 text-xs ${
                    m.kind === "tool" || m.kind === "toolResult"
                      ? "border-line bg-panel font-mono text-muted"
                      : m.role === "model"
                        ? "border-brand-blue/25 bg-brand-blue/10 text-text-main"
                        : "border-line bg-panel-raised text-text-main"
                  }`}
                >
                  {m.kind === "text" && (
                    <p className="whitespace-pre-wrap break-words leading-relaxed">{m.text}</p>
                  )}
                  {m.kind === "media" && <span>📎 {m.mimeType || t("convMedia")}</span>}
                  {m.kind === "tool" && <span>⚙️ {m.name}</span>}
                  {m.kind === "toolResult" && <span>↩️ {m.name}</span>}
                </div>
              ))}
            </div>
          </div>
        )}
      </Dialog>
    </div>
  );
};
