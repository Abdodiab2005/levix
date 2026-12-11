// The openai and anthropic providers: the same agent aiAgent.cjs runs on
// Gemini, walked over two plain HTTP APIs.
//
// Why hand-rolled and not an SDK: the OpenAI side has to be OPENAI-COMPATIBLE,
// not OpenAI — the whole point of the provider is that the operator points
// `openai_base_url` at whichever server they have (OpenAI, OpenRouter, Groq,
// Ollama, LM Studio), and every SDK along that path hides or hard-codes the
// base URL in its own way. Two `fetch` calls with no dependencies between them
// are easier to keep honest than a dependency that fights the feature.
//
// What is deliberately NOT here:
//   * Google Search grounding — that is a Gemini built-in tool; these APIs
//     have no such concept. (Levix's own web_search tool still travels, so the
//     model can still look things up.)
//   * Media. There is no Files API to upload to on this path, so a message's
//     media parts become a one-line note and the text is what gets answered.
//     `!stt` and `!generate` stay on Gemini for the same reason.
//
// Storage does not change: chat history stays in the Gemini parts format on
// disk (single canonical shape, so the operator can switch providers in the
// panel without invalidating a single conversation), and each adapter here
// translates on the way out and back. Tool calls follow the same round trip:
// a provider's native tool_call / tool_use id is echoed into the canonical
// functionCall/functionResponse pair, so a conversation survives being moved
// from one provider to another mid-flight.
//
// The loop, narration, budget and history trimming are the aiAgent.cjs ones —
// runAgent() dispatches here and hands over the already-built system
// instruction and already-trimmed history.

const logger = require("../utils/logger.cjs");
const settings = require("../config/settings.cjs");
const {
  toolDeclarations,
  describeCall,
  phaseForCalls,
  runToolWithDeadline,
  toolErrorForModel,
  markToolsRan,
} = require("./aiTools.cjs");
const { docSourcesFromTool } = require("./aiDocs.cjs");
const { assertProviderBaseUrl, safeProviderFetch } = require("../utils/providerUrl.cjs");
const { baseMimeType, downloadMedia } = require("../utils/geminiMedia.cjs");
const { isReactionEmoji } = require("../automation/rules.cjs");

// Shown in place of a media part, on the wire and in the canonical history.
const MEDIA_NOTE = "[تم إرفاق ملف/وسائط في الرسالة]";

const API_TIMEOUT_MS = 120000;

const AUTO_REPLY_DECISION_TOOL = "auto_reply_decision";
const MAX_AUTO_REPLY_TEXT = 4000;
const AUTO_REPLY_ACTIONS = new Set(["reply", "react", "silent", "task"]);

const AUTO_REPLY_DECISION_DECLARATION = Object.freeze({
  name: AUTO_REPLY_DECISION_TOOL,
  description:
    "Record the Auto Reply decision for the incoming WhatsApp message: reply with text now, react with one emoji, stay silent, or run a tool-enabled task turn.",
  parameters: {
    type: "OBJECT",
    properties: {
      action: {
        type: "STRING",
        enum: ["reply", "react", "silent", "task"],
        description:
          'The decision: "reply" for a direct text answer now, "react" for a single emoji reaction, "silent" to send nothing, or "task" when tools are required.',
      },
      text: {
        type: "STRING",
        description: 'Direct reply text when action is "reply". Omit for other actions.',
      },
      emoji: {
        type: "STRING",
        description: 'Single reaction emoji when action is "react". Omit for other actions.',
      },
    },
    required: ["action"],
  },
});

