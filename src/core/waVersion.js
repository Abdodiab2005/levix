import { fetchLatestWaWebVersion } from "@whiskeysockets/baileys";

/**
 * The WhatsApp Web version a new socket announces in its handshake.
 *
 * WhatsApp retires old versions, and a socket that announces a retired one is
 * closed with 405 before any QR code or login: the close that
 * classifyDisconnect() reports as terminal. A version written into the config
 * goes stale that way, and so does the one bundled in Baileys. This asks
 * web.whatsapp.com for the version it serves today.
 *
 * It is one ~16 KB GET of sw.js. A fetched version is reused for an hour, so
 * the 5/10/15/20/25 retry ladder does not repeat it on every attempt. A failed
 * fetch is not cached: the next open tries again. Until then the last fetched
 * version is used, and Baileys' bundled one only when nothing was ever
 * fetched.
 *
 * With a proxy, the request takes the proxy's undici `dispatcher` (the same
 * object Baileys' media downloads use), so it never leaves from the real IP.
 */

const FETCH_TIMEOUT_MS = 10_000;
const CACHE_TTL_MS = 60 * 60 * 1000;

let lastFetched = null; // { version, fetchedAt }

/**
 * @param {object} options
 * @param {{info: Function, warn: Function}} options.logger
 * @param {object|null} [options.dispatcher] the proxy's undici Dispatcher, or null for direct
 * @param {typeof fetchLatestWaWebVersion} [options.fetchVersion] injectable for tests
 * @param {() => number} [options.now]
 * @returns {Promise<number[]>}
 */
export async function resolveWaVersion({
  logger,
  dispatcher = null,
  fetchVersion = fetchLatestWaWebVersion,
  now = Date.now,
}) {
  if (lastFetched && now() - lastFetched.fetchedAt < CACHE_TTL_MS) {
    return lastFetched.version;
  }

  const { version, isLatest, error } = await fetchVersion({
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    ...(dispatcher ? { dispatcher } : {}),
  });

  if (isLatest) {
    lastFetched = { version, fetchedAt: now() };
    logger.info(`[Socket] Using WhatsApp Web version ${version.join(".")}`);
    return version;
  }

  const reason = error?.message || "unknown error";
  if (lastFetched) {
    logger.warn(
      `[Socket] Could not fetch the WhatsApp Web version (${reason}). Reusing ${lastFetched.version.join(".")}.`,
    );
    return lastFetched.version;
  }

  logger.warn(
    `[Socket] Could not fetch the WhatsApp Web version (${reason}). Using the Baileys default ${version.join(".")}, which WhatsApp may refuse with 405.`,
  );
  return version;
}

/** Test hook: forget the cached version. */
export function resetWaVersionCache() {
  lastFetched = null;
}
