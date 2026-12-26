// This entry runs in a dedicated thread, including in the single executable.
// Only the packaged toolkit and local bytes are available to the job.
const { parentPort, workerData } = require("node:worker_threads");
const { mergePdf } = require("@leviro/toolkit-pdf");

mergePdf(workerData.files, { limits: workerData.limits }).then(
  (bytes) => parentPort.postMessage({ ok: true, result: bytes }, [bytes.buffer]),
  (error) => parentPort.postMessage({ ok: false, code: error.code || "INVALID_INPUT" }),
);
