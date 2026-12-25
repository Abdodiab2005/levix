// Shared-layer caps: one chat member must not be able to grow the bot's
// persistent state (memory files, SQLite rows, sticker disk, the conversion
// queue) without bound. Each finding below is a confirmed unbounded-growth
// item from the security audit.

import {
  equal,
  finish,
  ok,
  require,
  section,
  useTempDataDir,
} from "./harness.mjs";

useTempDataDir("levix-dos-caps");

const store = require("./src/db/store.cjs");
const permissions = require("./src/utils/permissions.cjs");
await permissions.primePermissions();
const { withLang } = require("./src/utils/i18n.cjs");

section("memory: one chat file is capped (F-32bc06ba91)");

{
  const memory = require("./src/utils/memory.cjs");
  const chatId = "120363-cap@g.us";
  for (let index = 0; index < memory.MAX_ENTRIES_PER_FILE + 25; index += 1) {
    memory.addMemory({ scope: "chat", chatId, content: `fact ${index}`, by: "member" });
  }
  const entries = memory.listMemory({ scope: "chat", chatId });
  ok(
    "the file stays at the entry ceiling",
    entries.length <= memory.MAX_ENTRIES_PER_FILE,
    `entries: ${entries.length}`,
  );
  ok("the newest entry survived", entries.some((entry) => entry.content === `fact ${memory.MAX_ENTRIES_PER_FILE + 24}`));
}

section("todo: one user's list is capped (F-717edf3cbf)");

{
  const todo = require("./src/commands/todo.cjs");
  const sent = [];
  const sock = {
    async sendMessage(_jid, payload) {
      sent.push(payload);
      return { key: { id: `t-${sent.length}` } };
    },
  };
  const user = "201555000001@s.whatsapp.net";
  const msg = (text) => ({
    key: { remoteJid: user, participant: user, fromMe: false },
    message: { conversation: text },
  });
  for (let index = 0; index < todo.MAX_TASKS + 5; index += 1) {
    await withLang("en", () => todo.execute(sock, msg(`!todo add task ${index}`), ["add", `task`, `${index}`]));
  }
  const stored = store.getUserTodos(user);
  equal("the list stops at the cap", stored.length, todo.MAX_TASKS);
  ok(
    "the overflow is reported",
    sent.some((payload) => typeof payload.text === "string" && payload.text.includes(String(todo.MAX_TASKS))),
  );
  // The task text is capped too.
  const longUser = "201555000002@s.whatsapp.net";
  const longMsg = {
    key: { remoteJid: longUser, participant: longUser, fromMe: false },
    message: { conversation: "!todo add" },
  };
  await withLang("en", () => todo.execute(sock, longMsg, ["add", "x".repeat(todo.MAX_TASK_CHARS + 500)]));
  const longStored = store.getUserTodos(longUser);
  ok(
    "a task is stored at most MAX_TASK_CHARS long",
    longStored.every((task) => task.length <= todo.MAX_TASK_CHARS),
  );
}

section("debt: one conversation is capped (X-9909c92cd3)");

{
  const debt = require("./src/commands/debt.cjs");
  const sent = [];
  const sock = {
    async sendMessage(_jid, payload) {
      sent.push(payload);
      return { key: { id: `d-${sent.length}` } };
    },
  };
  const peer = "201555000003@s.whatsapp.net";
  const msg = {
    key: { remoteJid: peer, remoteJidAlt: peer, fromMe: false },
    message: { conversation: "!debt add 5 coffee" },
  };
  for (let index = 0; index < debt.MAX_DEBTS_PER_CHAT + 3; index += 1) {
    await withLang("en", () => debt.execute(sock, msg, ["add", "5", `coffee ${index}`]));
  }
  const chatKey = `private-${peer}`;
  equal("the conversation stops at the cap", store.listDebts(chatKey, { settled: false }).length, debt.MAX_DEBTS_PER_CHAT);
  ok(
    "the overflow is reported",
    sent.some((payload) => typeof payload.text === "string" && payload.text.includes(String(debt.MAX_DEBTS_PER_CHAT))),
  );
}

section("schedule: the queue is capped (X-9085c2d30a)");

