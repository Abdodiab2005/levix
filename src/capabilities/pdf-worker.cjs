// This entry runs in a dedicated thread, including in the single executable.
// Only the packaged toolkit and local bytes are available to the job.
const { parentPort, workerData } = require("node:worker_threads");
const {
  ToolkitError,
  imagesToPdf,
  inspectImageHeader,
  inspectPdf,
  mergePdf,
  organizePdf,
  parsePageRanges,
  splitPdf,
} = require("@leviro/toolkit-pdf");

const codeError = (code) => Object.assign(new Error(code), { code });

async function inspectReadable(file, limits) {
  const info = await inspectPdf(file, { limits });
  if (info.encrypted) throw codeError("ENCRYPTED_INPUT");
  return info;
}

async function run() {
  const op = workerData.op || "merge";
  const { maxTotalPixels, ...limits } = workerData.limits || {};

  if (op === "merge") {
    const bytes = await mergePdf(workerData.files, { limits });
    return { result: bytes, transfer: [bytes.buffer] };
  }

  if (op === "extract") {
    const bytes = await splitPdf(workerData.file, { ranges: workerData.ranges, limits });
    return { result: bytes, transfer: [bytes.buffer] };
  }

  if (op === "split") {
    const info = await inspectReadable(workerData.file, limits);
    let totalPages = 0;
    for (const range of workerData.ranges) {
      const indices = parsePageRanges(range, {
        pageCount: info.pageCount,
        strict: true,
        maxIndices: limits.maxPages,
      });
      totalPages += indices.length;
      if (totalPages > limits.maxPages) throw codeError("LIMIT_EXCEEDED");
    }
    const parts = [];
    let totalBytes = 0;
    const maxTotalOut = limits.maxTotalOutputBytes ?? limits.maxOutputBytes;
    for (const range of workerData.ranges) {
      const part = await splitPdf(workerData.file, { ranges: range, limits });
      totalBytes += part.byteLength;
      if (totalBytes > maxTotalOut) throw codeError("LIMIT_EXCEEDED");
      parts.push(part);
    }
    return { result: parts, transfer: Array.from(new Set(parts.map((part) => part.buffer))) };
  }

  if (op === "rotate") {
    const info = await inspectReadable(workerData.file, limits);
    if (!info.pageCount) throw codeError("INVALID_INPUT");
    const order = Array.from({ length: info.pageCount }, (_, i) => i);
    const targets =
      workerData.ranges === undefined
        ? order
        : parsePageRanges(workerData.ranges, {
            pageCount: info.pageCount,
            strict: true,
            maxIndices: limits.maxPages,
          });
    const rotations = Object.create(null);
    for (const index of targets) rotations[index] = workerData.degrees;
    const bytes = await organizePdf(workerData.file, { order, rotations }, { limits });
    return { result: bytes, transfer: [bytes.buffer] };
  }

  if (op === "reorder") {
    const order = workerData.order.map((page) => page - 1);
    const bytes = await organizePdf(workerData.file, { order }, { limits });
    return { result: bytes, transfer: [bytes.buffer] };
  }

  if (op === "imagesToPdf") {
    if (!Array.isArray(workerData.files) || workerData.files.length === 0)
      throw codeError("INVALID_INPUT");
    let totalPixels = 0;
    for (const file of workerData.files) {
      const header = await inspectImageHeader(file);
      if (header.format !== "jpeg" && header.format !== "png") {
        throw codeError("UNSUPPORTED_FORMAT");
      }
      if (
        !Number.isSafeInteger(header.width) ||
        !Number.isSafeInteger(header.height) ||
        header.width <= 0 ||
        header.height <= 0
      ) {
        throw codeError("MALFORMED_INPUT");
      }
      if (
        header.width > limits.maxPixels ||
        header.height > limits.maxPixels ||
        header.width > Math.floor(limits.maxPixels / header.height)
      ) {
        throw codeError("PIXEL_LIMIT_EXCEEDED");
      }
      const pixels = header.width * header.height;
      if (maxTotalPixels !== undefined && pixels > maxTotalPixels - totalPixels) {
        throw codeError("PIXEL_LIMIT_EXCEEDED");
      }
      totalPixels += pixels;
    }
    const bytes = await imagesToPdf(workerData.files, {
      pageSize: workerData.pageSize,
      imageFit: workerData.imageFit,
      margin: workerData.margin,
      // Production, Docker, SEA and Android do not ship sharp; keep dev identical.
      engine() {
        throw new ToolkitError("ENGINE_MISSING", "No raster image engine available.");
      },
      limits,
    });
    return { result: bytes, transfer: [bytes.buffer] };
  }

  if (op === "inspect") {
    const info = await inspectReadable(workerData.file, limits);
    if (
      !Number.isSafeInteger(info.pageCount) ||
      info.pageCount < 0 ||
      info.pageCount > limits.maxPages ||
      info.pages.length > limits.maxPages
    ) {
      throw codeError("LIMIT_EXCEEDED");
    }
    const pages = info.pages.map(({ width, height, rotation }) => ({
      width,
      height,
      rotation,
    }));
    return { result: { pageCount: info.pageCount, pages }, transfer: [] };
  }

  throw codeError("INVALID_INPUT");
}

run().then(
  ({ result, transfer }) => parentPort.postMessage({ ok: true, result }, transfer),
  (error) => parentPort.postMessage({ ok: false, code: error?.code || "INVALID_INPUT" }),
);
