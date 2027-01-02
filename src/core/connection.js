// What a WhatsApp connection means, minus the decision of when to make one.
//
// The retry schedule, the socket's lifetime and the state machine live in
// src/core/session.js. This file answers two narrower questions:
//
//   classifyDisconnect(statusCode)  — is this close terminal, and why?
//   handleConnectionOpen(sock, …)   — what has to happen once one is open?
//
// Keeping them apart is what lets the state machine be tested without Baileys
// and without a database.

import { DisconnectReason } from "@whiskeysockets/baileys";
import { createRequire } from "module";
import { bootstrapAdmins, bootstrapOwners } from "../utils/permissions.esm.js";
import {
  getAllBotAdmins,
  getAllOwners,
  getUserMetadata,
  saveUserMetadata,
  upsertGroupDirectory,
} from "../utils/storage.esm.js";
import { groupMetadataCache } from "./socket.js";

const require = createRequire(import.meta.url);
const logger = require("../utils/logger.cjs");
const { linkedIdentity } = require("../messaging/identity.cjs");
const { captureRosterCursor, storeBulkGroupMetadata } = require("../utils/groupMetadataCache.cjs");
const permissions = require("../utils/permissions.cjs");
const { activatePendingIfMatching } = require("../backup/activation.cjs");
const { maskAccount } = require("../backup/account.cjs");

function resetActivatedAccountCaches() {
  for (const reset of [
    () => require("../commands/gemini.cjs").clearAllContextBuffers(),
    () => groupMetadataCache.flushAll(),
    () => bootstrapOwners([]),
    () => bootstrapAdmins([]),
    () => require("../../scheduler.cjs").stopAllScheduledJobs(),
    () => require("../db/store.cjs").invalidateAutoDeleteRuleCache(),
    () => require("../stickers/library.cjs").resetForActivation(),
    () => require("../capabilities/artifacts.cjs").clear(),
    () => require("../capabilities/pdf-inputs.cjs").clear(),
  ]) {
    try {
      reset();
    } catch {
      logger.error("[Backup] Could not reset an account cache");
    }
  }
  lastFullGroupSyncAt = 0;
}

/**
 * WhatsApp answers a `<failure reason="405">` when it refuses the connection
 * outright — the number is not in Baileys' DisconnectReason enum, so it is
 * named here rather than left as a bare literal in a comparison. Retrying it is
 * how an install ends up hammering a server that has already said no, so Levix
 * treats it as terminal and waits for a person.
 */
export const CONNECTION_FAILURE_405 = 405;

/**
 * Read a close and say what should happen next.
 *
 * Terminal means: do not reconnect on our own. Everything else gets the staged
 * retry schedule in session.js.
 *
 * @param {number|undefined} statusCode - `lastDisconnect.error.output.statusCode`
 */
export function classifyDisconnect(statusCode) {
  // Baileys reports an intentional logout and a server-side unlink with the
  // same code (DisconnectReason.loggedOut === 401), and it is the only case
  // where the stored credentials are genuinely dead.
  if (statusCode === DisconnectReason.loggedOut) {
    return {
      terminal: true,
      loggedOut: true,
      restartRequired: false,
      reason: "logged_out",
      label: "logged out",
      detail: "WhatsApp unlinked this device. Start a session to pair again.",
    };
  }

  if (statusCode === CONNECTION_FAILURE_405) {
    return {
      terminal: true,
      loggedOut: false,
      restartRequired: false,
      reason: "connection_failure",
      label: "refused by WhatsApp (405)",
      // Deliberately not a credential wipe: a 405 says WhatsApp would not take
      // this connection, not that the pairing is gone.
      detail:
        "WhatsApp refused the connection (405). The pairing was left alone — try starting the session again later.",
    };
  }

  if (statusCode === DisconnectReason.forbidden) {
    return {
      terminal: true,
      loggedOut: false,
      restartRequired: false,
      reason: "forbidden",
      label: "forbidden",
      detail: "WhatsApp rejected this account (403). Reconnecting will not help.",
    };
  }

  // Part of the pairing handshake: WhatsApp asks for the socket to be made
  // again once a phone has scanned the code. Recoverable, and never the end of
  // a pairing attempt.
  if (statusCode === DisconnectReason.restartRequired) {
    return {
      terminal: false,
      loggedOut: false,
      restartRequired: true,
      reason: "restart_required",
      label: "restart required",
      detail: "WhatsApp asked for a fresh connection.",
    };
  }

  return {
    terminal: false,
    loggedOut: false,
    restartRequired: false,
    reason: "connection_closed",
    label: "recoverable",
    detail: null,
  };
}

