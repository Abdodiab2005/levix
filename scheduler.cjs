// file: scheduler.cjs
const cron = require("node-cron");
const fs = require("fs");
const path = require("path");
const logger = require("./src/utils/logger.cjs");

const settings = require("./src/config/settings.cjs");
const { ensureDataDir } = require("./src/config/paths.cjs");
const storage = require("./src/utils/storage.cjs");
const { detectLang, withLang, t } = require("./src/utils/i18n.cjs");
const normalizeJid = require("./src/utils/normalizeJid.cjs");
const { resolveGroupMetadata } = require("./src/utils/groupMetadataCache.cjs");
const { canPostToGroupSync } = require("./src/utils/permissions.cjs");
const { STATUS_JID, buildStatusPost, resolveAudience } = require("./src/messaging/statusPost.cjs");

// الجدولة كانت في config/schedule.json: الداشبورد مش شايفاه، وكراش وسط
// الكتابة كان ممكن يقصّه. دلوقتي جدول في نفس قاعدة البيانات زي أي حاجة تانية.

// The media folder is trimmed to a 3-day retention window every 6 hours so
// files the bot wrote while answering a command don't fill up the disk.
const RETENTION_MS = 1000 * 60 * 60 * 24 * 3;
const cacheCleanupCron = "0 */6 * * *"; // every 6 hours

// A reconnect runs initializeScheduledJobs() (about 20 times a day on a phone),
// and the 6 hour cron above already trims. Outside the first open of the
// process, don't read <data>/media again until this long has passed.
const MEDIA_TRIM_MIN_INTERVAL_MS = 1000 * 60 * 60;
let lastTrimAt = 0;

// A scheduled message can carry one media file. The bytes live under
// <data>/media/schedules/<job id> — a subfolder, which the retention sweep
// skips (it only unlinks files) — and are deleted with the job, not by age.
const SCHEDULE_MEDIA_MAX_BYTES = 20 * 1024 * 1024;

function scheduleMediaPath(jobId) {
  // basename so a hand-crafted job id can never climb out of the folder
  return path.join(ensureDataDir("media"), "schedules", path.basename(String(jobId)));
}

function removeScheduleMedia(jobId) {
  try {
    fs.rmSync(scheduleMediaPath(jobId), { force: true });
  } catch (err) {
    logger.warn({ err, jobId }, "[Scheduler] failed to remove scheduled media");
  }
}

function getScheduledJobs() {
  try {
    return storage.getSchedules();
  } catch (err) {
    logger.error({ err }, "[Scheduler] failed to read jobs");
    return [];
  }
}

/**
 * The jobs that belong to one chat. A group matches its normalized JID exactly;
 * a private chat matches when its normalized target JID equals the normalized
 * chat JID or the normalized alt JID (only when altJid is a non-empty string).
 * Never compared by digits, so another chat's reminders cannot be read or
 * removed through this list.
 */
function getScheduledJobsForChat(chatJid, altJid) {
  if (!chatJid || typeof chatJid !== "string") return [];
  const inGroup = chatJid.endsWith("@g.us");
  const wanted = normalizeJid(chatJid);
  const hasAlt = typeof altJid === "string" && altJid.length > 0;
  const wantedAlt = hasAlt ? normalizeJid(altJid) : null;
  return getScheduledJobs().filter((job) => {
    const target = job?.targetJid;
    if (!target || typeof target !== "string") return false;
    const norm = normalizeJid(target);
    if (inGroup) return norm === wanted;
    return norm === wanted || (hasAlt && norm === wantedAlt);
  });
}

function saveScheduledJob(job) {
  return storage.saveSchedule(job);
}

