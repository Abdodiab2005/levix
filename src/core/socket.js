import { createHash, randomBytes } from "node:crypto";
import { makeWASocket } from "@whiskeysockets/baileys";
import { createRequire } from "module";
import { invalidateReactionMessage } from "../automation/reactions.js";
import { useDatabaseAuthState } from "../auth/use-database-auth-state.js";
import { getBaileysConfig, setRecentMessageGetter } from "../config/baileys.config.js";
import { sendSoundSticker } from "./soundSticker.js";
import {
  getMessageFromRecent,
  getRecentCacheEpoch,
  rememberMessage,
  rememberOutboundId,
} from "../utils/recentMessageCache.esm.js";

const require = createRequire(import.meta.url);
const logger = require("../utils/logger.cjs");
const { withMediaThumbnail } = require("../utils/thumbnail.cjs");
const settings = require("../config/settings.cjs");
const { isLinkedCreds } = require("../utils/linkedCreds.cjs");
const { fetchHttpsBuffer } = require("../utils/httpsFetch.cjs");
const { getHttpsUrlInfo } = require("../utils/linkPreview.cjs");
const { t } = require("../utils/i18n.cjs");
const { setMediaTransport } = require("../utils/mediaTransport.cjs");
const socketDispatchers = new WeakMap();

// Same shape as Baileys generateMessageIDV2 (3EB0 + 18 hex). Computed here so
// a test stub that only exports makeWASocket can still load this module.
function localMessageId(userId) {
  const data = Buffer.alloc(8 + 20 + 16);
  data.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 1000)));
  const user = typeof userId === "string" ? userId.split("@")[0].split(":")[0] : "";
  if (/^\d+$/.test(user)) {
    data.write(user, 8);
    data.write("@c.us", 8 + user.length);
  }
  randomBytes(16).copy(data, 28);
  return `3EB0${createHash("sha256").update(data).digest("hex").toUpperCase().slice(0, 18)}`;
}

// Never leave a remote media URL for Baileys to fetch again without validation.
// Local paths, buffers and streams keep their existing send path. Download once
// for the actual send, then build any thumbnail from those same bytes.
async function withHttpsMedia(sock, content) {
  if (!content || typeof content !== "object") return content;
  let payload = content;
  for (const field of ["image", "video", "audio", "document", "sticker"]) {
    const media = content[field];
    const raw = typeof media === "string" ? media : media?.url;
    if (!raw || !/^https?:/i.test(String(raw).trim())) continue;
    try {
      const { buffer } = await fetchHttpsBuffer(String(raw), {
        maxBytes: settings.get("thumbnail_remote_max_mb") * 1024 * 1024,
        timeoutMs: settings.get("thumbnail_remote_timeout_ms"),
        dispatcher: socketDispatchers.get(sock),
      });
      payload = { ...payload, [field]: buffer };
    } catch (cause) {
      throw new Error(t("bot.core.socket.remoteMediaFailed"), { cause });
    }
  }
  return payload;
}

/** Fetch a WhatsApp image through the transport owned by this live socket. */
export async function fetchWhatsAppImage(sock, rawUrl, init = {}) {
  const url = new URL(rawUrl);
  if (
    url.protocol !== "https:" ||
    !/(^|\.)(whatsapp\.net|whatsapp\.com|fbcdn\.net)$/.test(url.hostname)
  ) {
    throw new Error("Invalid WhatsApp image destination");
  }
  const { assertProviderRequestUrl, safeProviderFetch } = require("../utils/providerUrl.cjs");
  const dispatcher = socketDispatchers.get(sock);
  if (!dispatcher) {
    return safeProviderFetch(url.href, init, { allowLoopback: false });
  }
  // Validate before handing the URL to the session's proxy. Never replace or
  // close its dispatcher here: media downloads share the same live transport.
  await assertProviderRequestUrl(url.href, { allowLoopback: false });
  const { fetch } = require("undici");
  return fetch(url.href, { ...init, dispatcher, redirect: "manual" });
}

// The group-metadata cache lives in one shared CJS module so the CJS command
// files and these ESM core files see the SAME instance (see
// src/utils/groupMetadataCache.cjs). Re-exported under the historical name,
// so every existing import site keeps working.
const groupMetadataCacheModule = require("../utils/groupMetadataCache.cjs");
export const groupMetadataCache = groupMetadataCacheModule.cache;