/**
 * The facts inside a close, for the log. Baileys wraps a WebSocket error in a
 * Boom whose default status is 500 and whose payload says only "Internal
 * Server Error"; the useful part (a TLS, DNS or socket error) rides in
 * `error.data`. No message content is ever in here.
 *
 * @param {any} error - `lastDisconnect.error`
 */
export function describeCloseError(error) {
  if (!error || typeof error !== "object") return { detail: String(error ?? "") };
  const cause = (e) =>
    e && typeof e === "object"
      ? {
          name: e.name,
          detail: e.message,
          code: e.code,
          errno: e.errno,
          syscall: e.syscall,
          address: e.address,
          port: e.port,
          hostname: e.hostname,
          reason: e.reason,
          cause: e.cause?.message ?? e.cause?.code,
        }
      : e;
  return {
    name: error.name,
    detail: error.message,
    statusCode: error.output?.statusCode,
    payload: error.output?.payload?.error,
    data: cause(error.data),
    cause: cause(error.cause),
    stack:
      typeof error.stack === "string" ? error.stack.split("\n").slice(0, 6).join("\n") : undefined,
  };
}

/**
 * The key under which a session marks a socket as runtime-ready (or not).
 *
 * The flag lives on the socket object itself, so a replaced or ended socket can
 * never be read as ready and the flag dies with the socket. The handlers read
 * the same key with `Symbol.for`, which is how they stay free of any import of
 * the session. Only the session writes it.
 */
export const RUNTIME_READY = Symbol.for("levix.runtimeReady");
export const LIVE_CHECK = Symbol.for("levix.socketLive");

/** Mark a socket ready (true) or not ready (false). Never throws. */
export function markRuntimeReady(sock, ready) {
  if (!sock || (typeof sock !== "object" && typeof sock !== "function")) return;
  try {
    sock[RUNTIME_READY] = ready === true;
  } catch (err) {
    logger.warn({ err }, "[Session] could not mark the socket's readiness");
  }
}

/**
 * Everything that has to happen the moment a connection is open: record the
 * paired account as an owner, seed the permission rosters, (re)start the
 * scheduled jobs against the new socket, and cache the group metadata.
 *
 * The session no longer calls this as one step. It runs the core barrier
 * (`runConnectionBarrier`) and then the warm-up (`warmGroupMetadata`) apart, so
 * a slow group fetch cannot hold the account in "initializing". This function
 * stays for callers that want both in order.
 *
 * @param {object} sock
 * @param {(sock: object) => void} [initializeScheduledJobs]
 * @param {{ isCurrent?: () => boolean }} [options] - the session's fence, when it has one
 */
export function handleConnectionOpen(sock, initializeScheduledJobs, { isCurrent } = {}) {
  return runConnectionBarrier(sock, initializeScheduledJobs, { isCurrent }).then((completed) =>
    completed === false ? undefined : cacheAllGroups(sock, { isCurrent }),
  );
}

/**
 * The core barrier: the local work without which the account is not usable.
 * Backup activation, the owner record, the owner and admin rosters, primed
 * permissions and the scheduled jobs. SQLite and in-memory state only, no
 * network call, so it is fast and a throw here is a real local fault.
 *
 * `isCurrent` is the session's fence. It is asked after every await, before
 * the next write. A stale answer returns `false` and nothing more is written.
 * It deliberately carries no account-epoch check: backup activation advances
 * the epoch itself, inside this barrier.
 *
 * Resolves `true` when every step ran and `false` when it stopped on a stale
 * fence. A step that fails throws (`ACTIVATION_UNSAFE` included).
 *
 * @param {object} sock
 * @param {(sock: object) => void} [initializeScheduledJobs]
 * @param {{ isCurrent?: () => boolean }} [options]
 * @returns {Promise<boolean>}
 */
export function runConnectionBarrier(sock, initializeScheduledJobs, { isCurrent } = {}) {
  // Synchronous on purpose, as it always was: ACTIVATION_UNSAFE throws here
  // before any owner or schedule setup, and a caller sees it at once.
  activatePendingIfMatching(resetActivatedAccountCaches);
  return finishConnectionBarrier(sock, initializeScheduledJobs, isCurrent ?? (() => true));
}

