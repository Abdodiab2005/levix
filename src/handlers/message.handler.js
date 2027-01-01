import { createRequire } from "module";
import { observeAntiSpam } from "../middleware/antispam.middleware.js";
import { checkBlacklist } from "../middleware/blacklist.middleware.js";
import { trackForwardedMessage } from "../middleware/forward-tracking.middleware.js";
import normalizeJid from "../utils/normalizeJid.esm.js";
import { getSenderCandidates, isBotAdminInGroup, sameUser } from "../utils/permissions.esm.js";
import { accountEpoch, getGroupSettings, saveUserMetadata, updateUserLastSeen } from "../utils/storage.esm.js";
import { handleCommand } from "./command.handler.js";

const require = createRequire(import.meta.url);
const logger = require("../utils/logger.cjs");
const { isForwarded, visibleText } = require("../utils/messageContent.cjs");
const { detectLang, withLang } = require("../utils/i18n.cjs");
const { detectDuplicate } = require("../services/antiDuplicate.cjs");
const { findGroupParticipantSync } = require("../utils/permissions.cjs");
const autoDelete = require("../services/autoDelete.cjs");

// A session marks the socket it hands to the handlers: `false` from the moment
// it adopts the socket until the core barrier has primed the permission rosters,
// `true` while the socket is ready, `false` again once it stops being current.
// Same key as `RUNTIME_READY` in src/core/connection.js, read here without
// importing the session. Only an explicit `false` holds commands back: a socket
// no session ever marked (a test double) is not blocked, and every production
// socket is marked at adoption.
const RUNTIME_READY = Symbol.for("levix.runtimeReady");
const SOCKET_LIVE = Symbol.for("levix.socketLive");
// Set by src/core/events.js on a verified offline delivery after a reconnect.
// Such a message is up to the reconnect window old and arrives in a burst:
// commands, keyword deletion, blacklist and content moderation still apply,
// but rate-based anti-spam and automatic replies treat it as history.
const RECOVERED = Symbol.for("levix.recoveredDelivery");
const isRecovered = (msg) => msg?.[RECOVERED] === true;

function holdsCommands(sock) {
  return sock?.[RUNTIME_READY] === false;
}

// Envelopes that carry no user-visible content: message revokes and edits
// (protocolMessage), reactions, poll votes, the undecrypted edit envelope, and
// the sibling keys WhatsApp ships alongside a real message.
//
// These used to be swallowed by the anti-delete handler, which returned early
// on them. With that handler gone they have to be filtered here instead —
// otherwise they reach group moderation, where anti-spam counts each one as a
// message from the sender and deleting a few of your own messages in a row
// gets you warned or kicked.
const NON_CONTENT_KEYS = new Set([
  "protocolMessage",
  "reactionMessage",
  "encReactionMessage",
  "pollUpdateMessage",
  "secretEncryptedMessage",
  "senderKeyDistributionMessage",
  "messageContextInfo",
]);

// True when the envelope holds something a person actually sent. Note the
// `.some()`: WhatsApp routinely ships senderKeyDistributionMessage next to a
// real `conversation`, so we look for any content key rather than testing the
// first one.
function hasUserContent(message) {
  if (!message) return false;
  return Object.keys(message).some((key) => !NON_CONTENT_KEYS.has(key));
}

// Handle incoming messages
export async function handleIncomingMessage(sock, m) {
  if (m.type !== "notify" || !Array.isArray(m.messages)) return;

  // A single Baileys upsert can contain several messages from the same account.
  const epoch = accountEpoch();
  // Batches that enter during logout still rely on the account epoch fence.
  const isLive = sock[SOCKET_LIVE];
  const startedLive = typeof isLive === "function" && isLive() === true;
  for (const msg of m.messages) {
    try {
      if (accountEpoch() !== epoch) break;
      if (startedLive && isLive() === false) break;
      await handleMessage(sock, msg, epoch);
    } catch (err) {
      logger.error({ err }, "Error handling incoming message");
    }
  }
}

