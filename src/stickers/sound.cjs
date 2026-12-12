"use strict";

// What a native WhatsApp sound sticker needs beyond a plain sticker: the audio
// length, the hash that goes in the WebP EXIF, and the content object the
// socket sends (`{ soundSticker }`, see src/core/socket.js).

const { createHash } = require("node:crypto");
const webp = require("./webp.cjs");

// Ogg pages end with a granule position: samples at 48 kHz for Opus. The last
// page's value minus the pre-skip in the OpusHead is the playable length.
function oggSeconds(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 27) return 0;
  let preSkip = 0;
  const head = buffer.indexOf("OpusHead");
  if (head >= 0 && buffer.length >= head + 12) preSkip = buffer.readUInt16LE(head + 10);
  let granule = 0;
  let at = buffer.lastIndexOf("OggS");
  while (at >= 0) {
    if (at + 14 <= buffer.length) {
      const value = buffer.readBigUInt64LE(at + 6);
      if (value !== 0xffffffffffffffffn) {
        granule = Number(value);
        break;
      }
    }
    at = at > 0 ? buffer.lastIndexOf("OggS", at - 1) : -1;
  }
  return Math.max(0, (granule - preSkip) / 48000);
}

function soundSha256(audio) {
  return createHash("sha256").update(audio).digest("base64");
}

/**
 * The content the socket turns into an audioStickerMessage.
 * `webpBuffer` is the canonical sticker; pack metadata and the sound hash are
 * written here, so the caller passes the pack name and publisher.
 */
function soundContent(webpBuffer, audio, { packName, publisher, emojis = [] }) {
  const info = webp.parse(webpBuffer);
  return {
    soundSticker: {
      sticker: webp.metadata(webpBuffer, {
        packName,
        publisher,
        emojis,
        soundSha256: soundSha256(audio),
      }),
      audio,
      seconds: oggSeconds(audio),
      width: info.width,
      height: info.height,
      isAnimated: Boolean(info.animated),
    },
  };
}

module.exports = { oggSeconds, soundSha256, soundContent };
