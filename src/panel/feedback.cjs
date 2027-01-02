// The operator's line to the developer.
//
// Google Play expects an app to offer a working way to reach its developer, and
// a self-hosted bot has nowhere local to put one: the panel runs on the phone
// that reports the problem. So the panel posts to /dashboard/api/feedback, and
// this file forwards it — from the server, not the browser — to
// POST /api/feedback on levix.leviro.net, which delivers it as a Telegram
// message to the developer (levix-ui: src/app/api/feedback/route.ts).
//
// Forwarding server-side is the point: the panel's page never talks to the
// website, so no cross-origin request is made from a browser holding a panel
// session, and the request carries the bot's own version and platform rather
// than whatever a page claims.
//
// Nothing is sent unless the operator presses Send, and nothing about WhatsApp
// — no message, chat, contact, credential or key — is ever attached. What goes
// out is exactly the four fields below, an optional file the operator picked
// themselves, and the runtime facts in describeRuntime().

const fs = require("node:fs");
const logger = require("../utils/logger.cjs");
const settings = require("../config/settings.cjs");
const { buildDiagnostics } = require("../diagnostics/device.cjs");
const {
  readDebugTail,
  readDebugSnapshot,
  storeDebugSnapshot,
} = require("../diagnostics/debugLog.cjs");

const DEFAULT_ENDPOINT = "https://levix.leviro.net/api/feedback";

/** Matches the topics the website's own form offers. */
const TOPICS = Object.freeze(["bug", "idea", "question", "praise", "other"]);

const MESSAGE_MIN = 10;
const MESSAGE_MAX = 2000;
const CONTACT_MAX = 200;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const PHONE_CHARS_RE = /^\+?[\d\s().-]+$/;
// One screenshot or log file rides along as multipart; the receiving end
// forwards it to Telegram as a document, whose own bot-API cap is 50 MB.
const ATTACHMENT_MAX = 20 * 1024 * 1024;

// One operator, pressing a button. This only exists so a stuck retry loop in a
// browser tab cannot turn into a flood the receiving end has to absorb.
const THROTTLE_MAX = 5;
const THROTTLE_WINDOW_MS = 60 * 60 * 1000;
let attempts = [];

/** Seconds to wait, or 0 when a submission is allowed right now. */
function feedbackRetryAfter() {
  const now = Date.now();
  attempts = attempts.filter((at) => now - at < THROTTLE_WINDOW_MS);
  if (attempts.length < THROTTLE_MAX) return 0;
  return Math.max(1, Math.ceil((attempts[0] + THROTTLE_WINDOW_MS - now) / 1000));
}

function recordAttempt() {
  attempts.push(Date.now());
}

/**
 * Control characters would mangle the message on the way out; tabs and line
 * breaks are the exception, because a paragraph the operator typed is content.
 * Written as a scan rather than a regex — a control character inside a
 * character class is exactly what the linter rejects, with good reason.
 */
function stripControl(value) {
  let out = "";
  for (const char of value) {
    const code = char.codePointAt(0);
    const control = code < 0x20 || code === 0x7f;
    if (!control || char === "\n" || char === "\r" || char === "\t") out += char;
  }
  return out;
}

function clean(value, max) {
  return stripControl(String(value ?? ""))
    .trim()
    .slice(0, max);
}

/**
 * Accept an email address or a phone number (7 to 15 digits, optional leading
 * '+' and common separators). Anything else is refused.
 */
function isValidContact(value) {
  const text = clean(value, CONTACT_MAX);
  if (!text) return false;
  if (text.includes("@")) {
    if (text.includes("..")) return false;
    const at = text.indexOf("@");
    if (at < 1 || at > 64 || text.indexOf("@", at + 1) !== -1) return false;
    return EMAIL_RE.test(text);
  }
  if (!PHONE_CHARS_RE.test(text)) return false;
  const digits = text.replace(/\D/g, "");
  return digits.length >= 7 && digits.length <= 15;
}

/**
 * Check what the panel sent.
 *
 * The remote receiver (levix-ui: src/app/api/feedback/route.ts) requires a
 * message of at least MESSAGE_MIN characters, so message remains required here.
 * Whenever a message is sent, a validated phone number or email address is
 * required so the developer can follow up.
 *
 * @param {object} body
 * @returns {{ ok: true, value: object } | { ok: false, error: string, code?: string }}
 */
function validateFeedback(body) {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return { ok: false, error: "Expected a feedback object" };
  }

  const message = clean(body.message, MESSAGE_MAX);
  if (message.length < MESSAGE_MIN) {
    return { ok: false, error: `Write at least ${MESSAGE_MIN} characters` };
  }

  const topicRaw = clean(body.topic, 20);
  const topic = TOPICS.includes(topicRaw) ? topicRaw : "other";

  let rating = null;
  if (body.rating !== undefined && body.rating !== null && body.rating !== "") {
    const value = Number(body.rating);
    if (!Number.isInteger(value) || value < 1 || value > 5) {
      return { ok: false, error: "Rating must be a whole number from 1 to 5" };
    }
    rating = value;
  }

  const contact = clean(body.contact, CONTACT_MAX) || null;
  if (message.length > 0) {
    if (!contact) {
      return {
        ok: false,
        code: "FEEDBACK_CONTACT_REQUIRED",
        error: "Enter a phone number or email address",
      };
    }
    if (!isValidContact(contact)) {
      return {
        ok: false,
        code: "FEEDBACK_CONTACT_INVALID",
        error: "Enter a valid phone number or email address",
      };
    }
  }

  return { ok: true, value: { message, topic, rating, contact } };
}

