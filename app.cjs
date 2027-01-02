// file: app.cjs
//
// The control panel's HTTP surface. It is not optional: the panel is the only
// place the bot is configured, so there is always a server and always a login.
//
// Nothing here reads a configuration file or an environment variable. The
// session key is generated on first start (src/config/secrets.cjs), the
// password is chosen once from the browser, and the handful of HTTP knobs
// (port, proxy hops, extra origin) are settings in the database that the panel
// itself can change.

const fs = require("node:fs");
const path = require("node:path");
const http = require("node:http");
const express = require("express");
const { Server } = require("socket.io");
const session = require("express-session");

const logger = require("./src/utils/logger.cjs");
const { assetPath } = require("./src/config/paths.cjs");
const brand = require("./src/config/brand.cjs");
const settings = require("./src/config/settings.cjs");
const secrets = require("./src/config/secrets.cjs");
const { renderFallbackPage } = require("./src/panel/fallback-page.cjs");
const { PanelSessionStore } = require("./src/panel/session-store.cjs");
const { getQrCode } = require("./src/utils/storage.cjs");
const {
  clientKey,
  isDirectLocalRequest,
  isLoopbackHost,
} = require("./src/utils/requestOrigin.cjs");
const {
  blockedFor,
  recordFailure,
  clearAttempts,
  rememberDevice,
} = require("./src/panel/login-throttle.cjs");
const { isPanelSessionValid, stampPanelSession } = require("./src/panel/session-auth.cjs");
const { dropPanelSession, pruneStale } = require("./src/capabilities/artifacts.cjs");
const { requestResetCode, completeReset } = require("./src/panel/password-reset.cjs");
const recoveryEmail = require("./src/panel/recovery-email.cjs");

const SESSION_COOKIE_NAME = "wa.sid";
const SESSION_MAX_AGE_MS = 12 * 60 * 60 * 1000;

const app = express();
const server = http.createServer(app);

// Origin check for the socket: socket.io's `cors` option only covers polling,
// and the browser doesn't apply CORS to a websocket at all.
//
// The Host header is chosen by the client, so it cannot by itself legitimize
// an Origin: a DNS-rebinding page sends its own domain in BOTH Host and
// Origin, and the pair matches itself (security audit F-b003d71ab9). A Host
// only vouches for a same-Host Origin when it names this machine's loopback
// interface — a rebinding page cannot make the browser send that — or a domain
// the operator explicitly configured (public_domain / dashboard_origin).
function isConfiguredOperatorHost(host) {
  const value = String(host || "")
    .trim()
    .toLowerCase();
  if (!value) return false;
  const bare = value.replace(/:\d+$/, "");
  const domain = String(settings.get("public_domain") || "")
    .trim()
    .toLowerCase();
  if (domain && (value === domain || bare === domain)) return true;
  const extra = String(settings.get("dashboard_origin") || "").trim();
  if (extra) {
    try {
      if (value === new URL(extra).host.toLowerCase()) return true;
    } catch {
      // Not a URL: the origin === extra check above already covers it.
    }
  }
  return false;
}

function isAllowedOrigin(origin, host) {
  if (!origin) return true; // curl / a mobile app: no browser to protect
  const extra = settings.get("dashboard_origin");
  if (extra && origin === extra) return true;
  if (!isLoopbackHost(host) && !isConfiguredOperatorHost(host)) return false;
  return origin === `http://${host}` || origin === `https://${host}`;
}

// Browsers may legitimately serialize the Origin header as the literal string
// "null" for a same-origin navigation in an opaque-origin context. Prefer
// Fetch Metadata when the browser sends it. Some Chromium form navigations omit
// Sec-Fetch-Site entirely, so password-gated login gets a narrow fallback for
// Origin:null. First-run setup is deliberately excluded: a loopback request
// otherwise skips the setup code and could claim an unconfigured panel.
// The reset endpoints are auth doors of the same shape — code-gated and
// throttled — so they ride along with login.
const OPAQUE_ORIGIN_AUTH_PATHS = new Set(["/login", "/reset/request", "/reset/confirm"]);
function isAllowedMutationRequest(req) {
  const origin = req.get("origin");
  const host = req.get("host");

  // Preserve the explicit dashboard_origin escape hatch before consulting
  // fetch metadata: a deliberately separate dashboard can be cross-site.
  if (origin && origin !== "null" && isAllowedOrigin(origin, host)) return true;

  const fetchSite = req.get("sec-fetch-site");
  if (fetchSite === "same-origin") return true;
  if (fetchSite === "cross-site") return false;

  // Real Chromium can submit a top-level auth form with Origin:null and no
  // Sec-Fetch-Site header. Login is still protected by the password and the
  // guess budget (src/panel/login-throttle.cjs). Do not generalize this
  // exception to setup, dashboard APIs, or logout.
  if (origin === "null" && !fetchSite && OPAQUE_ORIGIN_AUTH_PATHS.has(req.path)) {
    return true;
  }

  return isAllowedOrigin(origin, host);
}

