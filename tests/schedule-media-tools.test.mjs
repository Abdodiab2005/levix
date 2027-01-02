// The media tools of the schedule form: which fields are accepted, what each
// tool does to the file, that an upload with no tool is stored as before, and
// how the stored voice-note choice is sent. The socket is a fake.

import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import {
  equal,
  finish,
  httpClient,
  ok,
  require,
  section,
  startServer,
  useTempDataDir,
} from "./harness.mjs";

const dir = useTempDataDir("schedule-media-tools");
const { parseMediaTools, convertUpload } = require("./src/messaging/scheduleMedia.cjs");
const { prepare } = require("./src/messaging/statusMedia.cjs");
const { ffmpegPath } = require("./src/utils/thumbnail.cjs");

const bin = ffmpegPath();
const hasFfmpeg = spawnSync(bin, ["-version"]).status === 0;
const hasH264 =
  hasFfmpeg && / libx264 /.test(spawnSync(bin, ["-hide_banner", "-encoders"]).stdout.toString());
const probe = (file) => spawnSync(bin, ["-hide_banner", "-i", file]).stderr.toString();

const codeOf = async (fn) => {
  try {
    await fn();
    return "no error";
  } catch (error) {
    return error.code ?? error.message;
  }
};
const parse = (fields, mimeType, isStatus = false) =>
  parseMediaTools(fields, { mimeType, isStatus });

section("tool fields");
equal("none chosen", parse({}, "video/mp4"), null);
equal(
  "empty and false fields are no choice",
  parse({ trimStart: "", mute: "false", crop: "", rotate: "" }, "application/pdf"),
  null,
);
equal(
  "video tools",
  JSON.stringify(parse({ trimStart: "2", trimDuration: "5", mute: "true" }, "video/mp4")),
  JSON.stringify({ start: 2, duration: 5, mute: true }),
);
equal(
  "image tools",
  JSON.stringify(parse({ crop: "1:1", rotate: "90", imageSize: "small" }, "image/png")),
  JSON.stringify({ crop: "1:1", rotate: "90", size: "small" }),
);
equal("a voice note choice", parse({ voiceNote: "true" }, "audio/mpeg").voiceNote, true);
for (const [label, fields, mime, status] of [
  ["an unlisted crop", { crop: "3:2" }, "image/png"],
  ["a filter as a crop", { crop: "1:1,drawbox" }, "image/png"],
  ["an unlisted rotation", { rotate: "45" }, "image/png"],
  ["an inherited key", { imageSize: "constructor" }, "image/png"],
  ["a list as a size", { imageSize: ["small"] }, "image/png"],
  ["a word as a switch", { mute: "yes" }, "video/mp4"],
  ["mute on an image", { mute: "true" }, "image/png"],
  ["a crop on a video", { crop: "1:1" }, "video/mp4"],
  ["a trim on an image", { trimStart: "1" }, "image/png"],
  ["any tool on a document", { compress: "true" }, "application/pdf"],
  ["a tool without a file", { compress: "true" }, undefined],
  ["a voice choice on a voice status", { voiceNote: "true" }, "audio/mpeg", true],
]) {
  equal(label, await codeOf(() => parse(fields, mime, status)), "INVALID_OPTIONS");
}
for (const value of ["abc", "-1", "1e300", "Infinity", ["1"]]) {
  equal(
    `a start of ${JSON.stringify(value)}`,
    await codeOf(() => parse({ trimStart: value }, "audio/mpeg")),
    "INVALID_SELECTION",
  );
}
for (const value of ["0", "0.0004", "-0"]) {
  equal(
    `a trim of ${value} s is refused`,
    await codeOf(() => parse({ trimDuration: value }, "audio/mpeg")),
    "INVALID_SELECTION",
  );
}
equal("a trim of 0 s as a start is a valid start", parse({ trimStart: "0" }, "audio/mpeg").start, 0);
equal(
  "whitespace-only fields are absent",
  parse({ trimStart: "  ", trimDuration: "\t", mute: " ", crop: " " }, "video/mp4"),
  null,
);
equal(
  "whitespace-only trim beside a real choice is dropped",
  JSON.stringify(parse({ trimDuration: " ", mute: "true" }, "video/mp4")),
  JSON.stringify({ mute: true }),
);
equal(
  "a GIF is not edited",
  await codeOf(() => parse({ rotate: "90" }, "image/gif")),
  "UNSUPPORTED_TYPE",
);
equal(
  "prepare refuses an unlisted value itself",
  await codeOf(() => prepare({ inputPath: "/x", outputDir: dir, kind: "image", crop: "2:1" })),
  "INVALID_OPTIONS",
);

