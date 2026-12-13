// The guess budget every panel door shares (src/panel/login-throttle.cjs).
//
// Two attacks this pins, both reproduced against 5.2.3 before the fix:
//   * Behind the reverse proxy `levix domain` sets up, every visitor reached
//     the panel from 127.0.0.1, so five wrong passwords from anyone locked the
//     owner out for 15 minutes.
//   * Without a proxy, a guesser with many addresses got five guesses per
//     address: 40 addresses made 200 guesses in under 7 seconds.

import { spawnSync } from "node:child_process";
import {
  equal,
  finish,
  ok,
  require,
  ROOT,
  section,
  startServer,
  useTempDataDir,
} from "./harness.mjs";

useTempDataDir("levix-throttle");
const secrets = require("./src/config/secrets.cjs");
const throttle = require("./src/panel/login-throttle.cjs");
const { addressKey } = require("./src/utils/requestOrigin.cjs");

const MINUTE = 60 * 1000;
const T0 = Date.parse("2026-12-01T00:00:00Z");

secrets.setDashboardPassword("a-good-password-1");

const visitor = (ip, extra = {}) => ({
  headers: {},
  ip,
  socket: { remoteAddress: "127.0.0.1" },
  ...extra,
});

function deviceCookieFor(req, now = T0) {
  let value = null;
  throttle.rememberDevice(req, { cookie: (_name, cookieValue) => (value = cookieValue) }, now);
  return value;
}

section("five failures per client, sliding over 15 minutes");
throttle.resetForTest();
{
  const ip = "198.51.100.7";
  for (let i = 0; i < 5; i++) {
    equal(`guess ${i + 1} is allowed`, throttle.blockedFor(visitor(ip), T0 + i * MINUTE), 0);
    throttle.recordFailure(visitor(ip), T0 + i * MINUTE);
  }
  equal(
    "the sixth waits for the oldest to age out",
    throttle.blockedFor(visitor(ip), T0 + 5 * MINUTE),
    600,
  );
  equal(
    "another visitor is not locked out",
    throttle.blockedFor(visitor("198.51.100.8"), T0 + 5 * MINUTE),
    0,
  );
  equal(
    "one minute after the first ages out, one guess is back",
    throttle.blockedFor(visitor(ip), T0 + 15 * MINUTE + 1),
    0,
  );
  throttle.recordFailure(visitor(ip), T0 + 15 * MINUTE + 1);
  ok("and it is spent again", throttle.blockedFor(visitor(ip), T0 + 15 * MINUTE + 2) > 0);
}

section("an IPv6 subscriber is one client per /64");
throttle.resetForTest();
{
  for (let i = 1; i <= 5; i++) throttle.recordFailure(visitor(`2001:db8:1:2::${i}`), T0);
  ok(
    "a sixth address in the same /64 is blocked",
    throttle.blockedFor(visitor("2001:db8:1:2::99"), T0) > 0,
  );
  equal("the next /64 is not", throttle.blockedFor(visitor("2001:db8:1:3::1"), T0), 0);
  equal("mapped IPv4 is plain IPv4", addressKey("::ffff:203.0.113.5"), "203.0.113.5");
  equal("brackets and zones are dropped", addressKey("[FE80::1%eth0]"), "fe80:0:0:0::/64");
}

section("twenty failures shared by every unrecognised client");
throttle.resetForTest();
{
  for (let i = 1; i <= 20; i++) {
    const req = visitor(`203.0.113.${i}`);
    equal(`address ${i} may guess`, throttle.blockedFor(req, T0), 0);
    throttle.recordFailure(req, T0);
  }
  equal(
    "a 21st address is refused before any check",
    throttle.blockedFor(visitor("203.0.113.21"), T0),
    900,
  );
  equal(
    "the shared budget comes back after 15 minutes",
    throttle.blockedFor(visitor("203.0.113.21"), T0 + 15 * MINUTE + 1),
    0,
  );
}

