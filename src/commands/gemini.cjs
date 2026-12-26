// Gemini-powered chat command — now an agent, not a single API call.
//
// What this file still owns:
//   * turning a WhatsApp message (text / image / video / audio / document /
//     quoted message) into Gemini `parts`,
//   * the multi-message context buffer (`!gemini add` ... `!gemini send`),
//   * image generation (`!generate`),
//   * memory management shortcuts (`!del`, `!delall`),
//   * the fallback: sanitize-and-retry when an uploaded file URI expired.
//
// The active provider itself (gemini / openai / anthropic) is a setting, and
// the loop it dispatches to lives in services/aiAgent.cjs +
// services/aiProviders.cjs. Images use the dedicated Gemini model; ordinary
// voice attachments are read lazily by the authorized transcription tool.
//
// What moved out:
//   * the system prompt          -> config/ai-persona.md (editable, hot-reloaded)
//   * the model loop + tools     -> services/aiAgent.cjs + services/aiTools.cjs
//   * long-term memory           -> utils/memory.cjs (Markdown files)
//
// One status message is posted at the start and edited all the way through
// ("🤖 بفكر..." -> "🔍 ببحث عن ..." -> the final answer), so a single answer
// never costs four messages.

const { createHash } = require("node:crypto");
const { GoogleGenAI } = require("@google/genai");
const { geminiHttpOptions } = require("../utils/geminiHttpOptions.cjs");

const logger = require("../utils/logger.cjs");
const settings = require("../config/settings.cjs");
const {
  accountEpoch,
  stripThoughtSignaturesFromHistory,
  geminiSignatureGeneration,
  isGeminiSignatureSweepPending,
} = require("../db/store.cjs");
const {
  getChatHistoryAsync,
  saveChatHistoryAsync,
  deleteChatHistoryAsync,
  deleteAllChatHistoriesAsync,
} = require("../utils/storage-hub.cjs");
const { sendBotMessage, sendBotError } = require("../utils/sendBotMessage.cjs");
const { createStatus } = require("../utils/statusMessage.cjs");
const { formatMarkdownForWhatsApp } = require("../utils/markdownParser.cjs");
const { isOwnerJidSync, getSenderCandidatesSync } = require("../utils/permissions.cjs");
const { resolveCaller, isCurrentCaller } = require("../services/aiToolAuth.cjs");
const { globalMemoryAccess, stripMemoryToolParts } = require("../services/memoryPolicy.cjs");
const { resolveGroupMetadata } = require("../utils/groupMetadataCache.cjs");
const { generateImage } = require("../services/aiImage.cjs");
const {
  runAgent,
  readGeminiProviderPin,
  formatSources,
  isFileReferenceError,
  sanitizeHistoryForFiles,
  activeProviderKeySetting,
  classifyAiError,
  describeAiError,
} = require("../services/aiAgent.cjs");
const { getProvider } = require("../services/aiRouter.cjs");
const { downloadContentFromMessage } = require("@whiskeysockets/baileys");
const {
  unwrapMessage,
  visibleText,
  quotedOf,
  isForwarded,
} = require("../utils/messageContent.cjs");
const { assertProviderBaseUrl, assertProviderRequestUrl } = require("../utils/providerUrl.cjs");
const { t } = require("../utils/i18n.cjs");

// AI tool text can carry query parameters, so it is shown only when the operator
// asks for it (ai_progress_text). Otherwise progress is the thinking reaction.
function geminiProgressOptions() {
  return settings.get("ai_progress_text") ? {} : { phase: "thinking" };
}

// Model, endpoint, and a hash of the key. The key itself never leaves settings.
// A pin is the snapshot taken at the start of a turn; omit it to hash the
// live values.
function geminiSettingsFingerprint(pin) {
  const model = pin ? pin.model : settings.get("gemini_model");
  const baseUrl = pin ? pin.baseUrl : settings.get("gemini_base_url");
  const key = pin ? pin.apiKey : settings.get("gemini_api_key");
  return [
    String(model || ""),
    String(baseUrl || ""),
    createHash("sha256")
      .update(String(key || ""))
      .digest("hex"),
  ].join("\n");
}