async function handleMessage(sock, msg, epoch) {
  // "Message absent from node" is a CIPHERTEXT placeholder: the message node
  // arrived but its content couldn't be decrypted (Baileys requests a resend).
  if (msg?.messageStubParameters?.[0] === "Message absent from node") {
    logger.debug("[Message] Skipping undecryptable/absent message stub");
    return;
  }

  if (!hasUserContent(msg?.message)) return;
  if (typeof msg.key?.remoteJid !== "string" || !msg.key.remoteJid) {
    throw new TypeError("Incoming message has no chat JID");
  }

  // Forward tracking and auto-delete also write account-scoped state.
  if (accountEpoch() !== epoch) return;
  await trackForwardedMessage(msg);
  if (accountEpoch() !== epoch) return;

  // Skip onward processing for status broadcasts and newsletters.
  if (
    msg.key.remoteJid === "status@broadcast" ||
    msg.key.remoteJid?.endsWith("@broadcast") ||
    msg.key.remoteJid?.endsWith("@newsletter")
  ) {
    return;
  }

  // Parse message context. Crucially we ALSO consider media captions —
  // otherwise sending an image with caption "!gemini حلل ده" is invisible
  // to the command handler and the user sees nothing happen.
  const body = visibleText(msg.message);

  // Keyword auto-delete: after content/status skip, before blacklist/commands
  // /moderation. A successful delete stops the rest of the pipeline.
  try {
    const deleted = await autoDelete.handleIncoming(sock, msg, body, {
      sameUser,
      getSenderCandidates,
      isBotAdminInGroup,
    });
    if (deleted) return;
  } catch (error) {
    logger.error({ err: error }, "auto-delete hook failed");
  }

  // Everything the bot says about this message — a moderation warning, a
  // command's reply — goes out in one language (see utils/i18n.cjs). A
  // command narrows this down to its own arguments.
  return withLang(detectLang(body), () => processMessage(sock, msg, body, epoch));
}

export async function processMessage(sock, msg, body, epoch) {
  const isGroup = msg.key.remoteJid.endsWith("@g.us");

  // Update user metadata (last seen)
  const senderId = normalizeJid(msg.key.participant || msg.key.remoteJid);
  if (senderId && !senderId.includes("@broadcast") && !senderId.includes("@newsletter")) {
    if (accountEpoch() !== epoch) {
      logger.debug("[Message] skipped account metadata write after account change");
    } else {
      try {
        saveUserMetadata({
          jid: senderId,
          lid: null,
          phone: senderId.split("@")[0],
          displayName: msg.pushName || null,
        });
        updateUserLastSeen(senderId);
      } catch (err) {
        logger.error({ err }, "Failed to update user metadata");
      }
    }
  }

  if (isGroup) {
    const isBlacklisted = await checkBlacklist(sock, msg);
    if (isBlacklisted) return;
  }

  // The epoch from message entry is this message's account lifetime. A command
  // or a moderation pass that samples accountEpoch() later would otherwise act
  // for the account that paired while this message was still in flight.
  if (accountEpoch() !== epoch) {
    logger.debug("[Message] skipped account work after account change");
    return;
  }

  // A forwarded or repeated command or caption must not bypass moderation by returning
  // from dispatch early. Only protected senders or no-hit outcomes dispatch.
  const rules = isGroup && body ? getGroupSettings(msg.key.remoteJid) : null;
  const moderateFirst =
    (rules?.antiforward?.enabled === true && isForwarded(msg.message)) ||
    (rules?.antiduplicate?.enabled === true && !isRecovered(msg));
  if (moderateFirst) {
    const result = await handleGroupModeration(sock, msg, epoch);
    if (!result?.allowCommand || accountEpoch() !== epoch) return;
  }

  // Try to handle as command
  let allowAutoReply = !isRecovered(msg);
  if (holdsCommands(sock)) {
    // The rosters are not primed yet, so a real admin would be told no. The
    // window is the core barrier, one to three seconds; the message is dropped
    // for command purposes, not queued. Moderation below still sees it. An
    // auto-reply is held back with it: it must not answer a command the bot
    // refused to read.
    logger.debug("[Message] command dispatch skipped: the session is not ready yet");
    allowAutoReply = false;
  } else {
    try {
      const wasCommand = await handleCommand(sock, msg, body, epoch);
      if (wasCommand) {
        const text = typeof body === "string" ? body : "";
        const command = text.trim().split(/\s+/, 1)[0] || "";
        logger.info(
          { command, chat: isGroup ? "group" : "private", bodyLength: text.length },
          "[Message] Handled as command",
        );
        // A parsed command is still a message in the group. The detectors and
        // the anti-spam count must see it, or prefixing any command token —
        // even a denied or unknown one — exempts the message from every
        // moderation rule (security audit F-ef3b1159d8). The command already
        // ran; this pass only enforces on the message itself. Protected
        // senders and no-hit outcomes change nothing here, and the
        // forwarded-command path above already moderated this message.
        if (isGroup && !moderateFirst && accountEpoch() === epoch) {
          try {
            await handleGroupModeration(sock, msg, epoch);
          } catch (error) {
            logger.error({ err: error }, "Error moderating a command message");
          }
        }
        return;
      }
    } catch (error) {
      logger.error({ err: error }, "Error handling command");
      allowAutoReply = false;
    }
  }

  // Handle regular group messages (moderation)
  let moderationActed = false;
  if (isGroup && !moderateFirst) {
    if (accountEpoch() !== epoch) {
      logger.debug("[Message] skipped account work after account change");
      return;
    }
    const result = await handleGroupModeration(sock, msg, epoch);
    moderationActed = Boolean(result?.acted);
  }

  if (!moderationActed && allowAutoReply) {
    try {
      const { host } = require("../extensions/host.cjs");
      const pending = host.dispatchAutoReply(sock, msg, epoch);
      if (pending && typeof pending.catch === "function") {
        pending.catch((error) => logger.error({ err: error }, "auto-reply dispatch failed"));
      }
    } catch (error) {
      logger.error({ err: error }, "auto-reply dispatch failed");
    }
  }
}

