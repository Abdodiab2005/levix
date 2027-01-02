// Runtime settings — everything that used to live in a .env file.
//
// There is no .env file any more. A setting resolves in exactly two steps:
//
//   1. the value the operator saved from the dashboard (`setting:*` in the
//      bot_settings table)
//   2. the default baked in here
//
// So a fresh install runs with no configuration at all, and the control panel
// is the only place a value is ever changed. Consumers must read through
// `get()` at CALL time (not once at import) or a change wouldn't take effect
// until a restart — the few settings that genuinely can't apply live are
// marked `restart: true` and the dashboard says so next to the field.
//
// Secrets (API keys) are stored the same way but never leave the server: the
// dashboard only ever learns whether one is configured.

const logger = require("../utils/logger.cjs");
const { assertProviderBaseUrl } = require("../utils/providerUrl.cjs");

const SETTINGS = [
  // --- General -----------------------------------------------------------
  {
    key: "bot_timezone",
    type: "string",
    default: "Africa/Cairo",
    group: "general",
    label: "Timezone",
    hint: "IANA name, e.g. Africa/Cairo. Used by the AI, !prayer and the scheduler.",
  },
  {
    key: "bot_language",
    type: "string",
    default: "auto",
    choices: ["auto", "ar", "en", "pt-BR", "es-419"],
    choiceLabels: {
      auto: "Auto-detect (follow user message)",
      ar: "Modern Standard Arabic (العربية الفصحى)",
      en: "English",
      "pt-BR": "Portuguese (Brazil) (Português)",
      "es-419": "Spanish (Latin America) (Español)",
    },
    group: "general",
    label: "Bot response language",
    hint: "Preferred language for bot replies, status updates and !help. Auto follows the language each message is written in. Can also be switched with !lang.",
  },
  {
    key: "ai_reply_language",
    type: "string",
    default: "follow_bot",
    choices: ["follow_bot", "auto", "ar", "en", "pt-BR", "es-419"],
    choiceLabels: {
      follow_bot: "Follow bot reply language",
      auto: "Auto-detect (follow user message)",
      ar: "Modern Standard Arabic (العربية الفصحى)",
      en: "English",
      "pt-BR": "Portuguese (Brazil) (Português)",
      "es-419": "Spanish (Latin America) (Español)",
    },
    group: "general",
    label: "AI reply language",
    hint: "Follow bot uses the bot reply language. Auto follows the language the user writes in.",
  },
  {
    key: "schedule_group_admin_only",
    type: "bool",
    default: false,
    group: "general",
    label: "Only group admins schedule in groups",
    hint: "Off (default) lets the bot owner and bot admins schedule in a group without being a group admin there. On requires a WhatsApp group admin.",
  },
  {
    key: "link_previews_enabled",
    type: "bool",
    default: false,
    group: "general",
    label: "Link previews in messages",
    hint: "Off (default) means the bot never fetches pages or images to preview a URL it sends — a real saving on mobile data, since AI answers with sources, short links and scheduled messages all contain URLs. On lets WhatsApp-style previews generate (one page fetch per URL sent).",
  },
  {
    key: "bot_min_delay_ms",
    type: "int",
    default: 400,
    min: 0,
    max: 10000,
    group: "general",
    label: "Min reply delay (ms)",
    hint: "Small human-looking pause before the bot answers.",
  },
  {
    key: "bot_max_delay_ms",
    type: "int",
    default: 900,
    min: 0,
    max: 30000,
    group: "general",
    label: "Max reply delay (ms)",
  },
  {
    key: "reply_route",
    type: "string",
    default: "same_chat",
    choices: ["same_chat", "owner_private", "authorized_chat"],
    choiceLabels: {
      same_chat: "Same chat",
      owner_private: "Owner's private chat",
      authorized_chat: "An authorized chat",
    },
    group: "general",
    label: "Reply destination",
    hint: "Where command replies go. The default is the chat the command was typed in. Another chat is used only after the backend checks it. A refused destination never falls back to a group.",
  },
  {
    key: "reply_route_chat",
    type: "string",
    default: "",
    group: "general",
    label: "Authorized reply chat",
    hint: "A WhatsApp chat id (phone, LID, or group). Not a link. Used only when the reply destination is an authorized chat.",
  },
  {
    key: "reply_route_overrides",
    type: "string",
    default: "",
    group: "general",
    label: "Reply route overrides",
    hint: 'Optional JSON, for example {"commands":{"ping":"same_chat"},"categories":{"progress":"same_chat"}}. Invalid JSON is refused.',
  },
  {
    key: "reply_hide_progress",
    type: "bool",
    default: false,
    group: "general",
    label: "Hide progress messages",
    hint: "Hides progress lines. Results, errors and security notices still appear.",
  },
  {
    key: "progress_style",
    type: "string",
    default: "reaction",
    choices: ["reaction", "text", "private"],
    choiceLabels: {
      reaction: "Reaction on the message",
      text: "Text line in the reply chat",
      private: "Text line in the owner's private chat",
    },
    group: "general",
    label: "Progress style",
    hint: "How a command shows that it is working. A reaction on the message is the default and shows no text. A text line is edited into the answer. Private sends that line to the linked account's own chat. Turn on Hide progress messages to show nothing.",
  },
  {
    key: "message_watermark",
    type: "bool",
    default: false,
    group: "general",
    label: "Powered by Levix watermark",
    hint: "Adds a short watermark to eligible text results. Security notices, errors, files and exact-output commands stay clean.",
  },
  {
    key: "plus_enabled",
    type: "bool",
    default: true,
    group: "general",
    label: "Levix Plus",
    hint: "Turns the Levix Plus extension off without uninstalling it. Free features are not affected.",
  },

  // --- AI ----------------------------------------------------------------
  //
  // One provider answers chats, chosen here and configured right below: the
  // dashboard renders every one of these fields (the provider as a dropdown,
  // keys as password fields), so a provider switch is a settings change, not a
  // code change or an env file.
  {
    key: "ai_provider",
    type: "string",
    default: "gemini",
    choices: ["gemini", "openai", "anthropic"],
    choiceLabels: {
      gemini: "Google Gemini",
      openai: "OpenAI / compatible",
      anthropic: "Anthropic Claude",
    },
    group: "ai",
    label: "AI provider",
    hint: "Which API answers chats. gemini = Google Gemini (the only one that reads media and has built-in Google Search). openai = any OpenAI-compatible chat-completions server. anthropic = Claude.",
  },
  {
    key: "gemini_api_key",
    type: "secret",
    default: "",
    group: "ai",
    label: "Gemini API key",
    hint: "Free key from aistudio.google.com/apikey. Needed when chat uses Gemini, and always for !generate. !stt uses it unless speech-to-text is set to the OpenAI-compatible Whisper path.",
  },
  {
    key: "gemini_base_url",
    sendsSecret: true,
    type: "string",
    default: "https://generativelanguage.googleapis.com",
    group: "ai",
    label: "Google Gemini base URL",
    hint: "Google Generative Language API root. Change it for a proxy or compatible gateway; do not append /v1beta. Applies live to chat, media uploads, !stt and !generate.",
  },
  {
    key: "gemini_model",
    type: "string",
    default: "gemini-3.7-flash",
    group: "ai",
    label: "Gemini model",
    hint: "The model that answers. Flash is the default because a WhatsApp reply is judged on how fast it arrives; it still takes Google Search and Levix's own function tools in the same request, which is what the agent depends on. A Gemini 3 Pro model works here too if you would rather trade latency for depth.",
  },
  {
    key: "ai_agent",
    type: "bool",
    default: true,
    group: "ai",
    label: "Tool use (agent mode)",
    hint: "Off = the AI answers from the prompt only, no search / page reading / memory writes.",
  },
  {
    key: "ai_max_tool_steps",
    type: "int",
    default: 6,
    min: 1,
    max: 20,
    group: "ai",
    label: "Max tool rounds",
  },
  {
    key: "ai_tool_timeout_ms",
    type: "int",
    default: 30000,
    min: 1000,
    max: 120000,
    group: "ai",
    label: "Tool timeout (ms)",
  },
  {
    key: "ai_max_history",
    type: "int",
    default: 24,
    min: 2,
    max: 200,
    group: "ai",
    label: "Conversation turns kept",
  },
  {
    key: "ai_global_memory_read",
    type: "string",
    default: "privileged",
    choices: ["off", "owner", "privileged", "everyone"],
    group: "ai",
    label: "Global memory read access",
    hint: "Who may use global memory in explicit AI turns. Privileged means bot owners and bot admins. Auto Reply uses its per-chat settings.",
  },
  {
    key: "ai_global_memory_write",
    type: "string",
    default: "off",
    choices: ["off", "owner", "privileged"],
    group: "ai",
    label: "Global memory write access",
    hint: "Who may let the AI save, delete or summarize into global memory. Privileged means bot owners and bot admins. Explicit !memory commands keep their own permissions.",
  },
  {
    key: "ai_global_memory_where",
    type: "string",
    default: "own_chat",
    choices: ["own_chat", "private", "all"],
    group: "ai",
    label: "Global memory allowed chats",
    hint: "Own chat allows a caller's own private chat, including the linked account's self chat. Private allows any private chat; all also allows groups. Applies to explicit AI turns.",
  },
  {
    key: "memory_context_chars",
    type: "int",
    default: 6000,
    min: 500,
    max: 40000,
    group: "ai",
    label: "Memory injected (chars)",
    hint: "How much of the long-term memory files goes into every prompt.",
  },
  {
    key: "gemini_stt_model",
    type: "string",
    default: "gemini-3.7-flash",
    group: "ai",
    label: "Gemini transcription model",
    hint: "Used by !stt only. Transcription is high-volume and latency-bound, so it stays on Flash whatever the chat model is set to.",
  },
  {
    key: "gemini_image_model",
    type: "string",
    default: "gemini-3.1-flash-image",
    group: "ai",
    label: "Gemini image model",
    hint: "Used by !generate only. Image output needs a model that can return images, which is not the same one that answers chat — gemini-3.1-flash-image is the dedicated stable one.",
  },
  {
    key: "ai_progress_text",
    type: "bool",
    default: false,
    group: "ai",
    label: "Show AI tool progress text",
    hint: "Show tool progress text, which can contain queries and other parameters.",
  },
  {
    key: "ai_google_search",
    type: "bool",
    default: true,
    group: "ai",
    label: "Gemini Google Search",
    hint: "Lets Gemini use Google's own search grounding when a question needs current information. Gemini only — the openai and anthropic providers never see it.",
  },
  {
    key: "ai_vision_enabled",
    type: "bool",
    default: false,
    group: "ai",
    label: "Vision & image analysis",
    hint: "Allow the active model to inspect and analyze incoming images. Enabled natively on Gemini, and available on OpenAI-compatible/Anthropic when using vision-capable models (e.g. llama-3.2-11b-vision, gpt-4o, claude-3).",
  },
  {
    key: "ai_stt_enabled",
    type: "bool",
    default: true,
    group: "ai",
    label: "Audio & Speech-to-text (STT)",
    hint: "Enable audio processing and speech-to-text transcription with compatible models.",
  },
  {
    key: "ai_auto_detect_capabilities",
    type: "bool",
    default: true,
    group: "ai",
    label: "Auto-detect model capabilities",
    hint: "When the selected model does not support Vision or Speech-to-text, those toggles are turned off and locked automatically. Capabilities come from the provider API and the local registry — never from guessing at the model name.",
  },
  {
    key: "ai_stt_provider",
    type: "string",
    default: "auto",
    choices: ["auto", "gemini", "openai"],
    choiceLabels: {
      auto: "Auto (follow active provider)",
      gemini: "Google Gemini",
      openai: "OpenAI-compatible (Whisper)",
    },
    group: "ai",
    label: "Speech-to-text provider",
    hint: "Which engine powers !stt audio transcription. 'Auto' follows your active chat provider.",
  },
  {
    key: "openai_stt_model",
    type: "string",
    default: "whisper-large-v3",
    group: "ai",
    label: "OpenAI-compatible Whisper model",
    hint: "Model used for speech transcription when OpenAI-compatible is selected for STT (whisper-large-v3, whisper-1).",
  },
  {
    key: "openai_api_key",
    type: "secret",
    default: "",
    group: "ai",
    label: "OpenAI-compatible API key",
    hint: "Used when the provider is openai. Works with OpenAI itself or any server that speaks the same format: OpenRouter, Together, LM Studio, ...",
  },
  {
    key: "openai_base_url",
    sendsSecret: true,
    type: "string",
    default: "https://api.openai.com/v1",
    group: "ai",
    label: "OpenAI-compatible base URL",
    hint: "The /v1 root of a chat-completions server. Examples: https://openrouter.ai/api/v1, https://api.together.xyz/v1, http://127.0.0.1:11434/v1 (Ollama).",
  },
  {
    key: "openai_model",
    type: "string",
    default: "gpt-4o-mini",
    group: "ai",
    label: "OpenAI-compatible model",
    hint: "Must exist on the server the base URL points at (e.g. gpt-4o-mini on OpenAI, a llama model on a self-hosted server).",
  },
  {
    key: "anthropic_api_key",
    type: "secret",
    default: "",
    group: "ai",
    label: "Anthropic API key",
    hint: "Used when the provider is anthropic. Create one at console.anthropic.com.",
  },
  {
    key: "anthropic_base_url",
    sendsSecret: true,
    type: "string",
    default: "https://api.anthropic.com",
    group: "ai",
    label: "Anthropic base URL",
    hint: "The host root — /v1/messages is appended. Change it only for a proxy or a compatible gateway.",
  },
  {
    key: "anthropic_model",
    type: "string",
    default: "claude-sonnet-4-5",
    group: "ai",
    label: "Anthropic model",
  },
  {
    key: "google_search_api_key",
    type: "secret",
    default: "",
    group: "ai",
    label: "Google Search API key",
    hint: "Optional. Without it the search tool uses DuckDuckGo.",
  },
  {
    key: "google_search_cx",
    type: "string",
    default: "",
    group: "ai",
    label: "Google Search engine ID (cx)",
  },
  {
    key: "translate_engine",
    type: "string",
    default: "ai",
    choices: ["ai", "google"],
    choiceLabels: {
      ai: "AI (active provider)",
      google: "Google Translate",
    },
    group: "ai",
    label: "Translate engine",
    hint: "Default engine for !translate. Override a call with !translate ai or !translate google.",
  },
  {
    key: "google_translate_api_key",
    type: "secret",
    default: "",
    group: "ai",
    label: "Google Translate API key",
    hint: "Optional Cloud Translation API v2 key. Without it, !translate google uses the public endpoint.",
  },

  // --- Integrations ------------------------------------------------------
  {
    key: "openweathermap_api_key",
    type: "secret",
    default: "",
    group: "integrations",
    label: "OpenWeatherMap API key",
    hint: "Needed by !weather.",
  },

  // --- Media -------------------------------------------------------------
  {
    key: "thumbnail_remote",
    type: "bool",
    default: false,
    group: "media",
    label: "Previews for remote media",
    hint: "Off (default) keeps the bot from downloading media over the network just to build a thumbnail — send paths pass local files or buffers, so this rarely matters. On allows fetching a remote URL (up to the size limit below) when a send is given media by URL.",
  },
  {
    key: "thumbnail_remote_max_mb",
    type: "int",
    default: 20,
    min: 1,
    max: 200,
    group: "media",
    label: "Max remote media (MB)",
  },
  {
    key: "thumbnail_remote_timeout_ms",
    type: "int",
    default: 20000,
    min: 1000,
    max: 120000,
    group: "media",
    label: "Remote media timeout (ms)",
  },
  {
    key: "ffmpeg_path",
    local: true,
    type: "string",
    default: "",
    group: "media",
    label: "ffmpeg path",
    hint: "Only if the bundled ffmpeg-static binary can't run on this machine.",
  },
  {
    key: "sticker_library_limit",
    type: "int",
    default: 1000,
    min: 1,
    max: 100000,
    group: "media",
    label: "Sticker library size",
    hint: "How many stickers one person can keep in Sticker Studio. Read on every save, so a change applies without a restart. A full library refuses new stickers until some are deleted.",
  },
  {
    key: "pdf_merge_max_mb",
    type: "int",
    get default() {
      return process.env.LEVIX_ANDROID === "1" ? 12 : 40;
    },
    min: 10,
    get max() {
      return process.env.LEVIX_ANDROID === "1" ? 48 : 200;
    },
    group: "media",
    label: "PDF merge size limit (MB)",
    hint: "Maximum combined size of PDFs in one merge. Read at call time; also scales per-file, output, artifact-store, staging and worker memory budgets.",
  },
  {
    key: "pdf_split_max_files",
    type: "int",
    default: 5,
    min: 1,
    max: 20,
    group: "media",
    label: "PDF split max files (chat)",
    hint: "Maximum number of parts one !pdf split command in chat can create (1–20). Applies immediately.",
  },
  {
    key: "pdf_split_delivery",
    type: "string",
    default: "files",
    choices: ["files", "zip"],
    choiceLabels: {
      files: "Separate PDF files",
      zip: "Single ZIP archive",
    },
    group: "media",
    label: "PDF split delivery",
    hint: "How !pdf split sends results in chat: separate PDF files or one ZIP archive. Applies immediately.",
  },

  // --- WhatsApp proxy ----------------------------------------------------
  //
  // Applies to the WhatsApp connection ONLY: the session manager hands these
  // to the one makeWASocket() call (src/core/proxy.js). The control panel, the
  // AI providers and every other outbound request are untouched.
  //
  // None of these apply to a socket that is already open — the Connection
  // screen offers "Reconnect to apply" instead of dropping a healthy session
  // the moment somebody opens Settings.
  {
    key: "whatsapp_proxy_enabled",
    sendsSecret: true,
    type: "bool",
    default: false,
    group: "whatsapp",
    label: "Route WhatsApp through a proxy",
    hint: "Off means WhatsApp connects directly, exactly as before.",
  },
  {
    key: "whatsapp_proxy_protocol",
    sendsSecret: true,
    type: "string",
    default: "http",
    choices: ["http", "https", "socks5"],
    group: "whatsapp",
    label: "Proxy protocol",
  },
  {
    key: "whatsapp_proxy_host",
    sendsSecret: true,
    type: "string",
    default: "",
    group: "whatsapp",
    label: "Proxy host",
    hint: "Hostname or IP of the proxy server. Required when the proxy is on.",
  },
  {
    key: "whatsapp_proxy_port",
    sendsSecret: true,
    type: "int",
    default: 0,
    min: 0,
    max: 65535,
    group: "whatsapp",
    label: "Proxy port",
  },
  {
    key: "whatsapp_proxy_username",
    sendsSecret: true,
    type: "string",
    default: "",
    group: "whatsapp",
    label: "Proxy username",
    hint: "Leave empty for a proxy that needs no authentication.",
  },
  {
    key: "whatsapp_proxy_password",
    type: "secret",
    default: "",
    group: "whatsapp",
    label: "Proxy password",
    hint: "Stored like an API key: never sent back to this page, never logged.",
  },
  {
    key: "connection_log_level",
    type: "string",
    default: "info",
    choices: ["silent", "error", "warn", "info", "debug", "trace"],
    choiceLabels: {
      silent: "Off",
      error: "Errors",
      warn: "Warnings",
      info: "Info",
      debug: "Debug (detailed)",
      trace: "Trace (every frame)",
    },
    group: "whatsapp",
    label: "Connection debug logging",
    hint: "How much Baileys and Node's network layer write to the sanitized debug log, which leaves the device only when you attach it to a crash report or feedback. Applies on the next session start. Trace records every protocol frame and fills the 5 MB daily cap fast.",
  },

  // --- Server ------------------------------------------------------------
  {
    key: "port",
    local: true,
    type: "int",
    default: 3001,
    min: 1,
    max: 65535,
    group: "server",
    label: "Control panel port",
    hint: "Takes effect on the next start — and only inside the bot. Under Docker or behind a reverse proxy, change the mapping there instead.",
    restart: true,
  },
  {
    key: "trust_proxy",
    local: true,
    type: "string",
    default: "",
    group: "server",
    label: "Proxy hops in front",
    hint: 'Number of proxies (nginx = "1"). Leave empty when the panel is reachable directly — a wrong value lets a client forge its address.',
    restart: true,
  },
  {
    key: "public_domain",
    local: true,
    type: "string",
    default: "",
    group: "server",
    label: "Public domain",
    hint: "Set by `levix domain`. When present it is the address the bot prints and the panel calls home.",
  },
  {
    key: "bind_address",
    local: true,
    type: "string",
    default: "",
    group: "server",
    label: "Bind address",
    hint: "Empty = every interface. `levix domain` sets 127.0.0.1 once a reverse proxy is in front, so nobody can reach the panel past the certificate.",
    restart: true,
  },
  {
    key: "dashboard_origin",
    local: true,
    type: "string",
    default: "",
    group: "server",
    label: "Extra allowed origin",
    hint: "Only if you open the panel from a different domain, e.g. https://bot.example.com.",
  },
  {
    key: "forward_score_ttl_days",
    type: "int",
    default: 30,
    min: 1,
    max: 365,
    group: "server",
    label: "Forward counters kept (days)",
    hint: "How long the !score counters survive. They gain a row per forwarded message.",
  },
  {
    key: "auto_delete_keep_days",
    type: "int",
    default: 30,
    min: 1,
    max: 365,
    group: "server",
    label: "Auto-delete copies kept (days)",
    hint: "How long opt-in copies of auto-deleted messages (text/caption only) survive.",
  },
];