// Per-(chat, sender) explicit context buffer for the multi-message workflow.
// Entries accumulate until `!gemini send` flushes them into a single call.
// Lives in memory only — short-lived by design.
let historyRevision = 0;
const chatHistoryRevisions = new Map();
const contextBuffers = new Map(); // key: "<chatJid>::<senderJid>" -> { entries, at }
const MAX_BUFFER_ENTRIES = 20;
const MAX_BUFFER_CHARS = 32_000;
const MAX_BUFFER_KEYS = 64;
const BUFFER_TTL_MS = 30 * 60 * 1000;

function bufferKey(msg) {
  return `${msg.key.remoteJid}::${msg.key.participant || msg.key.remoteJid}`;
}
function pruneBuffers(now = Date.now()) {
  for (const [key, slot] of contextBuffers) {
    if (!slot?.entries?.length || now - (slot.at || 0) > BUFFER_TTL_MS) {
      contextBuffers.delete(key);
    }
  }
}
function entryChars(entry) {
  let size = (entry?.text?.length || 0) + (entry?.quotedText?.length || 0);
  for (const part of [...(entry?.mediaParts || []), ...(entry?.quotedMediaParts || [])]) {
    size += JSON.stringify(part || {}).length;
  }
  return size;
}
function getBuffer(msg) {
  pruneBuffers();
  return contextBuffers.get(bufferKey(msg))?.entries || [];
}
function setBuffer(msg, entries) {
  pruneBuffers();
  const key = bufferKey(msg);
  if (!entries?.length) {
    contextBuffers.delete(key);
    return true;
  }
  const capped = entries.slice(-MAX_BUFFER_ENTRIES);
  let used = 0;
  const kept = [];
  for (let i = capped.length - 1; i >= 0; i--) {
    const nextSize = entryChars(capped[i]);
    if (nextSize > MAX_BUFFER_CHARS || used + nextSize > MAX_BUFFER_CHARS) break;
    used += nextSize;
    kept.unshift(capped[i]);
  }
  if (!kept.length) return false;
  if (contextBuffers.size >= MAX_BUFFER_KEYS && !contextBuffers.has(key)) return false;
  contextBuffers.set(key, { entries: kept, at: Date.now() });
  return true;
}
function clearAllContextBuffers() {
  contextBuffers.clear();
}

// Keys come from config/settings.cjs (what the dashboard saved, else the default)
// and are read per call: a key pasted into the dashboard has to work without a
// restart. The clients are cached per key so we don't rebuild them per message.
//
// One client does everything now: @google/genai folded the separate
// GoogleAIFileManager into `ai.files`, and the model is named per request
// instead of being baked into a model object.
let geminiCache = { key: null, baseUrl: null, genAI: null };

function geminiClients() {
  const key = settings.get("gemini_api_key");
  if (!key) return { genAI: null };
  const baseUrl = assertProviderBaseUrl(settings.get("gemini_base_url"), {
    allowLoopback: true,
  });
  if (geminiCache.key !== key || geminiCache.baseUrl !== baseUrl) {
    geminiCache = {
      key,
      baseUrl,
      genAI: new GoogleGenAI({
        apiKey: key,
        apiVersion: "v1beta",
        httpOptions: geminiHttpOptions(baseUrl),
      }),
    };
  }
  return geminiCache;
}

// The media in a message and the type WhatsApp filed it under. That type, not
// the MIME type, picks the decryption keys: a photo sent as a document has to
// be downloaded as a "document".
const MEDIA_TYPES = ["image", "video", "audio", "document"];
function pickMedia(message) {
  const inner = unwrapMessage(message);
  for (const type of MEDIA_TYPES) {
    const media = inner[`${type}Message`];
    if (media) return { media, type };
  }
  return null;
}

async function processIncomingMedia(parts, mediaMessage, downloadType) {
  const provider = getProvider();
  if (provider.id === "gemini") {
    await assertProviderRequestUrl(settings.get("gemini_base_url"), { allowLoopback: true });
  }
  const { genAI } = geminiClients();
  return provider.prepareMedia(parts, mediaMessage, null, {
    downloadContentFromMessage,
    genAI,
    downloadType,
  });
}

// === Multi-message context buffer helpers ===
// Each entry is { text, quotedText, mediaParts, quotedMediaParts }. Media is
// uploaded eagerly (on `add`) so the URIs are ready when `send` fires; Gemini
// file URIs are valid for ~48 h, plenty for any real workflow.