const make = (name, args) => {
  const file = join(dir, name);
  const r = spawnSync(bin, ["-hide_banner", "-loglevel", "error", "-y", ...args, file]);
  if (r.status !== 0) throw new Error(String(r.stderr));
  return readFileSync(file);
};
let stored = 0;
async function convert(bytes, kind, tools = {}) {
  const target = join(dir, "converted", String(stored++));
  const media = await convertUpload({
    bytes,
    kind,
    fileName: "f",
    target,
    maxSeconds: null,
    ...tools,
  });
  return { ...media, path: target };
}

if (!hasFfmpeg) {
  console.log("    SKIP  ffmpeg is not available");
} else {
  section("image tools");
  const png = make("wide.png", [
    ...["-f", "lavfi", "-i", "testsrc=s=2400x1200:d=1", "-frames:v", "1"],
  ]);
  const size = (media) => `${media.width}x${media.height}`;
  equal("default size", size(await convert(png, "image")), "1920x960");
  equal("square crop", size(await convert(png, "image", { crop: "1:1" })), "1200x1200");
  equal("tall crop", size(await convert(png, "image", { crop: "9:16" })), "675x1200");
  equal("rotate 90", size(await convert(png, "image", { rotate: "90" })), "960x1920");
  equal("rotate 180", size(await convert(png, "image", { rotate: "180" })), "1920x960");
  equal(
    "rotate, then crop",
    size(await convert(png, "image", { rotate: "270", crop: "16:9" })),
    "1200x675",
  );
  const medium = await convert(png, "image", { size: "medium" });
  const small = await convert(png, "image", { size: "small" });
  equal("medium", size(medium), "1280x640");
  equal("small", size(small), "800x400");
  ok("smaller preset, smaller file", statSync(small.path).size < statSync(medium.path).size);

  section("voice tools");
  const wav = make("tone.wav", ["-f", "lavfi", "-i", "sine=duration=95"]);
  equal("no 90 second limit here", (await convert(wav, "voice")).seconds, 95);
  const part = await convert(wav, "voice", { start: 10, duration: 4 });
  equal("the chosen part", part.seconds, 4);
  equal("as OGG/Opus", part.mimeType, "audio/ogg; codecs=opus");

  section("video tools");
  const clip = make("clip.mp4", [
    ...["-f", "lavfi", "-i", "testsrc=s=1280x720:r=10:d=4"],
    ...["-f", "lavfi", "-i", "sine=duration=4", "-c:v", "mpeg4", "-q:v", "2"],
  ]);
  if (!hasH264) {
    console.log("    SKIP  no libx264 in this ffmpeg");
  } else {
    const plain = await convert(clip, "video", { start: 1, duration: 2 });
    equal("trimmed", plain.seconds, 2);
    equal("standard size", plain.width, 1280);
    ok("with sound", /Audio: aac/.test(probe(plain.path)));
    ok("muted", !/Audio:/.test(probe((await convert(clip, "video", { mute: true })).path)));
    const full = await convert(clip, "video");
    const compressed = await convert(clip, "video", { compress: true });
    equal("compressed size", `${compressed.width}x${compressed.height}`, "854x480");
    ok("compressed is smaller", statSync(compressed.path).size < statSync(full.path).size);
  }
  equal(
    "no temporary folder is left",
    readdirSync(join(dir, "media")).filter((n) => n.startsWith("convert-")).length,
    0,
  );
}