{
  const schedule = require("./src/commands/schedule.cjs");
  const scheduler = require("./scheduler.cjs");
  const sent = [];
  const sock = {
    async sendMessage(_jid, payload) {
      sent.push(payload);
      return { key: { id: `s-${sent.length}` } };
    },
    async sendPresenceUpdate() {},
  };
  const group = "120363-cap-schedule@g.us";
  const msg = {
    key: { remoteJid: group, participant: "201555000004@s.whatsapp.net", fromMe: false },
    message: { conversation: "!schedule" },
  };
  // Each id is unique (Date.now() plus the loop counter) so no two jobs
  // collide on the primary key. The command parses "HH:mm DD-MM-YYYY" and a
  // quoted message.
  for (let index = 0; index < schedule.MAX_JOBS + 2; index += 1) {
    await withLang("en", () =>
      schedule.execute(sock, msg, [`"23:59 01-01-2030"`, `"scheduled message number ${index}-${index}"`]),
    );
    // The command id is Date.now(); yield so consecutive calls cannot share
    // one millisecond and collide on the primary key.
    await new Promise((resolve) => setTimeout(resolve, 2));
  }
  const jobs = scheduler.getScheduledJobs().filter((job) => job.targetJid === group);
  equal("the queue stops at the cap", jobs.length, schedule.MAX_JOBS);
  ok(
    "the overflow is reported",
    sent.some((payload) => typeof payload.text === "string" && payload.text.includes(String(schedule.MAX_JOBS))),
  );

  // The AI reminder tool writes to the same queue, so it stops at the same cap.
  // The media trim cron would keep this process alive.
  const cron = require("node-cron");
  const realCron = cron.schedule;
  cron.schedule = () => ({ stop() {} });
  const { runTool } = require("./src/services/aiTools.cjs");
  const { resolveCaller } = require("./src/services/aiToolAuth.cjs");
  const linked = { ...sock, user: { id: "201999999999@s.whatsapp.net" } };
  const own = {
    key: { remoteJid: "201555000004@s.whatsapp.net", fromMe: true, id: "own" },
    message: { conversation: "!ai remind me" },
  };
  const caller = await resolveCaller({ msg: own, sock: linked, text: "!ai remind me" });
  const remind = () =>
    runTool("create_reminder", { message: "one more", in_minutes: 600 }, { caller, sock: linked });
  scheduler.initializeScheduledJobs(linked);
  cron.schedule = realCron;
  const refused = await remind();
  ok("create_reminder is refused at the cap", !refused.scheduled && Boolean(refused.error));
  ok("…and names the limit", String(refused.error).includes(String(schedule.MAX_JOBS)));
  equal("…and stores nothing", scheduler.getScheduledJobs().length, schedule.MAX_JOBS);
  scheduler.deleteScheduledJob(jobs.pop().id);
  const accepted = await remind();
  ok("one free slot is enough for a reminder", accepted.scheduled === true);
  scheduler.deleteScheduledJob(accepted.id);

  // Cleanup: remove the seeded jobs and their timers so the test process
  // can exit.
  for (const job of jobs) store.deleteSchedule(job.id);
  scheduler.stopAllScheduledJobs();
}

section("moderation lists: command caps match the dashboard (X-999d67c19f)");

{
  const antilink = require("./src/commands/group/antilink.cjs");
  const mod = require("./src/commands/mod.cjs");
  const sent = [];
  const sock = {
    async sendMessage(_jid, payload) {
      sent.push(payload);
      return { key: { id: `m-${sent.length}` } };
    },
  };
  const group = "120363-cap-mod@g.us";
  const msg = (text) => ({
    key: { remoteJid: group, participant: "201111000001@s.whatsapp.net", fromMe: false },
    message: { conversation: text },
  });
  store.saveGroupSettings(group, {
    antilink: { enabled: true, mode: "ALL", allowed_domains: [] },
    moderation: { forbiddenWords: { enabled: false, list: [], action: "DELETE" } },
  });
  for (let index = 0; index < 60; index += 1) {
    await withLang("en", () => antilink.execute(sock, msg(`!group antilink allow example${index}.com`), ["allow", `example${index}.com`]));
  }
  const settingsAfter = store.getGroupSettings(group);
  equal("the allow list stops at 50", settingsAfter.antilink.allowed_domains.length, 50);
  ok(
    "the overflow is reported",
    sent.some((payload) => typeof payload.text === "string" && payload.text.includes("full")),
  );
  sent.length = 0;
  for (let index = 0; index < 520; index += 1) {
    await withLang("en", () =>
      mod.execute(
        sock,
        msg(`!mod words add word${index}`),
        ["words", "add", `word${index}`],
        "",
        null,
        { authGroupMetadata: { participants: [{ id: "201111000001@lid", phoneNumber: "201111000001@s.whatsapp.net", admin: "admin" }] } },
      ),
    );
  }
  const words = store.getGroupSettings(group).moderation.forbiddenWords.list;
  equal("the forbidden list stops at 500", words.length, 500);
  ok(
    "the overflow is reported",
    sent.some((payload) => typeof payload.text === "string" && payload.text.includes("full")),
  );
}

