// Holds the live WhatsApp socket's undici Dispatcher for Baileys media downloads.
//
// Baileys' `downloadContentFromMessage` and `downloadMediaMessage` are module-level
// functions rather than methods bound to the socket's `options.dispatcher`, and
// command handlers receive a per-command Proxy of the socket rather than the raw
// socket reference. Registering the single active socket's dispatcher here lets
// every media download reuse it and fail closed if a proxy is enabled without one.

const { readProxyConfig } = require("../core/proxy.js");

let activeSocket = null;
let activeDispatcher = null;

/** Register the media download dispatcher owned by the live socket. */
function setMediaTransport(sock, dispatcher) {
  if (!sock) return;
  activeSocket = sock;
  activeDispatcher = dispatcher ?? null;
}

/** Clear the registered dispatcher only when `sock` is still the active socket. */
function clearMediaTransport(sock) {
  if (!sock || sock !== activeSocket) return;
  activeSocket = null;
  activeDispatcher = null;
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
};
