// The media retention trim on a reconnect: first open of the process trims, a
// later reconnect inside the hour does not read <data>/media again, one after
// the hour does. Time comes from a pinned Date.now, since that is all the
// scheduler reads.

import { existsSync, mkdirSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  finish,
  ok,
  require as harnessRequire,
  section,
  useTempDataDir,
} from "./harness.mjs";

useTempDataDir("levix-scheduler-media-trim");

const scheduler = harnessRequire("./scheduler.cjs");
const cron = harnessRequire("node-cron");
const { ensureDataDir } = harnessRequire("./src/config/paths.cjs");

const DAY = 1000 * 60 * 60 * 24;
const NOW = 1_800_000_000_000;

const mediaDir = ensureDataDir("media");
mkdirSync(mediaDir, { recursive: true });

const sock = {
  user: { id: "201000000001@s.whatsapp.net" },
  async sendMessage() {},
};

function makeFile(name, ageMs) {
  const file = join(mediaDir, name);
  writeFileSync(file, "media");
  const seconds = (NOW - ageMs) / 1000;
  utimesSync(file, seconds, seconds);
  return file;
}

// One successful WhatsApp open, with cron stubbed so no live task is left.
function open(time) {
  const realNow = Date.now;
  const realSchedule = cron.schedule;
  Date.now = () => time;
  cron.schedule = () => ({ stop() {} });
  try {
    scheduler.initializeScheduledJobs(sock);
  } finally {
    Date.now = realNow;
    cron.schedule = realSchedule;
  }
}

section("the first open of the process trims old media and keeps new media");

{
  const oldFile = makeFile("first-old.bin", 4 * DAY);
  const newFile = makeFile("first-new.bin", 1 * DAY);

  open(NOW);

  ok("a file older than the retention window is removed", !existsSync(oldFile));
  ok("a file inside the window is kept", existsSync(newFile));
}

section("a reconnect within the hour does not trim the media directory again");

{
  const aged = makeFile("second-aged.bin", 4 * DAY);

  open(NOW + 30 * 60 * 1000);

  ok("a file that only aged since the last trim survives", existsSync(aged));
  ok("the earlier kept file is still there", existsSync(join(mediaDir, "first-new.bin")));
}

section("a reconnect after the hour trims again");

{
  const aged = join(mediaDir, "second-aged.bin");
  open(NOW + 61 * 60 * 1000);

  ok("the hour-old file is removed", !existsSync(aged));
}

section("a clock jump backwards still allows a trim");

{
  const aged = makeFile("backwards.bin", 4 * DAY);

  open(NOW); // earlier than the last trim

  ok("a backwards clock does not silence the trim", !existsSync(aged));
}

finish();