function validateAutoReplyDecision(raw) {
  if (Array.isArray(raw)) {
    return validateDecisionCalls(raw);
  }
  if (!raw || typeof raw !== "object") {
    return { ok: false, reason: "malformed_args" };
  }
  if (Object.hasOwn(raw, "name") && !Object.hasOwn(raw, "action")) {
    return validateDecisionCalls([raw]);
  }
  const proto = Object.getPrototypeOf(raw);
  if (proto !== Object.prototype && proto !== null) {
    return { ok: false, reason: "malformed_args" };
  }
  const keys = Object.keys(raw);
  const action = raw.action;
  if (typeof action !== "string" || !AUTO_REPLY_ACTIONS.has(action)) {
    return { ok: false, reason: "invalid_action" };
  }
  if (action === "reply") {
    if (!keys.every((k) => k === "action" || k === "text")) {
      return { ok: false, reason: "extra_keys" };
    }
    if (typeof raw.text !== "string") {
      return { ok: false, reason: "empty_reply" };
    }
    const text = raw.text.trim();
    if (!text) {
      return { ok: false, reason: "empty_reply" };
    }
    if (text.length > MAX_AUTO_REPLY_TEXT) {
      return { ok: false, reason: "reply_too_long" };
    }
    if (isReactionEmoji(text)) {
      return { ok: false, reason: "emoji_only_reply" };
    }
    return { ok: true, decision: Object.freeze({ action: "reply", text }) };
  }
  if (action === "react") {
    if (!keys.every((k) => k === "action" || k === "emoji")) {
      return { ok: false, reason: "extra_keys" };
    }
    if (typeof raw.emoji !== "string") {
      return { ok: false, reason: "invalid_emoji" };
    }
    const emoji = raw.emoji.trim();
    if (!isReactionEmoji(emoji)) {
      return { ok: false, reason: "invalid_emoji" };
    }
    return { ok: true, decision: Object.freeze({ action: "react", emoji }) };
  }
  if (!keys.every((k) => k === "action")) {
    return { ok: false, reason: "extra_keys" };
  }
  return { ok: true, decision: Object.freeze({ action }) };
}

function validateDecisionCalls(calls) {
  if (!Array.isArray(calls) || calls.length === 0) {
    return { ok: false, reason: "missing_call" };
  }
  if (calls.length > 1) {
    return { ok: false, reason: "multiple_calls" };
  }
  const call = calls[0];
  if (!call || typeof call !== "object" || Array.isArray(call)) {
    return { ok: false, reason: "malformed_call" };
  }
  if (call.name !== AUTO_REPLY_DECISION_TOOL) {
    return { ok: false, reason: "wrong_function" };
  }
  return validateAutoReplyDecision(call.args);
}

// ===========================================================================
// adapters: everything that differs between the two wire formats
// ===========================================================================

const ADAPTERS = {
  openai: {
    label: "OpenAI-compatible",
    keySetting: "openai_api_key",
    modelSetting: "openai_model",
    baseUrlSetting: "openai_base_url",
    defaultBaseUrl: "https://api.openai.com/v1",
    tools: openaiTools,
    systemMessage: (systemInstruction) => [{ role: "system", content: systemInstruction }],
    userMessage: (text) => ({ role: "user", content: text }),
    /** Canonical history -> chat-completions messages. */
    historyToMessages: historyToOpenAI,
    /** Raw parsed response body -> { text, calls, assistantMessage }. */
    parseResponse: parseOpenAIResponse,
    /** One tool result as a message the API pairs with the call by id. */
    toolResultMessages: (calls, results) =>
      calls.map((call, i) => ({
        role: "tool",
        tool_call_id: call.id,
        content: JSON.stringify(results[i] ?? {}),
      })),
  },

  anthropic: {
    label: "Anthropic",
    keySetting: "anthropic_api_key",
    modelSetting: "anthropic_model",
    baseUrlSetting: "anthropic_base_url",
    defaultBaseUrl: "https://api.anthropic.com",
    tools: anthropicTools,
    // Anthropic takes the system prompt as a top-level field, not a message.
    systemMessage: () => [],
    userMessage: (text) => ({
      role: "user",
      content: [{ type: "text", text }],
    }),
    historyToMessages: historyToAnthropic,
    parseResponse: parseAnthropicResponse,
    // Tool results ride in a user message as tool_result blocks, which is why
    // this also has to say which role carries them.
    toolResultRole: "user",
    toolResultMessages: (calls, results) => [
      {
        role: "user",
        content: calls.map((call, i) => ({
          type: "tool_result",
          tool_use_id: call.id,
          content: JSON.stringify(results[i] ?? {}),
        })),
      },
    ],
  },
};

const {
  BaseAIProvider,
  registerProvider,
  getProvider,
  detectModelCapabilities,
} = require("./aiRouter.cjs");
const { t } = require("../utils/i18n.cjs");

function visionAllowed(providerId) {
  const id = providerId || settings.get("ai_provider");
  return Boolean(settings.get("ai_vision_enabled") && detectModelCapabilities(id).supportsVision);
}