// One message, one decision. Detectors only report hits; enforceHits applies
// them. A missing id is refused here so a live redelivery cannot be guessed.
// Direct detector calls used by older tests still enforce without an id.
export async function handleGroupModeration(sock, msg, accountEpoch) {
  try {
    if (!msg?.key?.id) {
      logger.warn(
        { group: msg?.key?.remoteJid },
        "Skipping group moderation: message has no id",
      );
      return { acted: false, allowCommand: false, reason: "missing-id" };
    }

    const { detectAntiLink } = require("../commands/group/antilink.cjs");
    const { detectMedia } = require("../commands/group/media.cjs");
    const { detectForward } = require("../commands/group/antiforward.cjs");
    const { detectForbiddenWords } = require("../commands/mod.cjs");
    const { enforceHits, isProtectedMember, senderCandidates } = require("../utils/moderationAction.cjs");
    const { resolveGroupMetadata } = require("../utils/groupMetadataCache.cjs");
    const { resolveModerationPolicy } = require("../services/moderationPolicy.cjs");

    const groupId = msg.key.remoteJid;
    const settings = getGroupSettings(groupId) || {};
    resolveModerationPolicy(settings);
    const groupMetadata = await resolveGroupMetadata(sock, groupId);
    const candidates = senderCandidates(msg, sock);
    if (msg.key.fromMe || isProtectedMember(sock, groupMetadata, candidates)) {
      return { acted: false, allowCommand: true, protected: true };
    }

    const hits = [];
    let detectorFailed = false;
    const collect = (name, fn) => {
      try {
        const hit = fn();
        if (hit) hits.push(hit);
      } catch (error) {
        detectorFailed = true;
        logger.error({ err: error, detector: name }, "moderation detector failed");
      }
    };
    collect("forbidden", () => detectForbiddenWords(msg, settings));
    collect("link", () => detectAntiLink(msg, settings));
    collect("media", () => detectMedia(msg, settings));
    collect("forward", () => detectForward(msg, settings));
    // Claim before the next await. Ignore content already rejected by other filters.
    if (!isRecovered(msg) && settings.antiduplicate?.enabled === true && !hits.length && !detectorFailed) {
      const store = require("../db/store.cjs");
      if (Number.isInteger(accountEpoch) && accountEpoch !== store.accountEpoch()) {
        return { acted: false, allowCommand: false, reason: "stale" };
      }
      if (findGroupParticipantSync(groupMetadata, candidates)) {
        collect("duplicate", () => detectDuplicate(msg, getGroupSettings(groupId)));
      }
    }
    // Anti-spam counts arrival times. A recovered burst is not a flood.
    if (!isRecovered(msg)) {
      try {
        const spam = await observeAntiSpam(sock, msg, settings);
        if (spam) hits.push(spam);
      } catch (error) {
        detectorFailed = true;
        logger.error({ err: error, detector: "spam" }, "moderation detector failed");
      }
    }
    if (!hits.length) {
      return detectorFailed
        ? { acted: false, allowCommand: false, reason: "detector-error" }
        : { acted: false, allowCommand: true, reason: "no-hit" };
    }
    const enforced = await enforceHits(sock, {
      msg,
      groupMetadata,
      hits,
      ...(Number.isInteger(accountEpoch) ? { accountEpoch } : {}),
    });
    return { ...enforced, allowCommand: false };
  } catch (error) {
    logger.error({ err: error }, "Error in group moderation");
    return { acted: false, allowCommand: false, reason: "error" };
  }
}
