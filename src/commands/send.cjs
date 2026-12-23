// Re-sends content into the current chat. Built for statuses (stories): reply
// to one with !send and the bot re-posts it here, so a photo that lives 24
// hours on the status ring stays in the chat. Works on any replied message —
// photo, video, voice note, sticker, document or plain text.
//
// No storage is involved: the reply's quotedMessage carries the full media
// metadata (url, mediaKey, directPath), which is enough to download and
// decrypt it again — nothing is cached and nothing is archived.
const { downloadContentFromMessage } = require("@whiskeysockets/baileys");
const { downloadMedia, assertWhatsAppMediaUrl } = require("../utils/geminiMedia.cjs");
const { prepareMediaDownloadOptions, mediaDownloadOptions } = require("../utils/mediaTransport.cjs");
const { visibleText, pickMedia, quotedOf } = require("../utils/messageContent.cjs");
const { createStatus } = require("../utils/statusMessage.cjs");
const logger = require("../utils/logger.cjs");
const { t } = require("../utils/i18n.cjs");

// The media URL a forged message would make the bot fetch.
function mediaUrlOf(target) {
  return target?.media?.url || null;
}

// Download the target's media with the WhatsApp media boundary: the URL is
// validated and its answers pinned on this host before the proxy transport
// is used, so a short-TTL or split-horizon answer cannot connect the proxy
// somewhere the validation never saw (security audit F-5703e4556a).
async function downloadTargetMedia(target) {
  const url = mediaUrlOf(target);
  const pinned = await prepareMediaDownloadOptions(url);
  return downloadMedia(downloadContentFromMessage, target.media, target.type, {
    options: mediaDownloadOptions(pinned),
  });
}

module.exports = {
  name: "send",
  chat: "all",

  async execute(sock, msg) {
    const chatId = msg.key.remoteJid;
    const quoted = quotedOf(msg);

    // Media attached to the command itself counts too — "send this" with a
    // caption works like a reply does.
    const target = pickMedia(msg.message) || (quoted ? pickMedia(quoted) : null);

    if (!target) {
      const quotedText = quoted ? visibleText(quoted) : "";
      if (quotedText) {
        return await sock.sendMessage(chatId, { text: quotedText });
      }
      return await sock.sendMessage(chatId, {
        text: t("bot.core.send.replyHint"),
      });
    }

    const status = await createStatus(sock, chatId, t("bot.core.send.sending"), {
      replyTo: msg,
      phase: "downloading",
    });

    try {
      const media = target.media;
      // A forged message can point url/directPath at an attacker host; the
      // fetch boundary refuses anything that is not a WhatsApp CDN endpoint
      // before a single byte leaves the bot (security audit F-6178f9de16).
      assertWhatsAppMediaUrl(media);
      const buffer = await downloadTargetMedia(target);
      const { mimetype, caption } = media;

      let content;
      if (target.type === "image") {
        content = {
          image: buffer,
          ...(caption ? { caption } : {}),
          ...(mimetype ? { mimetype } : {}),
        };
      } else if (target.type === "video") {
        content = {
          video: buffer,
          ...(caption ? { caption } : {}),
          ...(mimetype ? { mimetype } : {}),
          ...(media.gifPlayback ? { gifPlayback: true } : {}),
        };
      } else if (target.type === "audio") {
        content = { audio: buffer, ...(mimetype ? { mimetype } : {}), ptt: !!media.ptt };
      } else if (target.type === "sticker") {
        content = { sticker: buffer, ...(mimetype ? { mimetype } : {}) };
      } else {
        content = {
          document: buffer,
          ...(mimetype ? { mimetype } : {}),
          ...(media.fileName ? { fileName: media.fileName } : {}),
          ...(caption ? { caption } : {}),
        };
      }

      await sock.sendMessage(chatId, content);
      // The media is the answer — the status line goes away.
      await status.remove();
    } catch (error) {
      logger.error({ err: error, command: "send" }, "Failed to re-send replied media");
      await status.fail(
        error,
        t("bot.core.send.resendFailed"),
      );
    }
  },
};
