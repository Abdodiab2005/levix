// The only bytes entering this test come from the simulated WhatsApp stream.
import { Readable } from "node:stream";
import { inspectPdf } from "@leviro/toolkit-pdf";
import { equal, finish, ok, require, section, useTempDataDir } from "./harness.mjs";
import { pdf } from "./pdf-fixture.mjs";

useTempDataDir("levix-pdf-command");
const settings = require("./src/config/settings.cjs");
const runtime = require("./src/config/runtime-config.cjs");
const { accountEpoch } = require("./src/db/store.cjs");
const { TTL_MS } = require("./src/capabilities/artifacts.cjs");
const { actorFromMessage } = require("./src/capabilities/actors.cjs");
const { LIMITS } = require("./src/capabilities/pdf.cjs");
await require("./src/utils/permissions.cjs").primePermissions();

const media = require("./src/utils/geminiMedia.cjs");
const downloadMedia = media.downloadMedia;
let downloads = 0;
let onDownload;
async function stream(document, kind) {
  downloads++;
  equal("Baileys decrypts as a document", kind, "document");
  await onDownload?.();
  return Readable.from([document.bytes]);
}
media.downloadMedia = (_fetch, ...args) => downloadMedia(stream, ...args);
const inputs = require("./src/capabilities/pdf-inputs.cjs");
const { handleCommand, loadCommands } = await import("../src/handlers/command.handler.js");
settings.set("bot_language", "en");
settings.set("bot_min_delay_ms", 0);
settings.set("bot_max_delay_ms", 0);
await loadCommands();

const BOT = "201070000099@s.whatsapp.net";
const USER = "201070000001@s.whatsapp.net";
const OTHER = "201070000002@s.whatsapp.net";
const GROUP = "120363700000001@g.us";
const sent = [];
let beforeSend;
let afterSend;
const sock = {
  user: { id: BOT },
  async groupMetadata(id) {
    return { id, announce: false, participants: [BOT, USER, OTHER].map((id) => ({ id })) };
  },
  async sendMessage(chat, content, options) {
    if (content.document || options?.deliveryGuard) {
      await beforeSend?.(content);
      await options.deliveryGuard.refresh();
      options.deliveryGuard.assert();
    }
    sent.push({ chat, content, options });
    if (content.document) await afterSend?.();
    return { key: { remoteJid: chat, id: `sent-${sent.length}` } };
  },
};
const files = () => sent.filter((s) => s.content.document);
const lastText = () => sent.at(-1)?.content.text || "";
const document = (bytes) => ({
  bytes,
  mimetype: "application/pdf",
  fileLength: bytes.length,
  url: "https://mmg.whatsapp.net/files",
});
const first = document(await pdf(2, 410));
const last = document(await pdf(1, 200));
let id = 0;
function message(text, { chat = USER, user = USER, attached, quote, remoteJid } = {}) {
  const key = { remoteJid: chat, id: `msg-${++id}`, fromMe: false };
  if (chat.endsWith("@g.us")) key.participant = user;
  const message = attached
    ? {
        documentWithCaptionMessage: {
          message: { documentMessage: { ...attached, caption: text } },
        },
      }
    : quote
      ? { extendedTextMessage: { text, contextInfo: { quotedMessage: quote, remoteJid } } }
      : { conversation: text };
  return { key, message };
}
function run(action, opts) {
  const text = `${runtime.getPrefix()}pdf ${action}`;
  return handleCommand(sock, message(text, opts), text);
}
const ctx = (opts) => ({
  actor: actorFromMessage(message("!pdf merge", opts), sock),
  chat: opts?.chat || USER,
  sock,
  accountEpoch: accountEpoch(),
  source: "command",
});
const add = (file, overrides = {}) =>
  inputs.addSelected({ ...ctx(), document: file, ...overrides });