const runningTasks = new Map();
const deliveriesInFlight = new Map();
let scheduleGeneration = 0;
function bumpScheduleGeneration() {
  scheduleGeneration += 1;
}
function staleDelivery(jobId, generation) {
  if (generation === scheduleGeneration) return false;
  logger.debug({ jobId }, "[Scheduler] Stale delivery stopped after account activation");
  return true;
}
// The scheduler's own live raw socket: set by initializeScheduledJobs(), cleared
// by stopAllScheduledJobs(). Every delivery goes out through it — never through
// a socket a caller handed to scheduleNewJob(), which may be a per-command reply
// proxy. Callers that don't hold a socket themselves (the AI agent's reminder
// tool) arm new jobs through its presence.
let currentSock = null;
let cleanupScheduled = false;

function trimMediaDirectory() {
  lastTrimAt = Date.now();
  try {
    const dir = ensureDataDir("media");
    const cutoff = Date.now() - RETENTION_MS;
    let removed = 0;
    for (const file of fs.readdirSync(dir)) {
      const fp = path.join(dir, file);
      try {
        const stat = fs.statSync(fp);
        if (stat.isFile() && stat.mtimeMs < cutoff) {
          fs.unlinkSync(fp);
          removed++;
        }
      } catch (err) {
        logger.warn({ err, fp }, "[Scheduler] failed to inspect media file");
      }
    }
    if (removed) logger.info(`[Scheduler] Trimmed ${removed} old media files`);
  } catch (err) {
    logger.error({ err }, "[Scheduler] media trim failed");
  }
}

function initializeScheduledJobs(sock) {
  currentSock = sock;
  const jobs = getScheduledJobs();
  logger.info(`[Scheduler] Initializing ${jobs.length} total jobs...`);

  // الدالة دي بتتنده مع كل اتصال ناجح (يعني مع كل reconnect كمان)، فلازم
  // scheduleNewJob توقف النسخة القديمة من نفس الجوب الأول — وإلا الرسالة
  // الأسبوعية بتتبعت مرتين بعد أول قطع اتصال، وتلاتة بعد التاني.
  jobs.forEach((job) => {
    if (job.status === "active" || job.status === "pending") {
      scheduleNewJob(sock, job);
    }
  });

  // Media cleanup — مرة واحدة في عمر الـ process لنفس السبب.
  if (!cleanupScheduled) {
    cleanupScheduled = true;
    cron.schedule(
      cacheCleanupCron,
      () => {
        logger.info("[Scheduler] Running periodic media cleanup...");
        trimMediaDirectory();
      },
      { timezone: settings.get("bot_timezone") },
    );
  }

  // Run a trim on the first open of the process so a freshly-restarted bot
  // doesn't carry stale files indefinitely. A later reconnect within an hour of
  // the last trim skips it — the 6 hour cron still always runs.
  if (mediaTrimDue()) trimMediaDirectory();
}

/**
 * Whether a reconnect should run the media trim: the first time in this
 * process, when an hour has passed since the last trim, or when the clock
 * moved backwards (a jump must not silence the trim for an hour).
 */
function mediaTrimDue(nowMs = Date.now()) {
  if (!lastTrimAt) return true;
  if (nowMs < lastTrimAt) return true;
  return nowMs - lastTrimAt >= MEDIA_TRIM_MIN_INTERVAL_MS;
}

// setTimeout بيتعامل مع التأخير كعدد 32-bit: أي مدة أطول من ~24 يوم بتلف
// وتشتغل فورًا، فبنقسّمها على مراحل.
const MAX_TIMEOUT_MS = 2 ** 31 - 1;

function scheduleAt(whenMs, run) {
  let timer = null;
  const arm = () => {
    const remaining = whenMs - Date.now();
    timer = setTimeout(
      remaining > MAX_TIMEOUT_MS ? arm : run,
      Math.min(Math.max(remaining, 0), MAX_TIMEOUT_MS),
    );
  };
  arm();
  return { stop: () => clearTimeout(timer) };
}

/**
 * Stop every running task and drop the live socket.
 *
 * With no socket a delivery can only fail, so nothing stays armed. The
 * connection handler calls initializeScheduledJobs() again on the next open,
 * which sets the new socket and re-arms every job.
 */