const BY_KEY = new Map(SETTINGS.map((definition) => [definition.key, definition]));
const SECRET_SETTING_KEYS = SETTINGS.filter((definition) => definition.type === "secret").map(
  (definition) => definition.key,
);
// `local`: describes this machine (its port, proxy hops, domain, ffmpeg
// binary). Settings files and backups never carry it to another install.
const DEVICE_SETTING_KEYS = Object.freeze(
  SETTINGS.filter((definition) => definition.local === true).map((definition) => definition.key),
);
// `sendsSecret`: decides where a secret goes. A provider's base URL receives
// that provider's API key; the WhatsApp proxy receives the proxy password and
// every WhatsApp connection. A shared settings file never carries these, so it
// cannot point the importer's own key at another server.
const SECRET_DESTINATION_KEYS = Object.freeze(
  SETTINGS.filter((definition) => definition.sendsSecret === true).map(
    (definition) => definition.key,
  ),
);

const ROUTE_MODES = ["same_chat", "owner_private", "authorized_chat"];
const ROUTE_CATEGORIES = ["progress", "result", "error", "security", "system"];
const ROUTE_JID = /^[0-9]{1,30}@(s\.whatsapp\.net|lid|g\.us)$/;

function validateRouteChat(text) {
  if (!text) return "";
  if (!ROUTE_JID.test(text)) {
    throw new Error("Authorized reply chat must be a WhatsApp chat id, not a link");
  }
  return text;
}

