// The only bytes entering this test come from the simulated WhatsApp stream.
import { Readable } from "node:stream";
import { inspectPdf } from "@leviro/toolkit-pdf";
import { equal, finish, ok, require, section, throws, useTempDataDir } from "./harness.mjs";
import { pdf } from "./pdf-fixture.mjs";

useTempDataDir("levix-pdf-command");
const settings = require("./src/config/settings.cjs");
const runtime = require("./src/config/runtime-config.cjs");
const { accountEpoch } = require("./src/db/store.cjs");
const { TTL_MS } = require("./src/capabilities/artifacts.cjs");
const { actorFromMessage } = require("./src/capabilities/actors.cjs");
const { LIMITS } = require("./src/capabilities/pdf.cjs");
const { t } = require("./src/utils/i18n.cjs");
const { timing } = await import("../src/utils/sendBotMessage.esm.js");
timing.sleep = async () => {};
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

function readStoreZipEntries(buf) {
  const entries = [];
  let offset = 0;
  while (offset + 30 <= buf.length && buf.readUInt32LE(offset) === 0x04034b50) {
    const method = buf.readUInt16LE(offset + 8);
    const size = buf.readUInt32LE(offset + 18);
    const nameLen = buf.readUInt16LE(offset + 26);
    const extraLen = buf.readUInt16LE(offset + 28);
    const name = buf.subarray(offset + 30, offset + 30 + nameLen).toString("utf8");
    const dataStart = offset + 30 + nameLen + extraLen;
    const data = buf.subarray(dataStart, dataStart + size);
    entries.push({ name, method, data });
    offset = dataStart + size;
  }
  return entries;
}

const four = document(await pdf(4, 300)); // widths 300, 301, 302, 303
const prefix = runtime.getPrefix();

section("Usage help lists all !pdf subcommands");
{
  await run("");
  const usage = lastText();
  for (const sub of ["add", "merge", "clear", "split", "extract", "rotate", "reorder"]) {
    ok(`usage lists ${sub}`, usage.includes(`${prefix}pdf ${sub}`));
  }
}

section("Split, extract, rotate, and reorder: reply, caption, and Arabic-Indic digits");
{
  // Split via reply (files mode, default)
  const beforeFiles = files().length;
  settings.set("reply_route_overrides", JSON.stringify({ commands: { pdf: "owner_private" } }));
  await run("split 1-2 3-4", { chat: GROUP, quote: { documentMessage: four } });
  const splitOut = files().slice(beforeFiles);
  equal("split files mode sends 2 PDFs", splitOut.length, 2);
  equal("split part 1 stays in source chat", splitOut[0]?.chat, GROUP);
  equal("split part 1 filename", splitOut[0]?.content.fileName, "split-1.pdf");
  equal("split part 2 filename", splitOut[1]?.content.fileName, "split-2.pdf");
  equal(
    "split part 1 pages",
    (await inspectPdf(splitOut[0].content.document)).pages.map((p) => p.width).join(","),
    "300,301",
  );
  equal(
    "split part 2 pages",
    (await inspectPdf(splitOut[1].content.document)).pages.map((p) => p.width).join(","),
    "302,303",
  );
  settings.set("reply_route_overrides", "{}");

  // Split via caption with Arabic-Indic digits and pipe syntax
  const beforeCaptionSplit = files().length;
  await run("split ١،٣ | ٢،٤", { attached: four });
  const captionSplit = files().slice(beforeCaptionSplit);
  equal("caption split sends 2 PDFs", captionSplit.length, 2);
  equal(
    "Arabic-Indic split part 1 pages",
    (await inspectPdf(captionSplit[0].content.document)).pages.map((p) => p.width).join(","),
    "300,302",
  );
  equal(
    "Arabic-Indic split part 2 pages",
    (await inspectPdf(captionSplit[1].content.document)).pages.map((p) => p.width).join(","),
    "301,303",
  );

  // Extract via reply and caption with Arabic-Indic digits
  const beforeExtract = files().length;
  await run("extract 1,3-4", { quote: { documentMessage: four } });
  await run("extract ٢-٤", { attached: four });
  const extracted = files().slice(beforeExtract);
  equal("extract delivers 2 files across reply and caption", extracted.length, 2);
  equal("extract filename", extracted[0]?.content.fileName, "extracted.pdf");
  equal(
    "reply extract pages",
    (await inspectPdf(extracted[0].content.document)).pages.map((p) => p.width).join(","),
    "300,302,303",
  );
  equal(
    "caption Arabic-Indic extract pages",
    (await inspectPdf(extracted[1].content.document)).pages.map((p) => p.width).join(","),
    "301,302,303",
  );

  // Rotate 90 (all pages, caption), 180 (ranges, reply), 270 (Arabic-Indic digits)
  const beforeRotate = files().length;
  await run("rotate 90", { attached: four });
  await run("rotate 180 1,3", { quote: { documentMessage: four } });
  await run("rotate ٢٧٠ ٢-٣", { quote: { documentMessage: four } });
  const rotated = files().slice(beforeRotate);
  equal("rotate delivers 3 files", rotated.length, 3);
  equal("rotate filename", rotated[0]?.content.fileName, "rotated.pdf");
  equal(
    "rotate 90 all pages",
    (await inspectPdf(rotated[0].content.document)).pages.map((p) => p.rotation).join(","),
    "90,90,90,90",
  );
  equal(
    "rotate 180 selected pages",
    (await inspectPdf(rotated[1].content.document)).pages.map((p) => p.rotation).join(","),
    "180,0,180,0",
  );
  equal(
    "rotate 270 Arabic-Indic pages",
    (await inspectPdf(rotated[2].content.document)).pages.map((p) => p.rotation).join(","),
    "0,270,270,0",
  );

  // Reorder via reply (spaces) and caption (commas + Arabic-Indic)
  const beforeReorder = files().length;
  await run("reorder 4 2 1 3", { quote: { documentMessage: four } });
  await run("reorder ٤،٣،٢،١", { attached: four });
  const reordered = files().slice(beforeReorder);
  equal("reorder delivers 2 files", reordered.length, 2);
  equal("reorder filename", reordered[0]?.content.fileName, "reordered.pdf");
  equal(
    "reply reorder pages",
    (await inspectPdf(reordered[0].content.document)).pages.map((p) => p.width).join(","),
    "303,301,300,302",
  );
  equal(
    "caption Arabic-Indic reorder pages",
    (await inspectPdf(reordered[1].content.document)).pages.map((p) => p.width).join(","),
    "303,302,301,300",
  );
}

