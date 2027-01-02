// Only files explicitly selected with !pdf add. Keep neither the message nor
// its download credentials. Each selection is private to one sender in one chat.
const { downloadContentFromMessage } = require("@whiskeysockets/baileys");
const { downloadMedia, baseMimeType } = require("../utils/geminiMedia.cjs");
const { accountEpoch } = require("../db/store.cjs");
const { isSameActor, rolesOf } = require("./actors.cjs");
const { TTL_MS, dropArtifact } = require("./artifacts.cjs");
const { getLimits, checkPdf, mergePdf, sendPdf } = require("./pdf.cjs");

const selections = new Set();
const MAX_SELECTIONS = 64;
const MAX_ACTOR_SELECTIONS = 4;
const MAX_NON_OWNER_SELECTIONS = Math.floor((MAX_SELECTIONS * 3) / 4);

// Every sender may queue up to one full total. Shared staging is 3x the total,
// with non-owners capped at 2/3 of staging so the owner always has one full
// total left.
function getQuotas(limits = getLimits()) {
  const stagingBytes = limits.maxTotalBytes * 3;
  const nonOwnerPoolBytes = Math.floor((stagingBytes * 2) / 3);
  return Object.freeze({
    stagingBytes,
    ownerActorBytes: limits.maxTotalBytes,
    nonOwnerActorBytes: limits.maxTotalBytes,
    nonOwnerPoolBytes,
    maxSelections: MAX_SELECTIONS,
    maxActorSelections: MAX_ACTOR_SELECTIONS,
    maxNonOwnerSelections: MAX_NON_OWNER_SELECTIONS,
  });
}

const QUOTAS = Object.freeze({
  get stagingBytes() {
    return getQuotas().stagingBytes;
  },
  get ownerActorBytes() {
    return getQuotas().ownerActorBytes;
  },
  get nonOwnerActorBytes() {
    return getQuotas().nonOwnerActorBytes;
  },
  get nonOwnerPoolBytes() {
    return getQuotas().nonOwnerPoolBytes;
  },
  maxSelections: MAX_SELECTIONS,
  maxActorSelections: MAX_ACTOR_SELECTIONS,
  maxNonOwnerSelections: MAX_NON_OWNER_SELECTIONS,
});
const failed = (reason) => ({ status: "failed", reason });
const cancelled = () => ({ status: "cancelled", reason: "aborted" });
const isOwner = (actor) => rolesOf(actor, null).isOwner;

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

function usage(actor) {
  let totalBytes = 0;
  let nonOwnerBytes = 0;
  let nonOwnerCount = 0;
  let actorBytes = 0;
  let actorCount = 0;
  for (const item of selections) {
    const bytes = item.size + item.reserved;
    totalBytes += bytes;
    if (!isOwner(item.actor)) {
      nonOwnerBytes += bytes;
      nonOwnerCount += 1;
    }
    if (isSameActor(item.actor, actor)) {
      actorBytes += bytes;
      actorCount += 1;
    }
  }
  return { totalBytes, nonOwnerBytes, nonOwnerCount, actorBytes, actorCount };
}

function create({ actor, chat, accountEpoch: epoch }) {
  const entry = {
    actor,
    chat,
    epoch,
    files: [],
    size: 0,
    reserved: 0,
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
  const limits = getLimits();
  const quotas = getQuotas(limits);
  const existing = selection(ctx);
  if (existing?.busy) return failed("BUSY");
  if (existing?.files.length >= limits.maxFiles) return failed("LIMIT_EXCEEDED");
  const remaining = limits.maxTotalBytes - (existing?.size || 0);
  if (remaining <= 0) return failed("LIMIT_EXCEEDED");
  const fileLimit = Math.min(remaining, limits.maxFileBytes);
  const declared = Number(document.fileLength || 0);
  if (declared > fileLimit) return failed("LIMIT_EXCEEDED");

  const owner = isOwner(ctx.actor);
  const used = usage(ctx.actor);
  if (
    !existing &&
    (selections.size >= MAX_SELECTIONS ||
      used.actorCount >= MAX_ACTOR_SELECTIONS ||
      (!owner && used.nonOwnerCount >= MAX_NON_OWNER_SELECTIONS))
  )
    return failed("BUSY");

  const actorCap = owner ? quotas.ownerActorBytes : quotas.nonOwnerActorBytes;
  const actorRemaining = actorCap - used.actorBytes;
  const poolAvailable = owner
    ? quotas.stagingBytes - used.totalBytes
    : Math.min(
        quotas.stagingBytes - used.totalBytes,
        quotas.nonOwnerPoolBytes - used.nonOwnerBytes,
      );
  const quotaBytes = Math.min(actorRemaining, poolAvailable);
  if (quotaBytes <= 0 || (declared > 0 && declared > quotaBytes)) return failed("BUSY");

  const maxBytes = Math.min(quotaBytes, fileLimit);
  const entry = existing || create(ctx);
  const signal = AbortSignal.any(
    [ctx.signal, entry.cancel.signal, AbortSignal.timeout(30_000)].filter(Boolean),
  );
  entry.busy = true;
  entry.reserved = maxBytes;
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
    if (error.message === "MEDIA_TOO_LARGE") {
      return failed(maxBytes < fileLimit ? "BUSY" : "LIMIT_EXCEEDED");
    }
    return failed("DOWNLOAD_FAILED");
  } finally {
    entry.reserved = 0;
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
    try {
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
      dropArtifact(result.artifact);
    }
  } finally {
    entry.busy = false;
  }
}

module.exports = { addSelected, clearSelected, mergeSelected, clear, getQuotas, QUOTAS };