async function prepareInlineImageMedia(
  providerId,
  parts,
  mediaMessage,
  mimeOverride,
  downloadContentFromMessage,
  downloadType,
) {
  const isVisionOn = visionAllowed(providerId);
  const mime = mimeOverride || mediaMessage?.mimetype || "ملف";
  if (isVisionOn && mime.startsWith("image/") && typeof downloadContentFromMessage === "function") {
    try {
      const buffer = await downloadMedia(
        downloadContentFromMessage,
        mediaMessage,
        downloadType || "image",
      );
      parts.push({
        inlineData: {
          mimeType: baseMimeType(mime, "image"),
          data: buffer.toString("base64"),
        },
      });
      return "inline:image";
    } catch (err) {
      logger.warn({ err }, `[${providerId}] failed to extract inline image for vision`);
    }
  }
  parts.push({
    text: `[تم إرفاق وسائط (${mime}) — المزود الحالي لا يستطيع قراءة هذا النوع من الوسائط أو تم تعطيل ميزة تحليل الصور]`,
  });
  return null;
}

class OpenAIProvider extends BaseAIProvider {
  constructor() {
    super({
      id: "openai",
      label: "OpenAI-compatible",
      keySetting: "openai_api_key",
      modelSetting: "openai_model",
      baseUrlSetting: "openai_base_url",
      defaultBaseUrl: "https://api.openai.com/v1",
      supportsFiles: false,
    });
  }

  async prepareMedia(
    parts,
    mediaMessage,
    mimeOverride,
    { downloadContentFromMessage, downloadType } = {},
  ) {
    return prepareInlineImageMedia(
      "openai",
      parts,
      mediaMessage,
      mimeOverride,
      downloadContentFromMessage,
      downloadType,
    );
  }

  async runTurn(options) {
    return runProviderAgent("openai", options);
  }

  async classifyAutoReply(options) {
    return classifyProviderAutoReply("openai", options);
  }
}

class AnthropicProvider extends BaseAIProvider {
  constructor() {
    super({
      id: "anthropic",
      label: "Anthropic",
      keySetting: "anthropic_api_key",
      modelSetting: "anthropic_model",
      baseUrlSetting: "anthropic_base_url",
      defaultBaseUrl: "https://api.anthropic.com",
      supportsFiles: false,
    });
  }

  async prepareMedia(
    parts,
    mediaMessage,
    mimeOverride,
    { downloadContentFromMessage, downloadType } = {},
  ) {
    return prepareInlineImageMedia(
      "anthropic",
      parts,
      mediaMessage,
      mimeOverride,
      downloadContentFromMessage,
      downloadType,
    );
  }

  async runTurn(options) {
    return runProviderAgent("anthropic", options);
  }

  async classifyAutoReply(options) {
    return classifyProviderAutoReply("anthropic", options);
  }
}

registerProvider("openai", new OpenAIProvider());
registerProvider("anthropic", new AnthropicProvider());

function adapterFor(provider) {
  const adapter = ADAPTERS[provider];
  if (!adapter) throw new Error(t("bot.ai.aiProviders.unknownProvider", { provider }));
  return adapter;
}

/**
 * The settings key holding the API key of whichever provider is active.
 *
 * Gemini is deliberately not in ADAPTERS — its loop lives in aiAgent.cjs and
 * needs no wire adapter — so the key lookup is its own total map over all
 * three providers, default included. This runs inside the /stats handler and
 * in front of every AI command, so a provider the map does not know must be
 * the only thing that throws here.
 */
const PROVIDER_KEY_SETTINGS = Object.freeze({
  gemini: "gemini_api_key",
  openai: "openai_api_key",
  anthropic: "anthropic_api_key",
});

function activeProviderKeySetting(provider = settings.get("ai_provider")) {
  const keySetting = PROVIDER_KEY_SETTINGS[provider];
  if (!keySetting) throw new Error(t("bot.ai.aiProviders.unknownProvider", { provider }));
  return keySetting;
}

// ===========================================================================
// schema translation — Gemini Schema (uppercase `Type`) -> JSON Schema
// ===========================================================================

// aiTools.cjs declares its parameters in Gemini's dialect because that is what
// the Gemini path consumes natively. Both other formats take ordinary JSON
// Schema, whose only real difference is lowercase type names and a few fields
// Gemini invented that other servers reject.
const TYPE_MAP = {
  string: "string",
  number: "number",
  integer: "integer",
  boolean: "boolean",
  array: "array",
  object: "object",
};

function toJsonSchema(schema) {
  if (Array.isArray(schema)) return schema.map(toJsonSchema);
  if (!schema || typeof schema !== "object") return schema;

  const out = {};
  for (const [key, value] of Object.entries(schema)) {
    if (key === "type") {
      const name = String(value).toLowerCase();
      out.type = TYPE_MAP[name] || name;
    } else if (key === "properties" && value && typeof value === "object") {
      out.properties = {};
      for (const [name, sub] of Object.entries(value)) {
        out.properties[name] = toJsonSchema(sub);
      }
    } else if (key === "items") {
      out.items = toJsonSchema(value);
    } else if (key === "anyOf") {
      out.anyOf = toJsonSchema(value);
    } else if (
      ["description", "enum", "required", "format", "minimum", "maximum", "default"].includes(key)
    ) {
      out[key] = value;
    }
    // Everything else (nullable, ...) is Gemini-specific and dropped rather
    // than sent to a server that might 400 on an unknown field.
  }
  return out;
}