async function captureContextEntry(msg, args) {
  const entry = {
    text: "",
    quotedText: "",
    mediaParts: [],
    quotedMediaParts: [],
  };

  // args[0] is the sub-command name itself (`add` / `send`); the rest is the
  // user's actual text.
  const cleanedText = args.slice(1).join(" ").trim();
  if (cleanedText) entry.text = cleanedText;

  const m = unwrapMessage(msg.message);

  const directMedia = pickMedia(m);
  if (directMedia) {
    try {
      await processIncomingMedia(entry.mediaParts, directMedia.media, directMedia.type);
    } catch (err) {
      logger.warn(
        { err: err?.message },
        "[Gemini Context] direct media upload failed; entry will be text-only",
      );
    }
  }

  const quoted = m.extendedTextMessage?.contextInfo?.quotedMessage;
  if (quoted) {
    entry.quotedText = visibleText(quoted);
    const quotedMedia = pickMedia(quoted);
    if (quotedMedia) {
      try {
        await processIncomingMedia(entry.quotedMediaParts, quotedMedia.media, quotedMedia.type);
      } catch (err) {
        logger.warn(
          { err: err?.message },
          "[Gemini Context] quoted media upload failed; entry will continue without it",
        );
      }
    }
  }

  return entry;
}

function entryHasContent(e) {
  return Boolean(e.text || e.quotedText || e.mediaParts?.length || e.quotedMediaParts?.length);
}

function buildPartsFromBuffer(entries) {
  const parts = [];
  for (const e of entries) {
    if (e.quotedText) {
      parts.push({ text: t("bot.ai.gemini.reference", { quotedText: e.quotedText }) });
    }
    if (e.quotedMediaParts?.length) parts.push(...e.quotedMediaParts);
    if (e.mediaParts?.length) parts.push(...e.mediaParts);
    if (e.text) parts.push({ text: e.text });
  }
  return parts;
}

function summarizeEntry(e, idx) {
  const bits = [];
  if (e.text) {
    const preview = e.text.length > 60 ? e.text.slice(0, 60) + "…" : e.text;
    bits.push(`📝 ${preview}`);
  }
  if (e.quotedText) {
    const preview = e.quotedText.length > 40 ? e.quotedText.slice(0, 40) + "…" : e.quotedText;
    bits.push(`↩️ "${preview}"`);
  }
  if (e.mediaParts?.length)
    bits.push(t("bot.ai.gemini.mediaCount", { count: e.mediaParts.length }));
  if (e.quotedMediaParts?.length) {
    bits.push(t("bot.ai.gemini.quotedMediaCount", { count: e.quotedMediaParts.length }));
  }
  return `${idx + 1}. ${bits.join(" · ") || t("bot.ai.gemini.emptyEntry")}`;
}

