// PDF operations are local and free. Chat, dashboard and AI enter through the same gate.
const sea = require("node:sea");
const { assetPath } = require("../config/paths.cjs");
const settings = require("../config/settings.cjs");
const { deriveMaxBytes } = require("./artifacts.cjs");
const { register, invoke, preflight, createGuard, deliver } = require("./index.cjs");
const { runInWorker } = require("./worker.cjs");
const { failure } = require("./errors.cjs");

const MiB = 1024 * 1024;
const MP = 1_000_000;
const MAX_FILES = 20;
const MAX_PAGES = 1000;
const MAX_RANGE_CHARS = MAX_PAGES * 16;
const IMAGE_PAGE_SIZES = new Set(["fit", "a4", "a4-landscape"]);
const IMAGE_FITS = new Set(["contain", "scale-down"]);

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
    maxPixels: Math.min(40, Math.max(12, total)) * MP,
    maxTotalPixels: Math.min(160, Math.max(24, total * 2)) * MP,
    artifactMaxBytes: deriveMaxBytes(total),
    workerHeapMb: Math.max(96, Math.ceil((total * 12) / 5)),
    workerGrowthMb: Math.max(192, Math.ceil((total * 48) / 5)),
  });
}

function getLimits() {
  return deriveLimits(readTotalMb());
}

function getChatSplitLimit() {
  const raw = Number(settings.get("pdf_split_max_files"));
  const value = Number.isFinite(raw) ? Math.trunc(raw) : 5;
  return Math.min(MAX_FILES, Math.max(1, value));
}

