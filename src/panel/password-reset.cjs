// Password reset over WhatsApp or a verified recovery email.
//
// The panel password is a one-way hash (src/config/secrets.cjs) — there is
// nothing to "recover" from the hash. The operator proves they still hold a
// channel they set up: the linked WhatsApp account's own chat, or the recovery
// email saved in Settings. Both channels share one pending code, one throttle,
// and one `completeReset` (src/panel/one-time-code.cjs). A second request
// before the cooldown replaces nothing — it is refused, and the live code
// stays valid. An email code is bound to the address it was sent to. Removing
// or replacing that address drops it, and redeeming it is refused when the
// saved address is no longer that one. A WhatsApp code is not.
//
// Why a code rather than passkeys / biometrics (WebAuthn)? WebAuthn only
// exists in a secure context: HTTPS or localhost. A Levix panel is very often
// opened at plain http://<lan-ip>:3001, where no browser will offer a passkey
// at all. The code works on every shape of install, and `levix reset-password`
// on the server stays the offline fallback for when both channels are down.
//
// The code lives only in this process's memory — hashed, 10 minutes, five
// verification attempts, single use. A restart clears it, which is fine:
// requesting a new one costs one message. Requests are throttled per client
// (clientKey(), the same key the login throttle uses) and globally, and the
// throttle is the same whether the message goes to WhatsApp or to the relay.
// The global cooldown is what bounds a client that forges its key.
//
// Five guesses per code and one code a minute still add up to 7,200 guesses
// a day against a 6-digit code. Two budgets bound that. First, the send
// throttle caps delivered codes per channel per day (five), so a rotating
// client key cannot demand endless messages or fresh codes to guess at
// (security audit X-5d04b61917, X-faa025f298). Second, wrong codes count
// against one budget per client key: after MAX_FAILED_CODES_PER_DAY of them
// in 24 hours, that key is locked out of reset (requests and redemptions)
// until the oldest one ages out. The budget is per peer, not global — a
// global budget let any unauthenticated client lock the operator out of both
// doors forever (security audit X-1f40d038be, X-027b580ca6). `levix
// reset-password` on the server is not affected.

const logger = require("../utils/logger.cjs");
const secrets = require("../config/secrets.cjs");
const brand = require("../config/brand.cjs");
const { sendBotMessage } = require("../utils/sendBotMessage.cjs");
const { withLang, detectLang, t } = require("../utils/i18n.cjs");
const normalizeJid = require("../utils/normalizeJid.esm.js").default;
const { buildInteractive } = require("../messaging/interactive.cjs");
const { assertSelfDelivery } = require("../messaging/router.cjs");
const recoveryEmail = require("./recovery-email.cjs");
const {
  CODE_TTL_MS,
  MAX_CODE_ATTEMPTS,
  generateCode,
  checkAttempt,
  createThrottle,
} = require("./one-time-code.cjs");

// The backend's WhatsApp session manager, handed over by bootstrapPanel()
// next to the dashboard API's setSession(). Re-read the socket every time —
// a reconnect replaces it.
let session = null;
let pending = null; // { salt, hash, expiresAt, attempts, channel, email }
const throttle = createThrottle();
// Bumped by every reset request and by an address change. The commit after
// `await` stores a code only when it still owns this number, so a later
// request (or a removed address) cannot lose to an older in-flight send.
let resetGeneration = 0;
let emailGeneration = 0;

const FAILURE_WINDOW_MS = 24 * 60 * 60 * 1000;
const MAX_FAILED_CODES_PER_DAY = 10;
/**
 * Wrong-code times per client key, oldest first. The budget is per peer, not
 * global: a global budget let any unauthenticated client lock the operator
 * out of both reset doors with ten wrong codes, repeatably forever (security
 * audit X-1f40d038be, X-027b580ca6). One peer exhausting its own budget
 * locks only that peer; the operator's own wrong guesses still cost them
 * their own allowance.
 */
const failuresByPeer = new Map();

/** Seconds until this peer's reset unlocks, or 0. */
function lockedFor(peer, now = Date.now()) {
  const key = String(peer ?? "unknown");
  const failures = (failuresByPeer.get(key) || []).filter((at) => now - at < FAILURE_WINDOW_MS);
  failuresByPeer.set(key, failures);
  if (failures.length < MAX_FAILED_CODES_PER_DAY) return 0;
  return Math.max(1, Math.ceil((failures[0] + FAILURE_WINDOW_MS - now) / 1000));
}