section("delivery");
const scheduler = require("./scheduler.cjs");
const storage = require("./src/utils/storage.cjs");
const { mkdirSync, writeFileSync } = require("node:fs");
const cron = require("node-cron");
async function sent(id, media) {
  mkdirSync(join(dir, "media", "schedules"), { recursive: true });
  writeFileSync(scheduler.scheduleMediaPath(id), "bytes");
  storage.saveSchedule({
    id,
    type: "once",
    date: new Date(Date.now() + 60_000).toISOString(),
    targetJid: "201111111111@s.whatsapp.net",
    message: "",
    status: "failed",
    media,
  });
  const out = [];
  const sock = {
    user: { id: "201000000001:1@s.whatsapp.net" },
    sendMessage: async (_jid, content) => void out.push(content),
  };
  const real = cron.schedule;
  cron.schedule = () => ({ stop() {} });
  try {
    scheduler.initializeScheduledJobs(sock);
  } finally {
    cron.schedule = real;
  }
  await scheduler.retryScheduledJob(sock, id);
  scheduler.stopAllScheduledJobs();
  return out[0];
}
const audio = { kind: "audio", mimeType: "audio/ogg; codecs=opus", seconds: 4 };
const file = await sent("a1", audio);
equal("audio without the choice stays a file", file?.ptt, false);
equal("and carries no waveform", file?.waveform, undefined);
const note = await sent("a2", {
  ...audio,
  voiceNote: true,
  waveform: Buffer.alloc(64, 1).toString("base64"),
});
equal("the chosen voice note", note?.ptt, true);
equal("with its length", note?.seconds, 4);
equal("and its waveform", note?.waveform?.length, 64);
for (const id of ["a1", "a2"]) scheduler.deleteScheduledJob(id);