section("Split limit setting and ZIP delivery mode");
{
  equal("pdf_split_max_files default is 5", settings.get("pdf_split_max_files"), 5);
  equal("pdf_split_delivery default is files", settings.get("pdf_split_delivery"), "files");
  throws("pdf_split_max_files rejects 0", () => settings.set("pdf_split_max_files", 0));
  throws("pdf_split_max_files rejects 21", () => settings.set("pdf_split_max_files", 21));
  throws("pdf_split_delivery rejects invalid value", () => settings.set("pdf_split_delivery", "tar"));

  // Over default limit (6 > 5) downloads nothing
  const dlBefore = downloads;
  await run("split 1 2 3 4 1 2", { attached: four });
  equal("split over default limit does not download", downloads, dlBefore);
  equal("split over default limit message", lastText(), t("bot.tools.pdf.splitLimit", { max: 5 }));

  // Lower limit to 2 at call time
  settings.set("pdf_split_max_files", 2);
  await run("split 1 2 3", { attached: four });
  equal("split over lowered limit does not download", downloads, dlBefore);
  equal("split over lowered limit message", lastText(), t("bot.tools.pdf.splitLimit", { max: 2 }));

  // ZIP mode
  settings.set("pdf_split_delivery", "zip");
  settings.set("reply_route_overrides", JSON.stringify({ commands: { pdf: "owner_private" } }));
  const beforeZip = files().length;
  await run("split 1-2 3-4", { chat: GROUP, attached: four });
  const zipFiles = files().slice(beforeZip);
  equal("zip mode sends 1 file", zipFiles.length, 1);
  equal("zip stays in source chat", zipFiles[0]?.chat, GROUP);
  equal("zip mimetype", zipFiles[0]?.content.mimetype, "application/zip");
  equal("zip filename", zipFiles[0]?.content.fileName, "split.zip");
  const entries = readStoreZipEntries(zipFiles[0].content.document);
  equal("zip has 2 entries", entries.length, 2);
  equal("zip entry names", entries.map((e) => e.name).join(","), "split-1.pdf,split-2.pdf");
  equal(
    "zip entry 1 pages",
    (await inspectPdf(entries[0].data)).pages.map((p) => p.width).join(","),
    "300,301",
  );
  equal(
    "zip entry 2 pages",
    (await inspectPdf(entries[1].data)).pages.map((p) => p.width).join(","),
    "302,303",
  );
  settings.set("reply_route_overrides", "{}");
  settings.set("pdf_split_delivery", "");
  settings.set("pdf_split_max_files", "");
}

