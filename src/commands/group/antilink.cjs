// file: /commands/group/antilink.js
const net = require("node:net");
const { getGroupSettings, saveGroupSettings } = require("../../utils/storage.cjs");
const logger = require("../../utils/logger.cjs");
const { isOwnerJidSync, isAdminInGroupSync } = require("../../utils/permissions.cjs");
const { visibleText } = require("../../utils/messageContent.cjs");
const { resolveGroupMetadata } = require("../../utils/groupMetadataCache.cjs");
const { enforceGroupRule, senderCandidates } = require("../../utils/moderationAction.cjs");
const {
  featureActionOf,
  normalizeFeatureAction,
  policyFromFeatureAction,
} = require("../../utils/moderationSummary.cjs");
const { t, currentLang } = require("../../utils/i18n.cjs");
const { applyModerationPolicy } = require("../../services/moderationPolicy.cjs");

// The validator's detail is English only. Other languages get a generic line.
// A catalog value of "{detail}" is rejected: placeholder sets must match.
function actionNotAllowed(error) {
  const generic = t("bot.moderation.actionNotAllowed");
  const detail = error.errors?.[0]?.message;
  return currentLang() === "en" ? detail || generic : generic;
}

// --- The Main Command Logic ---
const command = {
  name: "antilink",
  chat: "group",
  userAdminRequired: true,

  async execute(sock, msg, args) {
    const groupId = msg.key.remoteJid;
    const subCommand = args[0] ? args[0].toLowerCase() : "status";
    const settings = getGroupSettings(groupId);

    // Initialize settings for antilink if it doesn't exist
    if (!settings.antilink) {
      settings.antilink = {
        enabled: false,
        mode: "ALL",
        allowed_domains: [],
        blocked_domains: [],
      };
    }

    const antilinkConfig = settings.antilink;

    switch (subCommand) {
      case "on":
        antilinkConfig.enabled = true;
        await sock.sendMessage(groupId, {
          text: t("bot.moderation.antilink.antiLinkIsOn"),
        });
        break;
      case "off":
        antilinkConfig.enabled = false;
        await sock.sendMessage(groupId, {
          text: t("bot.moderation.antilink.antiLinkIsOff"),
        });
        break;
      case "mode": {
        const mode = args[1] ? args[1].toUpperCase() : "";
        if (!["ALL", "WHITELIST", "BLACKLIST"].includes(mode)) {
          return await sock.sendMessage(groupId, {
            text: t("bot.moderation.antilink.invalidModeAvailableAllWhitelist"),
          });
        }
        antilinkConfig.mode = mode;
        await sock.sendMessage(groupId, {
          text: t("bot.moderation.antilink.antiLinkModeIsNow", { mode }),
        });
        break;
      }
      case "allow": {
        const domainToAllow = args[1] ? args[1].toLowerCase() : "";
        if (!domainToAllow)
          return await sock.sendMessage(groupId, {
            text: t("bot.moderation.antilink.sayWhichDomainToAllow"),
          });
        // Match the dashboard's 50-domain cap: the command path had none,
        // so any member could grow the group settings without bound
        // (security audit X-999d67c19f).
        if (antilinkConfig.allowed_domains.length >= 50 && !antilinkConfig.allowed_domains.includes(domainToAllow)) {
          return await sock.sendMessage(groupId, {
            text: t("bot.moderation.antilink.full"),
          });
        }
        if (!antilinkConfig.allowed_domains.includes(domainToAllow)) {
          antilinkConfig.allowed_domains.push(domainToAllow);
        }
        await sock.sendMessage(groupId, {
          text: t("bot.moderation.antilink.isNowAllowed", { domainToAllow }),
        });
        break;
      }
      case "action": {
        const action = normalizeFeatureAction(args[1]);
        if (!action) {
          return await sock.sendMessage(groupId, {
            text: t("bot.moderation.antilink.invalidActionAvailableDeleteWarn"),
          });
        }
        try {
          applyModerationPolicy(groupId, { features: { antilink: action } });
        } catch (error) {
          return await sock.sendMessage(groupId, {
            text: actionNotAllowed(error),
          });
        }
        await sock.sendMessage(groupId, {
          text: t("bot.moderation.antilink.antiLinkActionIsNow", { action }),
        });
        return;
      }
      case "disallow": {
        const domainToDisallow = args[1] ? args[1].toLowerCase() : "";
        if (!domainToDisallow)
          return await sock.sendMessage(groupId, {
            text: t("bot.moderation.antilink.sayWhichDomainToRemove"),
          });
        antilinkConfig.allowed_domains = antilinkConfig.allowed_domains.filter(
          (d) => d !== domainToDisallow,
        );
        await sock.sendMessage(groupId, {
          text: t("bot.moderation.antilink.isNoLongerAllowed", { domainToDisallow }),
        });
        break;
      }
      default: {
        // Display current status
        const state = antilinkConfig.enabled ? t("bot.moderation.antilink.on") : t("bot.moderation.antilink.off");
        const allowed = antilinkConfig.allowed_domains.join(", ") || t("bot.moderation.antilink.none");
        const action = featureActionOf(settings, "antilink");
        const statusReply = t("bot.moderation.antilink.antiLinkStateModeAction", {
          state,
          mode: antilinkConfig.mode,
          action,
          allowed,
        });
        await sock.sendMessage(groupId, { text: statusReply });
      }
    }

    saveGroupSettings(groupId, settings);
  },
};

