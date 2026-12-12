// WhatsApp's native sound sticker: Message.audioStickerMessage (field 134) wraps
// a normal stickerMessage whose audioMessage (field 26) is a fully uploaded
// audio. Both files are uploaded and encrypted separately. Baileys has no
// content shortcut for it, so this builds the message and relays it.
export const SOUND_EMOJI = "🔊";
export const SOUND_MIMETYPE = "audio/ogg; codecs=opus";

/**
 * @param {object} sock    the raw Baileys socket
 * @param {string} jid     destination chat
 * @param {{ sticker: Buffer, audio: Buffer, seconds?: number, width?: number,
 *           height?: number, isAnimated?: boolean }} spec
 * @param {{ messageId?: string, quoted?: object, logger?: object }} [options]
 * @returns the generated message ({ key, message }) after it was relayed
 */
export async function sendSoundSticker(sock, jid, spec, options = {}) {
  const { sticker, audio } = spec || {};
  if (!Buffer.isBuffer(sticker) || !Buffer.isBuffer(audio) || !audio.length) {
    throw new Error("A sound sticker needs a WebP buffer and an Ogg/Opus buffer.");
  }
  // Loaded here so a test stub that only exports makeWASocket still loads
  // socket.js.
  const { generateWAMessage, prepareWAMessageMedia } = await import("@whiskeysockets/baileys");
  const upload = sock.waUploadToServer;
  const logger = options.logger || sock.logger;
  const userJid = sock.user?.id;

  const audioMedia = await prepareWAMessageMedia(
    {
      audio,
      mimetype: SOUND_MIMETYPE,
      ptt: false,
      ...(spec.seconds ? { seconds: Math.max(1, Math.round(spec.seconds)) } : {}),
    },
    { upload, logger, jid },
  );
  const full = await generateWAMessage(
    jid,
    {
      sticker,
      isAnimated: spec.isAnimated !== false,
      mimetype: "image/webp",
      ...(spec.width ? { width: spec.width } : {}),
      ...(spec.height ? { height: spec.height } : {}),
    },
    {
      userJid,
      upload,
      logger,
      messageId: options.messageId,
      ...(options.quoted ? { quoted: options.quoted } : {}),
    },
  );
  const inner = full.message.stickerMessage;
  if (!inner || !audioMedia.audioMessage) throw new Error("The sound sticker could not be built.");
  inner.premium = 0;
  inner.emojis = SOUND_EMOJI;
  inner.audioMessage = audioMedia.audioMessage;
  full.message = { audioStickerMessage: { message: { stickerMessage: inner } } };
  await sock.relayMessage(jid, full.message, { messageId: full.key.id });
  return full;
}