section("a recognised browser keeps its own budget");
throttle.resetForTest();
{
  const owner = visitor("192.0.2.10");
  const cookie = deviceCookieFor(owner);
  ok(
    "the device cookie has the expected shape",
    /^v1\.[A-Za-z0-9_-]{22}\.\d+\.[A-Za-z0-9_-]{43}$/.test(cookie),
  );
  const ownerAgain = visitor("192.0.2.10", {
    headers: { cookie: `wa.sid=x; levix_device=${cookie}` },
  });
  ok("the cookie is recognised", throttle.deviceId(ownerAgain, T0) !== null);

  for (let i = 1; i <= 20; i++) throttle.recordFailure(visitor(`203.0.113.${i}`), T0);
  ok("strangers spent the shared budget", throttle.blockedFor(visitor("192.0.2.10"), T0) > 0);
  equal("the owner's browser may still sign in", throttle.blockedFor(ownerAgain, T0), 0);

  const session = visitor("203.0.113.1", {
    sessionID: "s1",
    session: { loggedIn: true, passwordUpdatedAt: secrets.getPasswordUpdatedAt() },
  });
  equal("a signed-in session is recognised too", throttle.blockedFor(session, T0), 0);

  for (let i = 0; i < 5; i++) throttle.recordFailure(ownerAgain, T0);
  ok("a recognised browser still stops after five", throttle.blockedFor(ownerAgain, T0) > 0);
  throttle.clearAttempts(ownerAgain, T0);
  equal("its correct password clears its own failures", throttle.blockedFor(ownerAgain, T0), 0);
  ok("but not the shared budget", throttle.blockedFor(visitor("192.0.2.99"), T0) > 0);
}

section("the machine itself keeps its own five tries");
throttle.resetForTest();
{
  for (let i = 1; i <= 20; i++) throttle.recordFailure(visitor(`203.0.113.${i}`), T0);
  ok("strangers spent the shared budget", throttle.blockedFor(visitor("203.0.113.99"), T0) > 0);
  const local = { headers: { host: "127.0.0.1:3001" }, socket: { remoteAddress: "127.0.0.1" } };
  equal("a request from the machine itself may still guess", throttle.blockedFor(local, T0), 0);
  for (let i = 0; i < 5; i++) throttle.recordFailure(local, T0);
  ok("and stops after five failures of its own", throttle.blockedFor(local, T0) > 0);
  throttle.resetForTest();
  for (let i = 1; i <= 20; i++) throttle.recordFailure(visitor(`203.0.113.${i}`), T0);
  const rebinding = {
    headers: { host: "rebind.attacker.example:3001" },
    socket: { remoteAddress: "127.0.0.1" },
  };
  ok(
    "a rebinding page in the owner's browser is a stranger",
    throttle.blockedFor(rebinding, T0) > 0,
  );
  const forwarded = {
    headers: { host: "127.0.0.1:3001", "x-forwarded-for": "198.51.100.1" },
    socket: { remoteAddress: "127.0.0.1" },
  };
  ok("a forwarded request is a stranger", throttle.blockedFor(forwarded, T0) > 0);
  const proxied = { ...local, app: { get: (name) => (name === "trust proxy" ? 1 : undefined) } };
  ok("behind a configured proxy, loopback is a stranger", throttle.blockedFor(proxied, T0) > 0);
  const unproxied = {
    ...local,
    app: { get: (name) => (name === "trust proxy" ? false : undefined) },
  };
  equal(
    "an app with no proxy configured still knows the machine",
    throttle.blockedFor(unproxied, T0),
    0,
  );
}

section("a device cookie cannot be forged, kept past expiry or carried across a password change");
throttle.resetForTest();
{
  const cookie = deviceCookieFor(visitor("192.0.2.10"));
  const [, id, expires, mac] = cookie.split(".");
  const withCookie = (value) =>
    visitor("192.0.2.10", { headers: { cookie: `levix_device=${value}` } });
  const flipped = mac.slice(0, -1) + (mac.endsWith("A") ? "B" : "A");
  equal(
    "a changed MAC is refused",
    throttle.deviceId(withCookie(`v1.${id}.${expires}.${flipped}`), T0),
    null,
  );
  equal(
    "a later expiry is refused",
    throttle.deviceId(withCookie(`v1.${id}.${Number(expires) + 1}.${mac}`), T0),
    null,
  );
  equal(
    "an expired cookie is refused",
    throttle.deviceId(withCookie(cookie), Number(expires) * 1000 + 1),
    null,
  );
  equal("garbage is refused", throttle.deviceId(withCookie("v1.x.y.z"), T0), null);
  ok("the genuine cookie works", throttle.deviceId(withCookie(cookie), T0) !== null);
  secrets.setDashboardPassword("a-good-password-2");
  equal("a password change voids it", throttle.deviceId(withCookie(cookie), T0), null);
  const stale = visitor("203.0.113.1", {
    sessionID: "s1",
    session: { loggedIn: true, passwordUpdatedAt: 1 },
  });
  for (let i = 1; i <= 20; i++) throttle.recordFailure(visitor(`203.0.113.${i}`), T0);
  ok("a stale session is an ordinary stranger", throttle.blockedFor(stale, T0) > 0);
}