function validateRouteOverrides(text) {
  if (!text) return "";
  if (text.length > 2000) throw new Error("Reply route overrides are too long");
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error("Reply route overrides must be JSON");
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("Reply route overrides must be a JSON object");
  }
  for (const key of Object.keys(parsed)) {
    if (key !== "commands" && key !== "categories") {
      throw new Error("Reply route overrides only accept commands and categories");
    }
  }
  const commands = parsed.commands || {};
  const categories = parsed.categories || {};
  if (typeof commands !== "object" || Array.isArray(commands)) {
    throw new Error("Reply route command overrides must be an object");
  }
  if (typeof categories !== "object" || Array.isArray(categories)) {
    throw new Error("Reply route category overrides must be an object");
  }
  for (const [name, mode] of Object.entries(commands)) {
    if (!/^[a-z0-9_-]{1,32}$/.test(name) || !ROUTE_MODES.includes(mode)) {
      throw new Error("A command route override is not allowed");
    }
  }
  for (const [name, mode] of Object.entries(categories)) {
    if (!ROUTE_CATEGORIES.includes(name) || !ROUTE_MODES.includes(mode)) {
      throw new Error("A category route override is not allowed");
    }
  }
  return JSON.stringify({ commands, categories });
}

const GROUP_LABELS = {
  general: "General",
  ai: "AI",
  integrations: "Integrations",
  media: "Media",
  server: "Server",
  whatsapp: "WhatsApp proxy",
};