// serveClient reads the browser bundle out of node_modules on every request,
// which a packaged build has no way to do. We vendor it in public/ instead —
// same reason qrcode.min.js is there rather than on a CDN.
const io = new Server(server, {
  serveClient: false,
  maxHttpBufferSize: 1e6,
  allowRequest: (req, callback) => {
    callback(null, isAllowedOrigin(req.headers.origin, req.headers.host));
  },
});

app.disable("x-powered-by");

// Behind a proxy (nginx / Cloudflare) this has to match the real number of
// hops, or req.ip is the proxy's address — or worse, one the client forged.
// Default: off, which is right when the panel is exposed directly.
const trustProxy = settings.get("trust_proxy");
// Remembered rather than re-read: whether a proxy is in front decides whether
// the first-run page can ever skip the setup code, and that must not change
// under us mid-process. See src/utils/requestOrigin.cjs.
const PROXY_CONFIGURED = Boolean(trustProxy);
if (PROXY_CONFIGURED) {
  app.set("trust proxy", /^\d+$/.test(trustProxy) ? Number(trustProxy) : trustProxy);
}

// Whether the panel listens beyond the loopback interface. The default bind
// is every interface (resolveBindAddress() in src/bootstrap/panel.js), and a
// same-host reverse proxy in front of it adds no forwarding header by
// default — remote traffic then arrives with a loopback peer and a loopback
// Host while still being somebody else's request (security audit
// F-ca565c1cd5, F-5b37a82fff, X-151d930868). When the panel is exposed,
// "looks local" is not evidence of anything: the first run always asks for
// the setup code, and the login throttle keeps loopback strangers in the
// shared budget instead of one collapsed "local" key (X-87a40c6623).
// Android serves the panel over a unix socket / 127.0.0.1 WebView only.
function panelIsExposed() {
  if (process.env.LEVIX_ANDROID === "1") return false;
  const configured = String(settings.get("bind_address") || "").trim();
  return !isLoopbackHost(configured || "0.0.0.0");
}
const PANEL_EXPOSED = panelIsExposed();
app.set("levix panel exposed", PANEL_EXPOSED);

app.use((req, res, next) => {
  res.set("X-Content-Type-Options", "nosniff");
  res.set("Referrer-Policy", "no-referrer");
  res.set("X-Frame-Options", "DENY");
  res.set("Content-Security-Policy", "frame-ancestors 'none'");
  res.set("Cross-Origin-Opener-Policy", "same-origin");
  next();
});

// 100 KB is plenty for the small dashboard mutations. The dashboard API is the
// exception: it carries whole Markdown files (the AI persona, a memory file),
// so src/index.js mounts `dashboardJson` in front of it and this parser skips
// those paths.
const jsonBody = express.json({ limit: "100kb" });
const dashboardJson = express.json({ limit: "2mb" });

app.use((req, res, next) => {
  if (req.path.startsWith("/dashboard/api/")) return next();
  return jsonBody(req, res, next);
});

// SameSite=lax closes the classic CSRF; this is a cheap check on top of it for
// anything that changes state.
const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);
app.use((req, res, next) => {
  if (SAFE_METHODS.has(req.method)) return next();
  if (isAllowedMutationRequest(req)) return next();
  return res.status(403).json({ error: "Cross-origin request rejected" });
});

function requireLoginApi(req, res, next) {
  if (isPanelSessionValid(req.session)) return next();
  return res.status(401).json({ error: "Unauthorized" });
}

// The QR and the dashboard are sensitive: no-store so a proxy or the browser's
// back button can't hand a signed-in page to someone else.
function noStore(req, res, next) {
  res.set("Cache-Control", "no-store");
  next();
}

// Android keeps FLAG_SECURE on unless the document just rendered says capture
// is allowed. The value is the exact token "allow": the host trims it and
// rejects any other text, including a repeated header joined as "allow, allow".
function allowScreenCapture(res) {
  res.set("X-Levix-Screen-Capture", "allow");
}

