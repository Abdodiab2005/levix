// The WhatsApp session, owned by the backend.
//
// WHY THIS FILE EXISTS
// --------------------
// The bot used to create a Baileys socket as an unavoidable part of starting
// the process, and the reconnect logic lived inside the `connection.update`
// handler of whichever socket happened to be alive. Two problems came out of
// that:
//
//   * `levix` could not boot without dialling WhatsApp. A fresh install with no
//     pairing spent its whole life regenerating QR codes nobody was looking at.
//   * "who decides to reconnect" was answered by an event handler on a socket
//     that had already been replaced, so a slow close could resurrect a dead
//     connection on top of a live one.
//
// So the lifecycle is a small state machine here, in the backend, and it is the
// only thing allowed to create or destroy a socket. The panel *displays* this
// state and asks it to change; a browser opening, closing or refreshing has no
// effect on it whatsoever. Headless has no browser and simply calls start()
// itself.
//
// THE STATES
// ----------
//   idle              nothing is running. Panel mode boots here.
//   starting          a socket is being created right now.
//   waiting_for_qr    unpaired: a QR is out and we are waiting for a phone.
//   linking           the QR was scanned; WhatsApp wants the socket restarted.
//   connected         open AND ready: the socket is up and the initialization
//                     that makes the account usable has finished (see below).
//   reconnecting      a recoverable close; a retry is scheduled.
//   disconnected      closed and not retrying. Startable again by hand.
//   retry_exhausted   the retry schedule ran out. Levix keeps running.
//   logged_out        WhatsApp dropped the pairing; credentials were cleared.
//   error             starting the socket threw, or an unlink could not clear
//                     credentials or account data (reason `unlink_incomplete`).
//
// THE RECONNECT POLICY
// --------------------
// Staged linear backoff — NOT exponential: 5s, 10s, 15s, 20s, 25s, then stop.
// The counter resets to zero on every successful `open`. Exactly one retry
// timer can exist at a time, and every socket carries a generation number: an
// event from a socket that is no longer the current one is dropped on the
// floor, which is what stops a late close from scheduling a reconnect on top
// of a live connection.
//
// READINESS
// ---------
// A transport that is open and an account that is usable are two facts.
// `connection: "open"` only proves the first. The session publishes `connected`
// once the core barrier (src/core/connection.js runConnectionBarrier: backup
// activation, owner record, rosters, primed permissions, scheduled jobs) has
// finished for the socket that is still current. Until then the state stays
// what it was (starting, linking or reconnecting) with reason `initializing`,
// and getState() says `transportConnected: true, runtimeReady: false`. The
// group-metadata fetch is a warm-up that starts after readiness and can never
// change the state. Every continuation after an await re-checks
// #isCurrentWork(): a stale one publishes nothing.
//
// A pairing attempt (unpaired install, QR on screen) that closes before it ever
// opened is NOT retried. The QR is deleted and the session goes back to idle.
// Regenerating one forever is how the old code burned a socket a minute on
// installs nobody was pairing.

import { DisconnectReason } from "@whiskeysockets/baileys";
import { createRequire } from "module";
import { PAIRING_CODE_REQUEST_TIMEOUT_MS, RETRY_SCHEDULE_MS } from "../config/constants.js";
import { bootstrapAdmins, bootstrapOwners } from "../utils/permissions.esm.js";
import { clearRecentMessages } from "../utils/recentMessageCache.esm.js";
import {
  accountEpoch,
  clearAutoDeleteOnUnlink,
  clearWhatsAppDirectory,
  deleteAllChatHistories,
  deleteQrCode,
  advanceAccountEpoch,
  isPairedSession,
  pauseAllSchedules,
  saveQrCode,
} from "../utils/storage.esm.js";
import {
  classifyDisconnect,
  describeCloseError,
  LIVE_CHECK,
  markRuntimeReady,
  runConnectionBarrier,
  warmGroupMetadata,
} from "./connection.js";
import { ReconnectWindow } from "./reconnectWindow.js";
import { setupEventListeners } from "./events.js";
import { disposeReactionIntake } from "../automation/reactions.js";
import {
  createProxyAgents,
  describeProxyFailure,
  proxyFingerprint,
  readProxyConfig,
  redactProxy,
} from "./proxy.js";
import { createWhatsAppSocket, groupMetadataCache } from "./socket.js";

const require = createRequire(import.meta.url);
const logger = require("../utils/logger.cjs");
const store = require("../db/store.cjs");
const consent = require("../legal/consent.cjs");
const { clearMediaTransport } = require("../utils/mediaTransport.cjs");

const UNLINK_INCOMPLETE_DETAIL =
  "Unlink did not finish: the stored WhatsApp credentials could not be deleted. " +
  "Press Unlink again to retry.";

const INIT_FAILED_DETAIL =
  "Levix could not finish setting up this connection. Check the logs, then press Start to try again.";

/**
 * How often a session waiting for the Terms re-reads the acceptance record.
 * `levix terms` writes it from another process, and this is how a running
 * Levix notices without a restart.
 */
const CONSENT_POLL_MS = 5000;

function clearTransientCapabilityState() {
  for (const reset of [
    () => require("../capabilities/artifacts.cjs").clear(),
    () => require("../capabilities/pdf-inputs.cjs").clear(),
  ]) {
    try {
      reset();
    } catch (error) {
      logger.warn({ err: error }, "[Session] failed to clear transient capability state");
    }
  }
}

function clearAccountScopedState() {
  // Files made for this account, approvals and staged PDF inputs clear first
  // and independently so a failing persistent step never leaves them in memory.
  clearTransientCapabilityState();
  // In-flight one-off deliveries compare this generation and leave a paused
  // job paused instead of writing sent or failed after the account is gone.
  require("../../scheduler.cjs").bumpScheduleGeneration();
  clearWhatsAppDirectory();
  deleteAllChatHistories();
  pauseAllSchedules();
  bootstrapOwners([]);
  bootstrapAdmins([]);

  // Persistent account data is required cleanup. Any failure keeps unlink
  // pending so the next attempt repeats the whole cleanup before pairing.
  require("../utils/memory.cjs").clearAllMemoryFiles();
  try {
    require("../commands/gemini.cjs").clearAllContextBuffers();
  } catch (error) {
    logger.warn({ err: error }, "[Session] failed to clear AI context buffers after unlink");
  }
  // Same boundary as the memory wipe above: the next phone that pairs must
  // not inherit this account's stickers, packs, or files.
  require("../stickers/library.cjs").clearAll();
  // Choices the previous account was waiting for.
  require("../messaging/interactive.cjs").clear();
  try {
    groupMetadataCache.flushAll();
  } catch {}
  try {
    clearRecentMessages();
  } catch {}
  // Copies of deleted messages and the counters are account-derived; the
  // rules themselves are operator configuration and stay.
  clearAutoDeleteOnUnlink();
  // Second advance. Logout and a logged-out close already moved the epoch
  // before their first await. Work that sampled that value during the logout
  // wait, then finishes after this wipe, must still drop its write.
  advanceAccountEpoch();
  require("../extensions/host.cjs").host.accountReset("unlink");
}

// Baileys' `end()` awaits `ws.close()`, which waits for the socket's own
// 'close' event with no timeout of its own. A half-dead TCP connection can
// therefore hang it forever — and this is on the SIGTERM path, so "forever"
// would mean systemd eventually SIGKILLing a bot mid-write.
const SOCKET_CLOSE_TIMEOUT_MS = 5000;

function withTimeout(promise, ms) {
  return Promise.race([
    Promise.resolve(promise),
    new Promise((resolve) => setTimeout(resolve, ms).unref?.()),
  ]);
}

const PAIRING_CODE_DEADLINE = Symbol("pairing-code-deadline");

/**
 * Race a pairing-code RPC against its own deadline. `withTimeout()` cannot be
 * reused: it resolves `undefined` on expiry, which would be stored as an empty
 * pairing code. Baileys attaches no timeout to this call, so without this the
 * promise can stay pending forever. A late settle is consumed here, so it
 * cannot surface as an unhandled rejection.
 */
function beforePairingCodeDeadline(promise, ms) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => resolve(PAIRING_CODE_DEADLINE), ms);
    timer.unref?.();
    Promise.resolve(promise).then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}

const ARABIC_INDIC = /[\u0660-\u0669]/g;
const EASTERN_ARABIC = /[\u06F0-\u06F9]/g;

/**
 * The safe shape of a provider error. Its message is not safe: a provider may
 * echo the pairing code, and the debug sanitizer only knows secret-shaped keys
 * and 4-to-10 digit `code` values, not an arbitrary alphanumeric token inside a
 * message string. A status code or an error name is enough to diagnose it.
 */
function pairingErrorShape(error) {
  const shape = {};
  if (typeof error?.name === "string" && error.name) shape.name = error.name;
  // Only a status: a provider `code` is free-form and could carry a code.
  // Baileys throws Boom errors, which keep it at `output.statusCode`; a plain
  // error may carry it at `statusCode`. Prefer the plain field when both exist.
  if (Number.isFinite(error?.statusCode)) {
    shape.statusCode = error.statusCode;
  } else if (Number.isFinite(error?.output?.statusCode)) {
    shape.statusCode = error.output.statusCode;
  }
  return shape;
}