// This module is required by files that load before the database is opened in
// a few edge paths (a command file pulled in by a script, say), so a read that
// comes too early falls back to the default instead of throwing.
function storedValue(key) {
  try {
    const value = require("../utils/storage.cjs").getBotSetting(`setting:${key}`, undefined);
    if (value === undefined || value === null) return undefined;
    const definition = BY_KEY.get(key);
    if (definition?.type === "secret" && typeof value === "string") {
      return require("./vault.cjs").open(value);
    }
    return value;
  } catch {
    return undefined;
  }
}

function coerce(definition, raw) {
  switch (definition.type) {
    case "int": {
      const number = Number(raw);
      if (!Number.isFinite(number)) return definition.default;
      return Math.trunc(number);
    }
    case "bool": {
      if (typeof raw === "boolean") return raw;
      const text = String(raw).trim().toLowerCase();
      if (["false", "off", "0", "no"].includes(text)) return false;
      if (["true", "on", "1", "yes"].includes(text)) return true;
      return definition.default;
    }
    default:
      return String(raw);
  }
}

/** The value in force for `key`: what the dashboard saved, else the default. */
function get(key) {
  const definition = BY_KEY.get(key);
  if (!definition) throw new Error(`Unknown setting: ${key}`);

  const stored = storedValue(key);
  if (stored !== undefined && stored !== "") return coerce(definition, stored);

  return definition.default;
}