function recordFailure(peer, now = Date.now()) {
  const key = String(peer ?? "unknown");
  const failures = failuresByPeer.get(key) || [];
  failures.push(now);
  failuresByPeer.set(key, failures);
}

function setSession(manager) {
  session = manager;
}

/** Tests: drop the in-memory reset code and the shared reset throttle. */
function _resetForTests() {
  pending = null;
  failuresByPeer.clear();
  throttle.reset();
}

/** Tests: drop only the send throttle, keeping codes and the failure budget. */
function _resetThrottleForTests() {
  throttle.reset();
}

function _expireForTests() {
  if (pending) pending.expiresAt = Date.now() - 1;
}

/**
 * The verified recovery address changed. Drop an email reset bound to the
 * previous one. A WhatsApp code is left alone. An email send still in flight
 * sees `emailGeneration` move and does not become the pending code.
 *
 * @param {string | null} address the address now on file, or null
 */
function noteRecoveryAddress(address) {
  if (pending?.channel === "email" && pending.email !== address) pending = null;
  emailGeneration += 1;
}

// The code stays in the body: a client that drops the button still shows it.
// `pageLang` is the language of the page that asked for the code.
function codeMessage(code, pageLang) {
  return withLang(
    pageLang || detectLang(""),
    () =>
      buildInteractive({
        type: "buttons",
        body: t("bot.core.passwordReset.codeMessage", { brandName: brand.name, code }),
        buttons: [{ kind: "copy", label: t("bot.core.passwordReset.copyButton"), code }],
      }).content,
  );
}

function resolveChannel(channel) {
  if (channel == null || channel === "" || channel === "whatsapp") return "whatsapp";
  if (channel === "email") return "email";
  return null;
}

/**
 * Generate a reset code and deliver it.
 *
 * `options.channel` is `"whatsapp"` (the default, including a missing value)
 * or `"email"`. `options.lang` is `"en"`, `"ar"`, `"pt-BR"` or `"es-419"`,
 * the language of the message on both channels; anything else is English.
 * Without it the WhatsApp text uses the bot's reply language.
 *
 * @param {string} peer the client key, from clientKey()
 * @param {{ channel?: string, lang?: string, now?: number }} [options]
 *   `now` is a test-only fixed clock; production callers never pass it.
 * @returns {Promise<object>} { ok: true } or { ok: false, reason, ... }
 */
