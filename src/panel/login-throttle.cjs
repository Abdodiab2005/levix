// One guess budget for every panel door that checks a secret: the password
// (/login, the password change, backup export and restore, binding a recovery
// email), the first-run setup code and the reset code.
//
// Three limits apply, each over a sliding 15 minutes:
//
//   * 5 failures per client. A client is a recognised browser (below) or,
//     for everyone else, the address clientKey() reports. That key follows
//     `trust_proxy`, so behind the reverse proxy `levix domain` configures,
//     one visitor's wrong guesses do not lock out every other visitor.
//   * 20 failures shared by every client that is not a recognised browser.
//     A guesser that rotates through addresses, or forges a forwarding header
//     under a wrong `trust_proxy`, still gets 20 guesses per 15 minutes (80 an
//     hour; ASVS 2.2.1 allows 100). The same cap bounds the synchronous scrypt
//     work strangers can cause to 20 hashes per window, because a refused
//     request never reaches the password check.
//   * A recognised browser is one with a valid panel session or the device
//     cookie a successful sign-in leaves. It keeps its own 5 and is outside
//     the shared 20, so a stranger who spends the shared budget cannot lock
//     the owner's browser out. The cookie proves nothing else: it never signs
//     anyone in, it carries no account data, and a password change voids it.
//   * A request from the machine itself keeps its own 5 outside the shared 20
//     too. It is the test that lets first run skip the setup code: a loopback
//     address and Host, no forwarding header and no proxy configured. Nobody
//     off the machine can send that, so strangers who spend the shared budget
//     cannot lock out the owner sitting at it. This exemption only holds while
//     the panel is bound to loopback: an exposed panel cannot prove a loopback
//     peer is the machine itself, so its loopback strangers keep the shared
//     budget (see fromThisMachine below).
//
// Memory stays small without an eviction rule: an unrecognised failure also
// spends the shared budget, so at most 20 unrecognised keys hold failures at
// any time, and recognised keys exist only for browsers that signed in and for
// the machine itself.

const crypto = require("node:crypto");
const secrets = require("../config/secrets.cjs");
const { clientKey, isDirectLocalRequest } = require("../utils/requestOrigin.cjs");
const { isPanelSessionValid } = require("./session-auth.cjs");

const ATTEMPT_WINDOW_MS = 15 * 60 * 1000;
const MAX_ATTEMPTS = 5;
const SHARED_ATTEMPTS = 20;
const DEVICE_COOKIE = "levix_device";
const DEVICE_TTL_MS = 90 * 24 * 60 * 60 * 1000;

const failures = new Map(); // key -> failure times, oldest first, at most MAX_ATTEMPTS
const shared = []; // failure times of unrecognised clients, at most SHARED_ATTEMPTS

function prune(now) {
  const cutoff = now - ATTEMPT_WINDOW_MS;
  while (shared.length && shared[0] <= cutoff) shared.shift();
  for (const [key, times] of failures) {
    while (times.length && times[0] <= cutoff) times.shift();
    if (!times.length) failures.delete(key);
  }
}

function deviceMac(id, expires) {
  return crypto
    .createHmac("sha256", secrets.getSessionSecret())
    .update(`levix-device-v1|${id}|${expires}|${secrets.getPasswordUpdatedAt()}`)
    .digest("base64url");
}

function cookieValue(req, name) {
  const header = req?.headers?.cookie;
  if (typeof header !== "string") return null;
  for (const part of header.split(";")) {
    const at = part.indexOf("=");
    if (at > 0 && part.slice(0, at).trim() === name) return part.slice(at + 1).trim();
  }
  return null;
}

/** The id of a valid device cookie on this request, or null. */
function deviceId(req, now = Date.now()) {
  if (!secrets.hasDashboardPassword()) return null;
  const value = cookieValue(req, DEVICE_COOKIE);
  const match = /^v1\.([A-Za-z0-9_-]{22})\.(\d{1,12})\.([A-Za-z0-9_-]{43})$/.exec(value ?? "");
  if (!match) return null;
  const [, id, expires, mac] = match;
  if (Number(expires) * 1000 <= now) return null;
  const want = Buffer.from(deviceMac(id, expires));
  const got = Buffer.from(mac);
  return want.length === got.length && crypto.timingSafeEqual(want, got) ? id : null;
}

