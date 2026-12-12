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

module.exports = { unwrapMessage, visibleText, mediaType, pickMedia, quotedOf, soundOf };