/** Where the value in force came from — shown next to each field in the UI. */
function sourceOf(key) {
  const stored = storedValue(key);
  return stored !== undefined && stored !== "" ? "dashboard" : "default";
}

function validate(definition, value) {
  if (definition.type === "int") {
    const number = Number(value);
    if (!Number.isFinite(number)) throw new Error(`${definition.label} must be a number`);
    if (definition.min !== undefined && number < definition.min) {
      throw new Error(`${definition.label} must be ${definition.min} or more`);
    }
    if (definition.max !== undefined && number > definition.max) {
      throw new Error(`${definition.label} must be ${definition.max} or less`);
    }
    return Math.trunc(number);
  }

  if (definition.type === "bool") return coerce(definition, value);

  const text = String(value ?? "").trim();

  // A fixed set of values (the proxy protocol) is still a string setting; the
  // list is what makes the dashboard render a dropdown and what stops a
  // hand-crafted PATCH from storing something the code cannot act on.
  if (definition.choices && text && !definition.choices.includes(text)) {
    throw new Error(`${definition.label} must be one of: ${definition.choices.join(", ")}`);
  }

  if (definition.key === "reply_route_chat") return validateRouteChat(text);
  if (definition.key === "reply_route_overrides") return validateRouteOverrides(text);
  if (text.length > 500) throw new Error(`${definition.label} is too long`);
  if (definition.key === "bot_timezone" && text) {
    try {
      new Intl.DateTimeFormat("en", { timeZone: text });
    } catch {
      throw new Error(`"${text}" is not a valid timezone`);
    }
  }
  if (["gemini_base_url", "openai_base_url", "anthropic_base_url"].includes(definition.key)) {
    return assertProviderBaseUrl(text, { allowLoopback: true });
  }
  return text;
}