module.exports = {
  name: "gemini",
  aliases: ["ask", "ai", "resetai", "del", "delall", "generate"],
  chat: "all",

  async execute(sock, msg, args, body, groupMetadata, ctx = {}) {
    const epoch = ctx?.accountEpoch ?? accountEpoch();
    const chatId = msg.key.remoteJid;
    const userName = msg.pushName;
    const isGroup = chatId.endsWith("@g.us");

    const senderId = msg.key.fromMe ? null : isGroup ? msg.key.participant : msg.key.remoteJid;
    const authMetadata =
      ctx && Object.hasOwn(ctx, "authGroupMetadata") ? ctx.authGroupMetadata : groupMetadata;
    const isOwner =
      msg.key.fromMe ||
      getSenderCandidatesSync(msg, sock).some((id) => isOwnerJidSync(id, authMetadata));

    // Resolve sub-command. Aliases like !del arrive via ctx.invokedName, while
    // `!gemini del ...` arrives as args[0].
    const invoked = (ctx?.invokedName || "").toLowerCase();
    const aliasSubCmds = new Set(["del", "resetai", "delall", "generate"]);
    const inlineSubCmds = new Set([
      "add",
      "send",
      "clear",
      "show",
      "del",
      "resetai",
      "delall",
      "generate",
    ]);
    const candidateInline = args[0]?.toLowerCase();
    const subCommand = aliasSubCmds.has(invoked)
      ? invoked
      : inlineSubCmds.has(candidateInline)
        ? candidateInline
        : null;

    // --- conversation history management (owner only) ---
    if (subCommand === "del" || subCommand === "resetai") {
      if (!isOwner)
        return sendBotMessage(
          sock,
          chatId,
          { text: t("bot.ai.gemini.ownerOnly") },
          { replyTo: msg },
        );
      chatHistoryRevisions.set(chatId, (chatHistoryRevisions.get(chatId) || 0) + 1);
      await deleteChatHistoryAsync(chatId);
      return sendBotMessage(
        sock,
        chatId,
        {
          text: t("bot.ai.gemini.historyCleared"),
        },
        { replyTo: msg },
      );
    }
    if (subCommand === "delall") {
      if (!isOwner)
        return sendBotMessage(
          sock,
          chatId,
          { text: t("bot.ai.gemini.ownerOnly") },
          { replyTo: msg },
        );
      historyRevision += 1;
      chatHistoryRevisions.clear();
      await deleteAllChatHistoriesAsync();
      return sendBotMessage(
        sock,
        chatId,
        {
          text: t("bot.ai.gemini.allHistoryCleared"),
        },
        { replyTo: msg },
      );
    }

    // --- image generation ---
    if (subCommand === "generate") {
      const quotedMsg = msg.message?.extendedTextMessage?.contextInfo?.quotedMessage?.conversation;
      const imagePromptArgs = invoked === "generate" ? args : args.slice(1);
      const imagePrompt = imagePromptArgs.join(" ");
      if (!imagePrompt && !quotedMsg) {
        return sendBotMessage(
          sock,
          chatId,
          {
            text: t("bot.ai.gemini.generateUsage"),
          },
          { replyTo: msg },
        );
      }

      const status = await createStatus(sock, chatId, t("bot.ai.gemini.makingImage"), {
        replyTo: msg,
        phase: "thinking",
      });

      try {
        // Image generation stays on the dedicated Gemini image model, whatever
        // ai_provider is. generateImage owns the request, the byte checks, and
        // the fixed error codes.
        const fullPrompt =
          imagePrompt && quotedMsg
            ? `Prompt: ${imagePrompt} ,using quote: ${quotedMsg}`
            : imagePrompt
              ? `Prompt: ${imagePrompt}`
              : `Prompt: ${quotedMsg}`;
        const generated = await generateImage(fullPrompt);
        await status.remove();
        await sendBotMessage(
          sock,
          chatId,
          {
            image: generated.image,
            caption: t("bot.ai.gemini.imageCaption", { prompt: imagePrompt }),
          },
          { replyTo: msg },
        );
      } catch (error) {
        const code = error?.code || error?.message;
        const shown =
          code === "IMAGE_KEY_REQUIRED"
            ? t("bot.ai.gemini.noGeminiKeyImages")
            : code === "IMAGE_OUTPUT_INVALID"
              ? t("bot.ai.gemini.noImageInAnswer")
              : code === "IMAGE_QUOTA"
                ? t("bot.ai.stt.quota")
                : t("bot.ai.gemini.imageFailed");
        logger.error({ code: code || "IMAGE_FAILED" }, "Error in !generate command");
        await status.fail(new Error(shown), t("bot.ai.gemini.imageFailed"));
      }
      return;
    }

    // --- multi-message context buffer ---
    if (subCommand === "add") {
      const entry = await captureContextEntry(msg, args);
      if (epoch !== accountEpoch()) return;
      if (!entryHasContent(entry)) {
        return sendBotMessage(
          sock,
          chatId,
          {
            text: t("bot.ai.gemini.nothingToAdd"),
          },
          { replyTo: msg },
        );
      }
      const buf = getBuffer(msg);
      if (buf.length >= MAX_BUFFER_ENTRIES) {
        return sendBotMessage(
          sock,
          chatId,
          {
            text: t("bot.ai.gemini.contextFull", { max: MAX_BUFFER_ENTRIES }),
          },
          { replyTo: msg },
        );
      }
      buf.push(entry);
      if (!setBuffer(msg, buf)) {
        return sendBotMessage(
          sock,
          chatId,
          {
            text: t("bot.ai.gemini.contextTooBig"),
          },
          { replyTo: msg },
        );
      }
      const stored = getBuffer(msg);
      return sendBotMessage(
        sock,
        chatId,
        {
          text: t("bot.ai.gemini.contextAdded", { total: stored.length }),
        },
        { replyTo: msg },
      );
    }

    if (subCommand === "clear") {
      const had = getBuffer(msg).length;
      setBuffer(msg, []);
      return sendBotMessage(
        sock,
        chatId,
        {
          text: had
            ? t("bot.ai.gemini.contextCleared", { count: had })
            : t("bot.ai.gemini.contextAlreadyEmpty"),
        },
        { replyTo: msg },
      );
    }

    if (subCommand === "show") {
      const buf = getBuffer(msg);
      if (!buf.length) {
        return sendBotMessage(
          sock,
          chatId,
          {
            text: t("bot.ai.gemini.contextEmptyHint"),
          },
          { replyTo: msg },
        );
      }
      return sendBotMessage(
        sock,
        chatId,
        {
          text:
            t("bot.ai.gemini.contextHeader", { count: buf.length }) +
            buf.map((e, i) => summarizeEntry(e, i)).join("\n") +
            t("bot.ai.gemini.contextFooter"),
        },
        { replyTo: msg },
      );
    }

    // === build the parts for this turn ===
    const prompt = args.join(" ");
    let parts = [];

    if (subCommand === "send") {
      const buf = getBuffer(msg);
      const finalEntry = await captureContextEntry(msg, args);
      if (epoch !== accountEpoch()) return;
      const allEntries = [...buf];
      if (entryHasContent(finalEntry)) allEntries.push(finalEntry);
      if (!allEntries.length) {
        return sendBotMessage(
          sock,
          chatId,
          {
            text: t("bot.ai.gemini.sendEmpty"),
          },
          { replyTo: msg },
        );
      }
      setBuffer(msg, []);
      parts = buildPartsFromBuffer(allEntries);
    }

    // Direct media. The text we attach is the CLEANED prompt (command name and
    // prefix already stripped); the raw caption is only a fallback.
    if (!parts.length && (msg.message?.imageMessage || msg.message?.videoMessage)) {
      const mediaMessage = msg.message.imageMessage || msg.message.videoMessage;
      try {
        await processIncomingMedia(
          parts,
          mediaMessage,
          msg.message.imageMessage ? "image" : "video",
        );
        parts.push({
          text: prompt || mediaMessage.caption || t("bot.ai.gemini.mediaPrompt"),
        });
      } catch (error) {
        logger.error({ err: error }, "Failed to upload media to Gemini.");
        return sendBotError(
          sock,
          chatId,
          new Error(describeAiError(error)),
          t("bot.ai.gemini.uploadMediaFailed"),
          {
            replyTo: msg,
          },
        );
      }
    } else if (!parts.length && unwrapMessage(msg.message).audioMessage) {
      // i18n-exception: attachment metadata sent only to the model, not a reply.
      parts.push({
        text: "[Audio attached to this turn; transcribe_audio can read it when requested.]",
      });
      parts.push({ text: prompt || t("bot.ai.gemini.analyzeRecording") });
    } else if (!parts.length && msg.message?.documentMessage) {
      try {
        await processIncomingMedia(parts, msg.message.documentMessage, "document");
        const fileName = msg.message.documentMessage.fileName || "document";
        const text = prompt || msg.message.documentMessage.caption || "";
        parts.push({
          text: text
            ? t("bot.ai.gemini.fileWithText", { text, fileName })
            : t("bot.ai.gemini.analyzeFile", { fileName }),
        });
      } catch (error) {
        logger.error({ err: error }, "Failed to upload document to Gemini.");
        return sendBotError(
          sock,
          chatId,
          new Error(describeAiError(error)),
          t("bot.ai.gemini.uploadFileFailed"),
          {
            replyTo: msg,
          },
        );
      }
    } else if (!parts.length && prompt) {
      parts.push({ text: prompt });
    }

    if (parts.length === 0) {
      return sendBotMessage(
        sock,
        chatId,
        {
          text: t("bot.ai.gemini.askPrompt"),
        },
        { replyTo: msg },
      );
    }

    // Quoted message context. Skipped for `!gemini send` — those entries
    // captured their own quotes at `add` time.
    const quotedMsg = subCommand === "send" ? null : quotedOf(msg);

    if (quotedMsg) {
      let quotedMediaPart = null;
      // Captions count: "describe this" on a captioned photo should see both.
      const quotedText = visibleText(quotedMsg);
      const mediaInQuote = pickMedia(quotedMsg);

      if (mediaInQuote?.type === "audio") {
        // i18n-exception: attachment metadata sent only to the model.
        quotedMediaPart = {
          text: "[Quoted audio is available to transcribe_audio when requested.]",
        };
      } else if (mediaInQuote) {
        try {
          const probeParts = [];
          await processIncomingMedia(probeParts, mediaInQuote.media, mediaInQuote.type);
          quotedMediaPart = probeParts[0];
        } catch (mediaError) {
          // Stop here. Carrying on without the media used to post this error
          // AND a second reply from a model that had never seen the photo
          // ("I can't see any image") — two messages, the second one wrong.
          logger.error({ err: mediaError }, "Failed to process quoted media");
          return sendBotError(
            sock,
            chatId,
            new Error(describeAiError(mediaError)),
            t("bot.ai.gemini.quotedProblem"),
            {
              replyTo: msg,
            },
          );
        }
      }

      if (quotedMediaPart) {
        parts.unshift(quotedMediaPart);
        if (quotedText) {
          parts.unshift({
            text: t("bot.ai.gemini.referenceMessage", { quotedText }),
          });
        }
      } else if (quotedText) {
        parts.unshift({
          text: t("bot.ai.gemini.referenceMessageAnswer", { quotedText }),
        });
      }
    }

    // Provider-aware: delegates configuration check to the active provider adapter.
    const activeProvider = getProvider();
    if (!activeProvider.isConfigured()) {
      return sendBotMessage(
        sock,
        chatId,
        {
          text: t("bot.ai.gemini.providerNotConfigured", {
            provider: activeProvider.label || activeProvider.id,
          }),
        },
        { replyTo: msg },
      );
    }

    // Who the agent acts for: the sender of THIS message, resolved exactly the
    // way the command dispatcher resolves them, and frozen. The tools
    // authorize against it and nothing else — not the quoted message's author,
    // not a name in a web page, not anything the model writes into arguments.
    // Group-admin tools follow the dispatcher's fresh roster. A stale copy
    // keeps its subject for the prompt and loses the admin flags.
    let callerRoster = groupMetadata;
    if (ctx && Object.prototype.hasOwnProperty.call(ctx, "authGroupMetadata")) {
      callerRoster = ctx.authGroupMetadata;
    } else if (isGroup) {
      callerRoster = await resolveGroupMetadata(sock, chatId, { fresh: true });
    }
    if (!callerRoster && groupMetadata?.subject) callerRoster = { subject: groupMetadata.subject };
    const caller = await resolveCaller({
      msg,
      sock,
      groupMetadata: callerRoster,
      accountEpoch: epoch,
      rosterVersion: ctx?.rosterVersion,
      directTextCommand:
        ctx?.source === "text" &&
        !subCommand &&
        !quotedMsg &&
        !pickMedia(msg.message) &&
        !isForwarded(msg.message),
      text: body || "",
    });
    if (!isCurrentCaller(caller)) return;
    const agentContext = {
      caller,
      signal: ctx?.signal,
      // Infrastructure, not identity: tools that post media (speak, poll)
      // send through the socket this run started with. Who they act for is
      // `caller` and only `caller`.
      sock,
      // What the system prompt tells the model about the conversation.
      chatId,
      senderId: caller.senderId,
      senderName: userName,
      isOwner: caller.isOwner,
      isAdmin: caller.isOwner || caller.isBotAdmin,
      isGroup,
      chatName: caller.chatName,
    };

    // Mentions/replies are ids the model can't invent — hand them over so
    // "اعمل الراجل ده أدمن" has something concrete to act on.
    const targets = [...caller.mentionedJids, caller.quotedParticipant].filter(Boolean);
    if (targets.length) {
      parts.unshift({
        text: t("bot.ai.gemini.mentionedIds", { ids: [...new Set(targets)].join(", ") }),
      });
    }

    // The one message that will carry the whole run.
    const status = await createStatus(sock, chatId, t("bot.ai.gemini.thinking"), {
      replyTo: msg,
      ...geminiProgressOptions(),
    });

    const revision = historyRevision;
    const chatRevision = chatHistoryRevisions.get(chatId) || 0;
    const canSaveHistory = () =>
      epoch === accountEpoch() &&
      revision === historyRevision &&
      chatRevision === (chatHistoryRevisions.get(chatId) || 0);
    // Before this attempt's first await. Endpoint validation and a file-recovery
    // retry both use this snapshot. The generation moves on every gemini_model,
    // base URL or API key change, so A → B → A still drops signatures when the
    // fingerprint matches again.
    const turnPin = readGeminiProviderPin();
    const turnProvider = turnPin.provider;
    const turnFingerprint = geminiSettingsFingerprint(turnPin);
    const turnGeneration = geminiSignatureGeneration();
    const isPinnedProviderLive = () =>
      String(settings.get("ai_provider") || "gemini").toLowerCase() === turnProvider;

    async function persistHistory(history) {
      if (!canSaveHistory() || !history?.length) return;
      const keepSignatures =
        geminiSignatureGeneration() === turnGeneration &&
        geminiSettingsFingerprint() === turnFingerprint;
      const turns = keepSignatures ? history : stripThoughtSignaturesFromHistory(history);
      await saveChatHistoryAsync(chatId, turns);
    }

    async function attempt(historyOverride, stripSignaturesOverride) {
      if (!isCurrentCaller(caller)) return;
      const stripBeforeLoad =
        stripSignaturesOverride !== undefined
          ? Boolean(stripSignaturesOverride)
          : isGeminiSignatureSweepPending();
      const history = historyOverride ?? ((await getChatHistoryAsync(chatId)) || []);
      const stripSignatures = stripBeforeLoad || isGeminiSignatureSweepPending();
      if (!isCurrentCaller(caller)) return;
      const result = await runAgent({
        parts,
        history: globalMemoryAccess(agentContext).read ? history : stripMemoryToolParts(history),
        status,
        context: agentContext,
        provider: turnProvider,
        geminiPin: turnPin,
        stripSignatures,
      });
      await persistHistory(result.history);
      return result;
    }

    try {
      let result;
      try {
        result = await attempt();
      } catch (firstErr) {
        if (!isCurrentCaller(caller)) return;
        // A dead file URI poisons later calls. Retry only before any tool has
        // run, only while the pinned provider is still the live one, and only
        // when the error is positively that stale reference.
        // The cleaned history stays in memory until the retry succeeds.
        if (firstErr?.toolsRan || !canSaveHistory() || !isPinnedProviderLive()) throw firstErr;

        const stripBeforeReload = isGeminiSignatureSweepPending();
        const oldHistory = (await getChatHistoryAsync(chatId)) || [];
        const retryStripSignatures = stripBeforeReload || isGeminiSignatureSweepPending();
        if (!isCurrentCaller(caller)) return;
        if (!isFileReferenceError(firstErr, [parts, oldHistory])) throw firstErr;
        const cleaned = sanitizeHistoryForFiles(oldHistory);
        if (!canSaveHistory() || !isPinnedProviderLive()) throw firstErr;
        logger.info(
          `[Gemini] sanitized history: ${oldHistory.length} -> ${cleaned.length}; retrying once`,
        );
        result = await attempt(cleaned, retryStripSignatures);
      }

      if (!result) return;
      const text = result.text?.trim() || t("bot.ai.gemini.noAnswer");
      // Appended only when Gemini really grounded the answer on a search —
      // formatSources() returns "" for an answer the model gave from its own
      // knowledge, so there is never a Sources block with nothing behind it.
      const responseText = formatMarkdownForWhatsApp(`${text}${formatSources(result.sources)}`);
      await status.finish(responseText);
    } catch (error) {
      logger.error({ err: error }, "Error in !gemini command");
      await status.fail(new Error(describeAiError(error)), t("bot.ai.gemini.chatFailed"));
    } finally {
      // An early return (stale caller, no result) must still end the reaction.
      if (!status.closed) await status.cancel();
    }
  },
};

module.exports.clearAllContextBuffers = clearAllContextBuffers;
module.exports.classifyAiError = classifyAiError;
module.exports.describeAiError = describeAiError;
module.exports.geminiSettingsFingerprint = geminiSettingsFingerprint;
module.exports.geminiProgressOptions = geminiProgressOptions;