// Let Baileys recover our outbound messages after its own retry cache expires.
setRecentMessageGetter(getMessageFromRecent);

/**
 * Link previews are opt-in. Baileys fetches the page behind any URL in an
 * outgoing text whenever `linkPreview` is merely undefined — with high-quality
 * previews on it even uploads the page image. That made every AI answer with a
 * Sources block, every short link and every scheduled message with a URL cost
 * a silent page fetch. `linkPreview: null` skips it entirely; the operator
 * opts back in with the `link_previews_enabled` setting (default off). The
 * per-send getUrlInfo hook below keeps that optional fetch HTTPS-only.
 *
 * This is the ONE choke point every outbound message passes through
 * (sendBotMessage, the scheduler, status edits, legacy sock.sendMessage), so
 * the guard lives here next to the thumbnail patch it shares a wrapper with.
 */
function withoutUnwantedLinkPreview(content) {
  if (!content || typeof content !== "object") return content;
  if (typeof content.text !== "string") return content;
  if ("linkPreview" in content) return content; // caller decided already
  if (settings.get("link_previews_enabled")) return content; // operator opted in
  return { ...content, linkPreview: null };
}

/**
 * Baileys can't generate media previews in this install (no sharp/jimp, and its
 * video path shells out to a bare `ffmpeg` that isn't on the PATH), so every
 * image/video we sent went out with a blank thumbnail. Patch sendMessage once,
 * at the socket level, so EVERY caller gets a preview — commands that use
 * sendBotMessage and the handful of legacy commands still calling
 * sock.sendMessage directly.
 */
export function withOutboundSavers(sock) {
  const original = sock.sendMessage.bind(sock);
  const getUrlInfo = (text) => getHttpsUrlInfo(text, { dispatcher: socketDispatchers.get(sock) });

  sock.sendMessage = async function sendMessageWithOutboundSavers(jid, content, options) {
    const sendEpoch = getRecentCacheEpoch();
    if (content?.soundSticker) return sendSoundStickerSaved(sock, jid, content, options, sendEpoch);
    if (content?.delete) invalidateReactionMessage(sock, { ...content.delete, remoteJid: jid });
    const signal = options?.signal;
    signal?.throwIfAborted();
    let payload = await withHttpsMedia(sock, content);
    signal?.throwIfAborted();
    try {
      payload = await withMediaThumbnail(payload);
    } catch (err) {
      logger.debug({ err: err?.message }, "[Socket] thumbnail step skipped");
    }
    payload = withoutUnwantedLinkPreview(payload);
    // Put the hook last so every preview fetch uses Levix's HTTPS transport and
    // limits. Baileys still handles explicit linkPreview objects and null.
    // `levix` is a routing hint for the command proxy. It is not a Baileys field.
    const wireOptions = { ...(options || {}), getUrlInfo };
    delete wireOptions.levix;
    delete wireOptions.signal;
    delete wireOptions.deliveryGuard;
    delete wireOptions.progressReaction;
    // Automation refreshes remote membership after preparation, then checks
    // local policy synchronously. Nothing can interleave with the final send.
    if (options?.deliveryGuard) {
      await options.deliveryGuard.refresh();
      options.deliveryGuard.assert();
    }
    // No await between this check and Baileys: cancellation cannot retract a
    // send already initiated, but must prevent a new one after preparation.
    signal?.throwIfAborted();
    if (options?.progressReaction) {
      try {
        const live = sock[Symbol.for("levix.socketLive")];
        if (
          sock[Symbol.for("levix.runtimeReady")] === false ||
          (typeof live === "function" && !live())
        )
          return { key: null, refused: true };
      } catch {
        return { key: null, refused: true };
      }
    }
    // Assign the id before relay. Baileys can emit the local echo while
    // sendMessage is still awaiting, and the content cache is written only
    // after the promise resolves. A refused delivery guard never reaches here.
    // A full id store refuses this id and holds linked intake closed for one
    // outbound TTL after the latest refusal. The send still proceeds.
    if (typeof wireOptions.messageId !== "string" || !wireOptions.messageId) {
      wireOptions.messageId = localMessageId(sock.user?.id);
    }
    const registered = rememberOutboundId(wireOptions.messageId);
    // Progress must never relay without a registered echo id, including when
    // another send filled the cache after the helper's earlier capacity check.
    if (!registered && options?.progressReaction) return { key: null, refused: true };
    // cleanMessage sets an absent DM participant to "". Protobuf encodes
    // that as a present, empty JID. Only groups have a participant.
    if (payload?.react?.key?.participant === "" && !jid.endsWith("@g.us")) {
      const { participant, ...key } = payload.react.key;
      payload = { ...payload, react: { ...payload.react, key } };
    }
    const result = await original(jid, payload, wireOptions);
    try {
      if (
        getRecentCacheEpoch() === sendEpoch &&
        result?.key?.fromMe === true &&
        result.key.id &&
        result.key.remoteJid &&
        result.message
      ) {
        rememberMessage(result.key, result.message, sendEpoch);
      }
    } catch (err) {
      logger.debug({ err: err?.message }, "[Socket] recent message cache step skipped");
    }
    return result;
  };

  return sock;
}

