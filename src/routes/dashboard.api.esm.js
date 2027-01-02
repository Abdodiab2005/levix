// Dashboard API.
//
// Everything the dashboard can read or change goes through here. It is mounted
// behind the session check (see src/index.js), so every handler already knows
// it is talking to whoever holds the panel password — the operator.
//
// Two rules the handlers follow:
//   * error text stays in the log. The internal message names collections and
//     server paths, and this response is rendered in a browser.
//   * nothing here can change the bot's identity. What the UI renders comes
//     from src/config/brand.cjs; what the model is told comes from
//     src/config/ai-identity.cjs, which this file does not import and no route
//     below returns. Neither is an editable field anywhere in the panel.

import fs from "node:fs";
import path from "node:path";
import { Router } from "express";
import { rateLimit } from "express-rate-limit";
import { createRequire } from "module";
import { fetchWhatsAppImage, groupMetadataCache } from "../core/socket.js";
import { getCommandCatalog, rebuildCommandIndex } from "../handlers/command.handler.js";
import { fileToBuffer, MultipartError, readMultipartForm } from "../utils/multipart.esm.js";
import normalizeJid, { isLidJid } from "../utils/normalizeJid.esm.js";
import { grantRole, listRoles, revokeRole } from "../utils/permissions.esm.js";
import { sendBotMessage } from "../utils/sendBotMessage.esm.js";
import {
  accountEpoch,
  countDebts,
  countNotes,
  countSchedules,
  countTodos,
  countWarnings,
  describePeer,
  getAllGroupDirectory,
  getAllGroupSettings,
  getAllUsers,
  getGroupDirectory,
  getGroupSettings,
  getSchedules,
  getUserMetadata,
  listModerationFlags,
  rememberSavedName,
  resolveUserPhone,
  saveGroupSettings,
} from "../utils/storage.esm.js";
import dataApiRoutes from "./data.api.esm.js";
import { createPdfRouter } from "./pdf.api.esm.js";

const require = createRequire(import.meta.url);
const logger = require("../utils/logger.cjs");
const antiDuplicate = require("../services/antiDuplicate.cjs");
const updateChecker = require("../services/updateCheck.cjs");
const { LINKS } = require("../config/official-links.cjs");
const {
  buildModerationSummaryBoth,
  featureActionOf,
  warnConfigOf,
  normalizeWarnAction,
  normalizeFeatureAction,
} = require("../utils/moderationSummary.cjs");
const {
  describeModerationPolicy,
  prepareGroupModeration,
  commitPreparedModeration,
  evaluateModerationDraft,
} = require("../services/moderationPolicy.cjs");
const {
  kickGroupMember,
  clearMemberModeration,
  dismissMemberFlag,
} = require("../utils/moderationAction.cjs");
const runtimeConfig = require("../config/runtime-config.cjs");
const settings = require("../config/settings.cjs");
const { ffmpegInfo, probeFfmpegVersion } = require("../utils/thumbnail.cjs");
const memory = require("../utils/memory.cjs");
const secrets = require("../config/secrets.cjs");
const { clientKey } = require("../utils/requestOrigin.cjs");
const {
  blockedFor,
  recordFailure,
  clearAttempts,
  rememberDevice,
} = require("../panel/login-throttle.cjs");
const {
  ATTACHMENT_MAX: FEEDBACK_ATTACHMENT_MAX,
  TOPICS: FEEDBACK_TOPICS,
  MESSAGE_MAX: FEEDBACK_MESSAGE_MAX,
  MESSAGE_MIN: FEEDBACK_MESSAGE_MIN,
  buildDiagnosticsAttachment,
  describeRuntime,
  feedbackRetryAfter,
  submitFeedback,
  validateFeedback,
} = require("../panel/feedback.cjs");
const { isPanelSessionValid, stampPanelSession } = require("../panel/session-auth.cjs");
const recoveryEmail = require("../panel/recovery-email.cjs");
const { DATA_DIR } = require("../config/paths.cjs");
const legalAssets = require("../panel/legal-assets.cjs");
const crashReports = require("../diagnostics/crashReports.cjs");
const {
  PERSONA_FILE,
  activeProviderKeySetting,
  stripSealedSections,
} = require("../services/aiAgent.cjs");
const {
  SCHEDULE_MEDIA_MAX_BYTES,
  buildMediaPayloads,
  deleteScheduledJob,
  retryScheduledJob,
  resumeRestoredSchedule,
  scheduleMediaPath,
  scheduleNewJob,
  saveScheduledJob,
} = require("../../scheduler.cjs");
const {
  describeScheduledJob,
  recurrenceErrorMessage,
  recurrenceToCron,
} = require("../utils/recurrence.cjs");
const { discoverProviderModels, DiscoveryError } = require("../services/llmDiscovery.cjs");
const settingsTransfer = require("../services/settingsTransfer.cjs");
const autoDelete = require("../services/autoDelete.cjs");
const legalTerms = require("../legal/terms.cjs");
const legalConsent = require("../legal/consent.cjs");
const cron = require("node-cron");
const {
  STATUS_JID,
  STATUS_UPLOAD_MAX_BYTES,
  StatusPostError,
  fetchContacts,
  parseAudience,
  prepareStatusMedia,
} = require("../messaging/statusPost.cjs");
const { convertUpload, parseMediaTools, toolKind } = require("../messaging/scheduleMedia.cjs");
const { StatusMediaError } = require("../messaging/statusMedia.cjs");
const { createAccountProfile } = require("../panel/account-profile.cjs");
const { linkedIdentity } = require("../messaging/identity.cjs");
const { canonicalJid } = require("../messaging/router.cjs");

const router = Router();
router.use("/pdf", createPdfRouter(currentSocket));
router.use(dataApiRoutes);

// The backend's WhatsApp session manager (src/core/session.js). The routes ask
// it questions and give it orders; they never create or destroy a socket
// themselves, and nothing a browser does to its websocket reaches it.
let session = null;
// Built below, after the helpers it depends on exist. setSession may only call
// into it once it is initialized.
let accountProfile = null;
const DASHBOARD_START_COALESCE_MS = 500;
let dashboardStartPromise = null;
let dashboardStartSettledAt = 0;
let dashboardStartKey = null;

export function setSession(manager) {
  session = manager;
  dashboardStartPromise = null;
  dashboardStartSettledAt = 0;
  dashboardStartKey = null;
  // A new session manager means a new socket generation. Never let a profile
  // or a cached photo revision survive it.
  accountProfile?.reset?.();
}

/** The live socket, or null. Re-read every time — a reconnect replaces it. */
function currentSocket() {
  return session?.socket ?? null;
}

/** A safe snapshot even before the session manager has been handed over. */
function sessionState() {
  return (
    session?.getState() ?? {
      state: "idle",
      status: "Disconnected",
      connected: false,
      transportConnected: false,
      runtimeReady: false,
      stage: "idle",
      attemptId: "0",
      receivedPendingNotifications: false,
      canStart: false,
      canStop: false,
      canUnlink: false,
      proxy: null,
      proxyChanged: false,
      terminal: false,
      hasQr: false,
      attempt: 0,
      maxAttempts: 0,
      nextRetryAt: null,
      reason: "no_session",
      detail: null,
      user: null,
      lastDisconnect: null,
      since: null,
    }
  );
}

// The connected account card's cache. Constructing it only stores the
// callbacks: no profile is read and no socket is touched until a route asks.
accountProfile = createAccountProfile({
  getContext() {
    return {
      socket: currentSocket(),
      state: sessionState(),
      epoch: accountEpoch(),
      identity: linkedIdentity(),
    };
  },
  getUserDisplayName(jid) {
    return getUserMetadata(jid, { exact: true })?.displayName ?? null;
  },
  // Existing WhatsApp image transport: HTTPS WhatsApp origins, DNS and
  // private-network validation, and the live session's proxy.
  fetchImage(sock, url, init) {
    return fetchWhatsAppImage(sock, url, init);
  },
});

// --- helpers --------------------------------------------------------------

function fail(res, error, label, status = 500) {
  logger.error({ err: error }, `[Dashboard API] ${label}`);
  res.status(status).json({ success: false, error: "Internal server error" });
}

/** A caller mistake (bad value, unknown command): safe to echo back. */
function badRequest(res, message) {
  res.status(400).json({ success: false, error: message });
}

function asyncRoute(handler) {
  return (req, res) => {
    Promise.resolve(handler(req, res)).catch((error) =>
      fail(res, error, `${req.method} ${req.path} failed`),
    );
  };
}

/**
 * The feedback `diagnostics` field arrives as a JSON object (JSON body) or as a
 * JSON string (a multipart field). Both are normalized here; a present but
 * broken value is a caller mistake, not something to silently drop.
 *
 * @returns {{ present: boolean, value: object|null, error?: string }}
 */
function parseDiagnosticsInput(raw) {
  if (raw === undefined || raw === null) return { present: false, value: null };
  if (typeof raw === "string") {
    const text = raw.trim();
    if (!text) return { present: false, value: null };
    try {
      return { present: true, value: JSON.parse(text) };
    } catch {
      return { present: false, value: null, error: "diagnostics is not valid JSON" };
    }
  }
  if (typeof raw === "object" && !Array.isArray(raw)) return { present: true, value: raw };
  return { present: false, value: null, error: "diagnostics must be an object" };
}

// ===========================================================================
// Overview
// ===========================================================================

// Reading About never triggers a network check. Only the explicit POST does.
router.get("/updates", (_req, res) => {
  const channel = updateChecker.getInstallChannel();
  res.json({
    success: true,
    links: LINKS,
    update: {
      channel,
      status: "idle",
      currentVersion: require("../../package.json").version,
      latestVersion: null,
      url: channel === "play" ? LINKS.play : LINKS.releases,
    },
  });
});

router.post(
  "/updates/check",
  asyncRoute(async (_req, res) => {
    res.json({ success: true, links: LINKS, update: await updateChecker.checkForUpdates() });
  }),
);

router.get(
  "/stats",
  asyncRoute(async (_req, res) => {
    try {
      await probeFfmpegVersion();
      const ffmpeg = ffmpegInfo();
      const connection = sessionState();
      const sock = currentSocket();
      res.json({
        success: true,
        stats: {
          connection,
          totalGroups: knownGroupIds().size,
          totalWarnings: countWarnings(),
          totalTodos: countTodos(),
          totalNotes: countNotes(),
          totalDebts: countDebts(false),
          totalSettledDebts: countDebts(true),
          totalSchedules: countSchedules(),

          isConnected: connection.connected && !!sock?.user,
          botNumber: sock?.user?.id || null,
          botName: sock?.user?.name || null,

          prefix: runtimeConfig.getPrefix(),
          commandCount: getCommandCatalog().length,
          // The active provider's key — "AI key: Not set" must mean what the
          // bot will actually use, not whatever gemini_api_key happens to hold.
          aiConfigured: !!settings.get(activeProviderKeySetting()),

          uptime: process.uptime(),
          memory: process.memoryUsage(),
          nodeVersion: process.version,
          // Resolved binary the process is running. No new screen copy: the
          // panel already fetches this object and can render the fields later.
          ffmpeg: {
            version: ffmpeg.version,
            source: ffmpeg.source,
            stale: ffmpeg.stale,
          },
          dataDir: DATA_DIR,
          database: true,
        },
      });
    } catch (error) {
      fail(res, error, "Error fetching stats");
    }
  }),
);

