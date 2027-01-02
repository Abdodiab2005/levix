// Only files explicitly selected with !pdf add, or the single PDF replied to /
// captioned on a single-file !pdf command. Keep neither the message nor its
// download credentials. Each selection is private to one sender in one chat.
const { downloadContentFromMessage } = require("@whiskeysockets/baileys");
const { createStoreZip } = require("@leviro/toolkit-core");
const geminiMedia = require("../utils/geminiMedia.cjs");
const { accountEpoch } = require("../db/store.cjs");
const { isSameActor, rolesOf } = require("./actors.cjs");
const { TTL_MS, dropArtifact } = require("./artifacts.cjs");
const { ownArtifact } = require("./index.cjs");
const {
  CAPABILITIES,
  getLimits,
  getChatSplitLimit,
  getSplitDelivery,
  isPdfBusy,
  checkPdf,
  mergePdf,
  splitPdf,
  extractPdf,
  rotatePdf,
  reorderPdf,
  sendPdf,
} = require("./pdf.cjs");

const selections = new Set();
const inFlight = new Set();
const MAX_SELECTIONS = 64;
const MAX_ACTOR_SELECTIONS = 4;
const MAX_NON_OWNER_SELECTIONS = Math.floor((MAX_SELECTIONS * 3) / 4);
const DOWNLOAD_TIMEOUT_MS = 30_000;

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

function isValidPdfDocument(document) {
  return Boolean(
    document &&
      !document.viewOnce &&
      geminiMedia.baseMimeType(document.mimetype) === "application/pdf" &&
      (document.url || document.directPath),
  );
}

function discard(entry) {
  selections.delete(entry);
  clearTimeout(entry.timer);
  entry.cancel.abort();
}

function clear() {
  for (const entry of selections) discard(entry);
  for (const controller of inFlight) controller.abort();
  inFlight.clear();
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

async function downloadPdfBuffer({
  document,
  download = downloadContentFromMessage,
  maxBytes,
  overflowReason = "LIMIT_EXCEEDED",
  invalidReason = "INVALID_INPUT",
  signal,
  cancelSignal,
  ctx,
  capabilityId = CAPABILITIES.merge,
}) {
  try {
    const bytes = await geminiMedia.downloadMedia(download, document, "document", {
      maxBytes,
      signal,
    });
    if (bytes.subarray(0, 1024).indexOf("%PDF-") < 0) return failed(invalidReason);
    const current = await checkPdf({ ...ctx, signal }, capabilityId);
    if (current.status !== "ok") return current;
    if (signal.aborted) return cancelled();
    return { status: "ok", bytes };
  } catch (error) {
    if (cancelSignal?.aborted || ctx.signal?.aborted) return cancelled();
    if (error.message === "MEDIA_TOO_LARGE") return failed(overflowReason);
    return failed("DOWNLOAD_FAILED");
  }
}

async function deliverArtifact(artifactId, ctx, signal) {
  try {
    return await sendPdf({
      artifact: artifactId,
      actor: ctx.actor,
      target: ctx.chat,
      sock: ctx.sock,
      deliveryGuard: ctx.deliveryGuard,
      signal,
    });
  } finally {
    dropArtifact(artifactId);
  }
}

async function deliverSplitArtifacts(artifactIds, ctx, signal, { mode, limits }) {
  try {
    if (mode === "zip") {
      const files = artifactIds.map((id) => ownArtifact(id, ctx.actor));
      if (files.some((file) => !file)) return { status: "denied", reason: "artifact" };
      const zip = createStoreZip(
        files.map((file) => ({ name: file.name, data: file.bytes })),
        { fallbackName: "split" },
      );
      const zipBytes = Buffer.from(zip.buffer, zip.byteOffset, zip.byteLength);
      if (zipBytes.length > limits.maxOutputBytes) return failed("LIMIT_EXCEEDED");
      return await sendPdf({
        artifact: artifactIds[0],
        actor: ctx.actor,
        target: ctx.chat,
        sock: ctx.sock,
        deliveryGuard: ctx.deliveryGuard,
        signal,
        content: () => ({
          document: zipBytes,
          mimetype: "application/zip",
          fileName: "split.zip",
        }),
      });
    }
    for (const id of artifactIds) {
      if (signal.aborted) return cancelled();
      const sent = await sendPdf({
        artifact: id,
        actor: ctx.actor,
        target: ctx.chat,
        sock: ctx.sock,
        deliveryGuard: ctx.deliveryGuard,
        signal,
      });
      if (sent.status !== "ok") return sent;
    }
    return { status: "ok", count: artifactIds.length };
  } finally {
    for (const id of artifactIds) dropArtifact(id);
  }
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
  if (!isValidPdfDocument(document)) return failed("INVALID_INPUT");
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
    [ctx.signal, entry.cancel.signal, AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS)].filter(Boolean),
  );
  entry.busy = true;
  entry.reserved = maxBytes;
  try {
    const downloaded = await downloadPdfBuffer({
      document,
      download,
      maxBytes,
      overflowReason: maxBytes < fileLimit ? "BUSY" : "LIMIT_EXCEEDED",
      invalidReason: "INVALID_INPUT",
      signal,
      cancelSignal: entry.cancel.signal,
      ctx,
      capabilityId: CAPABILITIES.merge,
    });
    if (downloaded.status !== "ok") return downloaded;
    if (selection(ctx) !== entry) return cancelled();
    entry.files.push(downloaded.bytes);
    entry.size += downloaded.bytes.length;
    return { status: "ok", count: entry.files.length };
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
    if (signal.aborted || selection(ctx) !== entry) {
      dropArtifact(result.artifact);
      return cancelled();
    }
    const sent = await deliverArtifact(result.artifact, ctx, signal);
    if (sent.status === "ok" || sent.status === "uncertain") discard(entry);
    return sent;
  } finally {
    entry.busy = false;
  }
}