function stopAllScheduledJobs() {
  currentSock = null;
  const count = runningTasks.size;
  for (const jobId of [...runningTasks.keys()]) stopTask(jobId);
  if (count) logger.info(`[Scheduler] Stopped ${count} job(s) — no live connection`);
}

function stopTask(jobId) {
  const existing = runningTasks.get(jobId);
  if (!existing) return;
  try {
    existing.stop();
  } catch (err) {
    logger.warn({ err, jobId }, "[Scheduler] failed to stop previous task");
  }
  runningTasks.delete(jobId);
}

function deliveryErrorMessage(error) {
  const message = error instanceof Error ? error.message : String(error ?? "Unknown error");
  return message.replace(/\s+/g, " ").trim().slice(0, 240) || "Unknown error";
}

function recordDelivery(jobId, status, runAt, error = null) {
  try {
    storage.setScheduleDelivery(jobId, status, runAt, error);
  } catch (stateError) {
    logger.error(
      { err: stateError, jobId },
      "[Scheduler] failed to record scheduled delivery state",
    );
  }
}

/**
 * Build WhatsApp sendMessage payload(s) for one media item. Shared by scheduled
 * deliveries and immediate share-to-Levix sends so both use one media path.
 */
function buildMediaPayloads({ buffer, media, caption, followUpText }) {
  const mimetype = media.mimeType || "application/octet-stream";
  const followUp = followUpText ? [{ text: followUpText }] : [];
  switch (media.kind) {
    case "image":
      return [{ image: buffer, mimetype, caption }];
    case "video":
      return [{ video: buffer, mimetype, caption }];
    case "audio": {
      const { voiceNote, seconds, waveform } = media;
      // A voice note only when the operator chose one.
      const note = voiceNote
        ? { ptt: true, seconds, waveform: Buffer.from(waveform || "", "base64") }
        : { ptt: false };
      return [{ audio: buffer, mimetype, ...note }, ...followUp];
    }
    case "sticker":
      return [{ sticker: buffer }, ...followUp];
    default:
      return [
        {
          document: buffer,
          mimetype,
          fileName: media.fileName || undefined,
          caption,
        },
      ];
  }
}

/**
 * What sendMessage receives for one job, in order: the text, or the stored
 * media with the text as its caption. Audio and stickers take no caption, so
 * their text follows as a message of its own instead of being dropped. Runs
 * inside withLang() so t() picks the right header.
 */
function buildScheduledPayloads(job) {
  const header = t("bot.schedules.scheduler.header");
  const text = job.message ? `${header}\n\n${job.message}` : header;
  if (!job.media) return [{ text }];

  const buffer = fs.readFileSync(scheduleMediaPath(job.id));
  const caption = job.message ? text : undefined;
  return buildMediaPayloads({
    buffer,
    media: job.media,
    caption,
    followUpText: job.message ? text : null,
  });
}

/**
 * Post a status job. The audience is read now, which takes seconds, so the
 * account is checked again right before the relay.
 */
async function deliverStatus(sock, job, stale) {
  const statusJidList = await resolveAudience(job.media?.audience, sock);
  const { content, options } = buildStatusPost(job, fs.readFileSync(scheduleMediaPath(job.id)));
  await sock.sendMessage(STATUS_JID, content, {
    ...options,
    statusJidList,
    deliveryGuard: {
      refresh: async () => {},
      assert() {
        if (stale()) throw new Error("STALE_DELIVERY");
      },
    },
  });
}

