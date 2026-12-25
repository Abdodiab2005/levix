"use strict";
// PDF merge in a worker thread, so parsing never blocks the WhatsApp session.
const { Worker } = require("node:worker_threads");

const LIMITS = Object.freeze({
  maxFiles: 20,
  maxFileBytes: 20 * 1024 * 1024,
  maxTotalBytes: 40 * 1024 * 1024,
  maxPages: 1000,
  maxOutputBytes: 45 * 1024 * 1024,
});

const SOURCE = `
const { parentPort, workerData } = require("node:worker_threads");
const { mergePdf } = require(workerData.toolkit);
mergePdf(workerData.files.map((b) => new Uint8Array(b)), { limits: workerData.limits }).then(
  (out) => {
    const bytes = out.buffer.slice(out.byteOffset, out.byteOffset + out.byteLength);
    parentPort.postMessage({ ok: true, bytes, rss: process.memoryUsage().rss }, [bytes]);
  },
  (error) => parentPort.postMessage({ ok: false, code: error.code || "error" }),
);`;

function fail(code) {
  return Object.assign(new Error(code), { code });
}

function parse(params) {
  const files = params?.files;
  if (!Array.isArray(files) || files.length < 2) throw fail("INVALID_INPUT");
  if (files.length > LIMITS.maxFiles) throw fail("LIMIT_EXCEEDED");
  let total = 0;
  for (const file of files) {
    if (!Buffer.isBuffer(file)) throw fail("INVALID_INPUT");
    total += file.length;
    if (file.length > LIMITS.maxFileBytes || total > LIMITS.maxTotalBytes)
      throw fail("LIMIT_EXCEEDED");
    if (file.subarray(0, 1024).indexOf("%PDF-") < 0) throw fail("INVALID_INPUT");
  }
  return { files };
}

// One heavy job at a time for the whole process. The next one waits its turn.
let tail = Promise.resolve();
let active = 0;
let peak = 0;
function mergeInWorker(files, options) {
  const run = tail.then(async () => {
    peak = Math.max(peak, ++active);
    try {
      return await runWorker(files, options);
    } finally {
      active--;
    }
  });
  tail = run.catch(() => {});
  return run;
}

function runWorker(files, { toolkit, signal, timeoutMs = 30_000, heapMb = 96 } = {}) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(fail("ABORTED"));
    const copies = files.map((f) => f.buffer.slice(f.byteOffset, f.byteOffset + f.length));
    const worker = new Worker(SOURCE, {
      eval: true,
      env: {},
      workerData: { toolkit, files: copies, limits: LIMITS },
      transferList: copies,
      resourceLimits: { maxOldGenerationSizeMb: heapMb },
    });
    let done = false;
    // Settle only after the thread ends, so its slot and memory are really free.
    const finish = async (settle) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
      await worker.terminate();
      settle();
    };
    const onAbort = () => finish(() => reject(fail("ABORTED")));
    const timer = setTimeout(() => finish(() => reject(fail("TIMEOUT"))), timeoutMs);
    signal?.addEventListener("abort", onAbort, { once: true });
    worker.on("message", (m) =>
      finish(() =>
        m.ok ? resolve({ bytes: Buffer.from(m.bytes), rss: m.rss }) : reject(fail(m.code)),
      ),
    );
    worker.on("error", (error) => finish(() => reject(fail(error.code || "WORKER"))));
    worker.on("exit", () => finish(() => reject(fail("WORKER_EXIT"))));
  });
}

const definePdfMerge = (toolkit, options = {}) => ({
  id: "pdf.merge",
  schemaVersion: 1,
  permissionKey: "pdf",
  parse,
  handler: async (ctx, { files }) => {
    const { bytes } = await mergeInWorker(files, { toolkit, signal: ctx.signal, ...options });
    return { bytes, mime: "application/pdf", name: "merged.pdf" };
  },
});

module.exports = { peakWorkers: () => peak, definePdfMerge, mergeInWorker, parse, LIMITS };