/** Digits-only international number for Baileys `requestPairingCode`. */
export function normalizePairingPhone(input) {
  let value = String(input ?? "");
  value = value.replace(ARABIC_INDIC, (ch) => String(ch.charCodeAt(0) - 0x0660));
  value = value.replace(EASTERN_ARABIC, (ch) => String(ch.charCodeAt(0) - 0x06f0));
  const digits = value.replace(/\D/g, "");
  if (digits.startsWith("0")) {
    const error = new Error(
      "Drop the leading 0 and include the country code (e.g. 2010… not 010…).",
    );
    error.code = "PAIRING_PHONE";
    throw error;
  }
  if (digits.length < 8 || digits.length > 15) {
    const error = new Error(
      "Enter the WhatsApp number with country code, digits only (e.g. 2010…).",
    );
    error.code = "PAIRING_PHONE";
    throw error;
  }
  return digits;
}

/** How this start should pair, if the install is not linked yet. */
export function parseStartOptions({ method, phone } = {}) {
  if (method == null || method === "" || method === "qr") {
    return { method: "qr", phone: null };
  }
  if (method === "pairing") {
    return { method: "pairing", phone: normalizePairingPhone(phone) };
  }
  const error = new Error("Choose QR code or pairing code.");
  error.code = "PAIRING_PHONE";
  throw error;
}

export const SESSION_STATES = Object.freeze({
  IDLE: "idle",
  STARTING: "starting",
  WAITING_FOR_QR: "waiting_for_qr",
  LINKING: "linking",
  CONNECTED: "connected",
  RECONNECTING: "reconnecting",
  PAUSED: "paused",
  DISCONNECTED: "disconnected",
  RETRY_EXHAUSTED: "retry_exhausted",
  LOGGED_OUT: "logged_out",
  ERROR: "error",
  // The installation has no valid Terms acceptance. No socket exists.
  CONSENT_REQUIRED: "consent_required",
});

const S = SESSION_STATES;

/** States in which a socket already exists or is on its way. */
const BUSY_STATES = new Set([
  S.STARTING,
  S.WAITING_FOR_QR,
  S.LINKING,
  S.CONNECTED,
  S.RECONNECTING,
  S.PAUSED,
]);

/**
 * States that pause while offline and start again when the network returns.
 * A start was asked for in each of them: it is running, waiting for consent,
 * or ran out of retries. Idle, stopped, unlinked and failed sessions keep
 * their state, so a network change never starts a session by itself.
 */
const NETWORK_RESUME_STATES = new Set([...BUSY_STATES, S.CONSENT_REQUIRED, S.RETRY_EXHAUSTED]);

/** What the dashboard's status pill has always been told. Kept stable. */
function legacyStatus(state, pairingMethod, hasQr, hasPairingCode) {
  if (state === S.CONNECTED) return "Connected";
  if (state === S.WAITING_FOR_QR) {
    if (pairingMethod === "pairing") {
      return hasPairingCode ? "Pairing Code Received" : "Requesting Pairing Code";
    }
    return hasQr ? "QR Code Received" : "Connecting";
  }
  if (state === S.STARTING) return "Connecting";
  if (state === S.LINKING) return "Linking";
  if (state === S.RECONNECTING) return "Reconnecting";
  if (state === S.PAUSED) return "Paused (Offline)";
  return "Disconnected";
}

/**
 * The one WhatsApp session.
 *
 * Everything is injectable so the state machine can be tested without a network
 * or a phone; the defaults wire the real Baileys socket.
 */
export class WhatsAppSession {
  #recovery = new ReconnectWindow();
  #state = S.IDLE;
  #since = Date.now();
  #socket = null;
  #clearAll = null;
  #fenceAuth = null;

  // Bumped for every socket. Events carrying an older number are ignored, which
  // is how a replaced socket stops being able to affect anything.
  #generation = 0;

  #attempt = 0;
  #retryTimer = null;
  #nextRetryAt = null;

  // A start() already in flight. Concurrent callers await it instead of
  // creating a second socket.
  #starting = null;

  // Set when an in-flight #open was overtaken and the latest intent is still
  // "be running". The start() that was waiting on that attempt consumes it.
  #resumeAfterStart = false;

  // Generation at which stop or shutdown recorded intent. A resume must not
  // start when this is newer than the overtaken attempt.
  #terminalGeneration = 0;

  // Per-socket disposer from setupEventListeners. A test fake may return
  // undefined; only a function is stored.
  #listenerDisposers = new WeakMap();

  // A logout() already in flight. Refuses concurrent start() calls and
  // deduplicates concurrent unlinks while teardown is awaited.
  #loggingOut = null;

  // The credential wipe did not finish. Paired with bot_settings
  // `auth:unlink-pending`: start stays refused until a later logout() deletes
  // the credentials. The flag also covers a marker that could not be written.
  #unlinkFailed = false;

  // True while this attempt is an unpaired pairing attempt that has not yet
  // been scanned. Its closes are terminal by design.
  #pairing = false;

  #shuttingDown = false;

  // Two facts about the current socket. The transport is open once WhatsApp has
  // said so; the runtime is ready once the core barrier has finished. Both are
  // false whenever there is no current socket.
  #transportConnected = false;
  #runtimeReady = false;
  #receivedPendingNotifications = false;

  // The generation whose `open` has been accepted. A second `open` for the
  // same socket is ignored rather than published over a connected state.
  #openedGeneration = 0;

  // The proxy the live socket was actually built with, and how it reads. The
  // fingerprint contains the password, so it stays here — only the boolean
  // "would a reconnect change anything" reaches a browser.
  #proxyFingerprint = null;
  #proxyLabel = null;
  #proxyConfig = null;

  #qr = null;
  #pairingCode = null;
  #pairingIntent = { method: "qr", phone: null };
  // Bumped whenever the pairing intent changes. A request captures it, so a
  // phone switch makes the in-flight request stale even if the phone later
  // returns to the same number. Request identity, not phone equality, is the
  // fence.
  #pairingRequestEpoch = 0;
  #pairingCodeRequest = null;
  #reason = null;
  #detail = null;
  #lastDisconnect = null;
  #isOnline = true;
  #wasActiveBeforeOffline = false;

  // Re-reads the acceptance record while the session waits in
  // consent_required. Deliberately ref'd, like the retry timer: in headless it
  // is the only thing keeping the process up until somebody accepts.
  #consentTimer = null;

  constructor({
    createSocket = createWhatsAppSocket,
    attachListeners = setupEventListeners,
    // The core barrier: awaited, required. A throw keeps the session from ever
    // reaching `connected`. Defaults to runConnectionBarrier.
    onOpen,
    // The group-metadata warm-up, started after readiness. When a caller
    // injects its own `onOpen` it owns its warm-up too, so this defaults to
    // none; the default `onOpen` brings the real one.
    warmUp,
    // The wipe of last resort. A socket hands us its own clearAll(), but a
    // session that is disconnected — 403, 405, retries exhausted, or simply
    // restarted — has no socket to ask, and that is exactly when an operator
    // wants to unlink and pair a different account. Looked up on the store at
    // call time so a retry sees the live deleter.
    clearCredentials = () => store.authClearAll(),
    initializeScheduledJobs = null,
    stopScheduledJobs = null,
    // Read at socket-creation time, never cached at import: the operator can
    // change the proxy from the panel and the next connection must use it.
    // Injectable so a test can drive the whole state machine without a proxy.
    loadProxy = readProxyConfig,
    buildProxyAgents = createProxyAgents,
    emit = () => {},
    retryDelaysMs = RETRY_SCHEDULE_MS,
    log = logger,
    // Detail that belongs only in the sanitized debug log.
    debugLog = logger.debugOnly,
    pairingCodeDelayMs = 1500,
    isLinked = isPairedSession,
    clearDirectory = clearAccountScopedState,
    // Asked before every socket. `{ ok, reason }`; anything but ok === true
    // keeps the session in consent_required. Injectable so the state machine
    // can be tested without a database.
    checkConsent = () => consent.consentStatus(),
    consentPollMs = CONSENT_POLL_MS,
    initialOnline = true,
  } = {}) {
    this.createSocket = createSocket;
    this.attachListeners = attachListeners;
    this.onOpen = onOpen ?? runConnectionBarrier;
    this.warmUp = warmUp !== undefined ? warmUp : onOpen ? null : warmGroupMetadata;
    this.initializeScheduledJobs = initializeScheduledJobs;
    this.stopScheduledJobs = stopScheduledJobs;
    this.isLinked = isLinked;
    this.clearDirectory = clearDirectory;
    this.loadProxy = loadProxy;
    this.buildProxyAgents = buildProxyAgents;
    this.emitEvent = emit;
    this.clearCredentials = clearCredentials;
    this.retryDelaysMs = retryDelaysMs;
    this.log = log;
    this.debugLog = debugLog;
    this.pairingCodeDelayMs = pairingCodeDelayMs;
    this.checkConsent = checkConsent;
    this.consentPollMs = consentPollMs;
    this.#isOnline = !!initialOnline;
  }