function requireLoginPage(req, res, next) {
  if (isPanelSessionValid(req.session)) return next();
  return res.redirect("/");
}

// Name, tagline and credit for the gateway state, the dashboard shell and the
// fallback page. Frozen — see brand.cjs.
// The one addition is the version from package.json, so the panel shows the
// shipped version instead of a string frozen in the frontend bundle.
const pkg = require("./package.json");
app.locals.brand = { ...brand, version: pkg.version };
app.use(express.static(assetPath("public")));
app.use(express.urlencoded({ extended: true, limit: "100kb" }));

// Levix is intentionally one process and one operator, so a small expiring
// in-memory store is enough. Unlike express-session's development MemoryStore,
// it is explicitly bounded and prunes expired entries instead of growing for
// the lifetime of the process. Sessions still disappear on restart by design.
const sessionMiddleware = session({
  name: SESSION_COOKIE_NAME,
  secret: secrets.getSessionSecret(),
  store: new PanelSessionStore({ ttlMs: SESSION_MAX_AGE_MS, onEnd: dropPanelSession }),
  resave: false,
  saveUninitialized: false,
  cookie: {
    httpOnly: true,
    sameSite: "lax",
    // "auto" = Secure only on an HTTPS request, so the same install works on
    // http://localhost and behind a TLS proxy without a setting to get wrong.
    secure: "auto",
    path: "/",
    maxAge: SESSION_MAX_AGE_MS,
  },
});

app.use(sessionMiddleware);

// Every socket receives the pairing QR, so it goes through the same session.
io.engine.use(sessionMiddleware);
io.use((socket, next) => {
  if (isPanelSessionValid(socket.request.session)) return next();
  next(new Error("unauthorized"));
});

function disconnectInvalidPanelSockets() {
  pruneStale();
  for (const socket of io.of("/").sockets.values()) {
    if (!isPanelSessionValid(socket.request.session)) socket.disconnect(true);
  }
}

function disconnectSessionSockets(sid) {
  for (const socket of io.of("/").sockets.values()) {
    if (socket.request.sessionID === sid) socket.disconnect(true);
  }
}

// --- First run ------------------------------------------------------------
//
// Until a password exists there is nothing to log into. The panel shows a
// "choose your password" page instead.
//
// From a direct loopback connection that is all it asks: whoever is sitting at
// the machine is the operator. Every other request — remote, proxied, or merely
// carrying a forwarding header — also needs the setup code printed on the
// server's console, so claiming the bot requires access to the machine rather
// than to the port. See src/utils/requestOrigin.cjs for why this can't be
// `req.ip`.
//
// Fail closed when the panel listens beyond loopback: a same-host reverse
// proxy with trust_proxy unset relays remote traffic that looks direct-local,
// so there the code is required even from the machine itself. The code is
// printed on the server's own console, which the operator at the machine can
// read; a loopback-only bind (what `levix domain` leaves after it puts a
// proxy in front, together with trust_proxy) keeps the code-free claim.

function isLocalRequest(req) {
  return isDirectLocalRequest(req, { proxyConfigured: PROXY_CONFIGURED });
}

function requiresSetupCode(req) {
  return PANEL_EXPOSED || !isLocalRequest(req);
}

// The code-owned static page from src/panel/fallback-page.cjs, for a build
// that is missing. `view` is "login", "setup", "qr" or "panel".
function sendFallback(res, view, locals, status = 200) {
  const html = renderFallbackPage({
    page: view,
    brandName: app.locals.brand.name,
    error: locals.error || null,
    needsCode: view === "setup" && locals.needsCode === true,
    minLength: locals.minLength ?? secrets.MIN_PASSWORD_LENGTH,
  });
  return res.status(status).type("html").send(html);
}

// The React shell when the frontend build exists; otherwise the fallback page.
// The status code is the same either way.
function renderGateway(req, res, view, locals, status = 200) {
  const shell = assetPath("public", "dashboard", "gateway.html");
  if (!fs.existsSync(shell)) return sendFallback(res, view, locals, status);
  const state = {
    page: view,
    error: locals.error ? { code: locals.errorCode || null, message: locals.error } : null,
    minLength: locals.minLength ?? secrets.MIN_PASSWORD_LENGTH,
    needsCode: view === "setup" && locals.needsCode === true,
    recoveryEmail: view === "login" ? (locals.recoveryEmail ?? null) : null,
    recoveryEmailVerified: view === "login" && locals.recoveryEmailVerified === true,
    ...(view === "qr" ? { qr: locals.qr } : {}),
    brand: app.locals.brand,
  };
  const json = JSON.stringify(state).replace(
    /[<>&\u2028\u2029]/g,
    (char) =>
      ({
        "<": "\\u003c",
        ">": "\\u003e",
        "&": "\\u0026",
        "\u2028": "\\u2028",
        "\u2029": "\\u2029",
      })[char],
  );
  const html = fs
    .readFileSync(shell, "utf8")
    .replace(
      "</head>",
      () => `<script id="levix-gateway-state" type="application/json">${json}</script></head>`,
    );
  return res.status(status).type("html").send(html);
}