section("Only explicitly selected documents enter the queue");
await run("add");
await run("add", { quote: { viewOnceMessage: { message: { documentMessage: first } } } });
await run("add", { quote: { documentMessage: first }, remoteJid: OTHER });
await run("add", { attached: { ...first, mimetype: "image/png" } });
await run("add", { attached: { ...first, url: "https://example.org/file.pdf" } });
await run("add", { attached: { ...first, fileLength: LIMITS.maxFileBytes + 1 } });
equal("invalid selection or oversized metadata never downloads", downloads, 0);
ok(
  "size hint includes the current maximum",
  lastText().includes(String(LIMITS.maxFileBytes / 1048576)),
);
const bad = await add(document(Buffer.from("not a PDF")));
equal("MIME alone cannot select a document", bad.reason, "INVALID_INPUT");
const initial = downloads;
equal("stale epoch", (await add(first, { accountEpoch: accountEpoch() - 1 })).status, "stale");
equal("plain object is not an actor", (await add(first, { actor: { id: USER } })).status, "denied");
runtime.setEnabled("pdf", false);
equal("disabled before fetch", (await add(first)).status, "disabled");
runtime.setEnabled("pdf", true);
equal("no unauthorized download", downloads, initial);
onDownload = () => runtime.setPermission("pdf", "OWNER_ONLY");
equal("revocation during download", (await add(first)).status, "denied");
runtime.setPermission("pdf", null);
onDownload = undefined;
equal("revoked file not retained", (await add(first)).count, 1);
await run("clear");

section("The command preserves order and sends once, in the source chat");
const group = { chat: GROUP };
await run("add", { ...group, attached: first });
ok("caption selects the first file", lastText().includes("1"));
await run("add", { ...group, quote: { documentMessage: last } });
ok("a quoted file comes second", lastText().includes("2"));
await run("merge", { ...group, user: OTHER });
await run("clear", { ...group, user: OTHER });
await run("merge");
equal("another sender or chat cannot consume the selection", files().length, 0);
settings.set("reply_route_overrides", JSON.stringify({ commands: { pdf: "owner_private" } }));
await run("merge", group);
equal("one delivery", files().length, 1);
const result = files()[0];
equal("routing override cannot redirect the file", result?.chat, GROUP);
equal("media type", result?.content.mimetype, "application/pdf");
equal("safe name", result?.content.fileName, "merged.pdf");
if (result) {
  const output = await inspectPdf(result.content.document);
  equal("pages in user-selected order", output.pages.map((p) => p.width).join(","), "410,411,200");
}
await run("merge", group);
equal("a consumed selection cannot be sent again", files().length, 1);
settings.set("reply_route_overrides", "{}");

section("Clear, timeout and account cleanup");
await add(first);
await add(last);
await run("clear");
equal("explicit clear", (await inputs.mergeSelected(ctx())).reason, "INVALID_INPUT");
await add(first);
const now = Date.now;
try {
  Date.now = () => now() + TTL_MS + 1;
  equal("expired inputs do not carry over", (await add(last)).count, 1);
} finally {
  Date.now = now;
}
inputs.clear();
onDownload = () => inputs.clear();
equal("unlink cancels in-flight downloads", (await add(first)).status, "cancelled");
onDownload = undefined;
equal("nothing reappears after unlink", (await add(last)).count, 1);
await add(first);
const concurrent = await Promise.all([inputs.mergeSelected(ctx()), inputs.mergeSelected(ctx())]);
equal("one concurrent merge succeeds", concurrent.filter((r) => r.status === "ok").length, 1);
equal("one concurrent merge is busy", concurrent.filter((r) => r.reason === "BUSY").length, 1);
equal("one additional send", files().length, 2);

section("Last guard and uncertain sends");
await add(first);
await add(last);
beforeSend = () => runtime.setEnabled("pdf", false);
equal("revocation at the send boundary", (await inputs.mergeSelected(ctx())).status, "disabled");
equal("no delivery after revocation", files().length, 2);
runtime.setEnabled("pdf", true);
beforeSend = undefined;
afterSend = () => {
  throw new Error("transport closed after send");
};
equal("no false success", (await inputs.mergeSelected(ctx())).status, "uncertain");
afterSend = undefined;
equal(
  "uncertain send cannot be replayed",
  (await inputs.mergeSelected(ctx())).reason,
  "INVALID_INPUT",
);
equal("no duplicate", files().length, 3);

section("Text replies pass the same delivery guard as file sends");
{
  const beforeCount = sent.length;
  await run("add", { attached: first });
  equal("text reply sent when allowed", sent.length, beforeCount + 1);
  ok(
    "text reply passes deliveryGuard with refresh and assert",
    typeof sent.at(-1)?.options?.deliveryGuard?.refresh === "function" &&
      typeof sent.at(-1)?.options?.deliveryGuard?.assert === "function",
  );
  const blockedBefore = sent.length;
  beforeSend = (content) => {
    if (content.text) runtime.setEnabled("pdf", false);
  };
  await run("clear");
  beforeSend = undefined;
  runtime.setEnabled("pdf", true);
  equal("revocation at text send boundary blocks reply", sent.length, blockedBefore);
}

inputs.clear();
finish();
