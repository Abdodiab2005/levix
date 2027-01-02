// Heavy work in a worker thread, so parsing a large file never blocks the
// WhatsApp session. One job runs at a time in the whole process.
//
// The thread limits memory and time. It is not a sandbox for untrusted code.
// The heap limit does not count ArrayBuffers, where decompressed data lives, so
// the job also ends when the process grows too much while it runs.

const { Worker } = require("node:worker_threads");
const { failure } = require("./errors.cjs");

const waiting = [];
let busy = false;

const MiB = 1024 * 1024;
const MEMORY_CHECK_MS = 50;
const MAX_WAITING = 16;

function acquire(signal) {
  if (signal?.aborted) return Promise.reject(failure("ABORTED"));
  if (!busy) {
    busy = true;
    return Promise.resolve();
  }
  if (waiting.length >= MAX_WAITING) return Promise.reject(failure("BUSY"));
  return new Promise((resolve, reject) => {
    const entry = {
      start() {
        signal?.removeEventListener("abort", onAbort);
        resolve();
      },
    };
    const onAbort = () => {
      const index = waiting.indexOf(entry);
      if (index >= 0) waiting.splice(index, 1);
      reject(failure("ABORTED"));
    };
    signal?.addEventListener("abort", onAbort, { once: true });
    waiting.push(entry);
  });
}

function release() {
  const next = waiting.shift();
  if (next) next.start();
  else busy = false;
}

/**
 * Run `source`, a CommonJS script that posts `{ ok: true, result }` or
 * `{ ok: false, code }` once.
 */
async function runInWorker({
  source,
  file,
  data,
  transfer = [],
  signal,
  timeoutMs = 30_000,
  heapMb = 96,
  growthMb = 384,
}) {
  await acquire(signal);
  try {
    return await run({ source, file, data, transfer, signal, timeoutMs, heapMb, growthMb });
  } finally {
    release();
  }
}

function run({ source, file, data, transfer, signal, timeoutMs, heapMb, growthMb }) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(failure("ABORTED"));
    const ceiling = process.memoryUsage.rss() + growthMb * MiB;
    const worker = new Worker(file ?? source, {
      eval: file == null,
      // No credentials from the environment reach the job.
      env: {},
      workerData: data,
      transferList: transfer,
      resourceLimits: { maxOldGenerationSizeMb: heapMb },
    });
    let done = false;
    // Settles after the thread has ended, so its memory is free before the next job.
    const finish = async (settle) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      clearInterval(memory);
      signal?.removeEventListener("abort", onAbort);
      try {
        await worker.terminate();
      } catch {
        // Always settle and release the slot even if terminate() rejects.
      }
      settle();
    };
    const onAbort = () => finish(() => reject(failure("ABORTED")));
    const timer = setTimeout(() => finish(() => reject(failure("TIMEOUT"))), timeoutMs);
    const memory = setInterval(() => {
      if (process.memoryUsage.rss() > ceiling) finish(() => reject(failure("LIMIT_EXCEEDED")));
    }, MEMORY_CHECK_MS);
    signal?.addEventListener("abort", onAbort, { once: true });
    worker.on("message", (message) =>
      finish(() => (message.ok ? resolve(message.result) : reject(failure(message.code)))),
    );
    worker.on("error", (error) => finish(() => reject(failure(error.code || "WORKER"))));
    worker.on("exit", () => finish(() => reject(failure("WORKER_EXIT"))));
  });
}

module.exports = { runInWorker, MAX_WAITING };