// `error` is { code, message } or null: `message` is the English the page
// renders by default, `code` is the stable key the React gateway turns into
// the reader's language. A string is still accepted for callers that
// have no code to offer.
function renderSetup(req, res, error, status = 200) {
  renderGateway(
    req,
    res,
    "setup",
    {
      error: error ? error.message || error : null,
      errorCode: error?.code ?? null,
      needsCode: requiresSetupCode(req),
      minLength: secrets.MIN_PASSWORD_LENGTH,
    },
    status,
  );
}

app.get("/setup", noStore, (req, res) => {
  if (secrets.hasDashboardPassword()) return res.redirect("/");
  renderSetup(req, res, null);
});

function gatewayError(req, res, status, error, render, retryAfter) {
  if (req.accepts(["html", "json"]) !== "json") return render();
  res.set("Cache-Control", "no-store");
  return res.status(status).json({ ok: false, error, ...(retryAfter ? { retryAfter } : {}) });
}

app.post("/setup", (req, res, next) => {
  const json = req.accepts(["html", "json"]) === "json";
  if (json) res.set("Cache-Control", "no-store");
  if (secrets.hasDashboardPassword())
    return json ? res.status(409).json({ ok: false, redirect: "/" }) : res.redirect("/");

  const peer = clientKey(req);
  const retryAfter = blockedFor(req);
  if (retryAfter) {
    res.set("Retry-After", String(retryAfter));
    const error = { code: "tooManyAttempts", message: "Too many attempts. Try again later." };
    return gatewayError(req, res, 429, error, () => renderSetup(req, res, error, 429), retryAfter);
  }

  const { password, confirm, code } = req.body || {};

  if (requiresSetupCode(req) && !secrets.setupCodeMatches(code)) {
    recordFailure(req);
    logger.warn({ ip: peer }, "[dashboard] Setup attempted with a wrong code");
    const error = { code: "wrongSetupCode", message: "Wrong setup code." };
    return gatewayError(req, res, 401, error, () => renderSetup(req, res, error, 401));
  }

  if (password !== confirm) {
    const error = { code: "passwordMismatch", message: "The two passwords don't match." };
    return gatewayError(req, res, 400, error, () => renderSetup(req, res, error, 400));
  }

  try {
    secrets.setDashboardPassword(password);
  } catch (error) {
    const detail = { code: "invalidPassword", message: error.message };
    return gatewayError(req, res, 400, detail, () => renderSetup(req, res, detail, 400));
  }

  clearAttempts(req);
  rememberDevice(req, res);
  logger.info({ ip: peer }, "[dashboard] Password set — first run complete");

  req.session.regenerate((err) => {
    if (err) return next(err);
    stampPanelSession(req.session);
    req.session.save((saveErr) => {
      if (saveErr) return next(saveErr);
      if (json) return res.status(200).json({ ok: true, redirect: "/" });
      return res.redirect(303, "/");
    });
  });
});

// --- Routes ---------------------------------------------------------------

// The login page lists reset channels. The masked address is never sent to
// the unauthenticated login page: the old mask (two local-part chars plus
// the domain's first char and TLD) plus a known operator identity was enough
// to reconstruct the recovery mailbox, which is the panel's reset channel
// (security audit X-7f43da76a4). Only whether a verified address exists is
// announced; the mask itself stays behind the authenticated API. A read
// failure still renders login.
function loginPageLocals(error, errorCode) {
  let verified = false;
  try {
    verified = recoveryEmail.publicStatus().verified === true;
  } catch (readError) {
    logger.warn({ err: readError }, "[recovery-email] Could not read the recovery address");
  }
  return {
    error,
    errorCode,
    minLength: secrets.MIN_PASSWORD_LENGTH,
    recoveryEmail: null,
    recoveryEmailVerified: verified,
  };
}

