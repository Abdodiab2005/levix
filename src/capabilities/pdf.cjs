// PDF merge is local and free. Chat, dashboard and AI enter through the same gate.
const sea = require("node:sea");
const { assetPath } = require("../config/paths.cjs");
const settings = require("../config/settings.cjs");
const { deriveMaxBytes } = require("./artifacts.cjs");
const { register, invoke, preflight, createGuard, deliver } = require("./index.cjs");
const { runInWorker } = require("./worker.cjs");
const { failure } = require("./errors.cjs");

const MiB = 1024 * 1024;
const MAX_FILES = 20;
const MAX_PAGES = 1000;

function readTotalMb() {
  const mobile = process.env.LEVIX_ANDROID === "1";
  const maxMb = mobile ? 48 : 200;
  const fallback = mobile ? 12 : 40;
  const raw = Number(settings.get("pdf_merge_max_mb"));
  const value = Number.isFinite(raw) ? Math.trunc(raw) : fallback;
  return Math.min(maxMb, Math.max(10, value));
}

function deriveLimits(totalMb) {
  const total = Math.trunc(totalMb);
  return Object.freeze({
    maxFiles: MAX_FILES,
    maxFileBytes: Math.max(8, Math.floor(total / 2)) * MiB,
    maxTotalBytes: total * MiB,
    maxOutputBytes: (total + Math.max(4, Math.ceil(total / 8))) * MiB,
    maxPages: MAX_PAGES,
    artifactMaxBytes: deriveMaxBytes(total),
    workerHeapMb: Math.max(96, Math.ceil((total * 12) / 5)),
    workerGrowthMb: Math.max(192, Math.ceil((total * 48) / 5)),
  });
}

function getLimits() {
  return deriveLimits(readTotalMb());
}

const LIMITS = Object.freeze({
  get maxFiles() {
    return getLimits().maxFiles;
  },
  get maxFileBytes() {
    return getLimits().maxFileBytes;
  },
  get maxTotalBytes() {
    return getLimits().maxTotalBytes;
  },
  get maxOutputBytes() {
    return getLimits().maxOutputBytes;
  },
  get maxPages() {
    return getLimits().maxPages;
  },
  get artifactMaxBytes() {
    return getLimits().artifactMaxBytes;
  },
  get workerHeapMb() {
    return getLimits().workerHeapMb;
  },
  get workerGrowthMb() {
    return getLimits().workerGrowthMb;
  },
});

function parse(params) {
  const limits = getLimits();
  const files = params?.files;
  if (!Array.isArray(files) || files.length < 2) throw failure("INVALID_INPUT");
  if (files.length > limits.maxFiles) throw failure("LIMIT_EXCEEDED");
  let total = 0;
  for (const file of files) {
    if (!Buffer.isBuffer(file)) throw failure("INVALID_INPUT");
    total += file.length;
    if (file.length > limits.maxFileBytes || total > limits.maxTotalBytes)
      throw failure("LIMIT_EXCEEDED");
    if (!file.subarray(0, 1024).includes("%PDF-")) throw failure("INVALID_INPUT");
  }
  return { files, limits };
}

// Bound retained input buffers as well as running workers. Do not copy a
// pooled Buffer's entire backing store or detach a caller's selected files.
let merging = false;
async function handler({ signal }, { files, limits }) {
  if (merging) throw failure("BUSY");
  merging = true;
  try {
    const copies = files.map((file) => new Uint8Array(file));
    const engine = sea.isSea()
      ? { source: sea.getAsset("pdf-worker.cjs", "utf8") }
      : { file: assetPath("src", "capabilities", "pdf-worker.cjs") };
    const workerLimits = {
      maxFiles: limits.maxFiles,
      maxFileBytes: limits.maxFileBytes,
      maxTotalBytes: limits.maxTotalBytes,
      maxOutputBytes: limits.maxOutputBytes,
      maxPages: limits.maxPages,
    };
    const result = await runInWorker({
      ...engine,
      data: { files: copies, limits: workerLimits },
      transfer: copies.map((copy) => copy.buffer),
      signal,
      heapMb: limits.workerHeapMb,
      // A crafted file of a few hundred KB can expand to gigabytes.
      growthMb: limits.workerGrowthMb,
    });
    if (!result?.length || result.length > limits.maxOutputBytes) throw failure("LIMIT_EXCEEDED");
    return {
      bytes: Buffer.from(result.buffer, result.byteOffset, result.length),
      name: "merged.pdf",
      mime: "application/pdf",
    };
  } finally {
    merging = false;
  }
}

const capabilityId = "pdf.merge";
register({ id: capabilityId, permissionKey: "pdf", schemaVersion: 1, parse, handler });

function checkPdf(ctx) {
  return preflight(capabilityId, ctx);
}

function pdfGuard(ctx) {
  return createGuard(capabilityId, ctx);
}

function mergePdf({ files, ...ctx }) {
  return invoke({ ...ctx, capabilityId, params: { files } });
}

function sendPdf(ctx) {
  return deliver({
    ...ctx,
    content: ({ bytes, mime, name }) => ({ document: bytes, mimetype: mime, fileName: name }),
  });
}

module.exports = { LIMITS, getLimits, deriveLimits, checkPdf, pdfGuard, mergePdf, sendPdf };
