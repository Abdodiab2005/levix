const { scheduleNewJob, saveScheduledJob } = require("../../scheduler.cjs");
const { randomUUID } = require("node:crypto");
const logger = require("../utils/logger.cjs");
const { parseRecurringArgs } = require("../utils/recurrence.cjs");
const { t } = require("../utils/i18n.cjs");
const settings = require("../config/settings.cjs");
const { canPostToGroupSync } = require("../utils/permissions.cjs");

module.exports = {
  name: "autoschedule",
  chat: "all",
  // Read at call time: the operator can require a group admin.
  get userAdminRequired() {
    return settings.get("schedule_group_admin_only");
  },

  async execute(sock, msg, args, _body, _handed, ctx) {
    const creatorJid = msg.key.participant || msg.key.remoteJid;
    const targetJid = msg.key.remoteJid;

    const roster = ctx?.authGroupMetadata;
    if (roster && !canPostToGroupSync(roster, sock)) {
      return await sock.sendMessage(creatorJid, { text: t("bot.schedules.schedule.cannotPost") });
    }
    const parsed = parseRecurringArgs(args);

    if (parsed.error) {
      const errors = {
        usage: t("bot.schedules.autoschedule.usage"),
        type: t("bot.schedules.autoschedule.type"),
        day: t("bot.schedules.autoschedule.day"),
        time: t("bot.schedules.autoschedule.time"),
        message: t("bot.schedules.autoschedule.message"),
      };
      return await sock.sendMessage(creatorJid, {
        text: errors[parsed.error],
      });
    }

    const newJob = {
      id: randomUUID(),
      type: "recurring",
      cronString: parsed.cronString,
      message: parsed.message,
      targetJid: targetJid,
      creatorJid: creatorJid,
      status: "active",
    };

    // الجدولة الأول: جوب مش قادرين نجدوله ما يتخزّنش في الملف أصلاً.
    if (!scheduleNewJob(sock, newJob)) {
      return await sock.sendMessage(creatorJid, {
        text: t("bot.schedules.autoschedule.couldNotSchedule"),
      });
    }

    saveScheduledJob(newJob);

    // تأكيد صامت: تفاعل على رسالة الإنشاء بدل رسالة "تم الجدولة" المنفصلة
    try {
      await sock.sendMessage(targetJid, { react: { text: "✅", key: msg.key } });
    } catch (error) {
      logger.warn(
        { err: error, command: "autoschedule" },
        "failed to react to the scheduled message",
      );
    }
  },
};