// Fired after a value actually changes. Panel saves, imports, backup restore
// and commands all go through set(), so one listener sees every writer.
const changeListeners = new Set();

function onChange(listener) {
  if (typeof listener !== "function") {
    throw new TypeError("settings change listener must be a function");
  }
  changeListeners.add(listener);
  return () => changeListeners.delete(listener);
}

function emitChange(key, previous, next) {
  if (Object.is(previous, next)) return;
  for (const listener of changeListeners) {
    try {
      listener(key, previous, next);
    } catch (error) {
      logger.warn({ err: error, key }, "[settings] change listener failed");
    }
  }
}

/**
 * Save one setting. An empty string clears the override, so the value falls
 * back to the default again.
 * @throws {Error} on an unknown key or a value that fails validation.
 */
function set(key, value) {
  const definition = BY_KEY.get(key);
  if (!definition) throw new Error(`Unknown setting: ${key}`);

  const storage = require("../utils/storage.cjs");
  const previous = get(key);

  if (value === null || value === "" || value === undefined) {
    storage.deleteBotSetting(`setting:${key}`);
    logger.info(`[settings] ${key} cleared (back to the default)`);
    const next = get(key);
    emitChange(key, previous, next);
    return next;
  }

  const clean = validate(definition, value);
  const toStore = definition.type === "secret" ? require("./vault.cjs").seal(String(clean)) : clean;
  storage.saveBotSetting(`setting:${key}`, toStore);
  // Never log the value of a secret.
  logger.info(`[settings] ${key} -> ${definition.type === "secret" ? "(updated)" : clean}`);
  const next = get(key);
  emitChange(key, previous, next);
  return next;
}