section("No file, bad ranges, bad rotate angles, and wrong reorder lists");
{
  const dlBefore = downloads;
  // No file / non-PDF / view-once / cross-chat quote
  for (const [label, action, opts] of [
    ["split without file", "split 1-2", {}],
    ["extract without file", "extract 1", {}],
    ["rotate without file", "rotate 90", {}],
    ["reorder without file", "reorder 2 1", {}],
    ["non-PDF attachment", "rotate 90", { attached: { ...four, mimetype: "image/png" } }],
    [
      "view-once PDF",
      "extract 1",
      { quote: { viewOnceMessage: { message: { documentMessage: four } } } },
    ],
    ["cross-chat quote", "extract 1", { quote: { documentMessage: four }, remoteJid: OTHER }],
  ]) {
    await run(action, opts);
    equal(`${label} replies with noFile`, lastText(), t("bot.tools.pdf.noFile"));
  }
  equal("no-file checks never download", downloads, dlBefore);

  // Bad syntactic ranges never download
  for (const action of ["split", "split abc", "split 3-1", "split 1-2 |", "extract", "extract 0", "rotate 90 3-1"]) {
    await run(action, { attached: four });
    equal(`${action} replies with badRanges`, lastText(), t("bot.tools.pdf.badRanges"));
  }
  equal("syntactic bad ranges never download", downloads, dlBefore);

  // Bad rotate angles never download
  for (const action of ["rotate", "rotate 45", "rotate 0", "rotate 360", "rotate -90"]) {
    await run(action, { attached: four });
    equal(`${action} replies with badRotate`, lastText(), t("bot.tools.pdf.badRotate", { prefix }));
  }
  equal("bad rotate angles never download", downloads, dlBefore);

  // Bad syntactic reorder never downloads
  for (const action of ["reorder", "reorder 1 1 2 3", "reorder 0 1 2", "reorder 1-4"]) {
    await run(action, { attached: four });
    equal(
      `${action} replies with badReorder`,
      lastText(),
      t("bot.tools.pdf.badReorder", { prefix }),
    );
  }
  equal("bad syntactic reorder never downloads", downloads, dlBefore);

  // Out-of-bounds range and missing/extra page reorder after download
  await run("extract 1-99", { attached: four });
  equal("out-of-bounds extract replies badRanges", lastText(), t("bot.tools.pdf.badRanges"));

  await run("reorder 3 1 2", { attached: four });
  equal(
    "dropping a page in reorder tells user to use extract",
    lastText(),
    t("bot.tools.pdf.badReorder", { prefix }),
  );
  ok("reorder hint mentions extract", lastText().includes("extract"));

  await run("reorder 1 2 3 5", { attached: four });
  equal(
    "out-of-range page in reorder replies badReorder",
    lastText(),
    t("bot.tools.pdf.badReorder", { prefix }),
  );
}

section("createStatus() edits one status message in text progress mode");
{
  settings.set("progress_style", "text");
  const startLen = sent.length;
  await run("extract 99", { attached: four });
  const batch = sent.slice(startLen);
  const initial = batch.find((entry) => entry.content.text === t("bot.tools.pdf.processing"));
  ok("posts initial status message", Boolean(initial));
  const edited = batch.find(
    (entry) =>
      entry.content.edit?.id &&
      entry.content.text === t("bot.tools.pdf.badRanges"),
  );
  ok("edits the same status message into the error", Boolean(edited));

  const okStart = sent.length;
  await run("rotate 90", { attached: four });
  const okBatch = sent.slice(okStart);
  ok(
    "removes status message after delivering file",
    okBatch.some((entry) => Boolean(entry.content.delete)) &&
      okBatch.some((entry) => entry.content.fileName === "rotated.pdf"),
  );
  settings.set("progress_style", "");
}

section("Permission refused, disabled, and busy for new subcommands");
{
  // Permission refused (OWNER_ONLY)
  runtime.setPermission("pdf", "OWNER_ONLY");
  const dlBefore = downloads;
  const filesBefore = files().length;
  for (const action of ["split 1-2", "extract 1", "rotate 90", "reorder 4 3 2 1"]) {
    await run(action, { attached: four });
  }
  equal("permission refused downloads nothing", downloads, dlBefore);
  equal("permission refused sends no files", files().length, filesBefore);
  runtime.setPermission("pdf", null);

  // Disabled
  runtime.setEnabled("pdf", false);
  for (const action of ["split 1-2", "extract 1", "rotate 90", "reorder 4 3 2 1"]) {
    await run(action, { attached: four });
  }
  equal("disabled downloads nothing", downloads, dlBefore);
  equal("disabled sends no files", files().length, filesBefore);
  runtime.setEnabled("pdf", true);

  // Busy (concurrent single-file operations share the single PDF worker lock)
  const beforeBusyFiles = files().length;
  const beforeBusySent = sent.length;
  await Promise.all([
    run("rotate 90", { attached: four }),
    run("extract 1-2", { attached: four }),
  ]);
  const busyFiles = files().slice(beforeBusyFiles);
  const busyTexts = sent
    .slice(beforeBusySent)
    .map((entry) => entry.content.text)
    .filter(Boolean);
  equal("one concurrent op delivers a file", busyFiles.length, 1);
  ok("the other concurrent op replies busy", busyTexts.includes(t("bot.tools.pdf.busy")));
}

inputs.clear();
finish();
