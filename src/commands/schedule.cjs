// file: commands/schedule.js
const { randomUUID } = require("node:crypto");
const { scheduleNewJob, saveScheduledJob, getScheduledJobs } = require("../../scheduler.cjs");
const { zonedTimeToDate } = require("../utils/datetime.cjs");
const logger = require("../utils/logger.cjs");
const { t } = require("../utils/i18n.cjs");
const settings = require("../config/settings.cjs");
const { canPostToGroupSync } = require("../utils/permissions.cjs");

const DATETIME_RE = /^(\d{1,2}):(\d{2})\s+(\d{1,2})-(\d{1,2})-(\d{4})$/;

module.exports = {
  name: "schedule",
  chat: "all",
  // Read at call time: the operator can require a group admin.
  get userAdminRequired() {
    return settings.get("schedule_group_admin_only");
  },
  // Any group admin could grow the owner's DB unboundedly and queue unlimited
  // future posts from the owner's account (security audit X-9085c2d30a).
  MAX_JOBS: 50,
  MAX_MESSAGE_CHARS: 2000,

  async execute(sock, msg, args, _body, _handed, ctx) {
    const creatorJid = msg.key.participant || msg.key.remoteJid;
    const targetJid = msg.key.remoteJid;

    const roster = ctx?.authGroupMetadata;
    if (roster && !canPostToGroupSync(roster, sock)) {
      return await sock.sendMessage(creatorJid, { text: t("bot.schedules.schedule.cannotPost") });
    }

    // We expect the format: !schedule "HH:mm DD-MM-YYYY" "Your message here"
    const commandBody = args.join(" ");
    const parts = commandBody.match(/(["'])(?:(?=(\\?))\2.)*?\1/g);

    if (!parts || parts.length < 2) {
      return await sock.sendMessage(creatorJid, {
        text: t("bot.schedules.schedule.wrongFormat"),
      });
    }

    const dateTimeString = parts[0].slice(1, -1);
    const message = parts[1].slice(1, -1);

    // Parse date and time: "22:30 07-06-2025"
    const match = DATETIME_RE.exec(dateTimeString.trim());
    if (!match) {
      return await sock.sendMessage(creatorJid, {
        text: t("bot.schedules.schedule.wrongTime"),
      });
    }

    const [, hour, minute, day, month, year] = match.map(Number);

    // الوقت اللي المستخدم كتبه بتوقيت البوت، مش بتوقيت السيرفر. الكود القديم
    // كان بيبنيه بتوقيت السيرفر المحلي وبعدين الجدولة تتم بتوقيت القاهرة،
    // فالرسالة كانت بتتبعت بفارق ساعات على أي سيرفر شغال UTC.
    const scheduleDate = zonedTimeToDate({
      year,
      month,
      day,
      hour,
      minute,
    });

    if (isNaN(scheduleDate.getTime()) || scheduleDate <= new Date()) {
      return await sock.sendMessage(creatorJid, {
        text: t("bot.schedules.schedule.pastDate"),
      });
    }

    const newJob = {
      // A bare Date.now() collides when two jobs are created in the same
      // millisecond, and saveSchedule's upsert silently replaces the first
      // job — its pending message never fires (security audit
      // F-b3e9ad7ab3). A random id keeps both.
      id: randomUUID(),
      type: "once",
      date: scheduleDate.toISOString(),
      message: message.slice(0, module.exports.MAX_MESSAGE_CHARS),
      targetJid: targetJid,
      creatorJid: creatorJid,
      status: "pending",
    };

    // Cap the queue: nothing prunes sent/failed rows, so an admin could
    // grow the owner's database and the future post queue without bound
    // (security audit X-9085c2d30a).
    try {
      const existing = getScheduledJobs();
      if (existing.length >= module.exports.MAX_JOBS) {
        return await sock.sendMessage(creatorJid, {
          text: t("bot.schedules.schedule.full", { count: module.exports.MAX_JOBS }),
        });
      }
    } catch (error) {
      logger.warn({ err: error, command: "schedule" }, "failed to read the schedule count");
    }

    // Schedule the job to run in the current session
    if (!scheduleNewJob(sock, newJob)) {
      return await sock.sendMessage(creatorJid, {
        text: t("bot.schedules.schedule.couldNotSchedule"),
      });
    }

    saveScheduledJob(newJob);

    // تأكيد صامت: تفاعل على رسالة الإنشاء بدل رسالة "تم الجدولة" المنفصلة
    try {
      await sock.sendMessage(targetJid, { react: { text: "✅", key: msg.key } });
    } catch (error) {
      logger.warn({ err: error, command: "schedule" }, "failed to react to the scheduled message");
    }
  },
};