section("the route");
const server = await startServer({ dataDir: dir, trust: "", routes: true });
const http = httpClient(server.base);
try {
  await http.form("/setup", { password: "a-good-password", confirm: "a-good-password" });
  const post = async (fields, upload) => {
    const form = new FormData();
    const all = {
      targetJid: "201222222222@s.whatsapp.net",
      type: "recurring",
      recurrence: JSON.stringify({ kind: "daily", time: "10:00" }),
      ...fields,
    };
    for (const [key, value] of Object.entries(all)) form.set(key, value);
    if (upload) form.set("file", new Blob([upload.bytes], { type: upload.type }), upload.name);
    const res = await http.call("/dashboard/api/schedules", { method: "POST", body: form });
    const body = await res.json();
    if (body.schedule) {
      const path = scheduler.scheduleMediaPath(body.schedule.id);
      body.bytes = existsSync(path) ? readFileSync(path) : null;
      await http.call(`/dashboard/api/schedules/${body.schedule.id}`, { method: "DELETE" });
    }
    return { status: res.status, ...body };
  };
  const schedules = join(dir, "media", "schedules");
  const files = () => (existsSync(schedules) ? readdirSync(schedules).length : 0);
  const mp3 = { bytes: Buffer.from("ID3 not a real mp3"), type: "audio/mpeg", name: "n.mp3" };
  const big = { bytes: Buffer.alloc(20 * 1024 * 1024 + 1), type: "application/pdf", name: "b.pdf" };

  const untouched = await post({}, mp3);
  equal("no tool: accepted", untouched.status, 200);
  ok("no tool: the same bytes", untouched.bytes?.equals(mp3.bytes));
  equal(
    "no tool: the same metadata",
    JSON.stringify(untouched.schedule?.media),
    JSON.stringify({ kind: "audio", mimeType: "audio/mpeg", fileName: "n.mp3" }),
  );
  equal("no tool: 20 MB cap", (await post({}, big)).error, "Attachment is too large");
  equal(
    "a document takes no tool",
    (await post({ compress: "true" }, big)).error,
    "MEDIA_INVALID_OPTIONS",
  );
  equal(
    "an unlisted value",
    (await post({ rotate: "45" }, { ...mp3, type: "image/png" })).error,
    "MEDIA_INVALID_OPTIONS",
  );
  equal(
    "a status names its own error",
    (
      await post(
        { targetJid: "status@broadcast", audience: '{"mode":"all"}', crop: "2:1" },
        { ...mp3, type: "image/png" },
      )
    ).error,
    "STATUS_MEDIA_INVALID_OPTIONS",
  );
  equal("a bad start", (await post({ trimStart: "abc" }, mp3)).error, "MEDIA_INVALID_SELECTION");
  equal("a zero trim", (await post({ trimDuration: "0" }, mp3)).error, "MEDIA_INVALID_SELECTION");
  equal("refusals leave no file", files(), 0);

  // The upload is read before it is saved. A schedule saved while it is read
  // takes the last free slot, so the slow upload is refused and writes nothing.
  const base = {
    targetJid: "201333333333@s.whatsapp.net",
    type: "recurring",
    message: "kept",
    recurrence: JSON.stringify({ kind: "daily", time: "11:00" }),
  };
  const form = (upload) => {
    const f = new FormData();
    for (const [key, value] of Object.entries(base)) f.set(key, value);
    if (upload) f.set("file", new Blob([upload.bytes], { type: upload.type }), upload.name);
    return f;
  };
  for (let i = 0; i < 2; i++) {
    await http.call("/dashboard/api/schedules", { method: "POST", body: form(null) });
  }
  const slow = { bytes: Buffer.alloc(19 * 1024 * 1024), type: "application/pdf", name: "s.pdf" };
  const quick = { bytes: Buffer.from("ID3 quick"), type: "audio/mpeg", name: "q.mp3" };
  const [slowRes, quickRes] = await Promise.all([
    http.call("/dashboard/api/schedules", { method: "POST", body: form(slow) }),
    http.call("/dashboard/api/schedules", { method: "POST", body: form(quick) }),
  ]);
  equal("the upload read last is refused", slowRes.status, 409);
  equal("the quick upload takes the last slot", quickRes.status, 200);
  const listed = await (await http.call("/dashboard/api/schedules")).json();
  equal("three schedules, not four", listed.schedules?.length, 3);
  for (const schedule of listed.schedules ?? []) {
    await http.call(`/dashboard/api/schedules/${schedule.id}`, { method: "DELETE" });
  }
  equal("the refused upload left no file", files(), 0);

  if (!hasFfmpeg) {
    console.log("    SKIP  ffmpeg is not available");
  } else {
    // Over the stored cap as uploaded, under it once converted.
    const long = {
      bytes: make("big.wav", ["-f", "lavfi", "-i", "sine=duration=250:sample_rate=48000"]),
      type: "audio/wav",
      name: "big.wav",
    };
    ok("the source is over 20 MB", long.bytes.length > 20 * 1024 * 1024);
    const converted = await post({ voiceNote: "true" }, long);
    equal("a tool allows the larger upload", converted.status, 200);
    equal("stored as a voice note", converted.schedule?.media.voiceNote, true);
    equal("whole", converted.schedule?.media.seconds, 250);
    equal("the panel gets no waveform", converted.schedule?.media.waveform, undefined);
    ok("stored under 20 MB", converted.bytes?.length < 20 * 1024 * 1024);
    const trimmed = await post({ trimDuration: "2" }, long);
    equal("trimmed without the voice choice", trimmed.schedule?.media.voiceNote, undefined);
    equal("two seconds", trimmed.schedule?.media.seconds, 2);
    equal(
      "a tool on a broken file",
      (await post({ trimStart: "1" }, mp3)).error.startsWith("MEDIA_"),
      true,
    );
    equal("nothing is left", files(), 0);
  }
} finally {
  server.stop();
}

finish();