router.get("/logs", (_req, res) => {
  try {
    res.json({ success: true, logs: logger.readLogs() });
  } catch (error) {
    fail(res, error, "Error reading logs");
  }
});

router.delete("/logs", (_req, res) => {
  try {
    logger.clearLogs();
    res.json({ success: true });
  } catch (error) {
    fail(res, error, "Error clearing logs");
  }
});

router.get("/health", (req, res) => {
  const connection = sessionState();
  res.json({
    success: true,
    health: {
      // Levix is healthy whether or not WhatsApp is linked: the panel is the
      // only surface, and it answers long before a pairing exists.
      status: "healthy",
      database: true,
      bot: connection.connected ? "connected" : "disconnected",
      session: connection.state,
      uptime: process.uptime(),
      timestamp: Date.now(),
    },
  });
});

// ===========================================================================
// Commands — prefix, permissions, aliases, on/off
// ===========================================================================

router.get("/commands", (req, res) => {
  try {
    res.json({
      success: true,
      prefix: runtimeConfig.getPrefix(),
      levels: runtimeConfig.PERMISSION_LEVELS,
      commands: getCommandCatalog(),
    });
  } catch (error) {
    fail(res, error, "Error listing commands");
  }
});

router.patch("/commands/:name", (req, res) => {
  const catalog = getCommandCatalog();
  const command = catalog.find((entry) => entry.name === req.params.name);
  if (!command) return badRequest(res, "Unknown command");

  const { permission, aliases, enabled } = req.body || {};
  let indexNeedsRebuild = false;

  try {
    if (permission !== undefined) {
      // A command that calls groupParticipantsUpdate needs a real WhatsApp
      // admin whatever this table says, so offering to lower it would lie.
      if (command.permissionLocked) {
        return badRequest(
          res,
          "This command always requires a WhatsApp group admin, so its permission is fixed.",
        );
      }
      runtimeConfig.setPermission(command.key, permission || null);
    }

    if (aliases !== undefined) {
      if (aliases !== null && !Array.isArray(aliases)) {
        return badRequest(res, "Aliases must be a list");
      }

      // An alias that already belongs to another command would silently lose
      // the race in the loader; reject it here where we can say why.
      if (Array.isArray(aliases)) {
        const taken = new Map();
        for (const entry of catalog) {
          if (entry.name === command.name) continue;
          taken.set(entry.name, entry.name);
          for (const alias of entry.aliases) taken.set(alias, entry.name);
        }
        for (const raw of aliases) {
          const alias = String(raw ?? "")
            .trim()
            .toLowerCase();
          if (taken.has(alias)) {
            return badRequest(res, `"${alias}" is already used by !${taken.get(alias)}`);
          }
        }
      }

      runtimeConfig.setAliases(command.name, aliases);
      indexNeedsRebuild = true;
    }

    if (enabled !== undefined) {
      runtimeConfig.setEnabled(command.name, !!enabled);
    }
  } catch (error) {
    return badRequest(res, error.message);
  }

  // Make the new triggers live now rather than after a restart.
  if (indexNeedsRebuild) rebuildCommandIndex();

  const updated = getCommandCatalog().find((entry) => entry.name === command.name);
  res.json({ success: true, command: updated });
});

// ===========================================================================
// Settings — everything the operator can change while the bot runs
// ===========================================================================

router.get("/settings", (req, res) => {
  try {
    res.json({
      success: true,
      prefix: runtimeConfig.getPrefix(),
      settings: settings.describe(),
    });
  } catch (error) {
    fail(res, error, "Error reading settings");
  }
});

router.patch("/settings", (req, res) => {
  const { key } = req.body || {};
  if (typeof key !== "string" || !key) return badRequest(res, "key is required");

  try {
    if (key === "prefix") {
      const prefix = runtimeConfig.setPrefix(req.body?.value);
      return res.json({ success: true, prefix });
    }

    // Capability guards, discovery-cache drops and the save itself live in one
    // place the import route shares (settingsTransfer.applySettingChange), so
    // a hand edit and a shared file can't drift apart.
    settingsTransfer.applySettingChange(key, req.body?.value);
    return res.json({
      success: true,
      // Never echo a value back: for a secret that would hand it to anyone who
      // gets a look at the page.
      settings: settings.describe(),
    });
  } catch (error) {
    return badRequest(res, error.message);
  }
});

// --- Share settings --------------------------------------------------------
//
// The file a friend can load: every non-secret override (settingsTransfer
// owns what is in and what stays out). The import applies what it understands
// and reports the rest, so a file from a different version never half-kills
// an install in silence.

// (no per-route no-store needed: the /dashboard/api mount already sets it)
router.get("/settings/export", (req, res) => {
  try {
    const payload = settingsTransfer.exportSettings();
    const date = payload.exportedAt.slice(0, 10);
    res.set("Content-Type", "application/json; charset=utf-8");
    res.set("Content-Disposition", `attachment; filename="levix-settings-${date}.json"`);
    return res.json(payload);
  } catch (error) {
    return fail(res, error, "Error exporting settings");
  }
});

router.post("/settings/import", (req, res) => {
  try {
    const report = settingsTransfer.applyImport(req.body || {});
    // Aliases and disabled commands are cached in the dispatcher's index.
    rebuildCommandIndex();
    return res.json({ success: true, ...report });
  } catch (error) {
    return badRequest(res, error.message);
  }
});

// ===========================================================================
// AI — the editable system prompt and the long-term memory files
// ===========================================================================

// The persona file is "note to the human" + `---` + the actual prompt. Only
// the prompt half is editable here; the note is preserved so the file keeps
// explaining itself to whoever opens it in an editor.
const PERSONA_SEPARATOR = "\n---\n";

function splitPersona(raw) {
  const index = raw.indexOf(PERSONA_SEPARATOR);
  if (index === -1) return { header: "", body: raw.trim() };
  return {
    header: raw.slice(0, index).trim(),
    body: raw.slice(index + PERSONA_SEPARATOR.length).trim(),
  };
}

router.get("/ai/persona", (req, res) => {
  try {
    const raw = fs.existsSync(PERSONA_FILE) ? fs.readFileSync(PERSONA_FILE, "utf8") : "";
    const { header, body } = splitPersona(raw);
    res.json({
      success: true,
      persona: { header, body: stripSealedSections(body), file: path.basename(PERSONA_FILE) },
    });
  } catch (error) {
    fail(res, error, "Error reading persona");
  }
});

router.put("/ai/persona", (req, res) => {
  const body = req.body?.body;
  if (typeof body !== "string") return badRequest(res, "body must be text");
  if (body.length > 20000) return badRequest(res, "Persona is too long (20k max)");

  try {
    const raw = fs.existsSync(PERSONA_FILE) ? fs.readFileSync(PERSONA_FILE, "utf8") : "";
    const { header } = splitPersona(raw);
    const clean = stripSealedSections(body);
    const next = `${header}\n${PERSONA_SEPARATOR}\n${clean}\n`;
    fs.writeFileSync(PERSONA_FILE, next, "utf8");
    logger.info("[Dashboard] AI persona updated");
    res.json({ success: true, persona: { header, body: clean } });
  } catch (error) {
    fail(res, error, "Error writing persona");
  }
});

router.post(
  "/ai/models",
  asyncRoute(async (req, res) => {
    const {
      provider = settings.get("ai_provider") || "gemini",
      apiKey,
      baseUrl,
      refresh = false,
      cacheOnly = false,
    } = req.body || {};

    const provKey = String(provider || "gemini").toLowerCase();
    const activeKeySetting =
      provKey === "gemini"
        ? "gemini_api_key"
        : provKey === "anthropic"
          ? "anthropic_api_key"
          : "openai_api_key";
    const activeBaseUrlSetting =
      provKey === "gemini"
        ? "gemini_base_url"
        : provKey === "anthropic"
          ? "anthropic_base_url"
          : "openai_base_url";

    const offeredKey = typeof apiKey === "string" ? apiKey.trim() : "";
    const effectiveKey = offeredKey || settings.get(activeKeySetting) || "";
    const effectiveBaseUrl = baseUrl || settings.get(activeBaseUrlSetting) || "";

    try {
      const result = await discoverProviderModels({
        provider: provKey,
        apiKey: effectiveKey,
        baseUrl: effectiveBaseUrl,
        refresh: Boolean(refresh),
        cacheOnly: Boolean(cacheOnly),
      });

      return res.json(result);
    } catch (err) {
      if (err instanceof DiscoveryError) {
        return res.json({
          success: false,
          live: false,
          fallback: true,
          provider: provKey,
          error: {
            code: err.code,
            type: err.type,
            message: err.message,
          },
          models: [],
        });
      }

      logger.warn({ provider: provKey }, "[Dashboard API] Live model fetch failed");
      return res.json({
        success: false,
        live: false,
        fallback: true,
        provider: provKey,
        error: {
          code: 500,
          type: "server_error",
          message: "An unexpected error occurred while discovering models.",
        },
        models: [],
      });
    }
  }),
);

// Memory files: `global`, or one chat. The scope is turned into a path by
// memory.cjs and then re-checked against the memory root, so a crafted scope
// can't walk out of it.
function memoryPathFor(scope) {
  const filePath = scope === "global" ? memory.GLOBAL_FILE : memory.memoryFilePath("chat", scope);
  const resolved = path.resolve(filePath);
  if (!resolved.startsWith(path.resolve(memory.ROOT) + path.sep)) {
    throw new Error("Refusing to touch a file outside the memory folder");
  }
  return resolved;
}

router.get("/ai/memory", (req, res) => {
  try {
    const scopes = [];

    // Global is always offered — even before the file exists — so the editor
    // can create it with the first save.
    const stat = fs.existsSync(memory.GLOBAL_FILE) ? fs.statSync(memory.GLOBAL_FILE) : null;
    scopes.push({
      scope: "global",
      label: "Global memory",
      entries: memory.listMemory({ scope: "global" }).length,
      bytes: stat?.size ?? 0,
      updatedAt: stat?.mtimeMs ?? null,
    });

    if (fs.existsSync(memory.CHATS_DIR)) {
      for (const file of fs.readdirSync(memory.CHATS_DIR)) {
        if (!file.endsWith(".md")) continue;
        const chatId = file.slice(0, -3);
        const stat = fs.statSync(path.join(memory.CHATS_DIR, file));
        scopes.push({
          scope: chatId,
          label: chatIdentity(chatId).name || "",
          entries: memory.listMemory({ scope: "chat", chatId }).length,
          bytes: stat.size,
          updatedAt: stat.mtimeMs,
        });
      }
    }

    res.json({ success: true, scopes });
  } catch (error) {
    fail(res, error, "Error listing memory");
  }
});