function getSplitDelivery() {
  return settings.get("pdf_split_delivery") === "zip" ? "zip" : "files";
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
  get maxPixels() {
    return getLimits().maxPixels;
  },
  get maxTotalPixels() {
    return getLimits().maxTotalPixels;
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

function assertPdfBuffer(file, limits) {
  if (!Buffer.isBuffer(file)) throw failure("INVALID_INPUT");
  if (file.length > limits.maxFileBytes) throw failure("LIMIT_EXCEEDED");
  if (!file.subarray(0, 1024).includes("%PDF-")) throw failure("INVALID_INPUT");
}

function assertRangeString(value) {
  if (typeof value !== "string" || !value.trim()) throw failure("INVALID_INPUT");
  if (value.length > MAX_RANGE_CHARS) throw failure("LIMIT_EXCEEDED");
  return value;
}

function parseMerge(params) {
  const limits = getLimits();
  const files = params?.files;
  if (!Array.isArray(files) || files.length < 2) throw failure("INVALID_INPUT");
  if (files.length > limits.maxFiles) throw failure("LIMIT_EXCEEDED");
  let total = 0;
  for (const file of files) {
    assertPdfBuffer(file, limits);
    total += file.length;
    if (total > limits.maxTotalBytes) throw failure("LIMIT_EXCEEDED");
  }
  return { files: [...files], limits };
}

function parseSplit(params) {
  const limits = getLimits();
  const file = params?.file;
  const ranges = params?.ranges;
  assertPdfBuffer(file, limits);
  if (!Array.isArray(ranges) || ranges.length === 0) throw failure("INVALID_INPUT");
  if (ranges.length > limits.maxFiles) throw failure("LIMIT_EXCEEDED");
  return { file, ranges: ranges.map(assertRangeString), limits };
}

function parseExtract(params) {
  const limits = getLimits();
  const file = params?.file;
  assertPdfBuffer(file, limits);
  const ranges = assertRangeString(params?.ranges);
  return { file, ranges, limits };
}

function parseRotate(params) {
  const limits = getLimits();
  const file = params?.file;
  const degrees = params?.degrees;
  assertPdfBuffer(file, limits);
  if (typeof degrees !== "number" || !Number.isSafeInteger(degrees) || degrees % 90 !== 0)
    throw failure("INVALID_INPUT");
  const ranges = params?.ranges === undefined ? undefined : assertRangeString(params.ranges);
  return { file, degrees, ranges, limits };
}

function parseReorder(params) {
  const limits = getLimits();
  const file = params?.file;
  const order = params?.order;
  assertPdfBuffer(file, limits);
  if (!Array.isArray(order) || order.length === 0) throw failure("INVALID_INPUT");
  if (order.length > limits.maxPages) throw failure("LIMIT_EXCEEDED");
  for (const page of order) {
    if (typeof page !== "number" || !Number.isSafeInteger(page) || page < 1)
      throw failure("INVALID_INPUT");
  }
  // Reorder keeps every page once. Dropping pages is what extract does.
  if (new Set(order).size !== order.length) throw failure("INVALID_INPUT");
  return { file, order: [...order], limits };
}

function parseImagesToPdf(params) {
  const limits = getLimits();
  const files = params?.files;
  if (!Array.isArray(files) || files.length === 0) throw failure("INVALID_INPUT");
  if (files.length > limits.maxFiles) throw failure("LIMIT_EXCEEDED");
  let total = 0;
  for (const file of files) {
    if (!Buffer.isBuffer(file) || file.length === 0) throw failure("INVALID_INPUT");
    if (file.length > limits.maxFileBytes) throw failure("LIMIT_EXCEEDED");
    total += file.length;
    if (total > limits.maxTotalBytes) throw failure("LIMIT_EXCEEDED");
  }
  const pageSize = params?.pageSize;
  if (pageSize !== undefined && !IMAGE_PAGE_SIZES.has(pageSize)) throw failure("INVALID_INPUT");
  const imageFit = params?.imageFit;
  if (imageFit !== undefined && !IMAGE_FITS.has(imageFit)) throw failure("INVALID_INPUT");
  const margin = params?.margin;
  if (
    margin !== undefined &&
    (typeof margin !== "number" || !Number.isFinite(margin) || margin < 0 || margin > 200)
  )
    throw failure("INVALID_INPUT");
  return { files: [...files], pageSize, imageFit, margin, limits };
}

function parseInspect(params) {
  const limits = getLimits();
  const file = params?.file;
  assertPdfBuffer(file, limits);
  return { file, limits };
}

// Bound retained input buffers as well as running workers. Do not copy a
// pooled Buffer's entire backing store or detach a caller's selected files.
let running = false;

// Called before an input is copied, so a refused job allocates nothing.
function assertIdle() {
  if (running) throw failure("BUSY");
}

function isPdfBusy() {
  return running;
}

async function runPdfWorker({ signal, limits, data, transfer }) {
  assertIdle();
  running = true;
  try {
    const engine = sea.isSea()
      ? { source: sea.getAsset("pdf-worker.cjs", "utf8") }
      : { file: assetPath("src", "capabilities", "pdf-worker.cjs") };
    const workerLimits = {
      maxFiles: limits.maxFiles,
      maxFileBytes: limits.maxFileBytes,
      maxTotalBytes: limits.maxTotalBytes,
      maxOutputBytes: limits.maxOutputBytes,
      maxTotalOutputBytes: limits.maxOutputBytes,
      maxPages: limits.maxPages,
      maxPixels: limits.maxPixels,
      maxTotalPixels: limits.maxTotalPixels,
    };
    return await runInWorker({
      ...engine,
      data: { ...data, limits: workerLimits },
      transfer,
      signal,
      heapMb: limits.workerHeapMb,
      // A crafted file of a few hundred KB can expand to gigabytes.
      growthMb: limits.workerGrowthMb,
    });
  } finally {
    running = false;
  }
}

function toPdfArtifact(bytes, name, limits) {
  if (!bytes?.length || bytes.length > limits.maxOutputBytes) throw failure("LIMIT_EXCEEDED");
  return {
    bytes: Buffer.from(bytes.buffer, bytes.byteOffset, bytes.length),
    name,
    mime: "application/pdf",
  };
}

async function runSinglePdf({ signal, limits, op, file, extra, name }) {
  assertIdle();
  const copy = new Uint8Array(file);
  const result = await runPdfWorker({
    signal,
    limits,
    data: { op, file: copy, ...extra },
    transfer: [copy.buffer],
  });
  return toPdfArtifact(result, name, limits);
}

async function handleMerge({ signal }, { files, limits }) {
  assertIdle();
  const copies = files.map((file) => new Uint8Array(file));
  const result = await runPdfWorker({
    signal,
    limits,
    data: { op: "merge", files: copies },
    transfer: copies.map((copy) => copy.buffer),
  });
  return toPdfArtifact(result, "merged.pdf", limits);
}

async function handleSplit({ signal }, { file, ranges, limits }) {
  assertIdle();
  const copy = new Uint8Array(file);
  const parts = await runPdfWorker({
    signal,
    limits,
    data: { op: "split", file: copy, ranges },
    transfer: [copy.buffer],
  });
  if (!Array.isArray(parts) || parts.length !== ranges.length) throw failure("LIMIT_EXCEEDED");
  let totalOut = 0;
  return parts.map((part, index) => {
    const artifact = toPdfArtifact(part, `split-${index + 1}.pdf`, limits);
    totalOut += artifact.bytes.length;
    if (totalOut > limits.maxOutputBytes) throw failure("LIMIT_EXCEEDED");
    return artifact;
  });
}

function handleExtract({ signal }, { file, ranges, limits }) {
  return runSinglePdf({
    signal,
    limits,
    op: "extract",
    file,
    extra: { ranges },
    name: "extracted.pdf",
  });
}

function handleRotate({ signal }, { file, degrees, ranges, limits }) {
  return runSinglePdf({
    signal,
    limits,
    op: "rotate",
    file,
    extra: { degrees, ranges },
    name: "rotated.pdf",
  });
}

function handleReorder({ signal }, { file, order, limits }) {
  return runSinglePdf({
    signal,
    limits,
    op: "reorder",
    file,
    extra: { order },
    name: "reordered.pdf",
  });
}

async function handleImagesToPdf({ signal }, { files, pageSize, imageFit, margin, limits }) {
  assertIdle();
  const copies = files.map((file) => new Uint8Array(file));
  const result = await runPdfWorker({
    signal,
    limits,
    data: { op: "imagesToPdf", files: copies, pageSize, imageFit, margin },
    transfer: copies.map((copy) => copy.buffer),
  });
  return toPdfArtifact(result, "images.pdf", limits);
}

async function handleInspect({ signal }, { file, limits }) {
  assertIdle();
  const copy = new Uint8Array(file);
  const info = await runPdfWorker({
    signal,
    limits,
    data: { op: "inspect", file: copy },
    transfer: [copy.buffer],
  });
  if (
    !info ||
    !Number.isSafeInteger(info.pageCount) ||
    info.pageCount < 0 ||
    info.pageCount > limits.maxPages ||
    !Array.isArray(info.pages) ||
    info.pages.length !== info.pageCount
  ) {
    throw failure("LIMIT_EXCEEDED");
  }
  return {
    pageCount: info.pageCount,
    pages: info.pages.map(({ width, height, rotation }) => ({ width, height, rotation })),
  };
}

const CAPABILITIES = Object.freeze({
  merge: "pdf.merge",
  split: "pdf.split",
  extract: "pdf.extract",
  rotate: "pdf.rotate",
  reorder: "pdf.reorder",
  imagesToPdf: "pdf.imagesToPdf",
  inspect: "pdf.inspect",
});

for (const [id, parse, handler, resultType] of [
  [CAPABILITIES.merge, parseMerge, handleMerge],
  [CAPABILITIES.split, parseSplit, handleSplit],
  [CAPABILITIES.extract, parseExtract, handleExtract],
  [CAPABILITIES.rotate, parseRotate, handleRotate],
  [CAPABILITIES.reorder, parseReorder, handleReorder],
  [CAPABILITIES.imagesToPdf, parseImagesToPdf, handleImagesToPdf],
  [CAPABILITIES.inspect, parseInspect, handleInspect, "data"],
]) {
  register({ id, permissionKey: "pdf", schemaVersion: 1, resultType, parse, handler });
}

function checkPdf(ctx, capabilityId = CAPABILITIES.merge) {
  return preflight(capabilityId, ctx);
}

function pdfGuard(ctx, capabilityId = CAPABILITIES.merge) {
  return createGuard(capabilityId, ctx);
}

function mergePdf({ files, ...ctx }) {
  return invoke({ ...ctx, capabilityId: CAPABILITIES.merge, params: { files } });
}

function splitPdf({ file, ranges, ...ctx }) {
  return invoke({ ...ctx, capabilityId: CAPABILITIES.split, params: { file, ranges } });
}

function extractPdf({ file, ranges, ...ctx }) {
  return invoke({ ...ctx, capabilityId: CAPABILITIES.extract, params: { file, ranges } });
}

function rotatePdf({ file, degrees, ranges, ...ctx }) {
  return invoke({ ...ctx, capabilityId: CAPABILITIES.rotate, params: { file, degrees, ranges } });
}

function reorderPdf({ file, order, ...ctx }) {
  return invoke({ ...ctx, capabilityId: CAPABILITIES.reorder, params: { file, order } });
}

function imagesToPdf({ files, pageSize, imageFit, margin, ...ctx }) {
  return invoke({
    ...ctx,
    capabilityId: CAPABILITIES.imagesToPdf,
    params: { files, pageSize, imageFit, margin },
  });
}

function inspectPdf({ file, ...ctx }) {
  return invoke({ ...ctx, capabilityId: CAPABILITIES.inspect, params: { file } });
}

function sendPdf({ content, ...ctx }) {
  return deliver({
    ...ctx,
    content:
      content || (({ bytes, mime, name }) => ({ document: bytes, mimetype: mime, fileName: name })),
  });
}

module.exports = {
  CAPABILITIES,
  LIMITS,
  getLimits,
  getChatSplitLimit,
  getSplitDelivery,
  deriveLimits,
  isPdfBusy,
  checkPdf,
  pdfGuard,
  mergePdf,
  splitPdf,
  extractPdf,
  rotatePdf,
  reorderPdf,
  imagesToPdf,
  inspectPdf,
  sendPdf,
};