/**
 * Everything the settings screen renders. Secrets report only whether they are
 * configured and where they came from — the value itself never goes out.
 */
function describe() {
  return SETTINGS.map((definition) => {
    const base = {
      key: definition.key,
      type: definition.type,
      group: definition.group,
      groupLabel: GROUP_LABELS[definition.group] || definition.group,
      label: definition.label,
      hint: definition.hint || null,
      min: definition.min ?? null,
      max: definition.max ?? null,
      choices: definition.choices ?? null,
      choiceLabels: definition.choiceLabels ?? null,
      restart: definition.restart === true,
      source: sourceOf(definition.key),
    };

    if (definition.type === "secret") {
      return { ...base, configured: !!get(definition.key), value: null };
    }
    return { ...base, value: get(definition.key), default: definition.default };
  });
}

// Error surfaces need secret redaction without diagnostics' identity/path filtering.
// Read current values here so key rotation takes effect on the next error.
// Values below four characters are skipped to avoid corrupting ordinary text.
function redactSecrets(text) {
  let out = String(text ?? "");
  const secrets = SECRET_SETTING_KEYS.map((key) => get(key))
    .filter((value) => typeof value === "string" && value.length >= 4)
    .sort((a, b) => b.length - a.length);
  for (const secret of secrets) out = out.split(secret).join("[redacted]");
  return out
    .replace(/\bBearer\s+[^\s"'<>`,;]+/gi, "Bearer [redacted]")
    .replace(/(\bkey=)[^\s&#"'<>`]+/gi, "$1[redacted]");
}

module.exports = {
  redactSecrets,
  get,
  set,
  onChange,
  describe,
  sourceOf,
  SETTING_KEYS: [...BY_KEY.keys()],
  SECRET_SETTING_KEYS: [...SECRET_SETTING_KEYS],
  DEVICE_SETTING_KEYS,
  SECRET_DESTINATION_KEYS,
  RESTART_SETTING_KEYS: SETTINGS.filter((definition) => definition.restart === true).map(
    (definition) => definition.key,
  ),
};