router.get("/ai/memory/:scope", (req, res) => {
  try {
    const filePath = memoryPathFor(req.params.scope);
    const content = fs.existsSync(filePath) ? fs.readFileSync(filePath, "utf8") : "";
    res.json({ success: true, scope: req.params.scope, content });
  } catch (error) {
    return badRequest(res, error.message);
  }
});

router.put("/ai/memory/:scope", (req, res) => {
  const content = req.body?.content;
  if (typeof content !== "string") return badRequest(res, "content must be text");
  if (content.length > 200000) return badRequest(res, "Memory file is too long");

  try {
    const filePath = memoryPathFor(req.params.scope);
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.writeFileSync(filePath, content, "utf8");
    logger.info(`[Dashboard] memory updated: ${req.params.scope}`);
    res.json({ success: true });
  } catch (error) {
    return badRequest(res, error.message);
  }
});

router.delete("/ai/memory/:scope", (req, res) => {
  try {
    const filePath = memoryPathFor(req.params.scope);
    if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
    logger.info(`[Dashboard] memory deleted: ${req.params.scope}`);
    res.json({ success: true });
  } catch (error) {
    return badRequest(res, error.message);
  }
});

// ===========================================================================
// AI conversation inspector — read-only views of the stored `ai_history`
//
// The bot deliberately keeps only its own conversation windows, and the panel
// may look at them but never change them: deletes stay with `!del` / `!delall`
// in WhatsApp, so this endpoint is GET-only on purpose.
// ===========================================================================

const MAX_INSPECTOR_MESSAGES = 200;
const MAX_INSPECTOR_TEXT_CHARS = 2000;

router.get("/ai/conversations", (req, res) => {
  getChatHistoryListAsync()
    .then((conversations) => res.json({ success: true, conversations }))
    .catch((error) => fail(res, error, "Error listing conversations"));
});

router.get("/ai/conversations/:chatId", (req, res) => {
  getChatConversationAsync(req.params.chatId)
    .then((conversation) => {
      if (!conversation) return badRequest(res, "No stored conversation for that chat");
      res.json({ success: true, ...conversation });
    })
    .catch((error) => fail(res, error, "Error reading conversation"));
});

// Human-readable identity only; the JID remains the request key, never the label.
function chatIdentity(jid) {
  const peer = describePeer(jid);
  const name =
    peer.kind === "group"
      ? groupMetadataCache.get(jid)?.subject || getGroupDirectory(jid)?.subject || null
      : peer.savedName || peer.pushName || peer.phone || null;
  return { name, kind: peer.kind };
}

async function getChatHistoryListAsync() {
  const { listChatHistoriesAsync } = require("../utils/storage-hub.cjs");
  const rows = await listChatHistoriesAsync();
  return (rows || []).map((row) => ({
    chatId: row.chatId,
    ...chatIdentity(row.chatId),
    turns: row.turns ?? 0,
    updatedAt: row.updatedAt ?? null,
  }));
}

// Flatten the canonical Gemini-parts history into display rows: text, media
// references (mime only — the bytes were never stored) and tool activity.
// Oldest first, capped to the most recent MAX_INSPECTOR_MESSAGES rows.
async function getChatConversationAsync(chatId) {
  const { getChatHistoryWithMetaAsync } = require("../utils/storage-hub.cjs");
  const meta = await getChatHistoryWithMetaAsync(chatId);
  if (!meta) return null;

  const messages = [];
  for (const entry of Array.isArray(meta.history) ? meta.history : []) {
    const role = entry?.role === "model" ? "model" : "user";
    for (const part of Array.isArray(entry?.parts) ? entry.parts : []) {
      if (messages.length >= MAX_INSPECTOR_MESSAGES) break;
      if (typeof part?.text === "string" && part.text.trim()) {
        messages.push({ role, kind: "text", text: part.text.slice(0, MAX_INSPECTOR_TEXT_CHARS) });
      } else if (part?.fileData || part?.inlineData) {
        messages.push({
          role,
          kind: "media",
          mimeType: part?.fileData?.mimeType || part?.inlineData?.mimeType || null,
        });
      } else if (part?.functionCall) {
        messages.push({
          role: "model",
          kind: "tool",
          name: part.functionCall.name || "unknown",
        });
      } else if (part?.functionResponse) {
        messages.push({
          role: "user",
          kind: "toolResult",
          name: part.functionResponse.name || "unknown",
        });
      }
    }
    if (messages.length >= MAX_INSPECTOR_MESSAGES) break;
  }

  return {
    chatId,
    ...chatIdentity(chatId),
    updatedAt: meta.updatedAt ?? null,
    truncated: messages.length >= MAX_INSPECTOR_MESSAGES,
    messages,
  };
}

// ===========================================================================
// Groups
// ===========================================================================

function knownGroupIds() {
  const ids = new Set(getAllGroupSettings().map((row) => row.group_id));
  for (const jid of groupMetadataCache.keys()) ids.add(jid);
  for (const row of getAllGroupDirectory()) ids.add(row.group_id);
  return ids;
}

function groupView(groupId, stored) {
  const live = groupMetadataCache.get(groupId) || null;
  const directory = getGroupDirectory(groupId) || null;
  const config = stored || {};
  const described = describeModerationPolicy(config);
  const subject = live?.subject || directory?.subject || null;
  const memberCount = live?.participants?.length ?? directory?.participant_count ?? null;
  const mediaEnabled = !!config.media_control?.enabled;
  const blocked = config.media_control?.blocked_types || [];
  const mediaRestriction = !mediaEnabled ? "none" : blocked.length >= 4 ? "block_all" : "custom";

  return {
    id: groupId,
    jid: groupId,
    subject,
    participants: memberCount,
    memberCount,
    antilink: {
      enabled: !!config.antilink?.enabled,
      mode: config.antilink?.mode || "ALL",
      allowed_domains: config.antilink?.allowed_domains || [],
      action: featureActionOf(config, "antilink"),
    },
    antispam: {
      enabled: !!config.antispam?.enabled,
      time_window: config.antispam?.time_window ?? 10,
      message_count: config.antispam?.message_count ?? 5,
      action: featureActionOf(config, "antispam"),
    },
    antiduplicate: antiDuplicate.options(config.antiduplicate),
    antiforward: {
      enabled: config.antiforward?.enabled === true,
      action: described.effective.features.antiforward,
    },
    media_control: {
      enabled: !!config.media_control?.enabled,
      blocked_types: config.media_control?.blocked_types || [],
      action: featureActionOf(config, "media"),
    },
    welcome_system: {
      enabled: !!config.welcome_system?.enabled,
      messages: config.welcome_system?.messages || [],
    },
    warn_system: warnConfigOf(config),
    join_requests: {
      auto_approve_enabled: !!config.join_requests?.auto_approve_enabled,
    },
    rules: config.rules || "",
    blacklist: config.blacklist || [],
    antilinkEnabled: !!config.antilink?.enabled,
    welcomeEnabled: !!config.welcome_system?.enabled,
    mediaRestriction,
    forbidden_words: {
      enabled: !!config.moderation?.forbiddenWords?.enabled,
      count: Array.isArray(config.moderation?.forbiddenWords?.list)
        ? config.moderation.forbiddenWords.list.length
        : 0,
      action: featureActionOf(config, "forbidden"),
    },
    moderation_summary: buildModerationSummaryBoth(config),
    flagged_members: listModerationFlags(groupId).map((row) => {
      const peer = describePeer(row.user_id);
      return {
        user_id: row.user_id,
        name: peer.label || row.user_id,
        phone: peer.phone,
        warn_count: row.warn_count,
        last_rule: row.last_rule,
        flagged_at: row.flagged_at,
        reasons: row.reasons,
      };
    }),
    moderation_policy: described.effective,
    moderation_policy_visibility: described.visibility,
  };
}

function normalizeAntiforwardInput(body) {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return { ok: true, value: undefined };
  }
  if (body.antiforward === undefined) return { ok: true, value: undefined };
  const value =
    typeof body.antiforward === "boolean" ? { enabled: body.antiforward } : body.antiforward;
  if (
    !value ||
    typeof value !== "object" ||
    Array.isArray(value) ||
    (value.enabled !== undefined && typeof value.enabled !== "boolean")
  ) {
    return { ok: false, error: "antiforward.enabled must be a boolean" };
  }
  return { ok: true, value };
}

router.post("/groups/moderation-preview", (req, res) => {
  const body =
    req.body && typeof req.body === "object" && !Array.isArray(req.body) ? { ...req.body } : {};
  if (body.antiduplicate !== undefined && !antiDuplicate.validPatch(body.antiduplicate)) {
    return badRequest(res, "Invalid duplicate filter settings");
  }
  const antiforward = normalizeAntiforwardInput(body);
  if (!antiforward.ok) return badRequest(res, antiforward.error);
  if (antiforward.value !== undefined) body.antiforward = antiforward.value;
  try {
    const draft = evaluateModerationDraft(body);
    const summary = buildModerationSummaryBoth(draft.settings);
    res.json({
      success: true,
      en: summary.en,
      ar: summary.ar,
      visibility: draft.visibility,
      errors: draft.errors || [],
    });
  } catch (error) {
    fail(res, error, "Error building moderation preview");
  }
});

router.get("/groups", (req, res) => {
  try {
    const stored = new Map(getAllGroupSettings().map((row) => [row.group_id, row.settings || {}]));

    // Groups the bot is in but that have no settings row yet still belong in
    // the list — that's exactly where the operator goes to configure them.
    const groups = [...knownGroupIds()]
      .map((id) => groupView(id, stored.get(id)))
      .sort((a, b) => (a.subject || a.id).localeCompare(b.subject || b.id));

    res.json({ success: true, groups });
  } catch (error) {
    fail(res, error, "Error fetching groups");
  }
});

// Keep expiring WhatsApp photo URLs inside the authenticated panel. Images are
// fetched only for visible cards, never as part of a stats poll or group sync.
router.get(
  "/groups/:id/photo",
  asyncRoute(async (req, res) => {
    const id = req.params.id;
    if (!id.endsWith("@g.us") || !knownGroupIds().has(id)) return res.sendStatus(404);
    const sock = currentSocket();
    if (!sock) return res.sendStatus(404);
    let response;
    try {
      const url = await sock.profilePictureUrl(id, "image", 8000);
      response = await fetchWhatsAppImage(sock, url, { signal: AbortSignal.timeout(8000) });
      const mime = response.headers.get("content-type")?.split(";")[0];
      if (!response.ok || !["image/jpeg", "image/png", "image/webp"].includes(mime)) {
        return res.sendStatus(404);
      }
      const chunks = [];
      let bytes = 0;
      for await (const chunk of response.body) {
        bytes += chunk.length;
        if (bytes > 1024 * 1024) throw new Error("Group photo exceeds size limit");
        chunks.push(chunk);
      }
      res.type(mime).send(Buffer.concat(chunks));
    } catch {
      // No photo, expired URL or private group: the card uses its local fallback.
      res.sendStatus(404);
    } finally {
      if (response?.body && !response.body.locked) await response.body.cancel().catch(() => {});
    }
  }),
);

