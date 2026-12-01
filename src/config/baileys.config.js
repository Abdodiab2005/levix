import { Browsers } from "@whiskeysockets/baileys";
import { createRequire } from "module";
import NodeCache from "node-cache";

const require = createRequire(import.meta.url);
const settings = require("./settings.cjs");
const { createBaileysLogger } = require("../diagnostics/baileysLog.cjs");

/**
 * Baileys writes into the sanitized debug log at the operator's chosen level,
 * through the shaping in src/diagnostics/baileysLog.cjs. Read per socket, so a
 * change applies on the next session start.
 */
export function baileysLogger() {
  return createBaileysLogger(settings.get("connection_log_level") || "info");
}

// rc10 supports several pluggable caches; we keep them in-process so message
// retries / device discovery don't keep slamming the network.
const msgRetryCounterCache = new NodeCache({
  stdTTL: 60 * 60,
  useClones: false,
});
const userDevicesCache = new NodeCache({ stdTTL: 60 * 60, useClones: false });
const callOfferCache = new NodeCache({ stdTTL: 60 * 60, useClones: false });
const placeholderResendCache = new NodeCache({
  stdTTL: 60 * 60,
  useClones: false,
});

// Optional getMessage hook backed by our in-process recent-messages cache
// (set up at runtime by core/socket.js). Falling back to an empty conversation
// keeps Baileys happy when we genuinely don't have the message anymore.
let getRecentMessage = null;
export function setRecentMessageGetter(fn) {
  getRecentMessage = fn;
}

// QR pairing is happy with a Windows desktop companion. Pairing *codes*
// are not: WhatsApp rejects them unless the companion looks like Chrome.
export const BAILEYS_BROWSER_QR = Browsers.windows("Desktop");
export const BAILEYS_BROWSER_PAIRING = Browsers.macOS("Chrome");

export const getBaileysConfig = (cachedGroupMetadata, { pairingCode = false } = {}) => ({
  browser: pairingCode ? BAILEYS_BROWSER_PAIRING : BAILEYS_BROWSER_QR,
  markOnlineOnConnect: false,
  logger: baileysLogger(),
  cachedGroupMetadata,
  // No `version`: createWhatsAppSocket() reads the live one (src/core/waVersion.js).
  // A pinned number goes stale and WhatsApp closes the socket with 405.

  // rc10: stability hooks
  msgRetryCounterCache,
  userDevicesCache,
  callOfferCache,
  placeholderResendCache,
  enableAutoSessionRecreation: true,
  enableRecentMessageCache: true,
  // High-quality link previews upload the fetched page image to WhatsApp's
  // media servers. Even when the operator opts into previews
  // (link_previews_enabled), the plain jpegThumbnail path is enough — this
  // flag stays off to keep that optional feature as cheap as possible.
  generateHighQualityLinkPreview: false,

  // V7: Add getMessage for message history
  getMessage: async (key) => {
    if (getRecentMessage) {
      const cached = await getRecentMessage(key);
      if (cached) return cached;
    }
    return undefined;
  },
  syncFullHistory: false,
  shouldSyncHistoryMessage: () => false,
});