// --- the live panel --------------------------------------------------------

const PASSWORD = "the-owner-password-1";

function seededDir(label) {
  const dir = useTempDataDir(label);
  const seed = spawnSync(
    process.execPath,
    [
      "-e",
      `require(${JSON.stringify(`${ROOT}/src/config/secrets.cjs`)}).setDashboardPassword(${JSON.stringify(PASSWORD)});`,
    ],
    { env: { ...process.env, LEVIX_DATA_DIR: dir }, encoding: "utf8" },
  );
  if (seed.status !== 0) throw new Error(seed.stderr);
  return dir;
}

async function login(base, password, { ip, cookie } = {}) {
  const response = await fetch(`${base}/login`, {
    method: "POST",
    redirect: "manual",
    headers: {
      "content-type": "application/x-www-form-urlencoded",
      ...(ip ? { "x-forwarded-for": ip } : {}),
      ...(cookie ? { cookie } : {}),
    },
    body: new URLSearchParams({ password }).toString(),
  });
  const device = (response.headers.getSetCookie?.() || []).find((c) =>
    c.startsWith("levix_device="),
  );
  return { status: response.status, device: device?.split(";")[0] ?? null, raw: device ?? "" };
}

section("behind the reverse proxy, a stranger's guesses do not lock the owner out");
{
  const server = await startServer({ dataDir: seededDir("levix-throttle-proxy"), trust: "1" });
  try {
    for (let i = 0; i < 5; i++) {
      equal(
        `stranger guess ${i + 1} is checked`,
        (await login(server.base, "wrong", { ip: "198.51.100.7" })).status,
        401,
      );
    }
    equal(
      "the stranger's sixth guess is refused",
      (await login(server.base, "wrong", { ip: "198.51.100.7" })).status,
      429,
    );
    const owner = await login(server.base, PASSWORD, { ip: "198.51.100.8" });
    equal("the owner, from another address, signs in", owner.status, 303);
    ok("and gets a device cookie", owner.device !== null);
    ok(
      "which is HttpOnly and SameSite=Lax",
      /HttpOnly/i.test(owner.raw) && /SameSite=Lax/i.test(owner.raw),
    );
  } finally {
    server.stop();
  }
}

section("rotating addresses buys twenty guesses, not five per address");
{
  const server = await startServer({ dataDir: seededDir("levix-throttle-spray"), trust: "1" });
  try {
    const owner = await login(server.base, PASSWORD, { ip: "192.0.2.10" });
    equal("the owner signed in earlier", owner.status, 303);

    let checked = 0;
    let refused = 0;
    for (let i = 1; i <= 40; i++) {
      const { status } = await login(server.base, "wrong", { ip: `203.0.113.${i}` });
      if (status === 401) checked += 1;
      if (status === 429) refused += 1;
    }
    equal("forty addresses got twenty checked guesses", checked, 20);
    equal("and twenty refusals", refused, 20);
    equal(
      "a stranger with the right password waits too",
      (await login(server.base, PASSWORD, { ip: "203.0.113.99" })).status,
      429,
    );
    equal(
      "a forged device cookie changes nothing",
      (
        await login(server.base, PASSWORD, {
          ip: "203.0.113.98",
          cookie: `levix_device=v1.${"A".repeat(22)}.9999999999.${"B".repeat(43)}`,
        })
      ).status,
      429,
    );
    equal(
      "the owner's browser signs in through the spray",
      (await login(server.base, PASSWORD, { ip: "203.0.113.97", cookie: owner.device })).status,
      303,
    );
  } finally {
    server.stop();
  }
}

finish();
