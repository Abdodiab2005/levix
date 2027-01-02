// PDF merge is local and free. Chat, dashboard and AI enter through the same gate.
const sea = require("node:sea");
const { assetPath } = require("../config/paths.cjs");
const { register, invoke, preflight, deliver } = require("./index.cjs");
const { runInWorker } = require("./worker.cjs");
const { failure } = require("./errors.cjs");

const MiB = 1024 * 1024;
const mobile = process.env.LEVIX_ANDROID === "1";
const LIMITS = Object.freeze({
  maxFiles: 20,
  maxFileBytes: (mobile ? 8 : 20) * MiB,
  maxTotalBytes: (mobile ? 12 : 40) * MiB,
  maxOutputBytes: (mobile ? 16 : 45) * MiB,
  maxPages: 1000,
});

function parse(params) {
  const files = params?.files;
  if (!Array.isArray(files) || files.length < 2) throw failure("INVALID_INPUT");
  if (files.length > LIMITS.maxFiles) throw failure("LIMIT_EXCEEDED");
  let total = 0;
  for (const file of files) {
    if (!Buffer.isBuffer(file)) throw failure("INVALID_INPUT");
    total += file.length;
    if (file.length > LIMITS.maxFileBytes || total > LIMITS.maxTotalBytes)
      throw failure("LIMIT_EXCEEDED");
    if (!file.subarray(0, 1024).includes("%PDF-")) throw failure("INVALID_INPUT");
  }
  return files;
}

// Bound retained input buffers as well as running workers. Do not copy a
// pooled Buffer's entire backing store or detach a caller's selected files.
let merging = false;
async function handler({ signal }, files) {
  if (merging) throw failure("BUSY");
  merging = true;
  try {
    const copies = files.map((file) => new Uint8Array(file));
    const engine = sea.isSea()
      ? { source: sea.getAsset("pdf-worker.cjs", "utf8") }
      : { file: assetPath("src", "capabilities", "pdf-worker.cjs") };
    const result = await runInWorker({
      ...engine,
      data: { files: copies, limits: LIMITS },
      transfer: copies.map((copy) => copy.buffer),
      signal,
      // A crafted file of a few hundred KB can expand to gigabytes.
      growthMb: mobile ? 192 : 384,
    });
    if (!result?.length || result.length > LIMITS.maxOutputBytes) throw failure("LIMIT_EXCEEDED");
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

function mergePdf({ files, ...ctx }) {
  return invoke({ ...ctx, capabilityId, params: { files } });
}

function sendPdf(ctx) {
  return deliver({
    ...ctx,
    content: ({ bytes, mime, name }) => ({ document: bytes, mimetype: mime, fileName: name }),
  });
}

module.exports = { LIMITS, checkPdf, mergePdf, sendPdf };
