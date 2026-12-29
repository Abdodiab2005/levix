// Only files explicitly selected with !pdf add. Keep neither the message nor
// its download credentials. Each selection is private to one sender in one chat.
const { downloadContentFromMessage } = require("@whiskeysockets/baileys");
const { downloadMedia, baseMimeType } = require("../utils/geminiMedia.cjs");
const { accountEpoch } = require("../db/store.cjs");
const { isSameActor } = require("./actors.cjs");
const { TTL_MS, MAX_BYTES } = require("./artifacts.cjs");
const { LIMITS, checkPdf, mergePdf, sendPdf } = require("./pdf.cjs");

const selections = new Set();
const MAX_SELECTIONS = 64;
const STAGING_BYTES = Math.min(MAX_BYTES, LIMITS.maxTotalBytes * 2);
let reserved = 0;
const failed = (reason) => ({ status: "failed", reason });
const cancelled = () => ({ status: "cancelled", reason: "aborted" });

function discard(entry) {
  selections.delete(entry);
  clearTimeout(entry.timer);
  entry.cancel.abort();
}

function clear() {
  for (const entry of selections) discard(entry);
}

function selection({ actor, chat, accountEpoch: epoch }) {
  const now = Date.now();
  let found;
  for (const entry of selections) {
    if (entry.expires <= now || entry.epoch !== accountEpoch()) discard(entry);
    else if (entry.epoch === epoch && entry.chat === chat && isSameActor(entry.actor, actor))
      found = entry;
  }
  return found;
}

function create({ actor, chat, accountEpoch: epoch }) {
  const entry = {
    actor,
    chat,
    epoch,
    files: [],
    size: 0,
    busy: false,
    cancel: new AbortController(),
    expires: Date.now() + TTL_MS,
  };
  entry.timer = setTimeout(() => discard(entry), TTL_MS).unref();
  selections.add(entry);
  return entry;
}

async function clearSelected(ctx) {
  const gate = await checkPdf(ctx);
  if (gate.status !== "ok") return gate;
  const entry = selection(ctx);
  if (entry) discard(entry);
  return { status: "ok" };
}

// Include ongoing downloads in the budget before awaiting any network I/O.
// Never let two downloads race to decide the order of the same person's pages.
async function addSelected({ document, download = downloadContentFromMessage, ...ctx }) {
  if (
    !document ||
    document.viewOnce ||
    baseMimeType(document.mimetype) !== "application/pdf" ||
    (!document.url && !document.directPath)
  )
    return failed("INVALID_INPUT");
  const gate = await checkPdf(ctx);
  if (gate.status !== "ok") return gate;
  const existing = selection(ctx);
  if (existing?.busy || (!existing && selections.size >= MAX_SELECTIONS)) return failed("BUSY");
  if (existing?.files.length >= LIMITS.maxFiles) return failed("LIMIT_EXCEEDED");
  const remaining = LIMITS.maxTotalBytes - (existing?.size || 0);
  if (remaining <= 0) return failed("LIMIT_EXCEEDED");
  let available = STAGING_BYTES - reserved;
  for (const item of selections) available -= item.size;
  if (available <= 0) return failed("BUSY");
  const maxBytes = Math.min(available, remaining, LIMITS.maxFileBytes);
  const entry = existing || create(ctx);
  const signal = AbortSignal.any(
    [ctx.signal, entry.cancel.signal, AbortSignal.timeout(30_000)].filter(Boolean),
  );
  entry.busy = true;
  reserved += maxBytes;
  try {
    const bytes = await downloadMedia(download, document, "document", { maxBytes, signal });
    if (bytes.subarray(0, 1024).indexOf("%PDF-") < 0) return failed("INVALID_INPUT");
    const current = await checkPdf({ ...ctx, signal });
    if (current.status !== "ok") return current;
    if (signal.aborted || selection(ctx) !== entry) return cancelled();
    entry.files.push(bytes);
    entry.size += bytes.length;
    return { status: "ok", count: entry.files.length };
  } catch (error) {
    if (entry.cancel.signal.aborted || ctx.signal?.aborted) return cancelled();
    return failed(error.message === "MEDIA_TOO_LARGE" ? "LIMIT_EXCEEDED" : "DOWNLOAD_FAILED");
  } finally {
    reserved -= maxBytes;
    entry.busy = false;
    if (!entry.files.length) discard(entry);
  }
}

// A text command and the explicit AI tool share the same one-use selection.
// The model never chooses paths, URLs, attachments, recipients or identities.
async function mergeSelected(ctx) {
  const gate = await checkPdf(ctx);
  if (gate.status !== "ok") return gate;
  const entry = selection(ctx);
  if (entry?.busy) return failed("BUSY");
  if (!entry || entry.files.length < 2) return failed("INVALID_INPUT");
  entry.busy = true;
  const signal = AbortSignal.any([ctx.signal, entry.cancel.signal].filter(Boolean));
  try {
    const result = await mergePdf({ ...ctx, files: entry.files, signal });
    if (result.status !== "ok") return result;
    if (signal.aborted || selection(ctx) !== entry) return cancelled();
    const sent = await sendPdf({
      artifact: result.artifact,
      actor: ctx.actor,
      target: ctx.chat,
      sock: ctx.sock,
      deliveryGuard: ctx.deliveryGuard,
      signal,
    });
    if (sent.status === "ok" || sent.status === "uncertain") discard(entry);
    return sent;
  } finally {
    entry.busy = false;
  }
}

module.exports = { addSelected, clearSelected, mergeSelected, clear };