async function requestResetCode(peer, options = {}) {
  const opts = options && typeof options === "object" ? options : {};
  const channel = resolveChannel(opts.channel);
  if (!channel) return { ok: false, reason: "invalid" };

  const lang = recoveryEmail.normalizeLang(opts.lang);

  const now = Number.isFinite(opts.now) ? opts.now : Date.now();
  const key = String(peer ?? "");
  // The failure budget is per peer: one client burning its wrong guesses
  // locks itself, not the operator (security audit X-1f40d038be).
  const locked = lockedFor(key, now);
  if (locked) return { ok: false, reason: "locked", retryAfter: locked };

  // An open cooldown answers first, including when the session or address is
  // already gone. The check does not take a slot. The channel scope carries
  // the per-channel delivery budget (security audit X-5d04b61917): a
  // rotating client key cannot deliver past it.
  const early = throttle.check(key, now, channel);
  if (!early.ok) return { ok: false, reason: early.reason, retryAfter: early.retryAfter };

  // Preconditions before a code exists, so a missing channel does not replace
  // a live code and does not spend the cooldown.
  let record = null;
  let sock = null;
  if (channel === "email") {
    record = recoveryEmail.getRecord();
    if (!record) {
      return {
        ok: false,
        reason: recoveryEmail.publicStatus().needsVerification ? "unverified" : "no_email",
      };
    }
  } else {
    sock = session?.socket ?? null;
    if (!sock?.user?.id) return { ok: false, reason: "no_session" };
  }
  const address = record?.email ?? null;

  const gate = throttle.reserve(key, now);
  if (!gate.ok) return { ok: false, reason: gate.reason, retryAfter: gate.retryAfter };

  const generated = generateCode(now);
  const generation = ++resetGeneration;
  const emailGen = channel === "email" ? ++emailGeneration : 0;

  if (channel === "email") {
    const sent = await recoveryEmail.sendResetCode({
      to: record.email,
      token: record.token,
      code: generated.code,
      lang,
    });
    if (!sent.ok) {
      throttle.release(gate.reservation);
      return sent;
    }
    logger.info({ channel }, "[reset] Reset code sent by email");
  } else {
    try {
      const self = assertSelfDelivery(normalizeJid(sock.user.id), normalizeJid(sock.user.id));
      await sendBotMessage(sock, self, codeMessage(generated.code, opts.lang ? lang : null), {
        typing: false,
        delayMs: 0,
      });
    } catch (error) {
      throttle.release(gate.reservation);
      logger.error({ err: error }, "[reset] failed to send the reset code over WhatsApp");
      return { ok: false, reason: "send_failed" };
    }
    logger.info({ ip: peer }, "[reset] Reset code sent over WhatsApp");
  }

  // The message went out either way, so it spends the channel's daily
  // delivery budget even when a newer request owns the pending slot.
  throttle.deliver(channel, now);

  // Only a code the operator can actually have is stored. A failed send leaves
  // any previous code in place. A newer request, or an address change while
  // this send was in flight, owns the slot instead.
  if (generation !== resetGeneration) return { ok: false, reason: "throttled" };
  if (
    channel === "email" &&
    (emailGen !== emailGeneration || recoveryEmail.getAddress() !== address)
  ) {
    return { ok: false, reason: "no_email" };
  }
  pending = {
    ...generated.pending,
    channel,
    email: channel === "email" ? address : null,
  };
  return { ok: true, channel, expiresInMinutes: Math.round(CODE_TTL_MS / 60000) };
}

/**
 * Verify the code and, when it matches, set the new password. A wrong code
 * burns one of the five attempts; a mismatched confirmation or a too-short
 * password does not.
 *
 * @param {string} peer the client key, from clientKey(); wrong guesses count
 *   against this peer's own failure budget.
 * @returns {object} { ok: true } or { ok: false, reason, ... }
 */
function completeReset(code, password, confirm, peer) {
  const key = String(peer ?? "unknown");
  const locked = lockedFor(key);
  // A locked peer is refused without touching the pending code: the budget
  // is this peer's, and destroying a live code here would let any locked
  // client kill the operator's in-flight reset (security audit
  // X-1f40d038be).
  if (locked) return { ok: false, reason: "locked", retryAfter: locked };
  if (!pending) return { ok: false, reason: "no_pending" };
  if (Date.now() > pending.expiresAt) {
    pending = null;
    return { ok: false, reason: "expired" };
  }
  if (pending.channel === "email" && recoveryEmail.getAddress() !== pending.email) {
    pending = null;
    return { ok: false, reason: "address_changed" };
  }
  if (String(password ?? "") !== String(confirm ?? "")) {
    return { ok: false, reason: "mismatch" };
  }

  const result = checkAttempt(pending, code);
  if (!result.ok) {
    if (result.reason === "wrong_code" || result.reason === "too_many_attempts") {
      recordFailure(key);
    }
    if (result.clear) pending = null;
    const failure = { ok: false, reason: result.reason };
    if (result.attemptsLeft != null) failure.attemptsLeft = result.attemptsLeft;
    return failure;
  }

  try {
    // Bumps the password epoch, so every panel session stamped before this
    // moment — including any an attacker might hold — stops being valid.
    secrets.setDashboardPassword(password);
  } catch (error) {
    // The code matched, so checkAttempt already counted this guess. A rejected
    // new password is the operator's typo, not a failed proof — give the
    // attempt back. The code stays pending.
    pending.attempts = Math.max(0, pending.attempts - 1);
    return { ok: false, reason: "invalid_password", message: error.message };
  }

  pending = null;
  logger.info("[reset] Panel password reset via one-time code");
  return { ok: true };
}

module.exports = {
  CODE_TTL_MS,
  MAX_CODE_ATTEMPTS,
  MAX_FAILED_CODES_PER_DAY,
  setSession,
  requestResetCode,
  completeReset,
  noteRecoveryAddress,
  _resetForTests,
  _resetThrottleForTests,
  _expireForTests,
};