async function deliverScheduledJob(job) {
  const generation = scheduleGeneration;
  // Captured once: every payload of this attempt goes through the same socket,
  // even if a reconnect swaps currentSock while a send is awaited.
  const sock = currentSock;
  if (deliveriesInFlight.get(job.id) === generation) {
    logger.warn(`[Scheduler] Job ${job.id} is already being delivered — skipping overlap`);
    return { ok: false, reason: "in_flight", skipped: true };
  }

  deliveriesInFlight.set(job.id, generation);
  const runAt = Date.now();
  const epoch = storage.accountEpoch();
  const stale = () => staleDelivery(job.id, generation) || storage.accountEpoch() !== epoch;

  try {
    if (stale()) return { ok: false, reason: "stale", skipped: true };
    if (!sock) throw new Error("No live WhatsApp connection");
    if (job.targetJid === STATUS_JID) {
      await deliverStatus(sock, job, stale);
      if (stale()) return { ok: false, reason: "stale", skipped: true };
      recordDelivery(job.id, "sent", runAt);
      logger.info(`[Scheduler] Executed job ${job.id}`);
      return { ok: true, reason: "sent" };
    }
    // No message is being answered here, so the header follows the scheduled
    // text itself (in "auto"), or the bot's language.
    if (job.targetJid.endsWith("@g.us")) {
      const roster = await resolveGroupMetadata(sock, job.targetJid, { fresh: true });
      if (roster && !canPostToGroupSync(roster, sock))
        throw new Error("The linked account cannot send messages to this group");
    }
    const payloads = withLang(detectLang(job.message || " "), () => buildScheduledPayloads(job));
    for (const payload of payloads) {
      if (staleDelivery(job.id, generation)) return { ok: false, reason: "stale", skipped: true };
      await sock.sendMessage(job.targetJid, payload);
    }
    if (staleDelivery(job.id, generation)) return { ok: false, reason: "stale", skipped: true };
    recordDelivery(job.id, "sent", runAt);
    logger.info(`[Scheduler] Executed job ${job.id}`);
    return { ok: true, reason: "sent" };
  } catch (error) {
    if (stale()) return { ok: false, reason: "stale", skipped: true };
    const message = deliveryErrorMessage(error);
    recordDelivery(job.id, "failed", runAt, message);
    logger.error({ err: error, jobId: job.id }, "[Scheduler] failed to send scheduled message");
    return { ok: false, reason: "delivery_failed", error: message };
  } finally {
    if (deliveriesInFlight.get(job.id) === generation) deliveriesInFlight.delete(job.id);
  }
}

async function executeScheduledJob(job) {
  const generation = scheduleGeneration;
  const result = await deliverScheduledJob(job);
  if (result.reason === "stale") return result;
  if (staleDelivery(job.id, generation)) return { ok: false, reason: "stale", skipped: true };

  if (job.type !== "recurring" && !result.skipped) {
    try {
      updateJobStatus(job.id, result.ok ? "sent" : "failed");
    } catch (error) {
      logger.error(
        { err: error, jobId: job.id },
        "[Scheduler] failed to record one-off schedule status",
      );
    }
    // A sent one-off never fires again, so its media copy is dead weight —
    // but a failed one stays retryable and keeps its file.
    if (result.ok) removeScheduleMedia(job.id);
  }

  return result;
}

/**
 * Arm one job. `_sock` is only here so callers keep their signature: it is not
 * used to deliver. Delivery always goes through the scheduler's own live raw
 * socket (`currentSock`, see deliverScheduledJob), so a per-command reply proxy
 * passed here is never kept.
 */
function scheduleNewJob(_sock, job) {
  stopTask(job.id);

  if (job.type === "recurring") {
    if (!job.cronString || !cron.validate(job.cronString)) {
      logger.error(
        `[Scheduler] Job ${job.id} has an invalid cron string (${job.cronString}) — skipping it`,
      );
      updateJobStatus(job.id, "invalid");
      return false;
    }

    runningTasks.set(
      job.id,
      cron.schedule(job.cronString, () => executeScheduledJob(job), {
        timezone: settings.get("bot_timezone"),
      }),
    );
  } else {
    const when = new Date(job.date).getTime();
    if (!Number.isFinite(when)) {
      logger.error(`[Scheduler] Job ${job.id} has an invalid date (${job.date})`);
      updateJobStatus(job.id, "invalid");
      return false;
    }
    if (when <= Date.now()) {
      updateJobStatus(job.id, "expired");
      return false;
    }

    // وقت مطلق. الكود القديم كان بيبني كرون من ساعة السيرفر المحلية
    // (jobDate.getHours()) وبيجدوله بتوقيت القاهرة، فالرسالة كانت بتتبعت
    // بفارق ساعات على أي سيرفر مش متوقيت القاهرة — وكانت كمان بتتكرر كل سنة
    // لأن الكرون مفيهوش خانة سنة.
    runningTasks.set(
      job.id,
      scheduleAt(when, async () => {
        try {
          await executeScheduledJob(job);
        } finally {
          runningTasks.delete(job.id);
        }
      }),
    );
  }

  logger.info(`[Scheduler] Job ${job.id} is now scheduled.`);
  return true;
}