section("sticker library: the owner count is capped (X-846e36ca7a)");

{
  const library = require("./src/stickers/library.cjs");
  const { db } = require("./src/db/db.cjs");
  const zlib = require("node:zlib");
  const webp = zlib.gzipSync(Buffer.from(`RIFF----WEBPVP8 ${"x".repeat(40)}`));
  const ownerKey = (index) => `capowner${index}`;
  const insert = db.prepare(
    "INSERT OR IGNORE INTO sticker_owners (id, kind, account, legacy_key, created_at) VALUES (?, 'user', ?, NULL, 1)",
  );
  for (let index = 0; index < 500; index += 1) {
    insert.run(ownerKey(index), `cap-account-${index}`);
  }
  equal("owner fixture seeded", store.stickerOwnerCount(), 500);
  let refused = null;
  try {
    library.saveSticker({ key: "capowner-new" }, {
      width: 64,
      height: 64,
      animated: false,
      durationMs: 0,
      sourceMime: "image/webp",
      source: "PANEL_UPLOAD",
      name: "",
      buffer: webp,
    });
  } catch (error) {
    refused = error;
  }
  equal("a new owner is refused at the cap", refused?.code, "LIBRARY_FULL");
  // The panel (self) owner is never refused.
  const self = require("./src/stickers/owner.cjs").forPanel();
  equal("the panel owner is self", self.kind, "self");
}

section("ffmpeg queue: one sender cannot starve it (X-cdff55bae9)");

{
  const { createQueue } = require("./src/stickers/jobs.cjs");
  const { JOB_MAX_SENDER_JOBS } = require("./src/stickers/limits.cjs");
  const queue = createQueue({ concurrency: 1, maxQueued: 8, timeoutMs: 5000 });
  const slow = () =>
    new Promise((resolve) => {
      setTimeout(resolve, 60);
    });
  // Four sender jobs fill the sender allowance while the first runs.
  const accepted = [];
  for (let index = 0; index < JOB_MAX_SENDER_JOBS + 2; index += 1) {
    try {
      accepted.push(queue.submit(slow, { kind: "create", owner: { owner: false } }));
    } catch {
      break;
    }
  }
  equal("sender jobs stop at the allowance", accepted.length, JOB_MAX_SENDER_JOBS);
  // An owner job is still admitted while the sender allowance is full.
  let ownerAccepted = true;
  try {
    queue.submit(slow, { kind: "create", owner: { owner: true } });
  } catch {
    ownerAccepted = false;
  }
  ok("an owner job is never refused by the sender cap", ownerAccepted);
  await Promise.allSettled(accepted.map((job) => job.promise));
}

section("reaction ledger: saturation is reported, not silent (X-5b01d91ab3)");

{
  const { db } = require("./src/db/db.cjs");
  const clock = Date.now();
  db.exec("DELETE FROM reaction_events");
  db.exec("DELETE FROM reaction_state");
  db.exec("DELETE FROM reaction_slot_aliases");
  db.exec("DELETE FROM reaction_invalidations");
  const expiresAt = clock + 60_000;
  db.exec("BEGIN");
  const insert = db.prepare("INSERT INTO reaction_events (event_key, expires_at) VALUES (?, ?)");
  for (let index = 0; index < store.REACTION_LEDGER_CAP; index += 1) {
    insert.run(`cap-${index}`, expiresAt);
  }
  db.exec("COMMIT");
  const transition = store.claimReactionEvent(
    { eventKey: "cap-overflow", slotKeys: ["slot"], timestampMs: clock, emoji: "😀", expiresAt },
    clock,
    true,
  );
  equal("a saturated ledger refuses the claim", transition, null);
  equal("no row was written past the cap", db.prepare("SELECT COUNT(*) AS n FROM reaction_events").get().n, store.REACTION_LEDGER_CAP);
  db.exec("DELETE FROM reaction_events");
}

finish();