const MEDIA_TYPES = ["image", "video", "sticker", "audio"];
const ANTILINK_MODES = ["ALL", "WHITELIST", "BLACKLIST"];

router.patch("/groups/:id", (req, res) => {
  const groupId = req.params.id;
  if (!groupId.endsWith("@g.us")) return badRequest(res, "Not a group id");

  const patch = req.body || {};
  if (typeof patch.antilink === "boolean") {
    patch.antilink = { enabled: patch.antilink };
  }
  if (patch.antiduplicate !== undefined && !antiDuplicate.validPatch(patch.antiduplicate)) {
    return badRequest(res, "Invalid duplicate filter settings");
  }
  const antiforward = normalizeAntiforwardInput(patch);
  if (!antiforward.ok) return badRequest(res, antiforward.error);
  if (antiforward.value !== undefined) {
    patch.antiforward = antiforward.value;
  }
  if (patch.welcomeEnabled !== undefined && !patch.welcome_system) {
    patch.welcome_system = { enabled: !!patch.welcomeEnabled };
  }
  if (patch.mediaRestriction && !patch.media_control) {
    if (patch.mediaRestriction === "none") {
      patch.media_control = { enabled: false, blocked_types: [] };
    } else if (patch.mediaRestriction === "block_all") {
      patch.media_control = { enabled: true, blocked_types: [...MEDIA_TYPES] };
    }
  }
  const current = getGroupSettings(groupId) || {};
  const prepared = prepareGroupModeration(current, patch);
  if (!prepared.ok) {
    const message = prepared.errors[0]?.message || "Invalid moderation policy";
    return res.status(400).json({ success: false, error: message, errors: prepared.errors });
  }

  try {
    if (patch.antilink) {
      const next = { ...(current.antilink || {}) };
      if (patch.antilink.enabled !== undefined) next.enabled = !!patch.antilink.enabled;
      if (patch.antilink.mode !== undefined) {
        const mode = String(patch.antilink.mode).toUpperCase();
        if (!ANTILINK_MODES.includes(mode)) throw new Error("Unknown antilink mode");
        next.mode = mode;
      }
      if (patch.antilink.action !== undefined) {
        const action = normalizeFeatureAction(patch.antilink.action);
        if (!action) throw new Error("Unknown antilink action");
        next.action = action;
      }
      if (patch.antilink.allowed_domains !== undefined) {
        if (!Array.isArray(patch.antilink.allowed_domains)) {
          throw new Error("allowed_domains must be a list");
        }
        next.allowed_domains = patch.antilink.allowed_domains
          .map((domain) => String(domain).trim().toLowerCase())
          .filter(Boolean)
          .slice(0, 50);
      }
      next.mode = next.mode || "ALL";
      next.allowed_domains = next.allowed_domains || [];
      current.antilink = next;
    }

    if (patch.antispam) {
      const next = { ...(current.antispam || {}) };
      if (patch.antispam.enabled !== undefined) next.enabled = !!patch.antispam.enabled;
      if (patch.antispam.time_window !== undefined) {
        const seconds = Number(patch.antispam.time_window);
        if (!Number.isFinite(seconds) || seconds < 1 || seconds > 600) {
          throw new Error("time_window must be between 1 and 600 seconds");
        }
        next.time_window = Math.trunc(seconds);
      }
      if (patch.antispam.message_count !== undefined) {
        const count = Number(patch.antispam.message_count);
        if (!Number.isFinite(count) || count < 2 || count > 100) {
          throw new Error("message_count must be between 2 and 100");
        }
        next.message_count = Math.trunc(count);
      }
      if (patch.antispam.action !== undefined) {
        const action = String(patch.antispam.action).toUpperCase();
        if (!["KICK", "WARN"].includes(action)) throw new Error("Unknown antispam action");
        next.action = action;
      }
      current.antispam = {
        enabled: !!next.enabled,
        time_window: next.time_window ?? 10,
        message_count: next.message_count ?? 5,
      };
      if (next.action === "WARN" || next.action === "KICK") current.antispam.action = next.action;
    }

    if (patch.antiduplicate !== undefined) {
      current.antiduplicate = {
        ...antiDuplicate.options(current.antiduplicate),
        ...patch.antiduplicate,
      };
    }
    if (patch.antiforward !== undefined && patch.antiforward.enabled !== undefined) {
      current.antiforward = { ...current.antiforward, enabled: patch.antiforward.enabled };
    }

    if (patch.media_control) {
      const next = { ...(current.media_control || {}) };
      if (patch.media_control.enabled !== undefined) {
        next.enabled = !!patch.media_control.enabled;
      }
      if (patch.media_control.blocked_types !== undefined) {
        if (!Array.isArray(patch.media_control.blocked_types)) {
          throw new Error("blocked_types must be a list");
        }
        const types = patch.media_control.blocked_types.map((type) => String(type).toLowerCase());
        for (const type of types) {
          if (!MEDIA_TYPES.includes(type)) throw new Error(`Unknown media type: ${type}`);
        }
        next.blocked_types = [...new Set(types)];
      }
      if (patch.media_control.action !== undefined) {
        const action = normalizeFeatureAction(patch.media_control.action);
        if (!action) throw new Error("Unknown media action");
        next.action = action;
      }
      current.media_control = {
        enabled: !!next.enabled,
        blocked_types: next.blocked_types || [],
      };
      if (next.action === "DELETE" || next.action === "WARN" || next.action === "KICK") {
        current.media_control.action = next.action;
      }
    }

    if (patch.welcome_system) {
      const next = { ...(current.welcome_system || {}) };
      if (patch.welcome_system.enabled !== undefined) {
        next.enabled = !!patch.welcome_system.enabled;
      }
      if (patch.welcome_system.messages !== undefined) {
        if (!Array.isArray(patch.welcome_system.messages)) {
          throw new Error("messages must be a list");
        }
        next.messages = patch.welcome_system.messages
          .map((message) => String(message).slice(0, 2000))
          .filter(Boolean)
          .slice(0, 20);
      }
      current.welcome_system = {
        enabled: !!next.enabled,
        messages: next.messages || [],
      };
    }

    if (patch.warn_system) {
      const next = { ...(current.warn_system || {}) };
      if (patch.warn_system.max_warnings !== undefined) {
        const max = Number(patch.warn_system.max_warnings);
        if (!Number.isFinite(max) || max < 1 || max > 50) {
          throw new Error("max_warnings must be between 1 and 50");
        }
        next.max_warnings = Math.trunc(max);
      }
      if (patch.warn_system.action !== undefined) {
        const action = normalizeWarnAction(patch.warn_system.action);
        if (!action) throw new Error("Unknown warn action");
        next.action = action;
      }
      const stored = {
        max_warnings: next.max_warnings ?? 3,
      };
      const existingAction = normalizeWarnAction(next.action);
      if (existingAction) stored.action = existingAction;
      current.warn_system = stored;
    }

    if (patch.forbidden_words) {
      current.moderation ||= {};
      current.moderation.forbiddenWords ||= { enabled: false, list: [] };
      const words = current.moderation.forbiddenWords;
      if (patch.forbidden_words.enabled !== undefined) {
        words.enabled = !!patch.forbidden_words.enabled;
      }
      if (patch.forbidden_words.action !== undefined) {
        const action = normalizeFeatureAction(patch.forbidden_words.action);
        if (!action) throw new Error("Unknown forbidden-words action");
        words.action = action;
      }
    }

    if (patch.join_requests) {
      current.join_requests = {
        auto_approve_enabled: !!patch.join_requests.auto_approve_enabled,
      };
    }

    if (patch.rules !== undefined) {
      current.rules = String(patch.rules).slice(0, 4000);
    }
    commitPreparedModeration(current, prepared);
  } catch (error) {
    return badRequest(res, error.message);
  }

  try {
    saveGroupSettings(groupId, current);
    logger.info(`[Dashboard] group settings updated: ${groupId}`);
    res.json({ success: true, group: groupView(groupId, current) });
  } catch (error) {
    fail(res, error, "Error saving group settings");
  }
});

function flaggedUserId(req) {
  return String(req.body?.user_id || "").trim();
}

router.post(
  "/groups/:id/flagged/kick",
  asyncRoute(async (req, res) => {
    const groupId = req.params.id;
    if (!groupId?.endsWith("@g.us")) return badRequest(res, "Not a group id");
    const userId = flaggedUserId(req);
    if (!userId) return badRequest(res, "user_id is required");
    const sock = currentSocket();
    if (!sock) {
      return res.status(503).json({ success: false, error: "WhatsApp is disconnected" });
    }
    let meta = groupMetadataCache.get(groupId);
    if (!meta) {
      try {
        meta = await sock.groupMetadata(groupId);
      } catch (error) {
        return fail(res, error, "Could not load group roster", 503);
      }
    }
    try {
      const result = await kickGroupMember(sock, {
        groupId,
        groupMetadata: meta,
        targetCandidates: [userId],
      });
      if (!result.kicked) {
        const message =
          result.error === "protected"
            ? "That member can't be kicked"
            : result.error === "bot-not-admin"
              ? "The bot must be a group admin to kick"
              : "Could not kick that member";
        return badRequest(res, message);
      }
      res.json({ success: true, group: groupView(groupId, getGroupSettings(groupId)) });
    } catch (error) {
      fail(res, error, "Error kicking flagged member");
    }
  }),
);

router.post("/groups/:id/flagged/clear", (req, res) => {
  const groupId = req.params.id;
  if (!groupId?.endsWith("@g.us")) return badRequest(res, "Not a group id");
  const userId = flaggedUserId(req);
  if (!userId) return badRequest(res, "user_id is required");
  try {
    clearMemberModeration(groupId, userId);
    res.json({ success: true, group: groupView(groupId, getGroupSettings(groupId)) });
  } catch (error) {
    fail(res, error, "Error clearing flagged member");
  }
});

router.post("/groups/:id/flagged/dismiss", (req, res) => {
  const groupId = req.params.id;
  if (!groupId?.endsWith("@g.us")) return badRequest(res, "Not a group id");
  const userId = flaggedUserId(req);
  if (!userId) return badRequest(res, "user_id is required");
  try {
    dismissMemberFlag(groupId, userId);
    res.json({ success: true, group: groupView(groupId, getGroupSettings(groupId)) });
  } catch (error) {
    fail(res, error, "Error dismissing flag");
  }
});

// ===========================================================================
// Data tables (todos, debts, notes and warnings live in src/routes/data.api.esm.js)
// ===========================================================================

router.get("/users", (req, res) => {
  try {
    const users = getAllUsers()
      .sort((a, b) => (b.lastSeen || 0) - (a.lastSeen || 0))
      .slice(0, 500);
    res.json({ success: true, users });
  } catch (error) {
    fail(res, error, "Error fetching users");
  }
});

// ===========================================================================
// Roles (bot owner / bot admin)
// ===========================================================================