/** Retry a failed job now. `_sock` is unused: delivery goes through `currentSock`. */
async function retryScheduledJob(_sock, jobId) {
  const job = storage.getSchedule(jobId);
  if (!job) return { ok: false, reason: "not_found" };

  const retryable =
    job.status === "failed" ||
    (job.type === "recurring" && job.status === "active" && job.lastDeliveryStatus === "failed");
  if (!retryable) return { ok: false, reason: "not_failed", job };

  const result = await executeScheduledJob(job);
  return { ...result, job: storage.getSchedule(jobId) };
}

/**
 * Operator action: arm a schedule that a backup restore left disarmed for the
 * current paired account ('paused_restored'). Generic 'paused' jobs (old
 * account, unlinked) are never resumed. Validation is scheduleNewJob's: an
 * expired or invalid job is marked so and nothing is sent. Synchronous, so a
 * repeated call sees the new status and is refused.
 */
function resumeRestoredSchedule(jobId) {
  const job = storage.getSchedule(jobId);
  if (!job) return { ok: false, reason: "not_found" };
  if (job.status !== "paused_restored") return { ok: false, reason: "not_restorable", job };
  if (!currentSock || !currentSock.user) return { ok: false, reason: "no_connection", job };
  const status = job.type === "recurring" ? "active" : "pending";
  // Persist the operator's choice before arming any task. If the process
  // stops here, the next connection will restore the persisted active job.
  updateJobStatus(job.id, status);
  try {
    if (!scheduleNewJob(currentSock, { ...job, status })) {
      return { ok: false, reason: "invalid_time", job: storage.getSchedule(jobId) };
    }
  } catch (error) {
    stopTask(job.id);
    updateJobStatus(job.id, job.status);
    throw error;
  }
  return { ok: true, job: storage.getSchedule(jobId) };
}

function deleteScheduledJob(jobId) {
  stopTask(jobId);
  storage.deleteSchedule(jobId);
  removeScheduleMedia(jobId);
  logger.info(`[Scheduler] Deleted job ${jobId}.`);
  return true;
}

function updateJobStatus(jobId, status) {
  storage.setScheduleStatus(jobId, status);
}

/**
 * Arm one job immediately and persist it — for callers that don't hold a
 * socket (the AI agent's reminder tool). Uses the socket the scheduler was
 * last initialized with; `initializeScheduledJobs()` on the next connection
 * open re-arms every stored job anyway, so a save here is never lost.
 */
function scheduleJobNow(job) {
  if (!currentSock || !currentSock.user) return { ok: false, reason: "no_connection" };
  if (!scheduleNewJob(currentSock, job)) return { ok: false, reason: "invalid_time" };
  saveScheduledJob(job);
  return { ok: true };
}

module.exports = {
  SCHEDULE_MEDIA_MAX_BYTES,
  buildMediaPayloads,
  initializeScheduledJobs,
  stopAllScheduledJobs,
  bumpScheduleGeneration,
  scheduleNewJob,
  scheduleJobNow,
  retryScheduledJob,
  resumeRestoredSchedule,
  getScheduledJobs,
  getScheduledJobsForChat,
  saveScheduledJob,
  deleteScheduledJob,
  scheduleMediaPath,
  updateJobStatus,
};
