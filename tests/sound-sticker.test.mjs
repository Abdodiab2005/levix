// Native WhatsApp sound stickers: audioStickerMessage (field 134) wrapping a
// stickerMessage whose audioMessage (field 26) is a separately uploaded audio.
// Nothing here touches WhatsApp: the socket is a fake that records the relay.

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { equal, finish, ok, require, section, useTempDataDir } from "./harness.mjs";

const dataDir = useTempDataDir("levix-sound-sticker");
const bin = require("ffmpeg-static");
const { proto } = await import("@whiskeysockets/baileys");
const { sendSoundSticker } = await import("../src/core/soundSticker.js");
const sound = require("./src/stickers/sound.cjs");
const webp = require("./src/stickers/webp.cjs");
const messageContent = require("./src/utils/messageContent.cjs");
const { MAX_BYTES } = { MAX_BYTES: 950 * 1024 };

function make(name, args) {
  const file = join(dataDir, name);
  const out = spawnSync(bin, ["-hide_banner", "-loglevel", "error", "-y", ...args, file]);
  if (out.status !== 0) throw new Error(`${name}: ${out.stderr}`);
  return readFileSync(file);
}

const audio = make("a.ogg", [
  "-f",
  "lavfi",
  "-i",
  "sine=frequency=440:duration=2",
  "-ac",
  "1",
  "-ar",
  "48000",
  "-c:a",
  "libopus",
  "-b:a",
  "32k",
]);
const picture = make("a.webp", [
  "-f",
  "lavfi",
  "-i",
  "testsrc=size=512x512:rate=10:duration=2",
  "-c:v",
  "libwebp",
  "-loop",
  "0",
]);

section("the audio length comes from the Ogg pages");
const seconds = sound.oggSeconds(audio);
ok("a 2 second clip reads as about 2 seconds", seconds > 1.8 && seconds < 2.2, String(seconds));
equal("garbage reads as 0", sound.oggSeconds(Buffer.from("nope")), 0);

section("the content names the hash of the audio");
const content = sound.soundContent(picture, audio, { packName: "Pack", publisher: "Levix" });
const spec = content.soundSticker;
const meta = webp.readMetadata(spec.sticker);
equal(
  "sound-sha256 is the base64 SHA-256 of the Ogg",
  meta["sound-sha256"],
  createHash("sha256").update(audio).digest("base64"),
);
equal("the pack name survives", meta["sticker-pack-name"], "Pack");
ok(
  "the sticker is animated",
  spec.isAnimated === true && spec.width === 512 && spec.height === 512,
);
ok(
  "a plain sticker has no sound hash",
  !webp.readMetadata(webp.metadata(picture, { packName: "P", publisher: "L" }))["sound-sha256"],
);

section("the relayed message has the wire shape of a sound sticker");
const uploads = [];
let relayed = null;
const sock = {
  user: { id: "201000000000:1@s.whatsapp.net" },
  waUploadToServer: async (stream, options) => {
    uploads.push(options?.mediaType);
    return { mediaUrl: "https://mmg.whatsapp.net/x", directPath: "/v/x", handle: "h" };
  },
  relayMessage: async (jid, message, options) => {
    relayed = { jid, message, options };
  },
};
const sent = await sendSoundSticker(sock, "201111111111@s.whatsapp.net", spec, {
  messageId: "3EB0AAAAAAAAAAAAAAAA",
});
ok("the message was relayed to the chat", relayed?.jid === "201111111111@s.whatsapp.net");
equal("with the id we registered", relayed.options.messageId, "3EB0AAAAAAAAAAAAAAAA");
equal("the key carries that id", sent.key.id, "3EB0AAAAAAAAAAAAAAAA");
equal("two uploads: the picture and the audio", uploads.length, 2);
equal(
  "the only top-level field is audioStickerMessage",
  Object.keys(relayed.message).join(),
  "audioStickerMessage",
);
const decoded = proto.Message.decode(
  proto.Message.encode(proto.Message.create(relayed.message)).finish(),
);
const inner = decoded.audioStickerMessage.message.stickerMessage;
ok("the sticker survives protobuf round trip", Boolean(inner) && inner.isAnimated === true);
equal("premium is 0", inner.premium, 0);
equal("the emoji is the speaker", inner.emojis, "🔊");
equal(
  "the audio mimetype carries the codec",
  inner.audioMessage.mimetype,
  "audio/ogg; codecs=opus",
);
ok("it is not a voice note", inner.audioMessage.ptt === false);
ok(
  "it has its own media key and path",
  inner.audioMessage.mediaKey?.length === 32 && inner.audioMessage.directPath === "/v/x",
);
ok("its length is set", inner.audioMessage.seconds >= 1 && inner.audioMessage.seconds <= 3);
ok("the audio is within the size WhatsApp accepts", audio.length < MAX_BYTES);

section("sendMessage routes it through the outbound savers");
const { withOutboundSavers } = await import("../src/core/socket.js");
const { isOutboundId } = await import("../src/utils/recentMessageCache.esm.js");
relayed = null;
let plainSends = 0;
const wrapped = withOutboundSavers({
  ...sock,
  sendMessage: async () => {
    plainSends += 1;
    return { key: null };
  },
});
const viaSocket = await wrapped.sendMessage("201111111111@s.whatsapp.net", content);
equal("Baileys' own sendMessage is not used", plainSends, 0);
ok("the sound sticker was relayed", Boolean(relayed?.message.audioStickerMessage));
ok("its id is registered as ours before the echo", isOutboundId(viaSocket.key.id));
let aborted = false;
relayed = null;
try {
  await wrapped.sendMessage("201111111111@s.whatsapp.net", content, {
    signal: AbortSignal.abort(),
  });
} catch {
  aborted = true;
}
ok("a cancelled send relays nothing", aborted && relayed === null);

section("it refuses a sticker without audio");
let refused = false;
try {
  await sendSoundSticker(sock, "x@s.whatsapp.net", { sticker: picture, audio: Buffer.alloc(0) });
} catch {
  refused = true;
}
ok("an empty audio is an error", refused);

section("a received sound sticker is unwrapped, and its audio found");
const received = { audioStickerMessage: { message: { stickerMessage: inner } } };
const picked = messageContent.pickMedia(received);
equal("it reads as a sticker", picked?.type, "sticker");
ok("its audio is reachable", messageContent.soundOf(picked)?.directPath === "/v/x");
equal(
  "a plain sticker has no sound",
  messageContent.soundOf(messageContent.pickMedia({ stickerMessage: {} })),
  null,
);
equal(
  "a reply quoting a sound sticker finds it",
  messageContent.pickMedia(
    messageContent.quotedOf({
      message: { extendedTextMessage: { contextInfo: { quotedMessage: received } } },
    }),
  )?.type,
  "sticker",
);

finish();