router.get("/roles", (req, res) => {
  try {
    res.json({ success: true, roles: listRoles() });
  } catch (error) {
    fail(res, error, "Error listing roles");
  }
});

router.post("/roles", (req, res) => {
  const { target, role, action } = req.body || {};

  const phone = String(target ?? "").replace(/\D/g, "");
  if (!phone || phone.length < 8 || phone.length > 15) {
    return badRequest(res, "Enter a phone number in international format");
  }
  if (!["owner", "admin"].includes(role)) return badRequest(res, "Unknown role");
  if (!["grant", "revoke"].includes(action)) return badRequest(res, "Unknown action");

  try {
    const jid = `${phone}@s.whatsapp.net`;
    if (action === "grant") grantRole(jid, role);
    else revokeRole(jid, role);
    logger.info(`[Dashboard] ${action} ${role}`);
    logger.debugOnly.info({ phone }, `[Dashboard] ${action} ${role}`);
    res.json({ success: true, roles: listRoles() });
  } catch (error) {
    if (error?.code === "LINKED_ACCOUNT_OWNER") return badRequest(res, error.message);
    fail(res, error, "Error changing a role");
  }
});

// ===========================================================================
// Scheduled messages
// ===========================================================================

const SCHEDULE_LOCALES = ["en", "ar", "pt-BR", "es-419"];

/** The panel gets the audience as a mode and a count, and no waveform. */
function mediaView(job) {
  const isStatus = job.targetJid === STATUS_JID;
  if (!job.media) return isStatus ? { audience: null } : {};
  const { audience, waveform, ...media } = job.media;
  if (!isStatus) return { media };
  return {
    media,
    audience: audience ? { mode: audience.mode, count: audience.jids.length } : null,
  };
}

function scheduleView(job) {
  if (!job) return null;
  const timezone = settings.get("bot_timezone");
  const isStatus = job.targetJid === STATUS_JID;
  const peer = isStatus
    ? { kind: "status", label: "", phone: null, nameSource: "none" }
    : describePeer(job.targetJid);
  const whenByLocale = {};
  for (const lang of SCHEDULE_LOCALES) {
    whenByLocale[lang] = describeScheduledJob(job, timezone, lang);
  }
  return {
    ...job,
    ...mediaView(job),
    when: whenByLocale.en,
    whenAr: whenByLocale.ar,
    whenByLocale,
    targetLabel: peer.label,
    targetKind: peer.kind,
    targetPhone: peer.phone,
    targetNameSource: peer.nameSource,
    savedName: peer.savedName ?? null,
    pushName: peer.pushName ?? null,
    phone: peer.phone,
  };
}

function scheduleViews() {
  return getSchedules().map(scheduleView);
}

router.get("/recipients", (req, res) => {
  try {
    const recipients = [];
    const seen = new Set();

    const addGroup = (gid) => {
      if (!gid || seen.has(gid)) return;
      seen.add(gid);
      const live = groupMetadataCache.get(gid);
      const peer = describePeer(gid);
      const liveSubject = typeof live?.subject === "string" ? live.subject.trim() : "";
      const liveNamed = Boolean(liveSubject) && !liveSubject.includes("@");
      const named = liveNamed || peer.nameSource === "subject";
      recipients.push({
        id: gid,
        name: liveNamed ? liveSubject.slice(0, 128) : peer.label,
        type: "group",
        memberCount: live?.participants?.length ?? peer.memberCount,
        savedName: null,
        pushName: null,
        phone: null,
        nameSource: named ? "subject" : "none",
      });
    };

    for (const g of getAllGroupSettings() || []) addGroup(g.group_id);
    for (const row of getAllGroupDirectory()) addGroup(row.group_id);
    for (const gid of groupMetadataCache.keys()) addGroup(gid);

    const users = getAllUsers() || [];
    users.sort((a, b) => (b.lastSeen || 0) - (a.lastSeen || 0));
    for (const u of users.slice(0, 80)) {
      if (!u.jid || seen.has(u.jid) || String(u.jid).endsWith("@g.us")) continue;
      const peer = describePeer(u.jid);
      const personKey = peer.phone || u.lid || u.jid;
      if (seen.has(personKey)) continue;
      // The phone-number JID wins when one is known: it is the stable
      // identity to schedule against, and it keeps an @lid row from ever
      // reaching the picker as a raw id.
      // peer.phone is the "+<digits>" display label; a JID wants the digits.
      const digits = peer.phone ? peer.phone.replace(/\D/g, "") : "";
      const id = digits ? `${digits}@s.whatsapp.net` : u.jid;
      seen.add(u.jid);
      seen.add(id);
      seen.add(personKey);
      if (u.lid) seen.add(u.lid);
      recipients.push({
        id,
        name: peer.label,
        phone: peer.phone,
        savedName: peer.savedName ?? null,
        pushName: peer.pushName ?? null,
        type: "contact",
        nameSource: peer.nameSource,
      });
    }

    res.json({ success: true, recipients });
  } catch (error) {
    fail(res, error, "Error fetching recipients");
  }
});

// The formats WhatsApp renders inline. Anything else (SVG, HEIC, MKV, WAV…)
// would arrive as a broken image/video/voice bubble, so it goes as a document.
const INLINE_IMAGE = new Set(["image/jpeg", "image/png", "image/webp"]);
const INLINE_VIDEO = new Set(["video/mp4", "video/3gpp"]);
const INLINE_AUDIO = new Set([
  "audio/mpeg",
  "audio/mp4",
  "audio/x-m4a",
  "audio/aac",
  "audio/ogg",
  "audio/opus",
  "audio/amr",
]);

/** Which WhatsApp shape an uploaded file is delivered as. */
function scheduleMediaKind(mime) {
  const base = String(mime || "")
    .split(";")[0]
    .trim()
    .toLowerCase();
  if (INLINE_IMAGE.has(base)) return "image";
  if (INLINE_VIDEO.has(base)) return "video";
  if (INLINE_AUDIO.has(base)) return "audio";
  return "document";
}

/**
 * Resolve and validate a chat recipient (contact phone JID, LID, or group JID).
 * Shared by scheduled messages and immediate share-to-Levix sends.
 * An @lid target is resolved to its phone-number JID while the mapping is fresh;
 * status@broadcast and malformed JIDs are rejected.
 */
function resolveChatRecipient(rawTarget) {
  if (typeof rawTarget !== "string") return null;
  const trimmed = rawTarget.trim().replace(/^\+/, "");
  if (!trimmed || trimmed === STATUS_JID) return null;
  let target = normalizeJid(trimmed);
  if (isLidJid(target)) {
    const phone = resolveUserPhone(target);
    if (phone) target = `${phone}@s.whatsapp.net`;
  }
  const canonical = canonicalJid(target);
  if (!canonical) return null;
  if (
    canonical.endsWith("@s.whatsapp.net") &&
    !/^[1-9]\d{6,14}@s\.whatsapp\.net$/.test(canonical)
  ) {
    return null;
  }
  return canonical;
}

const SHARE_SEND_MAX_BYTES = STATUS_UPLOAD_MAX_BYTES;
const SHARE_TEXT_MAX_CHARS = 16_000;

