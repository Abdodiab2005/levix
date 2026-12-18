// Unwrap WhatsApp envelopes the same way command routing already does for
// captions: view-once / ephemeral / document-caption / SKDM-first.

function unwrapMessage(message) {
  let inner = message || {};
  for (let i = 0; i < 6; i++) {
    if (inner.viewOnceMessage?.message) inner = inner.viewOnceMessage.message;
    else if (inner.viewOnceMessageV2?.message) inner = inner.viewOnceMessageV2.message;
    else if (inner.viewOnceMessageV2Extension?.message)
      inner = inner.viewOnceMessageV2Extension.message;
    else if (inner.ephemeralMessage?.message) inner = inner.ephemeralMessage.message;
    else if (inner.documentWithCaptionMessage?.message)
      inner = inner.documentWithCaptionMessage.message;
    else if (inner.editedMessage?.message) inner = inner.editedMessage.message;
    // A sound sticker: the sticker (with its audioMessage) sits one level down.
    else if (inner.audioStickerMessage?.message) inner = inner.audioStickerMessage.message;
    else break;
  }
  return inner;
}

const MAX_FORWARD_WALK_DEPTH = 6;

function isWalkableObject(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return (
    proto === Object.prototype ||
    proto === null ||
    typeof proto?.constructor?.decode === "function"
  );
}

function hasForwardOrigin(origin) {
  if (origin === undefined || origin === null) return false;
  if (typeof origin === "number") return Number.isFinite(origin) && origin !== 0;
  if (typeof origin === "string") {
    const normalized = origin.trim().toUpperCase();
    return normalized !== "" && normalized !== "UNKNOWN" && normalized !== "0";
  }
  return false;
}

function isForwardContext(context) {
  if (!isWalkableObject(context)) return false;
  return (
    context.isForwarded === true ||
    (typeof context.forwardingScore === "number" && context.forwardingScore > 0) ||
    Boolean(context.forwardedNewsletterMessageInfo) ||
    Boolean(context.forwardedAiBotMessageInfo) ||
    hasForwardOrigin(context.forwardOrigin)
  );
}

function isForwarded(message) {
  // Walk the delivered message tree up to depth 6; never inspect quotedMessage.
  const seen = new Set();
  function walk(node, depth) {
    if (depth > MAX_FORWARD_WALK_DEPTH || !isWalkableObject(node) || seen.has(node)) {
      return false;
    }
    seen.add(node);
    for (const [key, value] of Object.entries(node)) {
      if (key === "quotedMessage") continue;
      if (key === "contextInfo") {
        if (depth < MAX_FORWARD_WALK_DEPTH && isForwardContext(value)) return true;
        continue;
      }
      if (walk(value, depth + 1)) return true;
    }
    return false;
  }
  return walk(message, 0);
}

function visibleText(message) {
  const inner = unwrapMessage(message);
  return (
    inner.conversation ||
    inner.extendedTextMessage?.text ||
    inner.imageMessage?.caption ||
    inner.videoMessage?.caption ||
    inner.documentMessage?.caption ||
    ""
  );
}

const MEDIA_KEYS = [
  "imageMessage",
  "videoMessage",
  "stickerMessage",
  "audioMessage",
  "documentMessage",
];

function mediaType(message) {
  const inner = unwrapMessage(message);
  for (const key of MEDIA_KEYS) {
    if (inner[key]) return key.replace("Message", "").toLowerCase();
  }
  return "";
}

function pickMedia(message) {
  const inner = unwrapMessage(message);
  for (const type of ["sticker", "image", "video", "audio", "document"]) {
    const media = inner[`${type}Message`];
    if (media) return { media, type };
  }
  return null;
}

// The audio of a received sound sticker, or null for any other media.
function soundOf(target) {
  return target?.type === "sticker" && target.media?.audioMessage
    ? target.media.audioMessage
    : null;
}

function quotedOf(msg) {
  const inner = unwrapMessage(msg?.message);
  for (const key of [
    "extendedTextMessage",
    "imageMessage",
    "videoMessage",
    "audioMessage",
    "documentMessage",
  ]) {
    const quoted = inner[key]?.contextInfo?.quotedMessage;
    if (quoted) return quoted;
  }
  return null;
}

module.exports = { unwrapMessage, isForwarded, visibleText, mediaType, pickMedia, quotedOf, soundOf };
