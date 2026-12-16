// Lets the bot owner silence automated replies for one private chat while
// handling it manually. Unlike the timed auto-pause on owner replies, this
// pause does not expire on its own — only !resume clears it.
//
// `stop: "OWNER_ONLY"` in config/defaults.cjs is the standard permission gate,
// and the explicit `msg.key.fromMe` check below guarantees the command came
// from the linked account itself.
const { pauseChat } = require("../services/humanPause.cjs");
const { t } = require("../utils/i18n.cjs");

module.exports = {
  name: "stop",
  chat: "private",

  async execute(sock, msg) {
    if (!msg.key?.fromMe) return;

    const remoteJid = msg.key.remoteJid;
    pauseChat(remoteJid, 0, "Paused manually with !stop");
    await sock.sendMessage(remoteJid, {
      text: t("bot.ai.pause.stopped"),
    });
  },
};