app.get("/", noStore, (req, res) => {
  if (!secrets.hasDashboardPassword()) return res.redirect("/setup");
  if (isPanelSessionValid(req.session)) {
    // Both signed-in documents: built index.html, and the static panel
    // fallback (sendFallback "panel") when that file is absent.
    const dashboardHtmlPath = path.join(assetPath("public"), "dashboard", "index.html");
    if (fs.existsSync(dashboardHtmlPath)) {
      let html = fs.readFileSync(dashboardHtmlPath, "utf8");
      const credits = `<div class="brand-credits" style="display:none"><a href="${app.locals.brand.developerSite}">${app.locals.brand.developer}</a><a href="${app.locals.brand.studioSite}">${app.locals.brand.studio}</a></div>`;
      html = html
        .replace(
          "</head>",
          `<script>window.__BRAND__ = ${JSON.stringify(app.locals.brand)};</script></head>`,
        )
        .replace("</body>", `${credits}</body>`);
      allowScreenCapture(res);
      return res.type("html").send(html);
    }
    allowScreenCapture(res);
    return sendFallback(res, "panel", {});
  }
  return renderGateway(req, res, "login", loginPageLocals(null, null));
});

app.get("/login", noStore, (req, res) => {
  if (!secrets.hasDashboardPassword()) return res.redirect("/setup");
  if (isPanelSessionValid(req.session)) return res.redirect("/");
  return renderGateway(req, res, "login", loginPageLocals(null, null));
});

app.post("/login", (req, res, next) => {
  const json = req.accepts(["html", "json"]) === "json";
  if (json) res.set("Cache-Control", "no-store");
  if (!secrets.hasDashboardPassword())
    return json ? res.status(409).json({ ok: false, redirect: "/setup" }) : res.redirect("/setup");

  const peer = clientKey(req);
  const retryAfter = blockedFor(req);
  if (retryAfter) {
    res.set("Retry-After", String(retryAfter));
    const error = { code: "tooManyAttempts", message: "Too many attempts. Try again later." };
    return gatewayError(
      req,
      res,
      429,
      error,
      () => renderGateway(req, res, "login", loginPageLocals(error.message, error.code), 429),
      retryAfter,
    );
  }

  if (!secrets.verifyDashboardPassword(req.body?.password)) {
    recordFailure(req);
    logger.warn({ ip: peer }, "[dashboard] Failed login attempt");
    const error = { code: "incorrectPassword", message: "Incorrect Password" };
    return gatewayError(req, res, 401, error, () =>
      renderGateway(
        req,
        res,
        "login",
        { ...loginPageLocals(null, null), error: error.message, errorCode: error.code },
        401,
      ),
    );
  }

  clearAttempts(req);
  rememberDevice(req, res);

  // A fresh id after login, or the id an attacker planted beforehand still works.
  req.session.regenerate((err) => {
    if (err) return next(err);
    stampPanelSession(req.session);
    req.session.save((saveErr) => {
      if (saveErr) return next(saveErr);
      if (json) return res.status(200).json({ ok: true, redirect: "/" });
      return res.redirect(303, "/");
    });
  });
});

// --- Password reset -------------------------------------------------------
//
// For the operator who forgot the panel password. The code goes to the linked
// account's own WhatsApp chat, or to the verified recovery email through the
// Levix relay. See src/panel/password-reset.cjs. The offline fallback is still
// `levix reset-password` on the server.
//
// `channel` defaults to WhatsApp so an empty body keeps the original door.
// The response never includes the address; the login page already showed the
// mask to anyone who can see the channel list.

app.post("/reset/request", async (req, res) => {
  if (!secrets.hasDashboardPassword()) {
    return res.status(400).json({ ok: false, reason: "no_password" });
  }
  // A browser locked out of /reset/confirm could not use a code before it
  // expires, so none is sent: the answer says how long to wait instead.
  const blocked = blockedFor(req);
  if (blocked) {
    res.set("Retry-After", String(blocked));
    res.set("Cache-Control", "no-store");
    return res.status(429).json({ ok: false, reason: "throttled", retryAfter: blocked });
  }
  const body = req.body || {};
  const result = await requestResetCode(clientKey(req), {
    channel: body.channel,
    lang: body.lang,
  });
  const status = result.ok
    ? 200
    : ({
        throttled: 429,
        no_session: 409,
        send_failed: 502,
        no_email: 409,
        unverified: 409,
        rate_limited: 429,
        locked: 429,
        invalid: 400,
        unavailable: 502,
      }[result.reason] ?? 400);
  if (result.retryAfter) res.set("Retry-After", String(result.retryAfter));
  res.set("Cache-Control", "no-store");
  return res.status(status).json(result);
});

