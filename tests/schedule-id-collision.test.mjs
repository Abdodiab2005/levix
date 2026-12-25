// !schedule job ids: two jobs created in the same millisecond used to share
// a Date.now() id, and saveSchedule's upsert silently replaced the first —
// its pending message never fired (security audit F-b3e9ad7ab3).

import { equal, finish, ok, require, section, useTempDataDir } from "./harness.mjs";

useTempDataDir("levix-schedule-id");

const settings = require("./src/config/settings.cjs");
settings.set("bot_min_delay_ms", 0);
settings.set("bot_max_delay_ms", 0);
settings.set("bot_language", "en");
settings.set("bot_timezone", "UTC");

const scheduler = require("./scheduler.cjs");
const schedule = require("./src/commands/schedule.cjs");

const CHAT = "207777777777@s.whatsapp.net";
const CREATOR = "208888888888@s.whatsapp.net";

section("two jobs in the same millisecond both survive (F-b3e9ad7ab3)");

{
  // An hour from now, formatted the way the bot's own timezone reads it.
  const future = new Date(Date.now() + 3_600_000);
  const pad = (n) => String(n).padStart(2, "0");
  const when =
    `${future.getUTCHours()}:${pad(future.getUTCMinutes())} ` +
    `${pad(future.getUTCDate())}-${pad(future.getUTCMonth() + 1)}-${future.getUTCFullYear()}`;

  // Freeze the clock so both creations land in exactly one millisecond —
  // the collision the audit describes.
  const realNow = Date.now;
  const frozen = realNow();
  Date.now = () => frozen;
  try {
    for (const text of ["first", "second"]) {
      const sock = {
        async sendMessage() {
          return { key: { id: "s" } };
        },
        async sendPresenceUpdate() {},
      };
      const msg = {
        key: { remoteJid: CHAT, participant: CREATOR, fromMe: false, id: "in" },
        message: { conversation: `!schedule "${when}" "${text}"` },
      };
      await schedule.execute(sock, msg, [msg.message.conversation]);
    }
  } finally {
    Date.now = realNow;
  }

  const jobs = scheduler
    .getScheduledJobs()
    .filter((job) => job.targetJid === CHAT || job.creatorJid === CREATOR);
  equal("both jobs exist", jobs.length, 2);
  ok("with distinct ids", jobs[0].id !== jobs[1].id);
  const texts = jobs.map((job) => job.message).sort();
  equal("the first message was not replaced", texts.join(","), "first,second");
  ok("both are pending", jobs.every((job) => job.status === "pending"));

  for (const job of jobs) scheduler.deleteScheduledJob(job.id);
}

section("AI reminders in the same millisecond all survive");

{
  const cron = require("node-cron");
  cron.schedule = () => ({ stop() {} }); // the media trim cron would keep the process alive
  const { runTool } = require("./src/services/aiTools.cjs");
  const { resolveCaller } = require("./src/services/aiToolAuth.cjs");
  const sock = { user: { id: "209999999999@s.whatsapp.net" }, async sendMessage() {} };
  const text = "!ai remind me";
  const caller = await resolveCaller({
    msg: { key: { remoteJid: CHAT, fromMe: true, id: "ai" }, message: { conversation: text } },
    sock,
    text,
  });
  scheduler.initializeScheduledJobs(sock);

  // The old id was the clock plus one of 90 suffixes. Freezing both makes the
  // collision certain instead of likely.
  const realNow = Date.now;
  const realRandom = Math.random;
  const frozen = realNow();
  Date.now = () => frozen;
  Math.random = () => 0.5;
  const results = [];
  try {
    for (const message of ["first", "second", "third"]) {
      results.push(await runTool("create_reminder", { message, in_minutes: 60 }, { caller, sock }));
    }
  } finally {
    Date.now = realNow;
    Math.random = realRandom;
  }
  ok("all three are accepted", results.every((result) => result.scheduled === true));
  const stored = scheduler.getScheduledJobs().map((job) => job.message).sort();
  equal("all three are stored", stored.join(","), "first,second,third");
  equal("ids are distinct", new Set(results.map((result) => result.id)).size, 3);
  const cancelled = await runTool("cancel_reminder", { id: results[0].id }, { caller, sock });
  ok("cancel_reminder accepts the new id", cancelled.cancelled === true);

  for (const job of scheduler.getScheduledJobs()) scheduler.deleteScheduledJob(job.id);
  scheduler.stopAllScheduledJobs();
}

finish();