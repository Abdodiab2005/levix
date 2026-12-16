// Resumes automated replies for one private chat immediately — clears both an
// indefinite !stop pause and an active timed auto-pause.
const { unpauseChat } = require("../services/humanPause.cjs");
const { t } = require("../utils/i18n.cjs");

module.exports = {
  name: "resume",
  chat: "private",

  async execute(sock, msg) {
    if (!msg.key?.fromMe) return;

    const remoteJid = msg.key.remoteJid;
    unpauseChat(remoteJid);
    await sock.sendMessage(remoteJid, {
      text: t("bot.ai.pause.resumed"),
    });
  },
};