// --- The Message Handler Logic ---
// Every alternative starts at a literal (`http`, `www.`) except the bare
// domain, which may only start where a run of letters and digits starts.
// Without that lookbehind the bare-domain branch re-scans the rest of a long
// word from every position in it: a 65,536-letter message took 2.6 s.
const LINK_PATTERN =
  /(https?:\/\/(?:www\.|(?!www))[a-zA-Z0-9][a-zA-Z0-9-]+[a-zA-Z0-9]\.[^\s]{2,}|www\.[a-zA-Z0-9][a-zA-Z0-9-]+[a-zA-Z0-9]\.[^\s]{2,}|https?:\/\/[a-zA-Z0-9]+\.[^\s]{2,}|(?<![a-zA-Z0-9])[a-zA-Z0-9]+\.[^\s]{2,})/gi;

/**
 * A price or a version ("12.50", "3.14.") is not a link. Without a scheme, a
 * host made only of digits and dots counts as a link only when it is a full
 * dotted-quad IPv4 address. The URL parser would read "12.50" as 12.0.0.50.
 */
function isBareNumber(link) {
  if (/^https?:\/\//i.test(link)) return false;
  let host = link.split(/[/?#:]/, 1)[0];
  // A loop, because an unanchored /[.,]+$/ rescans a long run of dots from
  // every position in it.
  let end = host.length;
  while (end > 0 && ".,;!?)".includes(host[end - 1])) end -= 1;
  host = host.slice(0, end);
  return /^[\d.]+$/.test(host) && !net.isIPv4(host);
}

/** The host a link points at, without a leading `www.`, or null when it does not parse. */
function linkDomain(link) {
  try {
    const url = new URL(/^https?:\/\//i.test(link) ? link : `http://${link}`);
    return url.hostname.replace(/^www\./, "");
  } catch {
    return null;
  }
}

function detectAntiLink(msg, settings) {
  const groupId = msg?.key?.remoteJid;
  if (!groupId?.endsWith("@g.us")) return null;
  const antilinkConfig = settings?.antilink;
  if (!antilinkConfig?.enabled) return null;

  const allowed = Array.isArray(antilinkConfig.allowed_domains) ? antilinkConfig.allowed_domains : [];
  const blocked = Array.isArray(antilinkConfig.blocked_domains) ? antilinkConfig.blocked_domains : [];
  const mode = String(antilinkConfig.mode || "ALL").toUpperCase();

  // Every link counts. Judging only the first let an allowed link in front
  // carry a forbidden one behind it.
  for (const [link] of visibleText(msg.message).matchAll(LINK_PATTERN)) {
    if (isBareNumber(link)) continue;
    const domain = linkDomain(link);
    if (domain === null) continue;
    let offending = mode === "ALL";
    if (mode === "WHITELIST") offending = !allowed.includes(domain);
    else if (mode === "BLACKLIST") offending = blocked.includes(domain);
    if (offending) return { rule: "link", reason: `antilink:${domain}`, detail: domain };
  }
  return null;
}

async function handleAntiLink(sock, msg, _legacyConfig, _normalizeJid) {
  const isGroup = msg.key.remoteJid.endsWith("@g.us");
  if (!isGroup) return false;

  const groupId = msg.key.remoteJid;
  const settings = getGroupSettings(groupId) || {};
  const senderId = msg.key.participant || msg.key.remoteJid;

  // Cache-first: this runs on every group message while antilink is enabled.
  const groupMetadata = await resolveGroupMetadata(sock, groupId);
  const senderIds = senderCandidates(msg, sock);
  const isOwner = msg.key.fromMe || senderIds.some(isOwnerJidSync);
  const isSenderAdmin = senderIds.some((id) => isAdminInGroupSync(groupMetadata, id));
  if (isOwner || isSenderAdmin) return false;

  const hit = detectAntiLink(msg, settings);
  if (!hit) return false;
  logger.info(`[Anti-Link] Deleting link from ${senderId} in ${groupId}. Domain: ${hit.detail}`);
  const policy = policyFromFeatureAction(featureActionOf(settings, "antilink"));
  const result = await enforceGroupRule(sock, {
    msg,
    groupMetadata,
    rule: "link",
    warningReason: hit.reason,
    detail: hit.detail,
    ...policy,
    targetCandidates: senderIds,
  });
  return Boolean(result.acted);
}

module.exports = { ...command, handleAntiLink, detectAntiLink };
