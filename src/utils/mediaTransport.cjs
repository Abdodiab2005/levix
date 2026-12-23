// Holds the live WhatsApp socket's undici Dispatcher for Baileys media downloads.
//
// Baileys' `downloadContentFromMessage` and `downloadMediaMessage` are module-level
// functions rather than methods bound to the socket's `options.dispatcher`, and
// command handlers receive a per-command Proxy of the socket rather than the raw
// socket reference. Registering the single active socket's dispatcher here lets
// every media download reuse it and fail closed if a proxy is enabled without one.
//
// With a registered proxy transport, every download host is DNS-validated on
// this host first and the validated answers are pinned into the download: the
// proxy and the socket resolve names on their own, so without the pin a
// short-TTL or split-horizon answer could connect somewhere the validation
// never saw (security audit F-5703e4556a).

const net = require("node:net");
const provider = require("./providerUrl.cjs");
const { readProxyConfig } = require("../core/proxy.js");

let activeSocket = null;
let activeDispatcher = null;
let proxyMode = false;

/** Register the media download dispatcher owned by the live socket. */
function setMediaTransport(sock, dispatcher) {
  if (!sock) return;
  activeSocket = sock;
  activeDispatcher = dispatcher ?? null;
  proxyMode = Boolean(dispatcher);
}

/** Clear the registered dispatcher only when `sock` is still the active socket. */
function clearMediaTransport(sock) {
  if (!sock || sock !== activeSocket) return;
  activeSocket = null;
  activeDispatcher = null;
  proxyMode = false;
}

/**
 * Validate one WhatsApp media URL on this host and pin the validated
 * addresses into the download. Returns the URL untouched. No-ops when no
 * proxy transport is registered: direct downloads are already refused on
 * loopback/private targets by Baileys' own boundary, and a live socket is
 * the only thing that can supply a transport at all.
 */
async function prepareMediaDownloadOptions(url, extra = {}) {
  const options = extra && typeof extra === "object" ? { ...extra } : {};
  if (!proxyMode || !url) return options;
  let parsed;
  try {
    parsed = new URL(String(url));
  } catch {
    throw new Error("MEDIA_URL_INVALID");
  }
  const host = parsed.hostname.replace(/^\[|\]$/g, "").toLowerCase();
  // Only CDN endpoints are ever downloaded; anything else is refused before
  // the proxy resolves it (security audit F-6178f9de16).
  if (parsed.protocol !== "https:" || !/^(?:[a-z0-9-]+\.)*whatsapp\.net$/i.test(host)) {
    throw new Error("MEDIA_URL_INVALID");
  }
  if (net.isIP(host)) return options;
  let answers;
  try {
    answers = await provider.resolveProviderRequestUrl(parsed.href, { allowLoopback: false });
  } catch {
    throw new Error("MEDIA_URL_INVALID");
  }
  options.lookup = provider.pinnedLookup(host, answers.addresses);
  return options;
}

/**
 * Build `opts.options` for Baileys media download functions.
 * Throws when a proxy is configured in settings and no dispatcher is registered.
 */
function mediaDownloadOptions(extra = {}) {
  const options = extra && typeof extra === "object" ? { ...extra } : {};
  if (activeDispatcher) {
    return { ...options, dispatcher: activeDispatcher };
  }
  if (readProxyConfig()?.enabled) {
    throw new Error("WhatsApp proxy is enabled, but no proxy media transport is registered");
  }
  delete options.dispatcher;
  return options;
}

module.exports = {
  setMediaTransport,
  clearMediaTransport,
  mediaDownloadOptions,
  prepareMediaDownloadOptions,
};