  // -------------------------------------------------------------------------
  // what the outside world can see
  // -------------------------------------------------------------------------

  /** The live socket, or null. Callers must not cache it across a reconnect. */
  get socket() {
    return this.#socket;
  }

  get state() {
    return this.#state;
  }

  /**
   * The QR waiting to be scanned, or null.
   *
   * Deliberately not part of getState(): that snapshot is broadcast to every
   * open panel on every transition, and there is no reason to put a pairing
   * code through it more than once. A dashboard that loads while a code is
   * already up asks for it here instead.
   */
  get qr() {
    return this.#qr;
  }

  /**
   * The 8-character pairing code, or null. Same rule as `qr`: not in getState().
   */
  get pairingCode() {
    return this.#pairingCode;
  }

  /** The one presentation value every surface renders from (PHASE-02B-CONTRACT §3). */
  #deriveStage(pairingMethod, hasQr, hasPairingCode) {
    if (this.#state === S.CONNECTED) return "ready";
    if (this.#transportConnected && !this.#runtimeReady) return "initializing";
    if (this.#state === S.WAITING_FOR_QR && pairingMethod === "pairing") {
      return hasPairingCode ? "awaiting_code" : "requesting_code";
    }
    if (this.#state === S.WAITING_FOR_QR && pairingMethod === "qr") {
      return hasQr ? "awaiting_qr" : "starting";
    }
    return this.#state;
  }

  /** Everything the dashboard needs to render the Connection screen. */
  getState() {
    const terminal =
      this.#state === S.LOGGED_OUT || this.#state === S.RETRY_EXHAUSTED || this.#state === S.ERROR;
    const hasQr = !!this.#qr;
    const hasPairingCode = !!this.#pairingCode;
    const pairingMethod = this.#pairingIntent?.method === "pairing" ? "pairing" : "qr";

    return {
      state: this.#state,
      stage: this.#deriveStage(pairingMethod, hasQr, hasPairingCode),
      status: legacyStatus(this.#state, pairingMethod, hasQr, hasPairingCode),
      attemptId: String(this.#generation),
      since: this.#since,
      attempt: this.#attempt,
      maxAttempts: this.retryDelaysMs.length,
      nextRetryAt: this.#nextRetryAt,
      canStart:
        !BUSY_STATES.has(this.#state) &&
        !this.#loggingOut &&
        !this.#shuttingDown &&
        !this.#incompleteUnlink(),
      canStop: BUSY_STATES.has(this.#state),
      // Not "is it connected": a pairing that WhatsApp has refused (403, 405)
      // leaves dead credentials behind, and unlinking is the only way out of
      // it. The one state with nothing to unlink is the one that just did.
      // ERROR unlink_incomplete stays unlinkable: that is the retry.
      canUnlink: this.#state !== S.LOGGED_OUT && !this.#loggingOut && !this.#shuttingDown,
      // Finished WhatsApp pairing — resume/connect, do not offer QR/pair.
      // An unfinished wipe must not claim the surviving credentials are usable.
      linked: this.#state !== S.LOGGED_OUT && !this.#incompleteUnlink() && this.isLinked(),
      // Redacted — never the password. Null when the socket is direct.
      proxy: this.#proxyLabel,
      // True when the saved proxy settings differ from what the live socket was
      // built with, i.e. a reconnect would actually change something. Only the
      // answer crosses the wire, never the fingerprint it was computed from.
      proxyChanged: this.#proxyIsStale(),
      connected: this.#state === S.CONNECTED,
      // Transport and readiness are separate facts. `connected` follows the
      // state, which is published only once the runtime is ready.
      transportConnected: this.#transportConnected,
      runtimeReady: this.#runtimeReady,
      receivedPendingNotifications: this.#receivedPendingNotifications,
      consentRequired: this.#state === S.CONSENT_REQUIRED,
      isOnline: this.#isOnline,
      terminal,
      hasQr,
      hasPairingCode,
      pairingMethod,
      pairingPhone: pairingMethod === "pairing" ? this.#pairingIntent.phone : null,
      reason: this.#reason,
      detail: this.#detail,
      lastDisconnect: this.#lastDisconnect,
      user: this.#socket?.user
        ? { id: this.#socket.user.id || null, name: this.#socket.user.name || null }
        : null,
    };
  }

  // -------------------------------------------------------------------------
  // commands
  // -------------------------------------------------------------------------

  /**
   * Set device internet connectivity state.
   *
   * When offline (false):
   * - Pauses active connection attempts and cancels pending retry timers.
   * - Transitions to S.PAUSED without exhausting retries.
   * - A session in no NETWORK_RESUME_STATES state keeps its state.
   *
   * When online (true):
   * - Restores connection if it was active before going offline or currently paused.
   * - Resets the retry attempt counter so a fresh retry ladder is available.
   */
  async setInternetOnline(online, { reason = "network" } = {}) {
    const isOnline = !!online;
    if (this.#isOnline === isOnline) return this.getState();
    this.#isOnline = isOnline;

    if (!isOnline && !NETWORK_RESUME_STATES.has(this.#state)) {
      // Nothing was asked to run. Pausing here made network restore call
      // start(), which opened a pairing socket or the Terms gate on its own.
      this.#wasActiveBeforeOffline = false;
      this.log.warn("[Session] Device is offline");
      return this.getState();
    }

    if (!isOnline) {
      this.log.warn("[Session] Device is offline — pausing WhatsApp connection and retries");
      this.#wasActiveBeforeOffline = BUSY_STATES.has(this.#state) || this.#state === S.PAUSED;
      this.#cancelRetry();
      this.#clearQr();

      // #destroySocket() bumps the generation only when a socket exists.
      // createSocket can still be in flight with #socket null; that attempt
      // has to become stale too, or #open would adopt it after the pause.
      if (this.#socket) {
        await this.#destroySocket();
      } else {
        this.#generation += 1;
      }
      this.#markNotReady();
      this.#transition(S.PAUSED, {
        reason: "offline",
        detail: "Device is offline. Connection and retries are paused until internet is restored.",
      });
      return this.getState();
    }

    this.log.info("[Session] Device is back online — restoring WhatsApp connection");
    if (this.#wasActiveBeforeOffline || this.#state === S.PAUSED) {
      this.#wasActiveBeforeOffline = false;
      this.#attempt = 0;
      this.#cancelRetry();
      const { method, phone } = this.#pairingIntent || {};
      const startOpts =
        method === "pairing" && phone
          ? { reason: "network_restored", method, phone }
          : { reason: "network_restored" };
      await this.start(startOpts);
    }
    return this.getState();
  }

  get isOnline() {
    return this.#isOnline;
  }

  /**
   * Bring the session up. Idempotent while a socket exists or one is being
   * made, except when that attempt was overtaken and the session should still
   * be running: then this opens one replacement.
   */
  async start({ reason = "manual", method, phone } = {}) {
    if (this.#shuttingDown) return this.getState();

    if (this.#loggingOut) {
      await this.#loggingOut.catch(() => {});
      return this.getState();
    }

    // Before pairing intent and before #open. A marker left by a failed wipe,
    // including one written by a previous process, must not open a socket.
    if (this.#refuseIncompleteUnlink()) return this.getState();

    if (this.#state === S.PAUSED && !this.#isOnline) {
      return this.getState();
    }

    let resume = false;
    if (this.#starting) {
      await this.#starting.catch(() => {});
      resume = this.#resumeAfterStart;
      this.#resumeAfterStart = false;
      if (!resume || this.#shuttingDown || this.#loggingOut || !this.#isOnline) {
        return this.getState();
      }
    }
    if (
      !resume &&
      this.#state === S.WAITING_FOR_QR &&
      this.#pairing &&
      !this.isLinked() &&
      this.#pairingIntent.method === "pairing" &&
      method === "pairing"
    ) {
      const nextIntent = parseStartOptions({ method, phone });
      if (nextIntent.phone === this.#pairingIntent.phone) return this.getState();
      this.#setPairingIntent(nextIntent);
      this.#clearQr();
      this.#transition(S.WAITING_FOR_QR, {
        reason,
        detail: "Waiting for a pairing code…",
      });
      return this.getState();
    }
    if (!resume && BUSY_STATES.has(this.#state) && this.#state !== S.PAUSED) return this.getState();

    // A known pairing reuses the stored session. Do not request a pairing code.
    if (this.isLinked()) {
      this.#resetPairingIntent();
    } else if (this.#state !== S.CONSENT_REQUIRED || method != null) {
      // A Start pressed while waiting for consent must not replace an earlier
      // pairing-code request with the default QR choice.
      this.#setPairingIntent(parseStartOptions({ method, phone }));
    }

    // A manual start clears whatever the last failure left behind.
    this.#cancelRetry();
    this.#attempt = 0;

    this.#starting = this.#open({ reason });
    try {
      await this.#starting;
    } finally {
      this.#starting = null;
    }
    return this.getState();
  }

  /**
   * Take the session down on purpose. No retry follows, because the generation
   * is bumped before the socket is told to end — its close event is already
   * stale by the time it fires.
   */
  async stop({ reason = "manual", state = S.IDLE, detail = null, reconnecting = false } = {}) {
    this.#cancelRetry();
    this.#stopConsentWatch();
    this.#attempt = 0;

    // Intent before the wait. Otherwise a resume waiting on the same attempt
    // can install a socket after stop has already looked and found none.
    await this.#settleStarts();
    if (this.#loggingOut) await this.#loggingOut.catch(() => {});

    // Again after the await: a close that landed while we were waiting is
    // entitled to schedule a retry, and it would outlive this stop.
    this.#cancelRetry();
    this.#attempt = 0;

    await this.#destroySocket();
    if (!reconnecting) this.#recovery.clear();
    this.#markNotReady();
    this.#clearQr();
    this.#pairing = false;
    this.#resetPairingIntent();
    // A failed unlink stays in ERROR. Idle would look startable while the
    // credentials and the marker are still there.
    if (this.#incompleteUnlink()) return this.#failUnlink();
    this.#transition(state, { reason, detail });
    return this.getState();
  }

  /**
   * Unlink the WhatsApp account: ask WhatsApp to drop the companion device,
   * then clear the credentials whether or not that call got through.
   */
  async logout() {
    if (this.#loggingOut) {
      await this.#loggingOut;
      return this.getState();
    }
    // The snapshot is taken after this promise settles. #runLogout resolves
    // while the flag is still set, and canUnlink is false for that whole time.
    let release = () => {};
    let reject = () => {};
    const done = new Promise((resolve, fail) => {
      release = resolve;
      reject = fail;
    });
    // The initiating caller gets the rejection below; concurrent callers share
    // it through done. A single caller must not leave an unhandled rejection.
    done.catch(() => {});
    this.#loggingOut = done;
    try {
      await this.#runLogout();
    } catch (error) {
      reject(error);
      throw error;
    } finally {
      this.#loggingOut = null;
      release();
    }
    return this.getState();
  }

  /** Boot recovery before any pairing is resumed. Returns whether unlink still blocks start. */
  async recoverPendingUnlink() {
    let pending;
    try {
      pending = store.isUnlinkPending();
    } catch (error) {
      this.log.error({ err: error }, "[Session] could not read the pending-unlink marker at boot");
      this.#failUnlink();
      return true;
    }
    if (!pending) return false;
    try {
      await this.logout();
    } catch (error) {
      if (error.code !== "UNLINK_NOT_STARTED") throw error;
      // The saved intent still blocks pairing even if storage refuses this retry.
      this.#failUnlink();
    }
    return this.#refuseIncompleteUnlink();
  }

  async #runLogout() {
    // Persist intent before changing the epoch, timers or socket. If this fails,
    // restart may safely resume the pairing: WhatsApp was never asked to log out.
    const retry = this.#incompleteUnlink();
    try {
      store.markUnlinkPending();
    } catch (cause) {
      this.log.error({ err: cause }, "[Session] could not start unlink");
      const error = new Error(
        "Unlink could not start: Levix could not save its progress. " +
          "Check free storage and try again.",
        { cause },
      );
      error.code = "UNLINK_NOT_STARTED";
      throw error;
    }

    // Before the first await, so work already running for this account drops
    // its account-scoped writes. Wait for an in-flight start without bumping
    // the generation, so that start adopts its socket and logout tears it down.
    this.#resumeAfterStart = false;
    advanceAccountEpoch();
    clearTransientCapabilityState();
    this.#cancelRetry();
    this.#stopConsentWatch();
    if (this.#starting) await this.#starting.catch(() => {});

    const sock = this.#socket;
    const clearAll = this.#clearAll;
    const fence = this.#fenceAuth;
    this.#socket = null;
    this.#clearAll = null;
    this.#fenceAuth = null;
    this.#pairing = false;
    this.#resetPairingIntent();
    this.#markNotReady(sock);

    // Stale from here on: whatever the socket emits while logging out is not
    // allowed to schedule anything.
    this.#generation += 1;
    this.#cancelRetry();
    this.#attempt = 0;
    this.#clearQr();
    // Reaction work for this socket must stop now, not after the logout wait below.
    if (sock) disposeReactionIntake(sock);
    this.#recovery.clear();
    this.#fence(fence);

    if (sock) {
      try {
        await withTimeout(sock.logout(), SOCKET_CLOSE_TIMEOUT_MS);
      } catch (error) {
        this.log.warn({ err: error }, "[Session] logout call failed, clearing credentials anyway");
      }
      // Before the wipe, not after. The auth state's clearAll() empties the
      // table but leaves `state.creds` populated in memory, so one more
      // creds.update from a socket still finishing its teardown would write
      // the dead credentials straight back in.
      this.#detach(sock);
      try {
        await withTimeout(sock.end?.(undefined), SOCKET_CLOSE_TIMEOUT_MS);
      } catch {}
    }

    // If any socket was installed while teardown was awaited, fence and tear
    // it down before and after wiping credentials.
    if (this.#starting) await this.#starting.catch(() => {});
    if (this.#socket || this.#fenceAuth) {
      await this.#destroySocket();
    }

    // The marker commits before the credential transaction, so a rolled-back
    // delete cannot erase it. The first attempt uses the socket's clearAll.
    // A retry uses the store wipe: that clearAll belongs to a socket we stopped.
    const wiped = await this.#wipeCredentials(clearAll, { retry });

    if (this.#starting) await this.#starting.catch(() => {});
    if (this.#socket || this.#fenceAuth) {
      await this.#destroySocket();
    }

    this.#socket = null;
    this.#clearAll = null;
    this.#fenceAuth = null;
    this.#pairing = false;
    this.#resetPairingIntent();
    this.#markNotReady();
    this.#stopJobs();
    if (!wiped) {
      clearTransientCapabilityState();
      return this.#failUnlink();
    }
    return this.#finishUnlink({
      reason: "unlinked",
      detail: "The WhatsApp account was unlinked. Start a session to pair a new one.",
    });
  }

  /**
   * Take the session down and bring it straight back up.
   *
   * This is what "Reconnect to apply" runs. It is composed from the two
   * lifecycle methods that already exist rather than being a second path to a
   * socket: stop() cancels the retry and ends the current connection, start()
   * re-reads the settings — including the proxy — and opens a new one. Nothing
   * outside this class ever creates a socket.
   */
  async reconnect({ reason = "reconnect" } = {}) {
    if (this.#shuttingDown) return this.getState();
    await this.stop({ reason, state: S.IDLE, reconnecting: reason !== "restore-activation" });
    return this.start({ reason });
  }

  /** Process shutdown: cancel everything and never reconnect again. */
  async shutdown() {
    this.#shuttingDown = true;
    this.#cancelRetry();
    this.#stopConsentWatch();
    await this.#settleStarts();
    if (this.#loggingOut) await this.#loggingOut.catch(() => {});
    this.#cancelRetry();
    await this.#destroySocket();
    this.#recovery.clear();
    this.#markNotReady();
    this.#pairing = false;
    this.#resetPairingIntent();
    // A code left in the database would be served by GET /qr on the next boot,
    // long after the socket that issued it died.
    this.#clearQr();
    this.#transition(S.IDLE, { reason: "shutdown" });
  }

  // -------------------------------------------------------------------------
  // the socket
  // -------------------------------------------------------------------------

  async #open({ reason }) {
    // Before the Terms gate. The retry timer calls #open() directly, and an
    // unfinished wipe must not create a socket on any of those paths.
    if (this.#refuseIncompleteUnlink()) return;

    // The Terms gate (ADR-006). First, before the offline check and before any
    // socket: start(), the retry timer, network restore, !restart and the
    // panel all arrive here, so this is the one place a missing acceptance can
    // be enforced on every path. Pairing credentials are not touched.
    if (!this.#consentAllows()) return;

    if (!this.#isOnline) {
      this.#wasActiveBeforeOffline = true;
      this.#transition(S.PAUSED, {
        reason: "offline",
        detail: "Device is offline. Connection and retries are paused until internet is restored.",
      });
      return;
    }

    // Whatever code was on offer belonged to the previous attempt.
    this.#clearQr();
    // The previous close stays visible while the session sits in disconnected,
    // retry_exhausted, logged_out or error, and through the reconnecting wait.
    // This attempt has not failed. The retry timer calls #open() directly, so
    // the ladder drops the stale failure here too. #onOpen() clears it again.
    this.#lastDisconnect = null;
    // The detail belongs here rather than after the socket exists. A paired
    // install is already `starting` by then, so announcing it twice put two
    // identical transitions ~30 ms apart into the log and the panel's feed.
    this.#transition(S.STARTING, { reason, detail: "Connecting to WhatsApp" });

    // Stop and shutdown bump the generation before they wait. Offline does too.
    // Logout does not: it adopts this socket, then tears it down. Creating a
    // socket is asynchronous, so the attempt rechecks when it comes back.
    const startedAt = this.#generation;

    // Read per attempt, so changing the proxy and pressing Reconnect is all it
    // takes. A configuration that does not validate fails the attempt with the
    // operator's own mistake rather than dialling out wrongly.
    let proxyConfig;
    let proxy = null;
    try {
      proxyConfig = this.loadProxy();
      proxy = this.buildProxyAgents(proxyConfig);
    } catch (error) {
      this.log.error({ err: error?.message }, "[Session] the proxy configuration is not usable");
      this.#proxyFingerprint = null;
      this.#proxyLabel = null;
      this.#resetPairingIntent();
      this.#transition(S.ERROR, {
        reason: "proxy_invalid",
        // normalizeProxyConfig() only ever throws messages about the shape of
        // the settings, never about their values, so this is safe to show.
        detail: error?.message || "The proxy configuration is not usable",
      });
      return;
    }

    this.#proxyFingerprint = proxyFingerprint(proxyConfig);
    this.#proxyLabel = redactProxy(proxyConfig);
    this.#proxyConfig = proxyConfig;

    let created;
    let createError = null;
    try {
      created = await this.createSocket({
        proxy,
        pairingCode: !this.isLinked() && this.#pairingIntent.method === "pairing",
      });
    } catch (error) {
      createError = error;
    }

    if (this.#shuttingDown || this.#generation !== startedAt) {
      // Overtaken, including by offline while createSocket was still running.
      // Adopt nothing and do not turn a pause into ERROR. A rejection has no
      // socket to throw away.
      if (created?.sock) {
        this.log.warn("[Session] discarding a socket whose start was overtaken");
        this.#fence(created.fence);
        this.#detach(created.sock);
        try {
          await withTimeout(created.sock?.end?.(undefined), SOCKET_CLOSE_TIMEOUT_MS);
        } catch {}
      }
      this.#noteOvertakenStart(startedAt);
      return;
    }

    if (createError) {
      this.log.error({ err: createError }, "[Session] failed to create the WhatsApp socket");
      this.#resetPairingIntent();
      this.#transition(S.ERROR, {
        reason: "socket_failed",
        detail:
          describeProxyFailure(createError, proxyConfig) ||
          createError?.message ||
          "Could not create the WhatsApp socket",
      });
      return;
    }

    const { sock, saveCreds, clearAll, fence, isPaired } = created;

    this.#fence();
    const generation = (this.#generation += 1);
    this.#socket = sock;
    this.#clearAll = clearAll;
    this.#fenceAuth = typeof fence === "function" ? fence : null;
    // An install with no pairing yet is on a pairing attempt: its closes are
    // terminal until a phone has actually scanned the code.
    this.#pairing = !isPaired;
    // Nothing is ready until this socket has been through the barrier. Marked
    // before the listeners exist, so no message can reach a handler first.
    this.#markNotReady(sock);

    const isLiveSocket = () => this.#socket === sock && this.#generation === generation;
    sock[LIVE_CHECK] = isLiveSocket;

    const disposeListeners = this.attachListeners(sock, {
      generation,
      recovery: this.#recovery,
      isLiveSocket,
      saveCreds,
      onConnectionUpdate: (update) => this.#onConnectionUpdate(generation, update),
      onHandshakeRejected: (response) => this.#onHandshakeRejected(generation, sock, response),
    });
    if (typeof disposeListeners === "function") this.#listenerDisposers.set(sock, disposeListeners);

    // Only the unpaired case changes state here: the socket exists and a code
    // is about to be offered. A paired install stays `starting` with the same
    // detail it was given above, so it gets no second event.
    if (this.#pairing) {
      const waitingForCode = this.#pairingIntent.method === "pairing";
      this.#transition(S.WAITING_FOR_QR, {
        reason,
        detail: waitingForCode ? "Waiting for a pairing code…" : "Waiting for a QR code",
      });
    }

    this.log.info("[Session] WhatsApp socket created");
  }

  /**
   * The server answered the WebSocket handshake with an HTTP status.
   *
   * In practice this is the proxy: 407 for bad credentials, 403 for a proxy
   * that will not tunnel to WhatsApp. Nothing else in Baileys reacts to it, so
   * without this the attempt hangs in `starting` forever.
   *
   * The response is turned into a normal close on the socket itself, so the
   * ordinary state machine decides what happens next — this does not classify
   * anything or schedule anything of its own.
   */
  #onHandshakeRejected(generation, sock, response) {
    if (generation !== this.#generation) return;

    const status = response?.statusCode ?? 0;
    const viaProxy = !!this.#proxyConfig?.enabled;
    const detail =
      viaProxy && (status === 407 || status === 401)
        ? `The proxy at ${this.#proxyLabel} rejected the username or password (HTTP ${status}).`
        : viaProxy
          ? `The proxy at ${this.#proxyLabel} refused to connect to WhatsApp (HTTP ${status}).`
          : `WhatsApp refused the connection (HTTP ${status}).`;

    this.log.error(`[Session] handshake rejected with HTTP ${status} — ${detail}`);

    // Baileys' end() is idempotent and emits the close through the normal
    // path, so the retry policy and the terminal classification stay exactly
    // where they already live.
    const error = new Error(detail);
    error.output = { statusCode: status || 500, payload: { error: detail } };
    Promise.resolve(sock?.end?.(error)).catch(() => {});
  }

  /**
   * Is the work a continuation started still the current work?
   *
   * True only when the generation it captured is still current, the socket it
   * captured is still the live one, and the process is not shutting down.
   * Every close, stop, unlink, pause and replacement moves at least one of the
   * three. Asked after every await in the open path: a continuation that fails
   * it returns without transitioning, emitting or writing session fields.
   */
  #isCurrentWork(generation, sock) {
    return (
      !this.#shuttingDown &&
      sock != null &&
      this.#generation === generation &&
      this.#socket === sock
    );
  }

  /**
   * The socket (when given) and the session stop counting as ready. Idempotent;
   * called wherever a socket stops being the current one.
   */
  #markNotReady(sock = null) {
    this.#transportConnected = false;
    this.#runtimeReady = false;
    this.#receivedPendingNotifications = false;
    if (sock) markRuntimeReady(sock, false);
  }

  /** Close the auth-store fence for a socket we are tearing down or unlinking. */
  #fence(fence = this.#fenceAuth) {
    if (fence === this.#fenceAuth) {
      this.#fenceAuth = null;
    }
    if (typeof fence !== "function") return;
    try {
      fence();
    } catch (error) {
      this.log.debug({ err: error?.message }, "[Session] auth fence threw");
    }
  }

  /**
   * The attempt that just returned was no longer current. If the device is
   * online again and the session should be running, the start() waiting on
   * this attempt opens one replacement. Same condition as setInternetOnline(true).
   */
  #noteOvertakenStart(startedAt) {
    const stopped = this.#terminalGeneration > startedAt;
    this.#resumeAfterStart =
      !stopped &&
      !this.#shuttingDown &&
      !this.#loggingOut &&
      this.#isOnline &&
      (this.#wasActiveBeforeOffline || this.#state === S.PAUSED);
  }

  // stop and shutdown. Bump before waiting so an attempt already in
  // createSocket cannot adopt, and so a resume queued on that attempt cannot
  // open a replacement. Then wait out any replacement that still appeared.
  #markTerminalIntent() {
    this.#resumeAfterStart = false;
    this.#generation += 1;
    this.#terminalGeneration = this.#generation;
  }

  async #settleStarts() {
    this.#markTerminalIntent();
    let pending = this.#starting;
    while (pending) {
      await pending.catch(() => {});
      pending = this.#starting;
      if (pending) this.#markTerminalIntent();
    }
  }

  /** Cut every wire back from a socket we are done with. */
  #detach(sock) {
    disposeReactionIntake(sock);
    clearMediaTransport(sock);
    try {
      require("../extensions/autoReply.cjs").abortSocketJobs(sock);
    } catch {}
    const dispose = sock ? this.#listenerDisposers.get(sock) : undefined;
    if (sock) this.#listenerDisposers.delete(sock);
    if (typeof dispose === "function") {
      try {
        dispose();
      } catch (error) {
        this.log.debug({ err: error?.message }, "[Session] listener dispose threw");
      }
    }
    for (const event of ["connection.update", "creds.update"]) {
      try {
        sock?.ev?.removeAllListeners?.(event);
      } catch {}
    }
  }

  /** End the current socket without letting its close event mean anything. */
  async #destroySocket() {
    this.#fence();
    const sock = this.#socket;
    if (!sock) {
      this.#markNotReady();
      return;
    }

    this.#generation += 1;
    this.#socket = null;
    this.#clearAll = null;
    this.#markNotReady(sock);

    this.#detach(sock);
    try {
      require("../extensions/autoReply.cjs").abortAccountJobs();
    } catch {}
    this.#stopJobs();
    this.#proxyFingerprint = null;
    this.#proxyLabel = null;
    this.#proxyConfig = null;
    try {
      await withTimeout(sock.end?.(undefined), SOCKET_CLOSE_TIMEOUT_MS);
    } catch (error) {
      this.log.debug({ err: error?.message }, "[Session] socket end threw");
    }
  }

