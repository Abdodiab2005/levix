// file: /commands/clearwarns.js
const logger = require("../../utils/logger.cjs");
const { clearMemberModeration, targetFromCommand } = require("../../utils/moderationAction.cjs");
const { t } = require("../../utils/i18n.cjs");

module.exports = {
  name: "clearwarns",
  chat: "group",
  userAdminRequired: true,

  async execute(sock, msg) {
    try {
      const groupId = msg.key.remoteJid;
      const target = targetFromCommand(msg);
      const mentionedJid = target?.jid;

      if (!mentionedJid) {
        return await sock.sendMessage(groupId, {
          text: t("bot.moderation.clearwarns.mentionTheMemberWhoseWarnings"),
        });
      }

      // Warnings and flags were stored under the sender-candidate form in
      // use when they were issued; the mention form can be a different
      // alias of the same person, so clear across every known alias rather
      // than the raw mentioned JID alone (security audit F-a925281658).
      const aliases = target.candidates?.length ? target.candidates : [mentionedJid];
      for (const alias of aliases) clearMemberModeration(groupId, alias);

      const replyText = t("bot.moderation.clearwarns.clearedEveryWarningFor", { member: mentionedJid.split("@")[0] });
      await sock.sendMessage(groupId, {
        text: replyText,
        mentions: [mentionedJid],
      });
    } catch (error) {
      logger.error({ err: error }, "Error in !clearwarns command");
      await sock.sendMessage(msg.key.remoteJid, {
        text: t("bot.moderation.clearwarns.somethingWentWrongWhileClearing"),
      });
    }
  },
};