/** Levix's tool declarations in chat-completions `tools` shape. */
function openaiTools() {
  return toolDeclarations()[0].functionDeclarations.map((declaration) => ({
    type: "function",
    function: {
      name: declaration.name,
      description: declaration.description,
      parameters: toJsonSchema(declaration.parameters),
    },
  }));
}

/** Levix's tool declarations in Messages-API `tools` shape. */
function anthropicTools() {
  return toolDeclarations()[0].functionDeclarations.map((declaration) => ({
    name: declaration.name,
    description: declaration.description,
    input_schema: toJsonSchema(declaration.parameters),
  }));
}

// ===========================================================================
// history translation — canonical Gemini parts -> provider messages
// ===========================================================================

function partsText(parts) {
  const isVisionOn = visionAllowed();
  return (parts || [])
    .map((part) => {
      if (part?.text) return part.text;
      if (
        isVisionOn &&
        part?.inlineData?.mimeType?.startsWith("image/") &&
        part?.inlineData?.data
      ) {
        return "";
      }
      if (part?.fileData || part?.inlineData) return MEDIA_NOTE;
      return "";
    })
    .filter(Boolean)
    .join("\n");
}

function safeJsonArgs(raw) {
  if (raw == null) return {};
  if (typeof raw === "object") return raw;
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

function rememberToolCall(callIds, call, id) {
  const pending = callIds.get(call.name) || [];
  pending.push(id);
  callIds.set(call.name, pending);
}

function toolResponseId(callIds, response, fallback) {
  const pending = callIds.get(response.name);
  // Gemini results have no id and follow call order. Other providers may
  // return explicit ids out of order; consume that exact id from the queue.
  const index = response.id ? (pending?.indexOf(response.id) ?? -1) : 0;
  const matched = index >= 0 ? pending?.splice(index, 1)[0] : undefined;
  return response.id || matched || fallback;
}

/**
 * Canonical -> chat-completions.
 *
 * `callIds` closes the loop for history written by the GEMINI path: Gemini
 * function calls carry no id, but a `tool` message is required to name the
 * `tool_call_id` it answers, so the assistant turn mints one and the map hands
 * the same value to the matching functionResponse.
 */
function historyToOpenAI(history) {
  const messages = [];
  const callIds = new Map();

  (history || []).forEach((turn, turnIndex) => {
    if (!turn || !Array.isArray(turn.parts)) return;
    const role = turn.role === "model" ? "assistant" : "user";
    const calls = turn.parts.filter((part) => part?.functionCall).map((part) => part.functionCall);
    const responses = turn.parts
      .filter((part) => part?.functionResponse)
      .map((part) => part.functionResponse);
    const text = partsText(turn.parts);

    if (calls.length) {
      const toolCalls = calls.map((call, i) => {
        const id = call.id || `call_${turnIndex}_${i}`;
        rememberToolCall(callIds, call, id);
        return {
          id,
          type: "function",
          function: { name: call.name, arguments: JSON.stringify(call.args || {}) },
        };
      });
      messages.push({
        role: "assistant",
        content: text || null,
        tool_calls: toolCalls,
      });
      return;
    }

    const isVisionOn = visionAllowed("openai");
    const imageParts =
      isVisionOn && role === "user"
        ? turn.parts.filter(
            (p) => p?.inlineData?.mimeType?.startsWith("image/") && p?.inlineData?.data,
          )
        : [];

    let userContent = text;
    if (imageParts.length) {
      const items = [];
      if (text) items.push({ type: "text", text });
      for (const img of imageParts) {
        items.push({
          type: "image_url",
          image_url: {
            url: `data:${img.inlineData.mimeType};base64,${img.inlineData.data}`,
          },
        });
      }
      userContent = items;
    }

    if (responses.length) {
      for (const response of responses) {
        messages.push({
          role: "tool",
          tool_call_id: toolResponseId(callIds, response, `call_${turnIndex}`),
          content: JSON.stringify(response.response ?? {}),
        });
      }
      if (userContent) messages.push({ role: "user", content: userContent });
      return;
    }

    if (userContent) messages.push({ role, content: userContent });
  });

  return messages;
}

/**
 * Canonical -> Messages API. Content is always a block array, consecutive
 * same-role turns are merged (the API requires strict alternation), and a
 * tool_result block must land in a user turn — which is exactly where the
 * canonical format already keeps functionResponse parts.
 */
function historyToAnthropic(history) {
  const messages = [];
  const callIds = new Map();

  const push = (role, blocks) => {
    if (!blocks.length) return;
    const last = messages[messages.length - 1];
    if (last && last.role === role) last.content.push(...blocks);
    else messages.push({ role, content: blocks });
  };

  (history || []).forEach((turn, turnIndex) => {
    if (!turn || !Array.isArray(turn.parts)) return;
    const role = turn.role === "model" ? "assistant" : "user";
    const blocks = [];

    for (const part of turn.parts) {
      if (part?.text) {
        blocks.push({ type: "text", text: part.text });
      } else if (part?.functionCall) {
        const id = part.functionCall.id || `call_${turnIndex}_${blocks.length}`;
        rememberToolCall(callIds, part.functionCall, id);
        blocks.push({
          type: "tool_use",
          id,
          name: part.functionCall.name,
          input: part.functionCall.args || {},
        });
      } else if (part?.functionResponse) {
        blocks.push({
          type: "tool_result",
          tool_use_id: toolResponseId(callIds, part.functionResponse, `call_${turnIndex}`),
          content: JSON.stringify(part.functionResponse.response ?? {}),
        });
      } else if (part?.fileData || part?.inlineData) {
        const isVisionOn = visionAllowed("anthropic");
        if (
          isVisionOn &&
          part?.inlineData?.mimeType?.startsWith("image/") &&
          part?.inlineData?.data
        ) {
          blocks.push({
            type: "image",
            source: {
              type: "base64",
              media_type: part.inlineData.mimeType,
              data: part.inlineData.data,
            },
          });
        } else {
          blocks.push({ type: "text", text: MEDIA_NOTE });
        }
      }
    }

    push(role, blocks);
  });

  // The API refuses a conversation that opens on an assistant turn.
  while (messages.length && messages[0].role !== "user") messages.shift();
  return messages;
}

// ===========================================================================
// response parsing
// ===========================================================================

function parseOpenAIResponse(payload) {
  const message = payload?.choices?.[0]?.message || {};

  const content = Array.isArray(message.content)
    ? message.content.map((block) => block?.text || "").join("\n")
    : typeof message.content === "string"
      ? message.content
      : "";

  const calls = (message.tool_calls || [])
    .map((toolCall, i) => ({
      id: toolCall.id || `call_${i}`,
      name: toolCall.function?.name,
      args: safeJsonArgs(toolCall.function?.arguments),
    }))
    .filter((call) => call.name);

  return {
    text: content.trim(),
    calls,
    // Echoed verbatim so the tool messages can pair on the same ids.
    assistantMessage: {
      role: "assistant",
      content: message.content ?? null,
      ...(calls.length ? { tool_calls: message.tool_calls } : {}),
    },
  };
}

function parseAnthropicResponse(payload) {
  const blocks = (payload?.content || []).filter(
    (block) => block?.type === "text" || block?.type === "tool_use",
  );

  const calls = blocks
    .filter((block) => block.type === "tool_use")
    .map((block) => ({
      id: block.id || `call_${blocks.indexOf(block)}`,
      name: block.name,
      args: block.input && typeof block.input === "object" ? block.input : {},
    }));

  return {
    text: blocks
      .filter((block) => block.type === "text")
      .map((block) => block.text || "")
      .join("\n")
      .trim(),
    calls,
    // tool_use blocks must be echoed with their ids for the tool_result
    // pairing; text goes back too, exactly as the API expects.
    assistantMessage: { role: "assistant", content: blocks },
  };
}

// ===========================================================================
// the wire
// ===========================================================================

function providerFailureText(value) {
  if (typeof value === "string" && value) return value;
  if (value && typeof value === "object") {
    if (typeof value.message === "string" && value.message) return value.message;
    try {
      return JSON.stringify(value);
    } catch {
      return "unknown error";
    }
  }
  return value == null || value === "" ? "unknown error" : String(value);
}

async function callApi({ url, headers, body, label, signal: turnSignal }) {
  const controller = new AbortController();
  const timeoutError = new Error(`${label} API request timed out after ${API_TIMEOUT_MS / 1000}s`);
  const timer = setTimeout(() => controller.abort(timeoutError), API_TIMEOUT_MS);
  const signal = turnSignal ? AbortSignal.any([turnSignal, controller.signal]) : controller.signal;
  try {
    const response = await safeProviderFetch(
      url,
      {
        method: "POST",
        headers: { "Content-Type": "application/json", ...headers },
        body: JSON.stringify(body),
        signal,
      },
      { allowLoopback: true },
    );
    let payload = {};
    try {
      payload = await response.json();
    } catch {
      // Non-JSON proxy pages still use the status; cancellation must escape.
      signal.throwIfAborted();
    }
    signal.throwIfAborted();
    if (!response.ok) {
      // The status stays on the error for classification. The upstream body
      // stays in details for that same classifier and the local log. It is
      // not part of Error.message, so a short provider string cannot be
      // handed to the model as the tool failure text.
      const upstream = providerFailureText(
        payload?.error?.message || payload?.error || response.statusText || "unknown error",
      );
      const error = new Error(`${label} API request failed (${response.status})`);
      error.status = response.status;
      error.details = settings.redactSecrets(upstream);
      error.providerFailure = true;
      throw error;
    }
    return payload;
  } catch (err) {
    if (controller.signal.aborted) throw timeoutError;
    if (turnSignal?.aborted) throw turnSignal.reason;
    if (err?.providerFailure || err?.status) throw err;
    const wrapped = new Error(`${label} API request failed`);
    wrapped.details = settings.redactSecrets(String(err?.message || err));
    wrapped.providerFailure = true;
    throw wrapped;
  } finally {
    clearTimeout(timer);
  }
}

function requestFor(
  adapter,
  provider,
  { baseUrl, apiKey, model, systemInstruction, messages, tools },
) {
  if (provider === "anthropic") {
    return {
      url: `${baseUrl}/v1/messages`,
      headers: {
        "x-api-key": apiKey,
        "anthropic-version": "2023-06-01",
      },
      body: {
        model,
        max_tokens: 2048,
        ...(systemInstruction ? { system: systemInstruction } : {}),
        messages,
        ...(tools.length ? { tools, tool_choice: { type: "auto" } } : {}),
      },
    };
  }

  return {
    url: `${baseUrl}/chat/completions`,
    headers: { Authorization: `Bearer ${apiKey}` },
    body: {
      model,
      messages: [...adapter.systemMessage(systemInstruction), ...messages],
      ...(tools.length ? { tools, tool_choice: "auto" } : {}),
      temperature: 0.7,
    },
  };
}

// ===========================================================================
// the loop — same shape as aiAgent.runAgent, different wire format
// ===========================================================================

/**
 * Run one agent turn on a non-Gemini provider.
 *
 * @param {string}  provider                - "openai" | "anthropic"
 * @param {object}  options
 * @param {Array}   options.parts           - the current message (text parts; media arrives as notes)
 * @param {string}  options.systemInstruction - built by aiAgent.buildSystemInstruction
 * @param {Array}   [options.history]       - canonical history, already trimmed
 * @param {object}  [options.status]        - live status message for narration
 * @param {object}  [options.context]       - handed to the tools
 * @param {boolean} [options.useTools=true]
 * @returns {Promise<{text: string, history: Array, toolCalls: Array, steps: number, sources: Array, searchOffered: boolean}>}
 */
async function runProviderAgent(
  provider,
  {
    parts,
    systemInstruction,
    history = [],
    status = null,
    context = {},
    useTools = true,
    maxSteps = null,
    signal,
  } = {},
) {
  const adapter = adapterFor(provider);

  const apiKey = settings.get(adapter.keySetting);
  if (!apiKey) throw new Error(`${adapter.label} API key is not configured`);

  const stepBudget = maxSteps ?? settings.get("ai_max_tool_steps");
  const model = settings.get(adapter.modelSetting);
  const baseUrl = assertProviderBaseUrl(
    settings.get(adapter.baseUrlSetting) || adapter.defaultBaseUrl,
    { allowLoopback: true },
  );

  const turnText = partsText(parts);

  // The provider-native conversation, and the canonical one that comes back
  // for storage. Both start from the trimmed history, then gain the current
  // user turn — exactly what the Gemini path's Chat class does internally.
  const messages = adapter.historyToMessages(history);
  messages.push(adapter.userMessage(turnText));

  const canonical = [...(Array.isArray(history) ? history : [])];
  canonical.push({
    role: "user",
    parts: (parts || []).filter((part) => part?.text || part?.fileData || part?.inlineData),
  });

  const tools = useTools ? adapter.tools() : [];
  const toolCalls = [];
  const sources = [];
  let steps = 0;

  const send = () => {
    const request = requestFor(adapter, provider, {
      baseUrl,
      apiKey,
      model,
      systemInstruction,
      messages,
      tools,
    });
    return callApi({ ...request, label: adapter.label, signal });
  };

  let response = await send();
  while (true) {
    const parsed = adapter.parseResponse(response);

    if (parsed.text || parsed.calls.length) {
      canonical.push({
        role: "model",
        parts: [
          ...(parsed.text ? [{ text: parsed.text }] : []),
          ...parsed.calls.map((call) => ({
            functionCall: {
              // The provider's own id, so a mid-conversation provider switch
              // keeps tool call/result pairs intact.
              ...(call.id ? { id: call.id } : {}),
              name: call.name,
              args: call.args,
            },
          })),
        ],
      });
    }
    messages.push(parsed.assistantMessage);

    if (!parsed.calls.length) {
      return finish({ text: parsed.text, canonical, toolCalls, steps, sources, provider, model });
    }
    if (steps >= stepBudget) {
      // Same contract as the Gemini loop: the budget answer, not a lie.
      return finish({
        text: parsed.text || t("bot.ai.aiProviders.toolBudget"),
        canonical,
        toolCalls,
        steps,
        sources,
        provider,
        model,
      });
    }

    steps += 1;

    if (status) {
      const line = parsed.calls.map((call) => describeCall(call.name, call.args)).join("\n");
      await status.update(line, { phase: phaseForCalls(parsed.calls) });
    }

    const results = [];
    for (const call of parsed.calls) {
      toolCalls.push({ name: call.name, args: call.args });
      logger.info({ tool: call.name }, "[aiAgent] tool call");

      let toolResult;
      try {
        toolResult = await runToolWithDeadline(
          call.name,
          call.args,
          context,
          settings.get("ai_tool_timeout_ms"),
        );
      } catch (err) {
        toolResult = toolErrorForModel(err);
      }
      sources.push(...docSourcesFromTool(call.name, toolResult));
      results.push(toolResult);
    }

    const resultMessages = adapter.toolResultMessages(parsed.calls, results);
    messages.push(...resultMessages);
    // The canonical shape keeps one user turn carrying every functionResponse,
    // which is also what adapterFor("openai") expects to translate back.
    canonical.push({
      role: "user",
      parts: parsed.calls.map((call, i) => ({
        functionResponse: {
          ...(call.id ? { id: call.id } : {}),
          name: call.name,
          response: results[i],
        },
      })),
    });

    if (status) await status.update(t("bot.ai.aiProviders.writingAnswer"), { phase: "thinking" });
    // Tools already ran. Tag the provider error so a file-reference retry
    // cannot execute them a second time.
    try {
      response = await send();
    } catch (error) {
      throw markToolsRan(error);
    }
  }
}

function finish({ text, canonical, toolCalls, steps, sources, provider, model }) {
  return {
    text,
    history: canonical,
    provider: provider || null,
    model: model || null,
    toolCalls,
    steps,
    // Public bundled doc citations are available independently of web grounding.
    sources,
    searchOffered: false,
  };
}

function openaiDecisionTools() {
  return [
    {
      type: "function",
      function: {
        name: AUTO_REPLY_DECISION_DECLARATION.name,
        description: AUTO_REPLY_DECISION_DECLARATION.description,
        parameters: toJsonSchema(AUTO_REPLY_DECISION_DECLARATION.parameters),
      },
    },
  ];
}

function anthropicDecisionTools() {
  return [
    {
      name: AUTO_REPLY_DECISION_DECLARATION.name,
      description: AUTO_REPLY_DECISION_DECLARATION.description,
      input_schema: toJsonSchema(AUTO_REPLY_DECISION_DECLARATION.parameters),
    },
  ];
}

function extractOpenAIDecisionCalls(payload) {
  const message = payload?.choices?.[0]?.message;
  const rawCalls = message?.tool_calls;
  if (!Array.isArray(rawCalls) || rawCalls.length === 0) {
    return { ok: false, reason: "missing_call" };
  }
  if (rawCalls.length > 1) {
    return { ok: false, reason: "multiple_calls" };
  }
  const tc = rawCalls[0];
  const name = tc?.function?.name;
  const rawArgs = tc?.function?.arguments;
  let args;
  if (typeof rawArgs === "string") {
    try {
      args = JSON.parse(rawArgs);
    } catch {
      return { ok: false, reason: "malformed_json" };
    }
  } else if (rawArgs !== null && typeof rawArgs === "object" && !Array.isArray(rawArgs)) {
    args = rawArgs;
  } else {
    return { ok: false, reason: "malformed_json" };
  }
  if (args === null || typeof args !== "object" || Array.isArray(args)) {
    return { ok: false, reason: "malformed_json" };
  }
  return { ok: true, calls: [{ name, args }] };
}

function extractAnthropicDecisionCalls(payload) {
  const content = payload?.content;
  if (!Array.isArray(content)) {
    return { ok: false, reason: "missing_call" };
  }
  const toolBlocks = content.filter((block) => block?.type === "tool_use");
  if (toolBlocks.length === 0) {
    return { ok: false, reason: "missing_call" };
  }
  if (toolBlocks.length > 1) {
    return { ok: false, reason: "multiple_calls" };
  }
  const block = toolBlocks[0];
  if (!block.input || typeof block.input !== "object" || Array.isArray(block.input)) {
    return { ok: false, reason: "malformed_json" };
  }
  return { ok: true, calls: [{ name: block.name, args: block.input }] };
}

/**
 * One-shot Auto Reply classification on OpenAI-compatible or Anthropic.
 * Forces the single `auto_reply_decision` tool and never runs a tool loop.
 */
async function classifyProviderAutoReply(provider, { parts, systemInstruction, signal } = {}) {
  signal?.throwIfAborted?.();
  const adapter = adapterFor(provider);
  const apiKey = settings.get(adapter.keySetting);
  if (!apiKey) {
    logger.warn(
      { reason: "missing_key", provider },
      "[aiProviders] Auto Reply classification skipped",
    );
    return null;
  }
  const model = settings.get(adapter.modelSetting);
  let baseUrl;
  try {
    baseUrl = assertProviderBaseUrl(
      settings.get(adapter.baseUrlSetting) || adapter.defaultBaseUrl,
      { allowLoopback: true },
    );
  } catch {
    logger.warn(
      { reason: "invalid_base_url", provider },
      "[aiProviders] Auto Reply classification skipped",
    );
    return null;
  }
  signal?.throwIfAborted?.();

  const turnText = partsText(parts);
  const userMsg = adapter.userMessage(turnText);
  const request =
    provider === "anthropic"
      ? {
          url: `${baseUrl}/v1/messages`,
          headers: {
            "x-api-key": apiKey,
            "anthropic-version": "2023-06-01",
          },
          body: {
            model,
            max_tokens: 1024,
            ...(systemInstruction ? { system: systemInstruction } : {}),
            messages: [userMsg],
            tools: anthropicDecisionTools(),
            tool_choice: {
              type: "tool",
              name: AUTO_REPLY_DECISION_TOOL,
            },
          },
        }
      : {
          url: `${baseUrl}/chat/completions`,
          headers: { Authorization: `Bearer ${apiKey}` },
          body: {
            model,
            messages: [...adapter.systemMessage(systemInstruction), userMsg],
            tools: openaiDecisionTools(),
            tool_choice: {
              type: "function",
              function: { name: AUTO_REPLY_DECISION_TOOL },
            },
          },
        };

  let payload;
  try {
    payload = await callApi({ ...request, label: adapter.label, signal });
  } catch (error) {
    if (signal?.aborted || error?.name === "AbortError") throw error;
    logger.warn(
      { reason: "provider_error", provider, status: error?.status || null },
      "[aiProviders] Auto Reply classification request failed",
    );
    return null;
  }
  signal?.throwIfAborted?.();

  const extracted =
    provider === "anthropic"
      ? extractAnthropicDecisionCalls(payload)
      : extractOpenAIDecisionCalls(payload);
  if (!extracted.ok) {
    logger.warn(
      { reason: extracted.reason, provider },
      "[aiProviders] Auto Reply classification decision rejected",
    );
    return null;
  }
  const validated = validateDecisionCalls(extracted.calls);
  if (!validated.ok) {
    logger.warn(
      { reason: validated.reason, provider },
      "[aiProviders] Auto Reply classification decision rejected",
    );
    return null;
  }
  return validated.decision;
}

module.exports = {
  runProviderAgent,
  classifyProviderAutoReply,
  AUTO_REPLY_DECISION_TOOL,
  AUTO_REPLY_DECISION_DECLARATION,
  validateAutoReplyDecision,
  validateDecisionCalls,
  openaiDecisionTools,
  anthropicDecisionTools,
  activeProviderKeySetting,
  toJsonSchema,
  openaiTools,
  anthropicTools,
  historyToOpenAI,
  historyToAnthropic,
  parseOpenAIResponse,
  parseAnthropicResponse,
  ADAPTERS,
  getProvider,
  OpenAIProvider,
  AnthropicProvider,
};
