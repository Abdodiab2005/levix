import { cleanMessage, makeEventBuffer } from "@whiskeysockets/baileys";
import { equal, finish, ok, require, section, useTempDataDir } from "./harness.mjs";

useTempDataDir("levix-message-batch");
const logger = require("./src/utils/logger.cjs");
const settings = require("./src/config/settings.cjs");
const store = require("./src/db/store.cjs");
const { loadCommands } = await import("../src/handlers/command.handler.js");
const { handleIncomingMessage } = await import("../src/handlers/message.handler.js");
await loadCommands();
settings.set("bot_language", "en");
settings.set("bot_min_delay_ms", 0);
settings.set("bot_max_delay_ms", 0);

const CHAT = "201000000001@s.whatsapp.net";
const BOT = "201000000002@s.whatsapp.net";
const BOT_LID = "201000000003@lid";

function ping(id, remoteJid = CHAT) {
  return {
    key: { remoteJid, id, fromMe: false },
    message: { conversation: "!ping" },
    messageTimestamp: Math.floor(Date.now() / 1000),
  };
}

function reaction(id) {
  const msg = {
    key: { remoteJid: CHAT.replace("@", ":3@"), id, fromMe: false },
    message: {
      reactionMessage: {
        key: { remoteJid: BOT, id: "bot-original", fromMe: false },
        text: "👍",
        senderTimestampMs: Date.now(),
      },
    },
    messageTimestamp: Math.floor(Date.now() / 1000),
  };
  cleanMessage(msg, BOT, BOT_LID);
  return msg;
}

function socket(onSend = () => {}) {
  const sent = [];
  return {
    user: { id: BOT, lid: BOT_LID },
    sent,
    async sendMessage(jid, content, options) {
      sent.push({ jid, content, options });
      const id = `reply-${sent.length}`;
      await onSend(options?.quoted?.key?.id);
      return { key: { remoteJid: jid, id, fromMe: true } };
    },
  };
}

async function deliver(sock, type, messages) {
  const ev = makeEventBuffer(logger);
  const deliveries = [];
  ev.on("messages.upsert", (payload) => {
    deliveries.push(handleIncomingMessage(sock, payload));
  });
  ev.buffer();
  for (const msg of messages) ev.emit("messages.upsert", { type, messages: [msg] });
  ev.flush();
  equal("Baileys consolidated the upserts into one batch", deliveries.length, 1);
  await Promise.all(deliveries);
}

const replyIds = (sock) => sock.sent.map(({ options }) => options?.quoted?.key?.id).join(",");

section("Encrypted reaction stanzas stay out of ordinary message processing");
{
  const sock = socket();
  const chat = "201000000044@s.whatsapp.net";
  const msg = ping("encrypted-reaction", chat);
  msg.message = { encReactionMessage: { targetMessageKey: { id: "target" } } };
  await deliver(sock, "notify", [msg]);
  equal("no sender metadata written", store.getUserMetadata(chat), null);
  equal("no normal reply", sock.sent.length, 0);
}

section("A1: a reaction before a command does not hide it");
{
  const sock = socket();
  await deliver(sock, "notify", [reaction("reaction-first"), ping("ping-after-reaction")]);
  equal("only the ping is answered", replyIds(sock), "ping-after-reaction");
  ok("ping text", sock.sent[0]?.content.text.startsWith("Pong!"));
}

section("A1: commands on either side of a reaction reply in order");
{
  let release;
  const holdFirst = new Promise((resolve) => {
    release = resolve;
  });
  const sock = socket((id) => (id === "ping-a" ? holdFirst : undefined));
  const handling = deliver(sock, "notify", [
    ping("ping-a"),
    reaction("reaction-middle"),
    ping("ping-b"),
  ]);
  await new Promise((resolve) => setImmediate(resolve));
  equal("only A has started sending while its reply is pending", replyIds(sock), "ping-a");
  release();
  await handling;
  equal("the two replies quote A then B", replyIds(sock), "ping-a,ping-b");
}

section("A1: malformed content is logged and the next message runs");
{
  const sock = socket();
  const malformed = ping("malformed");
  delete malformed.key.remoteJid;
  const errors = [];
  const originalError = logger.error;
  logger.error = (...args) => errors.push(args);
  try {
    await deliver(sock, "notify", [malformed, ping("ping-after-malformed")]);
  } finally {
    logger.error = originalError;
  }
  equal("the valid message replied", replyIds(sock), "ping-after-malformed");
  const failure = errors.find(([, message]) => message === "Error handling incoming message");
  ok("failure logged with only an error field", failure?.[0]?.err instanceof Error);
  equal("log context contains no message fields", Object.keys(failure?.[0] ?? {}).join(), "err");
}

section("A1: append history is ignored");
{
  const sock = socket();
  await deliver(sock, "append", [reaction("reaction-first"), ping("ping-after-reaction")]);
  equal("no sends from history", sock.sent.length, 0);
}

section("A1: session readiness holds every command in the batch");
{
  const sock = socket();
  sock[Symbol.for("levix.runtimeReady")] = false;
  await deliver(sock, "notify", [ping("held-a"), reaction("reaction-held"), ping("held-b")]);
  equal("no command replied before readiness", sock.sent.length, 0);
}

section("A1: the batch keeps the account epoch from entry");
{
  const otherChat = "201000000004@s.whatsapp.net";
  const epoch = store.accountEpoch();
  const sock = socket((id) => {
    if (id === "ping-before-unlink") store.advanceAccountEpoch();
  });
  await deliver(sock, "notify", [ping("ping-before-unlink"), ping("ping-after-unlink", otherChat)]);
  equal("the account changed during A's reply", store.accountEpoch(), epoch + 1);
  equal("only A replied", replyIds(sock), "ping-before-unlink");
  equal("B did not write metadata to the new account", store.getUserMetadata(otherChat), null);
}

section("A1: a socket that stops being live cuts the batch short");
{
  const otherChat = "201000000005@s.whatsapp.net";
  let live = true;
  const sock = socket(() => {
    live = false;
  });
  sock[Symbol.for("levix.socketLive")] = () => live;
  await deliver(sock, "notify", [ping("ping-before-close"), ping("ping-after-close", otherChat)]);
  equal("only the first command replied", replyIds(sock), "ping-before-close");
  equal("the second command did not write metadata", store.getUserMetadata(otherChat), null);
}

finish();
