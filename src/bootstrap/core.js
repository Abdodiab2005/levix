// Everything Levix needs to be a WhatsApp bot.
//
// Database, settings, commands, the WhatsApp session manager, the scheduler.
// No HTTP, no Express, no socket.io — those live in bootstrap/panel.js and are
// entirely optional. `levix headless` runs this file and nothing else, which is
// what makes "no panel port is opened" a fact rather than a promise.
//
// A brand-new panel install stays idle until somebody presses Start on the
// Connection screen, so it does not generate pairing attempts nobody asked
// for. Once the install has been paired, process restarts resume that saved
// session automatically. Headless has no Start button, so it asks for
// `autoStart` and starts even when pairing is still required.

import { createRequire } from "module";

const require = createRequire(import.meta.url);
const logger = require("../utils/logger.cjs");
const { sink } = require("./events.cjs");
const { acquireSingleInstanceLock } = require("../config/lock.cjs");
const { prepareDatabase } = require("../db/db.cjs");
const { runRestoreRecovery } = require("../backup/recovery.cjs");
const { ensureDataDir } = require("../config/paths.cjs");

/**
 * Start the bot.
 *
 * @param {object} [options]
 * @param {boolean} [options.autoStart] - force a WhatsApp start even when the
 *   install is not paired yet. Headless uses this; panel mode resumes only an
 *   already-paired session.
 * @returns {Promise<{ session: object, commandCount: number, wasPaired: boolean }>}
 */
export async function bootstrapCore({
  autoStart = false,
  initialOnline = true,
  onSessionCreated = null,
} = {}) {
  // Claim the data directory before anything touches the WhatsApp session. A
  // second copy has to fail here, not after it has written to the auth rows
  // the first one is using.
  acquireSingleInstanceLock();
  await prepareDatabase();
  await runRestoreRecovery();

  const { WhatsAppSession } = await import("../core/session.js");
  const { initStore } = await import("../db/store.esm.js");
  const { getLoadedCommands, loadCommands } = await import("../handlers/command.handler.js");
  const { deleteQrCode } = await import("../utils/storage.esm.js");
  const { hasPairedCredentials, sessionStartupPolicy } = await import("./session-startup-policy.js");
  const store = require("../db/store.cjs");
  const { initializeScheduledJobs, stopAllScheduledJobs } = require("../../scheduler.cjs");

  // Runtime, CA store and (when connection debug logging is on) every
  // outbound socket. See src/diagnostics/nodeRuntime.cjs.
  require("../diagnostics/nodeRuntime.cjs").installNodeDiagnostics();

  // Temp media the commands write while answering lives with the rest of the
  // bot's state, not next to the code.
  ensureDataDir("media");

  // Crash reports are local until the operator sends one. Sweep expired and
  // over-cap files on boot so a device that crashed repeatedly does not keep
  // them forever.
  try {
    require("../diagnostics/crashReports.cjs").sweep();
  } catch (error) {
    logger.warn({ err: error }, "[crash-reports] boot sweep failed");
  }

  await initStore();
  await loadCommands();

  // A pairing code belongs to the socket that issued it. One left in the table
  // by a process that was killed rather than stopped can never be scanned, and
  // GET /qr would happily serve it to somebody who then waits for nothing.
  deleteQrCode();

  const resolvedInitialOnline =
    typeof initialOnline === "function" ? initialOnline() : initialOnline;

  const session = new WhatsAppSession({
    // The bot reports into the hub; whoever is listening decides what that
    // means — a socket.io broadcast, a line in the terminal, or nothing.
    emit: sink.emit,
    initializeScheduledJobs,
    stopScheduledJobs: stopAllScheduledJobs,
    log: logger,
    initialOnline: resolvedInitialOnline,
  });

  // WhatsApp commands (!stopbot, !restart) drive the same state machine the
  // panel does — nothing here ever touches a socket directly.
  require("../core/session-holder.cjs").setSession(session);
  onSessionCreated?.(session);

  // One recovery before any socket. The session owns marker read/write errors:
  // unreadable progress stays ERROR unlink_incomplete without crashing boot.
  const unlinkPending = await session.recoverPendingUnlink();

  let stopExtensions = async () => {};
  try {
    const { host } = require("../extensions/host.cjs");
    const entitlement = require("../extensions/entitlement/index.cjs");
    await host.start();
    entitlement.start();
    stopExtensions = async () => {
      await host.stop();
      entitlement.stop();
    };
  } catch (error) {
    logger.warn({ err: error }, "[extensions] host failed to start");
  }

  // A `creds` row alone is not enough: Baileys creates one before pairing.
  // `me.id` is the durable proof that this install was actually linked.
  // Read after the retry so a wipe that just finished is not resumed.
  const wasPaired = hasPairedCredentials(store.authRead("creds"));
  const startup = sessionStartupPolicy({
    autoStart,
    wasPaired,
    unlinkPending,
  });
  if (startup.start) await session.start({ reason: startup.reason });

  // Remote Terms. An empty trusted-key list makes this a no-op: no timer and
  // no request. The first refresh is a minute after boot, off the #open path.
  const { startRemoteTermsSchedule } = require("../legal/remote.cjs");
  const stopRemoteTerms = startRemoteTermsSchedule();

  return {
    session,
    commandCount: getLoadedCommands().size,
    wasPaired,
    stopRemoteTerms,
    stopExtensions,
    /** The live socket, or null. Re-read it; a reconnect replaces it. */
    get sock() {
      return session.socket;
    },
  };
}