/**
 * Is this request from the machine itself? Express keeps `trust proxy` false
 * unless app.cjs configured a proxy, so this is the same test as app.cjs's
 * isLocalRequest without importing the panel.
 *
 * Fail closed when the panel is exposed beyond loopback: a same-host reverse
 * proxy with trust_proxy unset relays remote traffic that looks direct-local,
 * and every one of those clients would otherwise share the single recognised
 * "local" budget — five wrong guesses from any stranger would lock out the
 * owner at the machine (X-87a40c6623). They keep the shared budget instead.
 */
function fromThisMachine(req) {
  const proxyConfigured = (req?.app?.get?.("trust proxy") ?? false) !== false;
  if (!isDirectLocalRequest(req, { proxyConfigured })) return false;
  if (req?.app?.get?.("levix panel exposed")) return false;
  return true;
}

/** Whose budget this request spends, and whether it is a recognised client. */
function identify(req, now = Date.now()) {
  const device = deviceId(req, now);
  if (device) return { key: `device:${device}`, recognised: true };
  if (req?.sessionID && isPanelSessionValid(req.session)) {
    return { key: `session:${req.sessionID}`, recognised: true };
  }
  if (fromThisMachine(req)) return { key: "local", recognised: true };
  return { key: `client:${clientKey(req)}`, recognised: false };
}

/** Seconds until this request may guess again; 0 when it may guess now. */
function blockedFor(req, now = Date.now()) {
  prune(now);
  const who = identify(req, now);
  let until = 0;
  const own = failures.get(who.key);
  if (own && own.length >= MAX_ATTEMPTS) until = own[own.length - MAX_ATTEMPTS] + ATTEMPT_WINDOW_MS;
  if (!who.recognised && shared.length >= SHARED_ATTEMPTS) {
    until = Math.max(until, shared[shared.length - SHARED_ATTEMPTS] + ATTEMPT_WINDOW_MS);
  }
  return until > now ? Math.ceil((until - now) / 1000) : 0;
}

function recordFailure(req, now = Date.now()) {
  prune(now);
  const who = identify(req, now);
  const times = failures.get(who.key) ?? [];
  times.push(now);
  if (times.length > MAX_ATTEMPTS) times.splice(0, times.length - MAX_ATTEMPTS);
  failures.set(who.key, times);
  if (!who.recognised) {
    shared.push(now);
    if (shared.length > SHARED_ATTEMPTS) shared.splice(0, shared.length - SHARED_ATTEMPTS);
  }
}

/** A correct secret clears this client's own failures, never the shared budget. */
function clearAttempts(req, now = Date.now()) {
  failures.delete(identify(req, now).key);
}

/**
 * Leave (or renew) the device cookie after a successful sign-in, so this
 * browser keeps its own budget while strangers spend the shared one. Call it
 * after the password exists, because the cookie is bound to its epoch.
 */
function rememberDevice(req, res, now = Date.now()) {
  const id = deviceId(req, now) ?? crypto.randomBytes(16).toString("base64url");
  const expires = String(Math.floor((now + DEVICE_TTL_MS) / 1000));
  res.cookie(DEVICE_COOKIE, `v1.${id}.${expires}.${deviceMac(id, expires)}`, {
    httpOnly: true,
    sameSite: "lax",
    secure: Boolean(req.secure),
    path: "/",
    maxAge: DEVICE_TTL_MS,
  });
}

/** Test hook: forget every recorded failure. */
function resetForTest() {
  failures.clear();
  shared.length = 0;
}

module.exports = {
  ATTEMPT_WINDOW_MS,
  MAX_ATTEMPTS,
  SHARED_ATTEMPTS,
  DEVICE_COOKIE,
  blockedFor,
  recordFailure,
  clearAttempts,
  rememberDevice,
  deviceId,
  resetForTest,
};
