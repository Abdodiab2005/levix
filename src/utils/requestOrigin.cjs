// Who is really on the other end of this request.
//
// WHY THIS IS NOT `req.ip`
// ------------------------
// Express's `req.ip` honours `X-Forwarded-For` as soon as `trust proxy` is set
// — including a hop count like `1`, which is exactly what the panel tells an
// nginx user to configure. From a non-loopback address:
//
//   trust proxy = 1, header "X-Forwarded-For: 127.0.0.1"  ->  req.ip = 127.0.0.1
//
// So a stranger could have made an unclaimed bot believe they were sitting at
// its keyboard, and claim it without the setup code. `req.ip` is the right
// answer for logging and for "who is this user"; it is the wrong answer for
// "is this physically the same machine".
//
// The socket address on its own isn't enough either: a reverse proxy on the
// same host connects from 127.0.0.1, so every remote visitor through it would
// look local.
//
// The loopback peer is not enough on its own either. A web page the operator
// opens can point its own domain at 127.0.0.1 (DNS rebinding). The browser
// then connects to the panel from the loopback interface, and the page's
// origin matches the Host it sends, so the Origin check passes too. That
// request names the attacker's domain in Host, which is what gives it away.
//
// THE RULE
// --------
// A request counts as local only when all four hold:
//
//   1. the operator has NOT configured a proxy (`trust_proxy` is empty) —
//      if they told us something is in front, anything could have come through it
//   2. no forwarding header is present — anything that sets one is a proxy,
//      declared or not
//   3. the TCP peer is a loopback address — the only part of this that a
//      remote client cannot influence
//   4. the Host header names a loopback host: `localhost`, an address in
//      127.0.0.0/8 or `[::1]`, with an optional port. A rebinding page cannot
//      send that, because the browser fills Host from the page's own domain.
//
// A reverse-proxy deployment therefore always uses the setup code, which is
// what we want: the code is printed on the server's own console, so having it
// proves access to the machine. `levix` on a laptop stays code-free.

// Headers that mean "a proxy handled this". Any of them present is enough to
// stop calling the request local, whether or not we trust the value.
const net = require("node:net");

const FORWARDING_HEADERS = [
  "x-forwarded-for",
  "x-real-ip",
  "forwarded",
  "x-forwarded-host",
  "x-forwarded-proto",
  "x-client-ip",
  "cf-connecting-ip",
  "true-client-ip",
];

/** 127.0.0.0/8, ::1, and the IPv4-mapped forms of both. */
function isLoopbackAddress(address) {
  if (typeof address !== "string" || !address) return false;

  // Strip a zone id ("fe80::1%eth0") and any IPv4-mapped IPv6 prefix.
  let value = address.trim().toLowerCase().split("%")[0];
  if (value.startsWith("[") && value.endsWith("]")) value = value.slice(1, -1);
  if (value.startsWith("::ffff:")) value = value.slice("::ffff:".length);

  if (value === "::1" || value === "0:0:0:0:0:0:0:1") return true;

  // 127.0.0.0/8 — and only that: "127.0.0.1.evil.com" or "1270.0.1" must not pass.
  const octets = value.split(".");
  if (octets.length !== 4) return false;
  if (!octets.every((part) => /^\d{1,3}$/.test(part) && Number(part) <= 255)) {
    return false;
  }
  return octets[0] === "127";
}

/**
 * Does a Host header name this machine's loopback interface?
 * Accepts `localhost`, a dotted IPv4 address in 127.0.0.0/8 and `[::1]`, each
 * with an optional port 1-65535. Nothing is resolved: a name that merely
 * points at 127.0.0.1 is still somebody else's name.
 */
function isLoopbackHost(host) {
  if (typeof host !== "string") return false;
  const match = /^(\[[0-9a-f:.]+\]|[a-z0-9.-]+)(?::(\d{1,5}))?$/i.exec(host.trim());
  if (!match) return false;
  if (match[2] !== undefined) {
    const port = Number(match[2]);
    if (!Number.isInteger(port) || port < 1 || port > 65535) return false;
  }
  const name = match[1].toLowerCase();
  if (name === "localhost") return true;
  if (name.startsWith("[")) return name === "[::1]";
  return isLoopbackAddress(name);
}

function hasForwardingHeader(headers = {}) {
  return FORWARDING_HEADERS.some((name) => {
    const value = headers[name];
    return typeof value === "string" && value.trim() !== "";
  });
}

/**
 * The address of the machine that actually opened the TCP connection.
 * Never derived from a header, so it can't be forged, which is what the
 * locality check needs. Guess budgets use clientKey() instead.
 */
function clientAddress(req) {
  const addr = req?.socket?.remoteAddress || req?.connection?.remoteAddress;
  if (addr) return addr;
  if (process.env.LEVIX_ANDROID === "1") return "127.0.0.1";
  return "";
}

/**
 * The first 64 bits of an IPv6 address, which is what one subscriber usually
 * holds. Guess limits apply per /64 so a client cannot rotate through its own
 * prefix to get a fresh budget for every address.
 */
function ipv6Prefix64(value) {
  const halves = value.split("::");
  const parts = (text) => (text ? text.split(":") : []);
  const width = (list) => list.reduce((sum, part) => sum + (part.includes(".") ? 2 : 1), 0);
  const head = parts(halves[0]);
  const tail = halves.length > 1 ? parts(halves[1]) : [];
  const zeros = halves.length > 1 ? Math.max(0, 8 - width(head) - width(tail)) : 0;
  const groups = [...head, ...Array(zeros).fill("0"), ...tail];
  return `${groups
    .slice(0, 4)
    .map((group) => group.replace(/^0+(?=.)/, ""))
    .join(":")}::/64`;
}

/** One stable throttle key per client address: IPv4 as is, IPv6 by /64. */
function addressKey(address) {
  let value = String(address ?? "")
    .trim()
    .toLowerCase();
  if (value.startsWith("[") && value.endsWith("]")) value = value.slice(1, -1);
  value = value.split("%")[0];
  if (value.startsWith("::ffff:") && net.isIPv4(value.slice(7))) return value.slice(7);
  if (net.isIPv6(value)) return ipv6Prefix64(value);
  return value;
}

/**
 * Who a guess budget belongs to. Express's `req.ip` follows the configured
 * `trust_proxy` hop count, so behind the reverse proxy `levix domain` sets up
 * every visitor keeps their own budget instead of sharing the proxy's
 * 127.0.0.1. A misconfigured hop count lets a client choose this value, which
 * is why the throttle also keeps one budget shared by every unrecognised
 * client (src/panel/login-throttle.cjs). Never use this to decide whether a
 * request is local: that is isDirectLocalRequest().
 */
function clientKey(req) {
  const ip = typeof req?.ip === "string" && req.ip ? req.ip : clientAddress(req);
  return addressKey(ip);
}

/**
 * Is this request coming straight from this machine, with nothing in between?
 *
 * @param {object} req
 * @param {{ proxyConfigured?: boolean }} [options]
 */
function isDirectLocalRequest(req, { proxyConfigured = false } = {}) {
  if (proxyConfigured) return false;
  if (hasForwardingHeader(req?.headers)) return false;
  if (!isLoopbackHost(req?.headers?.host)) return false;
  return isLoopbackAddress(clientAddress(req));
}

module.exports = {
  FORWARDING_HEADERS,
  isLoopbackAddress,
  isLoopbackHost,
  hasForwardingHeader,
  clientAddress,
  addressKey,
  clientKey,
  isDirectLocalRequest,
};
