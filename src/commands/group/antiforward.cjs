const { getGroupSettings, saveGroupSettings } = require("../../utils/storage.cjs");
const { isForwarded } = require("../../utils/messageContent.cjs");
const { featureActionOf, normalizeFeatureAction } = require("../../utils/moderationSummary.cjs");
const { applyModerationPolicy, ModerationPolicyError } = require("../../services/moderationPolicy.cjs");
const { t } = require("../../utils/i18n.cjs");

function detectForward(msg, settings) {
  if (!msg?.key?.remoteJid?.endsWith("@g.us") || settings?.antiforward?.enabled !== true) return null;
  if (!isForwarded(msg.message)) return null;
  return { rule: "forward", reason: "forward", detail: "forward" };
}

module.exports = {
  name: "antiforward",
  chat: "group",
  userAdminRequired: true,
  detectForward,

  async execute(sock, msg, args) {
    const groupId = msg.key.remoteJid;
    const sub = String(args[0] || "status").toLowerCase();
    if (sub === "action") {
      const action = normalizeFeatureAction(args[1]);
      if (!action) {
        return sock.sendMessage(groupId, {
          text: t("bot.moderation.media.invalidActionAvailableDeleteWarn"),
        });
      }
      try {
        applyModerationPolicy(groupId, { features: { antiforward: action } });
      } catch (error) {
        if (!(error instanceof ModerationPolicyError)) throw error;
        return sock.sendMessage(groupId, { text: t("bot.moderation.actionNotAllowed") });
      }
      return sock.sendMessage(groupId, { text: t("bot.moderation.antiforward.action", { action }) });
    }

    const settings = getGroupSettings(groupId);
    if (sub === "on" || sub === "off") {
      const enabled = sub === "on";
      settings.antiforward = { ...settings.antiforward, enabled };
      saveGroupSettings(groupId, settings);
      return sock.sendMessage(groupId, {
        text: enabled ? t("bot.moderation.antiforward.on") : t("bot.moderation.antiforward.off"),
      });
    }

    const state = settings.antiforward?.enabled === true
      ? t("bot.moderation.media.on")
      : t("bot.moderation.media.off");
    const action = featureActionOf(settings, "antiforward");
    return sock.sendMessage(groupId, { text: t("bot.moderation.antiforward.status", { state, action }) });
  },
};