app.post("/reset/confirm", (req, res) => {
  if (!secrets.hasDashboardPassword()) {
    return res.status(400).json({ ok: false, reason: "no_password" });
  }
  // The lockout works both ways: a peer locked out of /login by wrong
  // passwords or wrong codes cannot keep guessing codes here either.
  const blocked = blockedFor(req);
  if (blocked) {
    res.set("Retry-After", String(blocked));
    return res.status(429).json({ ok: false, reason: "throttled", retryAfter: blocked });
  }

  const { code, password, confirm } = req.body || {};
  // Wrong guesses count against this client key's own failure budget, so
  // spraying guesses here locks the sprayer, not the operator
  // (security audit X-1f40d038be).
  const result = completeReset(code, password, confirm, clientKey(req));
  if (!result.ok) {
    // A wrong code counts toward the login lockout, so spraying guesses at
    // this door locks the same peer out of /login too.
    if (result.reason === "wrong_code" || result.reason === "too_many_attempts") {
      recordFailure(req);
    }
    if (result.reason === "locked") {
      res.set("Retry-After", String(result.retryAfter));
      return res.status(429).json(result);
    }
    return res.status(result.reason === "invalid_password" ? 400 : 401).json(result);
  }

  // The epoch moved: push every live panel session out before the browser
  // that reset the password signs back in.
  disconnectInvalidPanelSockets();
  res.set("Cache-Control", "no-store");
  return res.json({ ok: true });
});

// POST, not GET: a link that changes state gets fired by an <img> or by the
// browser's prefetch.
app.post("/logout", (req, res, next) => {
  const sid = req.sessionID;
  req.session.destroy((err) => {
    if (err) return next(err);
    dropPanelSession(sid);
    disconnectSessionSockets(sid);
    res.clearCookie(SESSION_COOKIE_NAME, {
      httpOnly: true,
      sameSite: "lax",
      path: "/",
    });
    res.redirect(303, "/");
  });
});

app.get("/qr", requireLoginPage, noStore, (req, res) => {
  const qr = getQrCode();
  allowScreenCapture(res);
  renderGateway(req, res, "qr", { qr: qr || "" });
});

// Unlink / restart / everything else live on the dashboard API
// (/dashboard/api/*), registered in src/index.js once the socket exists.

// The 404 and the error handler have to be registered after every route — put
// them here and they would swallow the routes index.js adds later.
function installFinalHandlers() {
  app.use((req, res) => {
    res.status(404).json({ error: "Not found" });
  });

  // eslint-disable-next-line no-unused-vars
  app.use((err, req, res, next) => {
    const status = err?.statusCode || err?.status || 500;
    const isSyntax =
      err instanceof SyntaxError ||
      err?.name === "SyntaxError" ||
      err?.type === "entity.parse.failed" ||
      (typeof err?.message === "string" && err.message.includes("is not valid JSON"));

    // A body the client got wrong (bad JSON, too large) is the client's
    // error. The body parsers run before the login and origin checks, so at
    // error level anyone could fill the size-capped error log with these and
    // rotate real failures out of it.
    if (status >= 400 && status < 500) {
      logger.debug(
        { type: err?.type || err?.name, status, method: req.method },
        "[http] Rejected request body",
      );
      if (res.headersSent) return;
      return res.status(status).json({ error: isSyntax ? "Invalid request body" : "Bad request" });
    }

    if (isSyntax) {
      logger.error(
        { type: err?.name || "SyntaxError", status, method: req.method, path: req.path },
        "[http] Unhandled error",
      );
    } else {
      if (err && typeof err === "object") {
        if ("body" in err) {
          try {
            delete err.body;
          } catch {
            err.body = undefined;
          }
        }
        if ("rawBody" in err) {
          try {
            delete err.rawBody;
          } catch {
            err.rawBody = undefined;
          }
        }
      }
      logger.error({ err, method: req.method, path: req.path }, "[http] Unhandled error");
    }
    if (res.headersSent) return;
    res.status(status).json({ error: "Internal server error" });
  });
}

module.exports = {
  app,
  server,
  io,
  dashboardJson,
  isAllowedOrigin,
  requireLoginApi,
  requireLoginPage,
  noStore,
  installFinalHandlers,
  disconnectInvalidPanelSockets,
  disconnectSessionSockets,
  renderGateway,
};