function sanitizeShareFileName(raw) {
  const cleaned = Array.from(String(raw || "").trim(), (ch) =>
    ch.charCodeAt(0) < 32 || /[\\/:*?"<>|]/.test(ch) ? "_" : ch,
  )
    .join("")
    .replace(/_{2,}/g, "_")
    .replace(/^[._ ]+|[._ ]+$/g, "")
    .slice(0, 120);
  return cleaned || "file";
}

class ShareSendError extends Error {
  constructor(status, code) {
    super(code);
    this.status = status;
    this.code = code;
  }
}

const shareSendLimit = rateLimit({
  windowMs: 60_000,
  limit: 30,
  keyGenerator: (req) => clientKey(req),
  legacyHeaders: false,
  message: { success: false, error: "Too many attempts. Try again later." },
});

router.post(
  "/share/send",
  shareSendLimit,
  asyncRoute(async (req, res) => {
    if (!isPanelSessionValid(req.session)) {
      return res.status(401).json({ success: false, error: "Unauthorized" });
    }
    const epoch = accountEpoch();
    const sock = currentSocket();
    if (!sessionState().connected || !sock) {
      return res.status(409).json({ success: false, error: "NOT_CONNECTED" });
    }

    const controller = new AbortController();
    res.once("close", () => {
      if (!res.writableFinished) controller.abort();
    });

    let body = req.body || {};
    let file = null;
    if (
      String(req.headers["content-type"] || "")
        .toLowerCase()
        .startsWith("multipart/form-data")
    ) {
      try {
        const parsed = await readMultipartForm(req, {
          maxFileSize: SHARE_SEND_MAX_BYTES,
          maxTotalSize: SHARE_SEND_MAX_BYTES + 1024 * 1024,
        });
        body = parsed.fields;
        file = parsed.file;
      } catch (error) {
        if (error instanceof MultipartError) {
          const tooLarge = /too large/i.test(error.message);
          return res.status(tooLarge ? 413 : 400).json({ success: false, error: error.message });
        }
        throw error;
      }
    }

    const target = resolveChatRecipient(body.targetJid);
    if (!target) {
      return badRequest(res, "Invalid recipient");
    }

    if (body.accountEpoch !== undefined && body.accountEpoch !== "") {
      const expected = Number(body.accountEpoch);
      if (!Number.isInteger(expected) || expected !== epoch) {
        return res.status(409).json({ success: false, error: "ACCOUNT_CHANGED" });
      }
    }

    const text = typeof body.message === "string" ? body.message.trim() : "";
    if (text.length > SHARE_TEXT_MAX_CHARS) {
      return badRequest(res, "Message is too long");
    }
    if (!file && !text) {
      return badRequest(res, "Message or file is required");
    }
    if (file && file.size === 0) {
      return badRequest(res, "Attachment is empty");
    }

    const buffer = file ? await fileToBuffer(file) : null;
    if (file && (!buffer || buffer.length === 0)) {
      return badRequest(res, "Attachment is empty");
    }
    if (buffer && buffer.length > SHARE_SEND_MAX_BYTES) {
      return res.status(413).json({ success: false, error: "Attachment is too large" });
    }

    const kind = file ? scheduleMediaKind(file.type) : "text";
    const mimeType = file
      ? String(file.type || "application/octet-stream")
          .split(";")[0]
          .trim() || "application/octet-stream"
      : null;
    const fileName = file ? sanitizeShareFileName(file.name) : null;
    const payloads = file
      ? buildMediaPayloads({
          buffer,
          media: { kind, mimeType, fileName },
          caption: text || undefined,
          followUpText: text || null,
        })
      : [{ text }];

    const assertDeliverable = () => {
      if (!isPanelSessionValid(req.session)) throw new ShareSendError(401, "Unauthorized");
      if (accountEpoch() !== epoch) throw new ShareSendError(409, "ACCOUNT_CHANGED");
      if (!sessionState().connected || currentSocket() !== sock) {
        throw new ShareSendError(409, "NOT_CONNECTED");
      }
    };
    const deliveryGuard = {
      async refresh() {},
      assert: assertDeliverable,
    };

    try {
      for (const payload of payloads) {
        assertDeliverable();
        await sendBotMessage(sock, target, payload, {
          quote: false,
          typing: false,
          delayMs: 0,
          signal: controller.signal,
          deliveryGuard,
        });
      }
    } catch (error) {
      if (error instanceof ShareSendError) {
        return res.status(error.status).json({ success: false, error: error.code });
      }
      if (controller.signal.aborted) {
        return res.status(499).json({ success: false, error: "CANCELLED" });
      }
      logger.error({ err: error, target }, "[dashboard] Share send failed");
      return res.status(502).json({ success: false, error: "Failed to send message" });
    }

    if (body.targetName && !target.endsWith("@g.us")) {
      rememberSavedName(target, String(body.targetName));
    }

    res.json({ success: true, targetJid: target, kind });
  }),
);

// The picker for "all except" and "only": the phone's contacts, read live and
// not stored by this route.
router.get(
  "/status/contacts",
  asyncRoute(async (_req, res) => {
    const sock = currentSocket();
    if (!sessionState().connected || !sock) {
      return res.status(409).json({ success: false, error: "STATUS_NOT_CONNECTED" });
    }
    try {
      const contacts = await fetchContacts(sock);
      res.json({
        success: true,
        contacts: [...contacts].map(([id, name]) => ({ id, name, phone: `+${id.split("@")[0]}` })),
      });
    } catch (error) {
      if (!(error instanceof StatusPostError)) throw error;
      res.status(409).json({ success: false, error: error.code });
    }
  }),
);

// Creating one converts and writes files.
const scheduleCreateLimit = rateLimit({
  windowMs: 60_000,
  limit: 60,
  keyGenerator: (req) => clientKey(req),
  legacyHeaders: false,
  message: { success: false, error: "Too many attempts. Try again later." },
});

router.post(
  "/schedules",
  scheduleCreateLimit,
  asyncRoute(async (req, res) => {
    const epoch = accountEpoch();
    const existing = getSchedules();
    if (existing.length >= 3) {
      return badRequest(res, "Maximum 3 scheduled messages reached");
    }

    // The panel sends JSON; a scheduled message with media arrives as
    // multipart/form-data (browser FormData or the Android host bridge), with
    // the same fields as text parts plus one file part.
    let body = req.body || {};
    let file = null;
    if (
      String(req.headers["content-type"] || "")
        .toLowerCase()
        .startsWith("multipart/form-data")
    ) {
      try {
        const parsed = await readMultipartForm(req, {
          maxFileSize: STATUS_UPLOAD_MAX_BYTES,
          maxTotalSize: STATUS_UPLOAD_MAX_BYTES + 1024 * 1024,
        });
        body = parsed.fields;
        file = parsed.file;
      } catch (error) {
        if (error instanceof MultipartError) return badRequest(res, error.message);
        throw error;
      }
    }

    let recurrence = body.recurrence;
    if (recurrence && typeof recurrence === "string") {
      try {
        recurrence = JSON.parse(recurrence);
      } catch {
        recurrence = null;
      }
    }

    const { targetJid, message, type, cronString, scheduledTime, targetName } = body;
    if (!targetJid || (!message && !file)) {
      return badRequest(res, "Recipient and a message or a file are required");
    }

    const isStatus = String(targetJid).trim() === STATUS_JID;
    let tools;
    try {
      tools = parseMediaTools(body, { mimeType: file?.type, isStatus });
    } catch (error) {
      if (!(error instanceof StatusMediaError)) throw error;
      return badRequest(res, `${isStatus ? "STATUS_" : ""}MEDIA_${error.code}`);
    }
    // Only an upload that will be converted may exceed the scheduled-media cap.
    if (!isStatus && !tools && file && file.size > SCHEDULE_MEDIA_MAX_BYTES) {
      return badRequest(res, "Attachment is too large");
    }
    let audience = null;
    if (isStatus) {
      if (!file) return badRequest(res, "STATUS_MEDIA_REQUIRED");
      try {
        const input = typeof body.audience === "string" ? JSON.parse(body.audience) : body.audience;
        audience = parseAudience(input);
      } catch (error) {
        return badRequest(
          res,
          error instanceof StatusPostError ? error.code : "STATUS_AUDIENCE_INVALID",
        );
      }
    }

    const id = Date.now().toString();

    const target = isStatus ? STATUS_JID : resolveChatRecipient(String(targetJid));
    if (!target) {
      return badRequest(res, "Invalid recipient");
    }

    const job = {
      id,
      type: type === "once" ? "once" : "recurring",
      targetJid: target,
      message: String(message ?? "").trim(),
      creatorJid: "dashboard@levix",
      status: "active",
    };

    if (job.type === "recurring") {
      if (recurrence && typeof recurrence === "object") {
        const built = recurrenceToCron(recurrence);
        if (built.error) return badRequest(res, recurrenceErrorMessage(built.error));
        if (!cron.validate(built.cronString)) {
          return badRequest(res, recurrenceErrorMessage("recurrence"));
        }
        job.cronString = built.cronString;
      } else if (cronString && cron.validate(cronString)) {
        // Raw cron is accepted only for existing callers/tests. The panel
        // sends a structured `recurrence` object and never a cron string.
        job.cronString = cronString;
      } else {
        return badRequest(res, recurrenceErrorMessage("recurrence"));
      }
    } else {
      const timeMs = Number(scheduledTime);
      if (!timeMs || timeMs <= Date.now()) {
        return badRequest(res, "Scheduled time must be in the future");
      }
      job.date = new Date(timeMs).toISOString();
    }

    // Written only once the job is known to be valid, so a refused request
    // never leaves a file behind with no row to delete it.
    if (isStatus || tools) {
      const upload = file && {
        bytes: await fileToBuffer(file),
        fileName: file.name,
        target: scheduleMediaPath(id),
        ...tools,
      };
      let media;
      try {
        if (isStatus) {
          media = await prepareStatusMedia({
            ...upload,
            mimeType: file.type,
            caption: job.message,
          });
        } else {
          const { waveform, ...converted } = await convertUpload({
            ...upload,
            kind: toolKind(file.type),
            maxSeconds: null,
            // The waveform is only drawn on a voice note.
            waveform: Boolean(tools.voiceNote),
          });
          media = tools.voiceNote ? { ...converted, waveform, voiceNote: true } : converted;
        }
      } catch (error) {
        if (error instanceof StatusPostError) return badRequest(res, error.code);
        if (error instanceof StatusMediaError) return badRequest(res, `MEDIA_${error.code}`);
        throw error;
      }
      // Conversion takes time: the account or the free slot may be gone.
      const changed = accountEpoch() !== epoch;
      if (changed || getSchedules().length >= 3) {
        fs.rmSync(scheduleMediaPath(id), { force: true });
        return res.status(409).json({
          success: false,
          error: changed
            ? `${isStatus ? "STATUS_" : "MEDIA_"}ACCOUNT_CHANGED`
            : "Maximum 3 scheduled messages reached",
        });
      }
      job.media = isStatus ? { ...media, audience } : media;
    } else if (file) {
      const bytes = await fileToBuffer(file);
      // Reading the upload takes time: the account or the free slot may be gone.
      const changed = accountEpoch() !== epoch;
      if (changed || getSchedules().length >= 3) {
        return res.status(409).json({
          success: false,
          error: changed ? "MEDIA_ACCOUNT_CHANGED" : "Maximum 3 scheduled messages reached",
        });
      }
      const mediaPath = scheduleMediaPath(id);
      fs.mkdirSync(path.dirname(mediaPath), { recursive: true });
      fs.writeFileSync(mediaPath, bytes);
      job.media = {
        kind: scheduleMediaKind(file.type),
        mimeType: file.type || "application/octet-stream",
        fileName: file.name || null,
      };
    }

    if (targetName && !isStatus && !job.targetJid.endsWith("@g.us")) {
      rememberSavedName(job.targetJid, targetName);
    }

    const saved = saveScheduledJob(job);
    const sock = currentSocket();
    if (sock) {
      scheduleNewJob(sock, saved);
    }

    res.json({ success: true, schedule: scheduleView(saved) });
  }),
);

router.get("/schedules", (req, res) => {
  try {
    res.json({
      success: true,
      timezone: settings.get("bot_timezone"),
      schedules: scheduleViews(),
    });
  } catch (error) {
    fail(res, error, "Error listing schedules");
  }
});

router.delete("/schedules/:id", (req, res) => {
  try {
    // Through the scheduler, not the store: the running timer/cron task has to
    // be stopped too, or a deleted job still fires until the next restart.
    deleteScheduledJob(req.params.id);
    res.json({ success: true, schedules: scheduleViews() });
  } catch (error) {
    fail(res, error, "Error deleting a schedule");
  }
});

router.post(
  "/schedules/:id/retry",
  asyncRoute(async (req, res) => {
    const id = String(req.params.id ?? "");
    if (!id || id.length > 128) return badRequest(res, "Invalid schedule ID");

    const sock = currentSocket();
    if (!sessionState().connected || !sock) {
      return res.status(409).json({
        success: false,
        error: "Connect WhatsApp before retrying a schedule",
      });
    }

    const result = await retryScheduledJob(sock, id);
    if (result.reason === "not_found") {
      return res.status(404).json({ success: false, error: "Schedule not found" });
    }
    if (result.reason === "not_failed") {
      return res.status(409).json({
        success: false,
        error: "Only a failed delivery can be retried",
      });
    }
    if (result.reason === "in_flight") {
      return res.status(409).json({
        success: false,
        error: "This schedule is already being delivered",
      });
    }
    if (!result.ok) {
      return res.status(502).json({
        success: false,
        error: "WhatsApp delivery failed; the schedule remains retryable",
        schedule: scheduleView(result.job),
      });
    }

    res.json({ success: true, schedule: scheduleView(result.job) });
  }),
);

router.post("/schedules/:id/resume", (req, res) => {
  try {
    const id = String(req.params.id ?? "");
    if (!id || id.length > 128) return badRequest(res, "Invalid schedule ID");
    if (!sessionState().connected || !currentSocket()) {
      return res.status(409).json({
        success: false,
        error: "Connect WhatsApp before resuming a schedule",
      });
    }
    const result = resumeRestoredSchedule(id);
    if (result.reason === "not_found") {
      return res.status(404).json({ success: false, error: "Schedule not found" });
    }
    if (result.reason === "no_connection") {
      return res
        .status(409)
        .json({ success: false, error: "Connect WhatsApp before resuming a schedule" });
    }
    if (result.reason === "not_restorable") {
      return res.status(409).json({
        success: false,
        error: "Only a restored schedule can be resumed",
      });
    }
    if (!result.ok) {
      return res.status(409).json({
        success: false,
        error: "This schedule is expired or invalid and was not resumed",
        schedule: scheduleView(result.job),
      });
    }
    res.json({ success: true, schedule: scheduleView(result.job) });
  } catch (error) {
    fail(res, error, "Error resuming a schedule");
  }
});

// ===========================================================================
// Security — the panel's own password
// ===========================================================================

router.post("/security/password", (req, res) => {
  const { current, next } = req.body || {};
  const retryAfter = blockedFor(req);
  if (retryAfter) {
    res.set("Retry-After", String(retryAfter));
    return res.status(429).json({ success: false, error: "Too many attempts. Try again later." });
  }

  // Being signed in isn't enough: an unattended browser shouldn't be able to
  // lock the real operator out.
  if (!secrets.verifyDashboardPassword(current)) {
    recordFailure(req);
    return res.status(401).json({ success: false, error: "Current password is wrong" });
  }
  // Before the change: the new epoch voids this browser's device cookie, so
  // afterwards the failures would no longer be found under its key.
  clearAttempts(req);

  try {
    secrets.setDashboardPassword(next);
  } catch (error) {
    return badRequest(res, error.message);
  }

  stampPanelSession(req.session);
  rememberDevice(req, res);
  req.session.save((err) => {
    if (err)
      return res.status(500).json({ success: false, error: "Could not refresh the session" });
    try {
      const { disconnectInvalidPanelSockets } = require("../../app.cjs");
      disconnectInvalidPanelSockets();
    } catch {}
    res.json({ success: true });
  });
});

// ===========================================================================
// Recovery email — sealed account security, not a setting
// ===========================================================================
//
// The address is never returned. `publicStatus()` is a mask plus `verified`.
// A new address does not replace the saved one until its code is verified.
// Same-origin and the panel session come from the /dashboard/api mount.

// Wrong codes and a wrong password are 400, not 401. The panel client treats
// every 401 as a dead session and sends the operator to /login. Login-page
// reset confirm stays 401; that page does not use this client. A wrong verify
// code does not count toward the login lockout (the relay limits guesses); a
// wrong password does.
const RECOVERY_HTTP = {
  throttled: 429,
  rate_limited: 429,
  wrong_password: 400,
  invalid_email: 400,
  invalid: 400,
  unavailable: 502,
  wrong_code: 400,
  expired: 400,
  too_many_attempts: 400,
  no_pending: 400,
};

function recoveryFailure(res, result) {
  const status = RECOVERY_HTTP[result.reason] ?? 400;
  if (result.retryAfter) res.set("Retry-After", String(result.retryAfter));
  const body = { success: false, error: result.reason || "unavailable" };
  if (result.retryAfter) body.retryAfter = result.retryAfter;
  if (result.attemptsLeft != null) body.attemptsLeft = result.attemptsLeft;
  return res.status(status).json(body);
}

router.get("/recovery-email", (req, res) => {
  res.json({ success: true, ...recoveryEmail.publicStatus() });
});

// A recovery address can reset the password, so binding one asks for the
// password again, like changing it does. Otherwise a stolen session or an
// unattended browser could add its own address and keep the panel after the
// operator signs it out or changes the password.
router.post(
  "/recovery-email/start",
  asyncRoute(async (req, res) => {
    const peer = clientKey(req);
    const retryAfter = blockedFor(req);
    if (retryAfter) return recoveryFailure(res, { reason: "throttled", retryAfter });
    if (!secrets.verifyDashboardPassword(req.body?.current)) {
      recordFailure(req);
      return recoveryFailure(res, { reason: "wrong_password" });
    }
    clearAttempts(req);

    const result = await recoveryEmail.startVerification(req.body?.email, req.body?.lang, peer);
    if (!result.ok) return recoveryFailure(res, result);
    res.json({ success: true });
  }),
);

router.post(
  "/recovery-email/verify",
  asyncRoute(async (req, res) => {
    const result = await recoveryEmail.confirmVerification(req.body?.code);
    if (!result.ok) return recoveryFailure(res, result);
    res.json({ success: true, verified: true, masked: result.masked });
  }),
);

// Bound all requests before rechecking the password. Wrong guesses still
// count against the shared panel password budget below.
const recoveryEmailRemovalLimit = rateLimit({
  windowMs: 60_000,
  limit: 30,
  keyGenerator: (req) => clientKey(req),
  legacyHeaders: false,
  handler(req, res) {
    const resetsAt = req.rateLimit.resetTime?.getTime();
    const retryAfter = resetsAt ? Math.max(1, Math.ceil((resetsAt - Date.now()) / 1000)) : 60;
    return recoveryFailure(res, { reason: "throttled", retryAfter });
  },
});

// Removing the address blinds the email password-reset path (A6), so it asks
// for the password again like changing or binding it does: an unattended
// browser must not be able to destroy the operator's recovery channel, and
// the operator only learns it is gone when recovery is needed (security
// audit F-220d813890). Wrong passwords spend the same per-peer budget.
router.delete("/recovery-email", recoveryEmailRemovalLimit, (req, res) => {
  const retryAfter = blockedFor(req);
  if (retryAfter) return recoveryFailure(res, { reason: "throttled", retryAfter });
  if (!secrets.verifyDashboardPassword(req.body?.current)) {
    recordFailure(req);
    return recoveryFailure(res, { reason: "wrong_password" });
  }
  clearAttempts(req);
  recoveryEmail.remove();
  res.json({ success: true, verified: false });
});

// ===========================================================================
// Feedback — the operator's line to the developer
// ===========================================================================

// What the form needs to render itself, so the topics and the limits are
// defined in one place (src/panel/feedback.cjs) instead of twice.
router.get("/feedback/meta", (req, res) => {
  const runtime = describeRuntime();
  res.json({
    success: true,
    topics: FEEDBACK_TOPICS,
    messageMin: FEEDBACK_MESSAGE_MIN,
    messageMax: FEEDBACK_MESSAGE_MAX,
    attachmentMax: FEEDBACK_ATTACHMENT_MAX,
    // Shown next to the form so the operator can see what travels with it.
    runtime: { version: runtime.version, platform: runtime.platform },
  });
});

// Preview of the diagnostics object plus a frozen debug-log snapshot. Send
// redeems `debugLogId`; it does not rebuild the tail.
router.post("/feedback/diagnostics-preview", (req, res) => {
  const parsed = parseDiagnosticsInput(req.body?.client);
  if (parsed.error) return badRequest(res, parsed.error);
  res.json({
    success: true,
    ...buildDiagnosticsAttachment(parsed.present ? parsed.value : {}),
  });
});

// Leaves this machine only when the operator presses Send, and carries nothing
// but the form's own fields plus the version and platform — see feedback.cjs.
// An optional attachment (a screenshot, a log) rides along as multipart and is
// forwarded to the same endpoint, which delivers it to Telegram as a file. An
// optional `diagnostics` object (the preview's client object) is rebuilt by the
// same sanitizer and attached to the envelope; without it there is no
// `diagnostics` key on the wire.
router.post(
  "/feedback",
  asyncRoute(async (req, res) => {
    let body = req.body || {};
    let attachment = null;
    if (
      String(req.headers["content-type"] || "")
        .toLowerCase()
        .startsWith("multipart/form-data")
    ) {
      try {
        const parsed = await readMultipartForm(req, { maxFileSize: FEEDBACK_ATTACHMENT_MAX });
        body = parsed.fields;
        if (parsed.file) {
          attachment = {
            buffer: await fileToBuffer(parsed.file),
            name: parsed.file.name || "attachment",
            type: parsed.file.type || "application/octet-stream",
            size: parsed.file.size,
          };
        }
      } catch (error) {
        if (error instanceof MultipartError) return badRequest(res, error.message);
        throw error;
      }
    }

    const parsed = validateFeedback(body);
    if (!parsed.ok) {
      return res
        .status(400)
        .json({
          success: false,
          error: parsed.error,
          ...(parsed.code ? { code: parsed.code } : {}),
        });
    }

    const diagnostics = parseDiagnosticsInput(body.diagnostics);
    if (diagnostics.error) return badRequest(res, diagnostics.error);

    const retryAfter = feedbackRetryAfter();
    if (retryAfter) {
      res.set("Retry-After", String(retryAfter));
      return res.status(429).json({
        success: false,
        error: "A few have gone out already. Try again in a little while.",
      });
    }

    const result = await submitFeedback(
      parsed.value,
      attachment,
      diagnostics.present ? diagnostics.value : undefined,
      typeof body.debugLogId === "string" ? body.debugLogId : undefined,
    );
    if (!result.ok) {
      return res.status(result.status).json({ success: false, error: result.error });
    }
    res.json({ success: true });
  }),
);

// ===========================================================================
// Legal consent
// ===========================================================================

function legalTermsResponse(requestedLocale) {
  const locale = legalTerms.resolveLocale(requestedLocale);
  const { document, sha256, version } = legalTerms.documentFor(locale);
  const { ok, reason, accepted } = legalConsent.consentStatus();
  return {
    version,
    locale,
    requestedLocale,
    sha256,
    effective: document.effective,
    terms: document.terms,
    privacy: document.privacy,
    links: legalTerms.LINKS,
    locales: legalTerms.availableLocales(),
    consent: {
      ok,
      reason,
      accepted: accepted
        ? {
            termsVersion: accepted.termsVersion,
            locale: accepted.locale,
            acceptedAt: accepted.acceptedAt,
            appVersion: accepted.appVersion,
          }
        : null,
    },
  };
}

router.get(
  "/legal/terms",
  asyncRoute(async (req, res) => {
    const requestedLocale = typeof req.query.locale === "string" ? req.query.locale : null;
    res.json({ success: true, ...legalTermsResponse(requestedLocale) });
  }),
);

router.get("/legal/notices", (_req, res) => {
  res.status(legalAssets.notices.status).type("application/json").send(legalAssets.notices.body);
});

router.get("/legal/native-licenses", (_req, res) => {
  res
    .status(legalAssets.nativeLicenses.status)
    .type("application/json")
    .send(legalAssets.nativeLicenses.body);
});

router.post(
  "/legal/accept",
  asyncRoute(async (req, res) => {
    const { version, sha256, locale } = req.body || {};
    if ([version, sha256, locale].some((value) => typeof value !== "string" || !value)) {
      return badRequest(res, "version, sha256 and locale are required strings");
    }
    try {
      legalConsent.recordAcceptance({ version, sha256, locale, via: "panel" });
    } catch (error) {
      if (error.code === "CONSENT_BAD_LOCALE") return badRequest(res, "Unknown Terms locale");
      if (error.code === "TERMS_MISMATCH") {
        return res.status(409).json({
          success: false,
          code: "TERMS_CHANGED",
          ...legalTermsResponse(locale),
        });
      }
      throw error;
    }
    await session?.recheckConsent();
    res.json({ success: true, session: sessionState() });
  }),
);

// ===========================================================================
// Bot control
// ===========================================================================

// The WhatsApp session. These four routes are the only way a browser can
// directly control it, and each is a request to the backend's state machine rather
// than an instruction to make or break a socket. Everything under
// /dashboard/api is already behind the panel session and the cross-origin
// check in app.cjs, so no new surface is exposed here.

// The whole Connection screen in one request, including the QR already on
// screen. Without the code here a dashboard opened (or reloaded) while a
// pairing was already waiting showed an empty frame until Baileys happened to
// issue the next one.
router.get("/bot/session", (req, res) => {
  res.json({
    success: true,
    session: sessionState(),
    qr: session?.qr ?? null,
    pairingCode: session?.pairingCode ?? null,
  });
});

// Coalesce repeated browser requests as well as relying on the manager's own
// in-flight guard. A socket can fail before three concurrent HTTP requests have
// all reached this handler; the short settled-request window prevents a late
// duplicate from immediately creating a replacement socket.
router.post(
  "/bot/session/start",
  asyncRoute(async (req, res) => {
    if (!session) {
      return res.status(503).json({ success: false, error: "Session manager is not ready" });
    }
    let state;
    try {
      const method = req.body?.method;
      const phone = req.body?.phone;
      const requestKey = JSON.stringify([method ?? null, phone ?? null]);
      const isDuplicate =
        requestKey === dashboardStartKey &&
        Date.now() - dashboardStartSettledAt < DASHBOARD_START_COALESCE_MS;

      if (dashboardStartPromise) {
        state = await dashboardStartPromise;
      } else if (isDuplicate) {
        state = sessionState();
      } else {
        dashboardStartKey = requestKey;
        dashboardStartPromise = session.start({ reason: "dashboard", method, phone });
        try {
          state = await dashboardStartPromise;
        } finally {
          dashboardStartSettledAt = Date.now();
          dashboardStartPromise = null;
        }
      }
    } catch (error) {
      if (error.code === "PAIRING_PHONE") return badRequest(res, error.message);
      throw error;
    }
    logger.info(`[Dashboard] Start session requested — now ${state.state}`);
    res.json({ success: true, session: state });
  }),
);

// Apply configuration that only a new socket can pick up — the proxy, today.
// It goes through the session's own stop()+start(), so this route creates
// nothing and the state machine stays the only thing that owns a socket.
router.post(
  "/bot/session/reconnect",
  asyncRoute(async (req, res) => {
    if (!session) {
      return res.status(503).json({ success: false, error: "Session manager is not ready" });
    }
    const state = await session.reconnect({ reason: "dashboard" });
    logger.info(`[Dashboard] Reconnect requested — now ${state.state}`);
    res.json({ success: true, session: state });
  }),
);

// Stop talking to WhatsApp but keep the pairing. No retry follows a manual
// stop, and any pending one is cancelled.
router.post(
  "/bot/session/stop",
  asyncRoute(async (req, res) => {
    if (!session) {
      return res.status(503).json({ success: false, error: "Session manager is not ready" });
    }
    const state = await session.stop({ reason: "dashboard" });
    logger.warn("[Dashboard] WhatsApp session stopped from the dashboard");
    res.json({ success: true, session: state });
  }),
);

router.post(
  "/bot/session/network",
  asyncRoute(async (req, res) => {
    if (!session) {
      return res.status(503).json({ success: false, error: "Session manager is not ready" });
    }
    const { online } = req.body || {};
    if (typeof online !== "boolean") {
      return badRequest(res, "online (boolean) is required");
    }
    const state = await session.setInternetOnline(online);
    res.json({ success: true, session: state });
  }),
);

// Unlink the WhatsApp account: WhatsApp drops the companion device and the
// stored credentials go with it. Levix stays up, and the operator can start a
// fresh pairing whenever they want one.
router.post(
  "/bot/logout",
  asyncRoute(async (req, res) => {
    if (!session) {
      return res.status(503).json({ success: false, error: "Session manager is not ready" });
    }
    // Deliberately NOT gated on a live socket. A pairing WhatsApp has refused
    // (403, 405) leaves dead credentials with no connection to unlink through,
    // and that is precisely when the operator needs this.
    if (!sessionState().canUnlink) {
      return res.status(409).json({ success: false, error: "There is nothing linked to unlink" });
    }

    let state;
    try {
      state = await session.logout();
    } catch (error) {
      if (error.code !== "UNLINK_NOT_STARTED") throw error;
      return res.status(503).json({
        success: false,
        error: error.message,
        code: error.code,
      });
    }
    logger.warn("[Dashboard] WhatsApp account unlinked from the dashboard");
    res.json({ success: true, session: state });
  }),
);

// Only useful under a supervisor (pm2 / systemd / docker restart:always) —
// this stops the process and something else has to bring it back.
//
// SIGTERM to ourselves rather than process.exit(): that is the path in
// src/index.js that cancels the reconnect timers, closes the WhatsApp socket,
// flushes the store and closes the database. Exiting straight from here skipped
// all four.
router.post("/bot/restart", (req, res) => {
  logger.warn("[Dashboard] restart requested");
  res.json({
    success: true,
    message: "Restarting. If the bot is not running under a supervisor, start it again yourself.",
  });
  setTimeout(() => process.kill(process.pid, "SIGTERM"), 500).unref();
});

// --- Aliases for frontend API client compatibility -------------------------
router.get("/session", (req, res) => {
  res.json({
    success: true,
    status: sessionState(),
    session: sessionState(),
    qr: session?.qr ?? null,
    pairingCode: session?.pairingCode ?? null,
  });
});

router.post("/session/start", (req, res, next) => {
  req.url = "/bot/session/start";
  router.handle(req, res, next);
});

router.post("/session/reconnect", (req, res, next) => {
  req.url = "/bot/session/reconnect";
  router.handle(req, res, next);
});

router.post("/session/stop", (req, res, next) => {
  req.url = "/bot/session/stop";
  router.handle(req, res, next);
});

router.post("/session/unlink", (req, res, next) => {
  req.url = "/bot/logout";
  router.handle(req, res, next);
});

router.post("/session/restart", (req, res, next) => {
  req.url = "/bot/restart";
  router.handle(req, res, next);
});

// --- Connected account profile ---------------------------------------------
// Opening Connection may read only the connected account's own profile. The
// service bounds, caches and context-guards every lookup; nothing here accepts
// a JID or a URL from the browser.
router.get(
  "/account/profile",
  asyncRoute(async (_req, res) => {
    res.json({ success: true, profile: await accountProfile.get() });
  }),
);

router.post(
  "/account/profile/refresh",
  asyncRoute(async (_req, res) => {
    res.json({ success: true, profile: await accountProfile.refresh() });
  }),
);

// The revision is opaque and bound to the current cache entry. An unknown,
// expired or previous-account token is a plain 404 with no network.
router.get(
  "/account/photo",
  asyncRoute(async (req, res) => {
    const revision = typeof req.query.revision === "string" ? req.query.revision : "";
    const picture = revision ? await accountProfile.photo(revision) : null;
    if (!picture) return res.sendStatus(404);
    res.set("X-Content-Type-Options", "nosniff");
    res.type(picture.mime).send(picture.bytes);
  }),
);

// ===========================================================================
// Keyword auto-delete
// ===========================================================================

function autoDeleteFail(res, error, label) {
  if (error?.status === 400 || error?.status === 404 || error?.name === "AutoDeleteError") {
    return res.status(error.status || 400).json({ success: false, error: error.message });
  }
  return fail(res, error, label);
}

router.get("/auto-delete/rules", (_req, res) => {
  try {
    res.json({ success: true, rules: autoDelete.listRules() });
  } catch (error) {
    autoDeleteFail(res, error, "Error listing auto-delete rules");
  }
});

router.post("/auto-delete/rules", (req, res) => {
  try {
    const rule = autoDelete.createRule(req.body || {});
    res.json({ success: true, rule });
  } catch (error) {
    autoDeleteFail(res, error, "Error creating an auto-delete rule");
  }
});

router.patch("/auto-delete/rules/:id", (req, res) => {
  try {
    const rule = autoDelete.updateRule(req.params.id, req.body || {});
    res.json({ success: true, rule });
  } catch (error) {
    autoDeleteFail(res, error, "Error updating an auto-delete rule");
  }
});

router.delete("/auto-delete/rules/:id", (req, res) => {
  try {
    autoDelete.deleteRule(req.params.id);
    res.json({ success: true });
  } catch (error) {
    autoDeleteFail(res, error, "Error deleting an auto-delete rule");
  }
});

router.post("/auto-delete/rules/:id/reset", (req, res) => {
  try {
    const rule = autoDelete.resetCounter(req.params.id);
    res.json({ success: true, rule });
  } catch (error) {
    autoDeleteFail(res, error, "Error resetting an auto-delete counter");
  }
});

router.get("/auto-delete/log", (req, res) => {
  try {
    const { log, total } = autoDelete.listLog({
      ruleId: req.query.ruleId,
      limit: req.query.limit,
      offset: req.query.offset,
    });
    res.json({ success: true, log, total });
  } catch (error) {
    autoDeleteFail(res, error, "Error listing auto-delete copies");
  }
});

router.delete("/auto-delete/log", (req, res) => {
  try {
    const cleared = autoDelete.clearLog(req.query.ruleId);
    res.json({ success: true, cleared });
  } catch (error) {
    autoDeleteFail(res, error, "Error clearing auto-delete copies");
  }
});

// ===========================================================================
// Crash reports — local, and sent only when the operator presses Send
// ===========================================================================

// Every pending report, as the exact upload object (plus the local status), and
// the last 20 ids that went out. Listing sweeps expired reports first.
router.get("/crash-reports", (_req, res) => {
  try {
    const { reports, sent } = crashReports.list();
    res.json({ success: true, reports, sent });
  } catch (error) {
    fail(res, error, "Error listing crash reports");
  }
});

// The panel's own error hooks post here. Rate-limited because a render loop can
// fire many times a second; the report itself is stored, nothing is sent.
router.post("/crash-reports", (req, res) => {
  const retryAfter = crashReports.crashReportRetryAfter();
  if (retryAfter) {
    res.set("Retry-After", String(retryAfter));
    return res.status(429).json({
      success: false,
      error: "Too many crash reports for now. Try again in a little while.",
    });
  }
  crashReports.recordCrashReportAttempt();
  try {
    const report = crashReports.createReport(req.body || {});
    res.json({ success: true, id: report.id });
  } catch (error) {
    if (error?.status === 400) return badRequest(res, error.message);
    fail(res, error, "Error storing a crash report");
  }
});

// One report out, by an explicit operator action. It never retries by itself.
router.post(
  "/crash-reports/:id/send",
  asyncRoute(async (req, res) => {
    const result = await crashReports.sendReport(req.params.id, req.body?.debugLogId);
    if (!result.ok) {
      return res.status(result.status || 502).json({ success: false, error: result.error });
    }
    res.json({ success: true });
  }),
);

router.delete("/crash-reports/:id", (req, res) => {
  if (!crashReports.deleteReport(req.params.id)) {
    return res.status(404).json({ success: false, error: "Crash report not found" });
  }
  res.json({ success: true });
});

router.delete("/crash-reports", (_req, res) => {
  try {
    res.json({ success: true, removed: crashReports.deleteAllReports() });
  } catch (error) {
    fail(res, error, "Error deleting crash reports");
  }
});

export default router;