  /**
   * Would reconnecting pick up a different proxy than the one in use?
   *
   * False whenever nothing is connected — there is no socket to be stale, and
   * the next Start reads the settings fresh anyway.
   */
  #proxyIsStale() {
    if (this.#proxyFingerprint === null) return false;
    try {
      return proxyFingerprint(this.loadProxy()) !== this.#proxyFingerprint;
    } catch {
      // Settings that no longer validate (half-edited host, say) are not a
      // reason to nag; the next Start will report the real error.
      return false;
    }
  }

  /** Scheduled jobs live exactly as long as the socket they send through. */
  #stopJobs() {
    try {
      this.stopScheduledJobs?.();
    } catch (error) {
      this.log.warn({ err: error }, "[Session] stopping the scheduled jobs failed");
    }
  }

  // -------------------------------------------------------------------------
  // events from Baileys
  // -------------------------------------------------------------------------

  async #onConnectionUpdate(generation, update) {
    // A socket we have already replaced. Nothing it says can matter.
    if (generation !== this.#generation) return;

    const { connection, lastDisconnect, qr, isNewLogin, receivedPendingNotifications } =
      update || {};

    if (receivedPendingNotifications === true && this.#isCurrentWork(generation, this.#socket)) {
      this.#receivedPendingNotifications = true;
    }

    if (qr) {
      await this.#onQr(generation, qr);
      // The code may have waited on a pairing-code request. A close, stop,
      // unlink or replacement during that wait made this update stale.
      if (generation !== this.#generation) return;
    }

    // The phone scanned the code. Pairing succeeded even though the connection
    // is about to be torn down and restarted — this is WhatsApp's own login
    // handshake, not a failed attempt.
    if (isNewLogin) {
      this.#pairing = false;
      this.#clearQr();
      this.#transition(S.LINKING, {
        reason: "paired",
        detail: "Paired. Finishing the handshake…",
      });
    }

    if (connection === "open") await this.#onOpen(generation);
    else if (connection === "close") await this.#onClose(lastDisconnect);
  }

  async #onQr(generation, qr) {
    const sock = this.#socket;
    if (!this.#isCurrentWork(generation, sock)) return;
    // Pair-device readiness. In pairing-code mode the QR must not be shown;
    // requestPairingCode waits for this stanza (or queues until it arrives).
    if (this.#pairing && this.#pairingIntent.method === "pairing" && this.#pairingIntent.phone) {
      await this.#requestPairingCode(generation, sock);
      return;
    }

    this.#qr = qr;
    try {
      saveQrCode(qr);
    } catch (error) {
      this.log.warn({ err: error }, "[Session] failed to store the QR code");
    }
    this.#transition(S.WAITING_FOR_QR, {
      reason: "qr",
      detail: "Scan the code from WhatsApp → Linked devices.",
    });
    this.emitEvent("qr", qr);
  }

  async #requestPairingCode(generation = this.#generation, sock = this.#socket) {
    if (!this.#isCurrentWork(generation, sock) || !this.#pairing) return;
    const phone = this.#pairingIntent.method === "pairing" ? this.#pairingIntent.phone : null;
    if (!phone) return;
    if (this.#pairingCode) return;
    // One request per generation, whatever the phone intent is doing. A new
    // intent supersedes the pending request (its epoch moves); starting a
    // second RPC here would ask WhatsApp twice for one attempt. The follow-up
    // below asks for the current phone once the socket is free.
    if (this.#pairingCodeRequest?.generation === generation) return;
    if (typeof sock?.requestPairingCode !== "function") {
      this.log.error("[Session] this socket cannot request a pairing code");
      this.#pairing = false;
      this.#resetPairingIntent();
      this.#transition(S.ERROR, {
        reason: "pairing_unsupported",
        detail: "Pairing code is not available on this connection. Use QR instead.",
      });
      return;
    }

    const entry = {
      generation,
      phone,
      epoch: this.#pairingRequestEpoch,
      promise: null,
    };
    const isCurrentPairingRequest = () =>
      this.#pairingCodeRequest === entry &&
      entry.epoch === this.#pairingRequestEpoch &&
      this.#isCurrentWork(generation, sock) &&
      this.#pairing &&
      this.#pairingIntent.method === "pairing";

    // Published before the worker starts: its first fence runs synchronously,
    // before the first await, and must see itself as the current entry.
    this.#pairingCodeRequest = entry;
    entry.promise = (async () => {
      let timedOut = false;
      try {
        if (this.pairingCodeDelayMs > 0) {
          await new Promise((resolve) => setTimeout(resolve, this.pairingCodeDelayMs));
        }
        if (!isCurrentPairingRequest()) {
          this.log.debug("[Session] dropping stale pairing-code request before ask");
          return;
        }
        const raw = await beforePairingCodeDeadline(
          sock.requestPairingCode(phone),
          PAIRING_CODE_REQUEST_TIMEOUT_MS,
        );
        // A deadline does not cancel Baileys' RPC. A superseded hello may still
        // be registered: socket.js:1137 and auth-utils.js:447 share one key
        // pair; socket.js:1067 overwrites the one pairing code;
        // messages-recv.js:1284 and messages-recv.js:1151 then derive and use
        // a wrong shared key without an error.
        // Retire this socket instead of overlapping handshakes. A superseded
        // RPC that actually resolves or rejects can still use the follow-up.
        if (
          raw === PAIRING_CODE_DEADLINE &&
          this.#pairingCodeRequest === entry &&
          entry.epoch !== this.#pairingRequestEpoch &&
          this.#isCurrentWork(generation, sock) &&
          this.#pairing
        ) {
          this.#pairing = false;
          this.#resetPairingIntent();
          const teardown = this.#destroySocket();
          this.#transition(S.ERROR, {
            reason: "pairing_failed",
            detail:
              "Could not get a pairing code. The request timed out. Press Start to try again.",
          });
          await teardown;
          return;
        }
        if (!isCurrentPairingRequest()) {
          this.log.debug("[Session] dropping stale pairing-code response");
          return;
        }
        if (raw === PAIRING_CODE_DEADLINE) {
          timedOut = true;
          const error = new Error("pairing code request timed out");
          error.name = "PairingCodeTimeout";
          throw error;
        }
        this.#pairingCode = String(raw || "").replace(/\s|-/g, "");
        this.#transition(S.WAITING_FOR_QR, {
          reason: "pairing_code",
          detail: "Enter the code in WhatsApp → Linked devices → Link with phone number.",
        });
        this.emitEvent("pairing_code", {
          code: this.#pairingCode,
          phone,
        });
      } catch (error) {
        // Never log the provider's text or the phone number: either may carry
        // the pairing code, which must not reach diagnostics.
        if (!isCurrentPairingRequest()) {
          this.log.debug(
            { err: pairingErrorShape(error) },
            "[Session] ignored a superseded pairing-code request",
          );
          return;
        }
        this.log.error({ err: pairingErrorShape(error) }, "[Session] pairing code request failed");
        this.#pairing = false;
        this.#resetPairingIntent();
        this.#transition(S.ERROR, {
          reason: "pairing_failed",
          detail: timedOut
            ? "Could not get a pairing code. The request timed out. Try again."
            : "Could not get a pairing code. Check the number and try again.",
        });
      } finally {
        if (this.#pairingCodeRequest === entry) {
          this.#pairingCodeRequest = null;
        }
      }
    })();

    await entry.promise;

    // A phone change cannot cancel the Baileys RPC, so it supersedes the
    // request instead. Ask for the current phone as soon as that RPC settles,
    // or the operator is left with no code. Deliberately not awaited: the
    // superseded stanza must not wait for the new phone's code. A different
    // generation gets its own request from its own QR stanza.
    if (
      entry.generation === this.#generation &&
      entry.epoch !== this.#pairingRequestEpoch &&
      this.#pairingCodeRequest === null
    ) {
      // No caller awaits this follow-up: production already resolved the
      // superseded stanza above. Swallow its failure because it can only be a
      // throwing listener inside a request whose own errors are handled, and an
      // unhandled rejection would take the process down.
      this.#requestPairingCode(entry.generation, sock).catch(() => {});
    }
  }

  async #onOpen(generation) {
    const sock = this.#socket;
    if (!this.#isCurrentWork(generation, sock)) return;
    // One open per socket. Baileys does not repeat it; a repeat must not
    // publish "initializing" over a state that is already connected.
    if (this.#openedGeneration === generation) return;
    this.#openedGeneration = generation;

    this.#attempt = 0;
    this.#nextRetryAt = null;
    this.#pairing = false;
    this.#resetPairingIntent();
    this.#clearQr();
    this.#lastDisconnect = null;

    // The transport is up. The account is not usable yet: the permission
    // rosters are empty until the barrier below has run. Publish the state the
    // session is already in, so nothing says `connected` early.
    this.#transportConnected = true;
    this.#runtimeReady = false;
    const holding =
      this.#state === S.LINKING || this.#state === S.RECONNECTING ? this.#state : S.STARTING;
    this.#transition(holding, {
      reason: "initializing",
      detail: "Connected to WhatsApp. Finishing setup before commands run.",
    });

    const isCurrent = () => this.#isCurrentWork(generation, sock);
    let failure = null;
    try {
      await this.onOpen(sock, this.initializeScheduledJobs, { isCurrent });
    } catch (error) {
      failure = error;
    }

    // After the barrier, for success and failure alike. A close, stop, unlink,
    // pause or replacement while it ran already decided what happens; this
    // continuation must not stop, publish or write anything on top of that.
    if (!isCurrent()) return;

    if (failure) {
      if (failure?.code === "ACTIVATION_UNSAFE") {
        this.log.error(
          "[Session] Account activation rollback incomplete; stopping WhatsApp until recovery succeeds",
        );
        await this.stop({
          reason: "activation_unsafe",
          state: S.ERROR,
          detail: "Account recovery is incomplete. Restart Levix before connecting.",
        });
        return;
      }
      // Local work (SQLite and rosters) failed. Reconnecting does not repair
      // that, so no retry is scheduled: the operator's Start is the retry.
      // Credentials stay as they are.
      this.log.error({ err: failure }, "[Session] initialization failed; stopping WhatsApp");
      await this.stop({ reason: "init_failed", state: S.ERROR, detail: INIT_FAILED_DETAIL });
      return;
    }

    this.#runtimeReady = true;
    markRuntimeReady(sock, true);
    this.#transition(S.CONNECTED, { reason: "open", detail: null });

    this.#startWarmUp(generation, sock);
  }

  /**
   * The group-metadata warm-up. Starts after readiness is published and is
   * never awaited by it. A failure is a warning and nothing else. The fence
   * also covers the account epoch, sampled here after the barrier: backup
   * activation advances it inside the barrier, and a late write after an unlink
   * would repopulate the previous account's group directory.
   */
  #startWarmUp(generation, sock) {
    if (typeof this.warmUp !== "function") return;
    const epoch = accountEpoch();
    const isCurrent = () => this.#isCurrentWork(generation, sock) && accountEpoch() === epoch;
    let run;
    try {
      run = Promise.resolve(this.warmUp(sock, { isCurrent }));
    } catch (error) {
      run = Promise.reject(error);
    }
    run.catch((error) =>
      this.log.warn(
        { err: error },
        "[Session] group metadata warm-up failed; the session stays ready",
      ),
    );
  }

  async #onClose(lastDisconnect) {
    const statusCode = lastDisconnect?.error?.output?.statusCode;
    // The message first: for a WebSocket error the payload is only the HTTP
    // phrase for Boom's default 500, while the message names the real error.
    const reasonText =
      lastDisconnect?.error?.message || lastDisconnect?.error?.output?.payload?.error || "Unknown";

    this.#lastDisconnect = { statusCode: statusCode ?? null, reason: reasonText, at: Date.now() };
    const closedSocket = this.#socket;
    this.#socket = null;
    this.#markNotReady(closedSocket);
    // This socket is finished. Bump past it here rather than waiting for
    // #destroySocket(), which no-ops once #socket is null — otherwise a manual
    // stop from `reconnecting` would leave the dead socket's generation current
    // and anything it emitted afterwards would still be believed.
    this.#generation += 1;
    this.#fence();
    this.#detach(closedSocket);
    try {
      require("../extensions/autoReply.cjs").abortAccountJobs();
    } catch {}
    // The scheduled jobs were armed with that socket. Leaving them running
    // means a daily message firing into a closed connection, failing, and
    // being lost with nothing to show for it. The next open re-arms them.
    this.#stopJobs();

    // classifyDisconnect stays the only thing that decides terminal vs
    // recoverable. A proxy only ever enriches the sentence next to it.
    const verdict = classifyDisconnect(statusCode);
    if (verdict.terminal) this.#recovery.clear();
    const proxyNote = describeProxyFailure(lastDisconnect?.error, this.#proxyConfig);
    if (proxyNote && !verdict.terminal) {
      verdict.detail = verdict.detail ? `${proxyNote} ${verdict.detail}` : proxyNote;
    }

    this.log.warn(
      `[Session] Connection closed (${statusCode ?? "no status"}: ${reasonText}) — ${verdict.label}` +
        (this.#proxyLabel ? ` via ${this.#proxyLabel}` : ""),
    );
    this.debugLog.warn(
      { close: describeCloseError(lastDisconnect?.error), verdict: verdict.reason },
      "[Session] close detail",
    );

    if (this.#shuttingDown) return;

    if (!this.#isOnline) {
      this.#wasActiveBeforeOffline = true;
      this.#cancelRetry();
      this.#clearQr();
      return this.#transition(S.PAUSED, {
        reason: "offline",
        detail: `Connection closed (${statusCode ?? "no status"}: ${reasonText}). Paused until internet is restored.`,
      });
    }

    if (verdict.loggedOut) return this.#handleLoggedOut(verdict, closedSocket);
    if (verdict.terminal) {
      this.#clearQr();
      this.#pairing = false;
      this.#resetPairingIntent();
      const codeInfo = this.#lastDisconnect?.statusCode
        ? ` (${this.#lastDisconnect.statusCode}: ${this.#lastDisconnect.reason})`
        : "";
      return this.#transition(S.DISCONNECTED, {
        reason: verdict.reason,
        detail: `${verdict.detail || ""}${codeInfo}`.trim(),
      });
    }

    // A pairing attempt that closed before anyone scanned. Do not hand out
    // another code nobody asked for; drop the stale one and wait for a person.
    if (this.#pairing && !verdict.restartRequired) {
      this.#pairing = false;
      this.#resetPairingIntent();
      this.#clearQr();
      const codeInfo = this.#lastDisconnect?.statusCode
        ? ` (${this.#lastDisconnect.statusCode}: ${this.#lastDisconnect.reason})`
        : "";
      return this.#transition(S.DISCONNECTED, {
        reason: "pairing_cancelled",
        detail: `The pairing attempt ended before the code was scanned${codeInfo}. Start a session to try again.`,
      });
    }

    this.#scheduleRetry(verdict);
  }

  async #handleLoggedOut(verdict, closedSocket) {
    this.log.error("[Session] WhatsApp logged this device out. Clearing the stored credentials.");
    // WhatsApp already dropped the pairing. If saving intent fails here, stay
    // ERROR in this process. Restart may resume the surviving credentials, but
    // WhatsApp rejects them with 401 and takes this cleanup path again.
    // Before clearAll(), which is the first await on this path.
    this.#resumeAfterStart = false;
    advanceAccountEpoch();
    clearTransientCapabilityState();

    // Baileys destroys its emitter inside end() before this close is reported,
    // so there is normally nothing left to hear from. Being explicit costs
    // nothing and closes the one window where a late creds.update could write
    // the dead credentials back over the wipe below.
    this.#fence();
    this.#detach(closedSocket);
    this.#pairing = false;
    this.#resetPairingIntent();
    this.#clearQr();

    const clearAll = this.#clearAll;
    this.#clearAll = null;
    const wiped = await this.#wipeCredentials(clearAll);
    if (wiped) this.log.info("[Session] Credentials cleared");

    this.#cancelRetry();
    this.#attempt = 0;
    this.#stopJobs();
    if (!wiped) {
      clearTransientCapabilityState();
      return this.#failUnlink();
    }
    return this.#finishUnlink({ reason: verdict.reason, detail: verdict.detail });
  }

  // True when this process saw a failed wipe, or the marker is on disk.
  // A read error blocks start as pending. It never authorizes a wipe: boot
  // recovery and the wipe itself refuse to delete when the marker read throws.
  #incompleteUnlink() {
    return this.#unlinkFailed || this.#unlinkPending();
  }

  #unlinkPending() {
    try {
      return store.isUnlinkPending();
    } catch (error) {
      this.log.error({ err: error }, "[Session] could not read the pending-unlink marker");
      return true;
    }
  }

  #refuseIncompleteUnlink() {
    if (!this.#incompleteUnlink()) return false;
    this.#failUnlink();
    return true;
  }

  #failUnlink() {
    this.#unlinkFailed = true;
    this.#cancelRetry();
    this.#pairing = false;
    this.#resetPairingIntent();
    this.#clearQr();
    this.#transition(S.ERROR, {
      reason: "unlink_incomplete",
      detail: UNLINK_INCOMPLETE_DETAIL,
    });
    return this.getState();
  }

  #dropUnlinkMarker() {
    try {
      store.clearUnlinkPending();
      return true;
    } catch (error) {
      this.log.error({ err: error }, "[Session] failed to clear the pending-unlink marker");
      return false;
    }
  }

  // Account data is cleared only after this returns true. Epoch already moved
  // at the start of the unlink, so in-flight work drops its writes either way.
  async #wipeCredentials(clearAll, { retry = null } = {}) {
    let pendingBefore = false;
    try {
      pendingBefore = store.isUnlinkPending();
    } catch (error) {
      this.log.error({ err: error }, "[Session] could not read the pending-unlink marker");
      this.#unlinkFailed = true;
      return false;
    }
    if (!pendingBefore) {
      try {
        store.markUnlinkPending();
      } catch (error) {
        this.log.error({ err: error }, "[Session] failed to record the pending unlink");
        this.#unlinkFailed = true;
        return false;
      }
    }

    // Manual unlink saved intent before teardown. Use its earlier snapshot so
    // the first attempt still uses the live socket's clearAll, not the fallback.
    const retryWipe = retry ?? (pendingBefore || this.#unlinkFailed);
    try {
      if (retryWipe || typeof clearAll !== "function") {
        if (typeof this.clearCredentials !== "function") {
          throw new Error("No credential wipe is available");
        }
        await this.clearCredentials();
      } else {
        await clearAll();
      }
    } catch (error) {
      this.log.error({ err: error }, "[Session] failed to clear credentials");
      this.#unlinkFailed = true;
      return false;
    }
    return true;
  }

  // Account cleanup runs only once the credentials are gone. Keep the marker
  // on any cleanup failure or crash, so retry repeats the whole cleanup before
  // a new account can pair.
  #finishUnlink({ reason, detail }) {
    try {
      this.clearDirectory();
    } catch (error) {
      this.log.error({ err: error }, "[Session] failed to clear account data after unlink");
      return this.#failUnlink();
    }
    if (!this.#dropUnlinkMarker()) return this.#failUnlink();
    this.#unlinkFailed = false;
    this.#transition(S.LOGGED_OUT, { reason, detail });
    return this.getState();
  }

  // -------------------------------------------------------------------------
  // Terms consent
  // -------------------------------------------------------------------------

  /**
   * Continue a start that the Terms gate held back, if the installation now
   * has a valid acceptance. The panel calls this right after recording one;
   * the poll below calls it for an acceptance written by `levix terms`.
   */
  async recheckConsent() {
    if (this.#state !== S.CONSENT_REQUIRED || this.#shuttingDown) return this.getState();
    if (!this.#consentAllows()) return this.getState();
    this.#stopConsentWatch();
    const { method, phone } = this.#pairingIntent || {};
    return this.start({ reason: "consent_accepted", method, phone });
  }

  #readConsent() {
    try {
      const status = this.checkConsent();
      if (status !== null && typeof status === "object" && !Array.isArray(status)) return status;
    } catch (error) {
      this.log.error({ err: error }, "[Session] the Terms acceptance check failed");
    }
    // Fail closed: an answer we cannot read is not an acceptance.
    return { ok: false, reason: consent.REASONS.UNREADABLE };
  }

  #consentAllows() {
    const status = this.#readConsent();
    if (status.ok === true) return true;

    const reason =
      typeof status.reason === "string" && status.reason
        ? status.reason
        : consent.REASONS.NOT_ACCEPTED;
    if (this.#state !== S.CONSENT_REQUIRED) {
      this.log.warn(`[Session] WhatsApp waits for the Terms to be accepted (${reason})`);
      this.#clearQr();
      this.#pairing = false;
    }
    if (this.#state !== S.CONSENT_REQUIRED || this.#reason !== reason) {
      this.#transition(S.CONSENT_REQUIRED, { reason, detail: consent.describeReason(reason) });
    }
    this.#watchConsent();
    return false;
  }

  #watchConsent() {
    if (this.#consentTimer || this.#shuttingDown) return;
    this.#consentTimer = setInterval(() => {
      if (this.#state !== S.CONSENT_REQUIRED || this.#shuttingDown) {
        this.#stopConsentWatch();
        return;
      }
      this.recheckConsent().catch((error) =>
        this.log.error({ err: error }, "[Session] start after the Terms acceptance failed"),
      );
    }, this.consentPollMs);
  }

  #stopConsentWatch() {
    if (this.#consentTimer) {
      clearInterval(this.#consentTimer);
      this.#consentTimer = null;
    }
  }

  // -------------------------------------------------------------------------
  // retries
  // -------------------------------------------------------------------------

  #scheduleRetry(verdict) {
    if (!this.#isOnline) {
      this.#wasActiveBeforeOffline = true;
      this.#cancelRetry();
      this.#clearQr();
      return this.#transition(S.PAUSED, {
        reason: "offline",
        detail: "Device is offline. Connection and retries are paused until internet is restored.",
      });
    }

    // Never two timers. A close that arrives while one is pending replaces it
    // rather than adding to it.
    this.#cancelRetry();
    this.#clearQr();

    if (this.#attempt >= this.retryDelaysMs.length) {
      this.log.error(
        `[Session] ${this.retryDelaysMs.length} reconnect attempts failed. Levix stays up; start the session again from the panel.`,
      );
      this.#pairing = false;
      this.#resetPairingIntent();
      const codeInfo = this.#lastDisconnect?.statusCode
        ? ` (${this.#lastDisconnect.statusCode}: ${this.#lastDisconnect.reason})`
        : "";
      return this.#transition(S.RETRY_EXHAUSTED, {
        reason: "retry_exhausted",
        detail: `Gave up after ${this.retryDelaysMs.length} attempts${codeInfo}. Start the session to try again.`,
      });
    }

    const delayMs = this.retryDelaysMs[this.#attempt];
    this.#attempt += 1;
    this.#nextRetryAt = Date.now() + delayMs;

    this.log.warn(
      `[Session] Reconnecting in ${Math.round(delayMs / 1000)}s (attempt ${this.#attempt}/${this.retryDelaysMs.length})`,
    );

    const codeInfo = this.#lastDisconnect?.statusCode
      ? ` (${this.#lastDisconnect.statusCode}: ${this.#lastDisconnect.reason})`
      : "";
    this.#transition(S.RECONNECTING, {
      reason: verdict.reason,
      detail:
        `${verdict.detail ? `${verdict.detail} ` : ""}` +
        `Reconnecting (attempt ${this.#attempt} of ${this.retryDelaysMs.length})${codeInfo}.`,
    });

    this.#retryTimer = setTimeout(() => {
      this.#retryTimer = null;
      this.#nextRetryAt = null;
      if (this.#shuttingDown) return;
      if (this.#loggingOut) return;
      if (this.#starting) return;

      this.#starting = this.#open({ reason: "reconnect" })
        .catch((error) => this.log.error({ err: error }, "[Session] reconnect failed"))
        .finally(() => {
          this.#starting = null;
        });
    }, delayMs);

    // Deliberately NOT unref'd. Once the WhatsApp socket is gone, a headless
    // Levix has nothing else holding the event loop open — verified: the
    // database is synchronous and the log transport does not hold a ref — so an
    // unref'd timer would let the process exit during the wait instead of
    // reconnecting. Shutdown cancels this timer explicitly, so keeping it
    // ref'd cannot delay a SIGTERM.
  }

  #cancelRetry() {
    if (this.#retryTimer) {
      clearTimeout(this.#retryTimer);
      this.#retryTimer = null;
    }
    this.#nextRetryAt = null;
  }

  // -------------------------------------------------------------------------
  // bookkeeping
  // -------------------------------------------------------------------------

  #setPairingIntent(intent) {
    this.#pairingIntent = intent;
    this.#pairingRequestEpoch += 1;
  }

  #resetPairingIntent() {
    this.#setPairingIntent({ method: "qr", phone: null });
  }

  /**
   * Drop the pairing code, in memory and on disk.
   *
   * The row is deleted unconditionally rather than only when this process is
   * holding a code: a QR written by a previous process is unscannable, and
   * guarding on the in-memory copy left it in the database forever, where
   * GET /qr would happily serve it to somebody.
   */
  #clearQr() {
    const hadQr = this.#qr !== null;
    const hadCode = this.#pairingCode !== null;
    this.#qr = null;
    this.#pairingCode = null;
    try {
      deleteQrCode();
    } catch (error) {
      this.log.debug({ err: error?.message }, "[Session] failed to delete the stored QR");
    }
    if (hadQr) this.emitEvent("qr_cleared", {});
    if (hadCode) this.emitEvent("pairing_code_cleared", {});
  }

  #transition(state, { reason = null, detail = null } = {}) {
    if (state !== S.CONSENT_REQUIRED) this.#stopConsentWatch();
    const changed = state !== this.#state;
    this.#state = state;
    this.#reason = reason;
    this.#detail = detail;
    if (changed) this.#since = Date.now();

    const snapshot = this.getState();
    // `session` carries everything; `status_update` is the shape the dashboard
    // and the headless printer have always listened for.
    this.emitEvent("session", snapshot);
    this.emitEvent("status_update", { status: snapshot.status, state: snapshot.state });
  }
}

/** The numbers Baileys hands back, for anything that needs to name them. */
export { DisconnectReason };

export default WhatsAppSession;