/** Where this copy of Levix is running — the part a bug report cannot do without. */
function describeRuntime() {
  let platform = `node-${process.platform}`;
  if (process.env.LEVIX_ANDROID === "1") platform = "android";
  else if (isDocker()) platform = "docker";
  else if (isPackaged()) platform = `sea-${process.platform}`;

  let version = "unknown";
  try {
    version = require("../../package.json").version || "unknown";
  } catch {
    // A packaged build without a readable manifest still sends the rest.
  }

  let locale = null;
  try {
    locale = settings.get("bot_language") || null;
  } catch {
    // The database may not be open yet; the field is optional.
  }

  return { version, platform, locale };
}

function isDocker() {
  try {
    return fs.existsSync("/.dockerenv");
  } catch {
    return false;
  }
}

function isPackaged() {
  try {
    return require("node:sea").isSea() === true;
  } catch {
    return false;
  }
}

/** The receiving end's own wording is fine to show; its length is not. */
function safeRemoteError(value) {
  const text = clean(value, 200);
  return text || null;
}

/**
 * The preview's diagnostics object plus the debug tail it is showing, frozen
 * under `debugLogId`. Send does not call this: it redeems that id.
 *
 * @param {unknown} diagnosticsClient
 * @returns {{ diagnostics: Record<string, unknown>, debugLog: string, debugLogId: string }}
 */
function buildDiagnosticsAttachment(diagnosticsClient) {
  let debugLog = "";
  try {
    debugLog = readDebugTail();
  } catch {
    debugLog = "";
  }
  return {
    diagnostics: buildDiagnostics(diagnosticsClient),
    debugLog,
    debugLogId: storeDebugSnapshot(debugLog),
  };
}

/**
 * Forward one validated submission. An attachment (already size-checked by
 * the route) turns the forward into multipart: the fields travel as a JSON
 * "payload" part and the file as "file", and the endpoint delivers it to
 * Telegram as a document instead of a message.
 *
 * `diagnosticsClient` is the raw section 1 client object, present only when the
 * operator ticked the diagnostics box. When present the envelope gets
 * `diagnostics`. `debugLog` is added only when `debugLogId` still names the
 * snapshot the preview stored — a missing or expired id attaches no debug log,
 * never a fresh unread one. When diagnostics were not requested the envelope
 * has neither key.
 *
 * @param {{ message: string, topic: string, rating: number|null, contact: string|null }} feedback
 * @param {{ buffer: Buffer, name: string, type: string, size: number } | null} attachment
 * @param {object} [diagnosticsClient]
 * @param {unknown} [debugLogId]
 * @returns {Promise<{ ok: true } | { ok: false, status: number, error: string }>}
 */
async function submitFeedback(
  feedback,
  attachment = null,
  diagnosticsClient = undefined,
  debugLogId = undefined,
) {
  const endpoint = process.env.LEVIX_FEEDBACK_URL || DEFAULT_ENDPOINT;
  const runtime = describeRuntime();

  recordAttempt();

  const envelope = {
    ...feedback,
    source: "panel",
    app: { version: runtime.version, platform: runtime.platform, locale: runtime.locale },
  };

  if (diagnosticsClient !== undefined && diagnosticsClient !== null) {
    envelope.diagnostics = buildDiagnostics(diagnosticsClient);
    const debugLog = readDebugSnapshot(debugLogId);
    if (typeof debugLog === "string") envelope.debugLog = debugLog;
  }

  let response;
  let data = null;
  try {
    let body;
    const headers = {
      "User-Agent": `Levix/${runtime.version} (${runtime.platform})`,
    };
    const hasFile =
      attachment && Buffer.isBuffer(attachment.buffer) && attachment.buffer.length > 0;
    if (hasFile) {
      const form = new FormData();
      form.set("payload", JSON.stringify(envelope));
      form.set(
        "file",
        new Blob([attachment.buffer], {
          type: attachment.type || "application/octet-stream",
        }),
        attachment.name || "attachment",
      );
      body = form;
    } else {
      headers["Content-Type"] = "application/json";
      body = JSON.stringify(envelope);
    }
    response = await fetch(endpoint, {
      method: "POST",
      headers,
      body,
      // Room for a 20 MB attachment on a slow uplink, not for a hang.
      signal: AbortSignal.timeout(120000),
    });
    data = await response.json().catch(() => null);
  } catch (error) {
    logger.warn({ err: error }, "[feedback] Could not reach the feedback endpoint");
    return {
      ok: false,
      status: 502,
      error: "Could not reach the Levix server. Check the bot's internet connection and try again.",
    };
  }

  if (response.ok && data?.ok) {
    logger.info(`[feedback] Sent (${feedback.topic}) from ${runtime.platform}`);
    return { ok: true };
  }

  const remote = safeRemoteError(data?.error);
  logger.warn(
    `[feedback] The endpoint refused the submission (HTTP ${response.status})${remote ? `: ${remote}` : ""}`,
  );

  if (response.status === 429) {
    return {
      ok: false,
      status: 429,
      error: remote || "Too many submissions for now. Try again in a little while.",
    };
  }
  if (response.status === 503) {
    return {
      ok: false,
      status: 503,
      error: "Feedback delivery is not switched on yet. Please use GitHub issues for now.",
    };
  }
  return {
    ok: false,
    status: 502,
    error: remote || "The feedback service refused the message. Please try again later.",
  };
}

module.exports = {
  TOPICS,
  MESSAGE_MIN,
  MESSAGE_MAX,
  CONTACT_MAX,
  ATTACHMENT_MAX,
  isValidContact,
  validateFeedback,
  describeRuntime,
  feedbackRetryAfter,
  buildDiagnosticsAttachment,
  submitFeedback,
};