async function finishConnectionBarrier(sock, initializeScheduledJobs, isCurrent) {
  logger.info("✅ Connection opened successfully!");

  // The paired account is always an owner — that's the whole bootstrap.
  // Everyone else is granted from the dashboard (Roles) or with `!perm`, and
  // is already a row in user_metadata by the time we get here.
  const ownerSaved = await saveBotOwnerMetadata(sock);
  if (!isCurrent()) return false;
  if (!ownerSaved) {
    throw new Error("connection barrier failed: saveBotOwnerMetadata");
  }

  const { userJid: botPn, userLid: botLid } = resolveOwnerSocketIds(sock);

  // Both rosters are seeded from the database so a permission check never has
  // to hit it on the hot path.
  const ownersRoster = [
    botPn,
    botLid,
    ...getAllOwners().flatMap((user) => [user.jid, user.lid]),
  ].filter(Boolean);
  const adminsRoster = getAllBotAdmins()
    .flatMap((user) => [user.jid, user.lid])
    .filter(Boolean);

  bootstrapOwners(ownersRoster, [sock?.user?.id, sock?.user?.lid].filter(Boolean));
  bootstrapAdmins(adminsRoster);

  const permissionsPrimed = await permissions.primePermissions();
  if (!isCurrent()) return false;
  if (!permissionsPrimed) {
    throw new Error("connection barrier failed: primePermissions");
  }
  logger.info(
    `[Permissions] Owner roster: ${ownersRoster.length} entries; ` +
      `admin roster: ${adminsRoster.length} entries`,
  );

  // Called on every open, including a reconnect: scheduleNewJob() stops the
  // previous timer for the same id first, so a weekly message is not sent twice
  // after the first reconnect.
  if (initializeScheduledJobs) initializeScheduledJobs(sock);
  return true;
}

/**
 * The group-metadata warm-up. Not part of readiness: it is a network call that
 * can be slow or fail, and the account is usable without it (per-message reads
 * fall back to single-group queries on a miss). The session starts it after it
 * has published readiness, logs a failure and changes no state because of it.
 *
 * `isCurrent` must cover the generation and the account epoch. It is asked
 * before the request and again before anything is written.
 *
 * @param {object} sock
 * @param {{ isCurrent?: () => boolean, force?: boolean }} [options]
 */
export function warmGroupMetadata(sock, { isCurrent, force = false } = {}) {
  return cacheAllGroups(sock, { isCurrent, force });
}

export function cleanOwnerName(value) {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed || trimmed === "~") return null;
  if (/^[^\s@]+@(?:s\.whatsapp\.net|c\.us|lid|g\.us|broadcast|newsletter)$/i.test(trimmed))
    return null;
  return trimmed.slice(0, 256);
}

export function resolveOwnerSocketIds(sock) {
  const rawId = typeof sock?.user?.id === "string" ? sock.user.id.trim() : "";
  const rawLid = typeof sock?.user?.lid === "string" ? sock.user.lid.trim() : "";
  const idLocal = rawId.split(":")[0].split("@")[0];
  const lidLocal = rawLid.split(":")[0].split("@")[0];
  const idIsLid = rawId.endsWith("@lid");
  const idIsPn =
    rawId.endsWith("@s.whatsapp.net") || (!rawId.includes("@") && /^\d+$/.test(idLocal));

  let phoneNumber = idIsPn && /^\d+$/.test(idLocal) ? idLocal : null;
  let userJid = phoneNumber ? `${phoneNumber}@s.whatsapp.net` : null;
  const userLid =
    rawLid && /^\d+$/.test(lidLocal)
      ? `${lidLocal}@lid`
      : idIsLid && /^\d+$/.test(idLocal)
        ? `${idLocal}@lid`
        : null;

  if (!userJid && userLid) {
    const linked = linkedIdentity();
    if (linked?.selfJids?.includes(userLid) && linked.phone?.endsWith("@s.whatsapp.net")) {
      userJid = linked.phone;
      phoneNumber = linked.phone.split("@")[0];
    }
  }

  return { phoneNumber, userJid, userLid };
}

export function updateOwnerDisplayName(sock, candidate) {
  const verified = cleanOwnerName(candidate);
  if (!verified) return;
  const { phoneNumber, userJid, userLid } = resolveOwnerSocketIds(sock);
  const primaryJid = userJid || userLid;
  if (!primaryJid) return;
  const existing = getUserMetadata(primaryJid, { exact: true });
  if (existing?.displayName === verified) return;
  saveUserMetadata({
    jid: primaryJid,
    lid: userLid,
    phone: phoneNumber,
    displayName: verified,
  });
  // The name itself stays out of the log: it is personal data, and logs leave
  // the device in crash reports and feedback.
  logger.info("[User Metadata] Updated bot owner display name");
}