// `{ soundSticker: { sticker, audio, seconds } }` is a Levix content form, not a
// Baileys one. It keeps the same guards and registrations as sendMessage:
// cancellation, the delivery guard, the echo id and the retry cache.
async function sendSoundStickerSaved(sock, jid, content, options, sendEpoch) {
  const signal = options?.signal;
  signal?.throwIfAborted();
  if (options?.deliveryGuard) {
    await options.deliveryGuard.refresh();
    options.deliveryGuard.assert();
  }
  signal?.throwIfAborted();
  const messageId =
    typeof options?.messageId === "string" && options.messageId
      ? options.messageId
      : localMessageId(sock.user?.id);
  rememberOutboundId(messageId);
  const result = await sendSoundSticker(sock, jid, content.soundSticker, {
    messageId,
    quoted: options?.quoted,
    logger,
  });
  try {
    if (getRecentCacheEpoch() === sendEpoch && result?.key?.id && result.message) {
      rememberMessage(result.key, result.message, sendEpoch);
    }
  } catch (err) {
    logger.debug({ err: err?.message }, "[Socket] recent message cache step skipped");
  }
  return result;
}

/**
 * Create and configure a WhatsApp socket.
 *
 * @param {object} [options]
 * @param {object|null} [options.proxy] - what createProxyAgents() returned, or
 *   null for a direct connection. Built by the session manager and passed in
 *   rather than read here, so this factory stays a pure function of its
 *   arguments and a test can hand it a fake.
 */
export async function createWhatsAppSocket({ proxy = null, pairingCode = false } = {}) {
  logger.info(
    proxy
      ? `[Socket] Initializing WhatsApp socket through ${proxy.label}`
      : "[Socket] Initializing WhatsApp socket with database auth",
  );

  const { state, saveCreds, clearAll, fence = () => {} } = await useDatabaseAuthState();

  // Whether this install is already paired. NOT `store.hasCredentials()`: the
  // auth state writes a `creds` row on its very first call, paired or not. See
  // linkedCreds.cjs for what counts as a finished link.
  const isPaired = isLinkedCreds(state?.creds);

  // The hook is built before makeWASocket returns, so the socket it fetches
  // with is filled in immediately after. A stale roster is never returned.
  let liveSock = null;
  const cachedGroupMetadata = (jid) => groupMetadataCacheModule.groupMetadataForSend(liveSock, jid);

  const config = getBaileysConfig(cachedGroupMetadata, { pairingCode });

  // Three separate hooks, because Baileys has three separate network paths:
  //   agent              -> the `ws` WebSocket        (https.request, classic agent)
  //   fetchAgent         -> media UPLOAD on Node      (https.request, classic agent)
  //   options.dispatcher -> socket-internal fetches   (app-state, history blobs; undici Dispatcher)
  // Setting only the first would leave uploads, app-state and history going out
  // from the real IP. Standalone downloadContentFromMessage / downloadMediaMessage
  // calls ignore `config.options.dispatcher` and instead read the dispatcher
  // registered below in mediaTransport.cjs. See src/core/proxy.js.
  if (proxy) {
    config.agent = proxy.agent;
    config.fetchAgent = proxy.fetchAgent;
    config.options = { ...(config.options || {}), dispatcher: proxy.dispatcher };
  }
  const sock = withOutboundSavers(
    makeWASocket({
      auth: state,
      ...config,
    }),
  );
  liveSock = sock;
  const dispatcher = config.options?.dispatcher ?? null;
  socketDispatchers.set(sock, dispatcher);
  setMediaTransport(sock, dispatcher);

  return { sock, saveCreds, clearAll, fence, isPaired };
}
