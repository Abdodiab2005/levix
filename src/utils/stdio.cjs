// Surviving a closed stdout.
//
// On Android the host closes Levix's stdout pipe and then sends SIGTERM. A
// write that loses that race raises EPIPE, and Node turns a write error on
// `process.stdout` into an `error` event — which, with no listener, becomes an
// uncaughtException. One lost log line therefore looked like a crash: on
// 2026-12-07 `console.log("Panel listening ...")` in src/index.js failed that
// way, the fatal handler answered it with another write to the same pipe, and
// the pair recursed 130 times, filing 130 crash reports.
//
// This module is the listener. It swallows the write error, records that stdio
// is no longer usable, and lets the process go down on the SIGTERM that is
// already on its way. Nothing is lost: every line that matters is also in
// `<data>/logs` through src/utils/logger.cjs.
//
// It must be installed before the first write, so the Android entry
// (android/host-boot.mjs) calls it as its first statement and src/index.js
// calls it at load.
//
// No dependencies on purpose. A logger call from inside a stdout error handler
// can reach stdout again, which is the loop this exists to break.

/** Write errors that mean the far end is gone, not that Levix is broken. */
const CLOSED_PIPE_CODES = new Set([
  "EPIPE",
  "ECONNRESET",
  "ERR_STREAM_DESTROYED",
  "ERR_STREAM_WRITE_AFTER_END",
]);

let installed = false;
let broken = false;
let lastError = null;

/** True when `error` says the stream's reader has gone away. */
function isBrokenPipe(error) {
  if (!error) return false;
  if (CLOSED_PIPE_CODES.has(error.code)) return true;
  // A stdio write error arrives as a plain Error in a few Node paths, with the
  // code only in the message.
  return typeof error.message === "string" && /\bEPIPE\b/.test(error.message);
}

/**
 * Attach the error listener to stdout and stderr. Idempotent, so every entry
 * point may call it without coordinating.
 */
function guardStdio() {
  if (installed) return;
  installed = true;
  for (const stream of [process.stdout, process.stderr]) {
    if (!stream || typeof stream.on !== "function") continue;
    stream.on("error", (error) => {
      lastError = error;
      // A non-pipe error on stdio still means writes are failing, and a
      // throw from here would re-enter the fatal handler. Record and move on;
      // the caller decides what a dead console means for it.
      broken = true;
    });
  }
}

/** True once a write to stdout or stderr has failed. */
function stdioBroken() {
  return broken;
}

/** The last stdio write error, for a log line that does not go to stdio. */
function lastStdioError() {
  return lastError;
}

/** Tests only: forget the installed state so a case can start clean. */
function resetStdioGuard() {
  installed = false;
  broken = false;
  lastError = null;
}

module.exports = {
  CLOSED_PIPE_CODES,
  guardStdio,
  isBrokenPipe,
  lastStdioError,
  resetStdioGuard,
  stdioBroken,
};