// Single-file chat operations: work strictly on the replied-to or captioned PDF.
async function runDocumentOp({
  capabilityId,
  document,
  download = downloadContentFromMessage,
  run,
  deliver,
  ...ctx
}) {
  if (!isValidPdfDocument(document)) return failed("NO_FILE");
  const gate = await checkPdf(ctx, capabilityId);
  if (gate.status !== "ok") return gate;
  const limits = getLimits();
  const declared = Number(document.fileLength || 0);
  if (declared > limits.maxFileBytes) return failed("LIMIT_EXCEEDED");
  if (isPdfBusy()) return failed("BUSY");

  const cancel = new AbortController();
  inFlight.add(cancel);
  const opSignal = AbortSignal.any([ctx.signal, cancel.signal].filter(Boolean));
  const downloadSignal = AbortSignal.any(
    [opSignal, AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS)].filter(Boolean),
  );
  try {
    const downloaded = await downloadPdfBuffer({
      document,
      download,
      maxBytes: limits.maxFileBytes,
      overflowReason: "LIMIT_EXCEEDED",
      invalidReason: "INVALID_PDF",
      signal: downloadSignal,
      cancelSignal: cancel.signal,
      ctx,
      capabilityId,
    });
    if (downloaded.status !== "ok") return downloaded;
    const result = await run(downloaded.bytes, opSignal);
    if (result.status !== "ok") return result;
    if (opSignal.aborted) {
      if (result.artifact) dropArtifact(result.artifact);
      if (Array.isArray(result.artifacts)) {
        for (const id of result.artifacts) dropArtifact(id);
      }
      return cancelled();
    }
    return await deliver(result, opSignal, limits);
  } finally {
    inFlight.delete(cancel);
  }
}

async function splitDocument({ ranges, ...ctx }) {
  const maxFiles = getChatSplitLimit();
  if (!Array.isArray(ranges) || ranges.length === 0) return failed("BAD_RANGE");
  if (ranges.length > maxFiles) return { status: "failed", reason: "SPLIT_LIMIT", max: maxFiles };
  const mode = getSplitDelivery();
  return runDocumentOp({
    ...ctx,
    capabilityId: CAPABILITIES.split,
    run: (file, signal) => splitPdf({ ...ctx, file, ranges, signal }),
    deliver: (result, signal, limits) =>
      deliverSplitArtifacts(result.artifacts, ctx, signal, { mode, limits }),
  });
}

function extractDocument({ ranges, ...ctx }) {
  return runDocumentOp({
    ...ctx,
    capabilityId: CAPABILITIES.extract,
    run: (file, signal) => extractPdf({ ...ctx, file, ranges, signal }),
    deliver: (result, signal) => deliverArtifact(result.artifact, ctx, signal),
  });
}

function rotateDocument({ degrees, ranges, ...ctx }) {
  return runDocumentOp({
    ...ctx,
    capabilityId: CAPABILITIES.rotate,
    run: (file, signal) => rotatePdf({ ...ctx, file, degrees, ranges, signal }),
    deliver: (result, signal) => deliverArtifact(result.artifact, ctx, signal),
  });
}

function reorderDocument({ order, ...ctx }) {
  return runDocumentOp({
    ...ctx,
    capabilityId: CAPABILITIES.reorder,
    run: (file, signal) => reorderPdf({ ...ctx, file, order, signal }),
    deliver: (result, signal) => deliverArtifact(result.artifact, ctx, signal),
  });
}

module.exports = {
  isValidPdfDocument,
  addSelected,
  clearSelected,
  mergeSelected,
  splitDocument,
  extractDocument,
  rotateDocument,
  reorderDocument,
  clear,
  getQuotas,
  QUOTAS,
};