// Record the paired WhatsApp account as the bot's first owner. Whoever scanned
// the QR owns the bot — there is no owner list to configure anywhere.
// Returns true when the owner record was written, false when it was not. Keeps
// the log and stays best-effort for callers that ignore the result.
export async function saveBotOwnerMetadata(sock, pushNameOverride = null) {
  try {
    logger.info("[User Metadata] Saving bot owner metadata...");

    const { phoneNumber, userJid, userLid } = resolveOwnerSocketIds(sock);
    const primaryJid = userJid || userLid;
    if (!primaryJid) return false;

    const trustedOverride = cleanOwnerName(pushNameOverride);
    let displayName = trustedOverride;

    if (!displayName) {
      // On connection open, write the owner display name from socket or credential
      // names only when no trusted owner display name is stored yet; a stored name
      // from a live notify message is never replaced by the socket or creds name.
      const existing = getUserMetadata(primaryJid, { exact: true });
      const storedName =
        cleanOwnerName(existing?.displayName) ||
        (userLid ? cleanOwnerName(getUserMetadata(userLid, { exact: true })?.displayName) : null);

      if (storedName) {
        displayName = storedName;
      } else {
        displayName =
          cleanOwnerName(sock?.user?.name) ||
          cleanOwnerName(sock?.user?.verifiedName) ||
          cleanOwnerName(sock?.user?.notify) ||
          null;
      }
    }

    saveUserMetadata({
      jid: primaryJid,
      lid: userLid,
      phone: phoneNumber,
      isOwner: true,
      displayName,
    });
    logger.info(`[User Metadata] Saved bot owner: ${maskAccount({ pn: userJid, lid: userLid })}`);
    return true;
  } catch (err) {
    logger.error({ err }, "[Error] Failed to save bot owner metadata");
    return false;
  }
}

// Cache all group metadata — but not on every reconnect.
//
// Low-data design: `groupFetchAllParticipating()` pulls every group WITH its
// participants and description, and it used to run on every connection open —
// up to six times during one retry ladder. The full roster is only fetched
// when the last one is older than the TTL below (or on the first open after a
// process start, or explicitly forced); in between, pushed `groups.upsert` /
// `groups.update` events keep the cache current, and per-message reads fall
// back to single-group queries through resolveGroupMetadata() on a miss.
export const GROUP_SYNC_TTL_MS = 6 * 60 * 60 * 1000; // 6 hours
let lastFullGroupSyncAt = 0;

export async function cacheAllGroups(
  sock,
  { force = false, now = Date.now(), isCurrent = () => true } = {},
) {
  // A stale caller (a replaced socket, or an account that has since been
  // unlinked) must not even ask WhatsApp.
  if (!isCurrent()) return;

  if (!force && lastFullGroupSyncAt && now - lastFullGroupSyncAt < GROUP_SYNC_TTL_MS) {
    logger.info(
      "[Cache] Recent full group sync is still fresh — skipping groupFetchAllParticipating",
    );
    return;
  }

  logger.info("[Cache] Fetching and caching metadata for all groups...");

  // Captured before the request. A roster event during the round-trip keeps
  // that group's newer refresh; this answer must not mark the old roster fresh.
  const cursor = captureRosterCursor(now);

  try {
    const groups = await sock.groupFetchAllParticipating();
    // The round-trip is the window in which the socket is replaced or the
    // account is unlinked. A late answer would repopulate the previous
    // account's group directory (AGENTS.md gotcha 26), and a stale sync must
    // not mark the roster fresh either.
    if (!isCurrent()) {
      logger.debug("[Cache] Dropped a group sync that finished after the session moved on");
      return;
    }
    let cachedCount = 0;

    for (const jid in groups) {
      const stored = storeBulkGroupMetadata(jid, groups[jid], cursor);
      if (!stored) continue;
      upsertGroupDirectory(jid, {
        subject: stored.subject || null,
        participantCount: stored.participants?.length ?? null,
      });
      cachedCount++;
    }

    // Only a successful fetch counts as fresh — a failed one retries on the
    // next connection open.
    lastFullGroupSyncAt = now;
    logger.info(`[Cache] Successfully cached ${cachedCount} groups.`);
  } catch (err) {
    logger.warn({ err }, "[Cache] Failed to fetch and cache groups");
  }
}
