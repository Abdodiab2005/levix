import { spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { equal, finish, ok, require, section, useTempDataDir } from "./harness.mjs";

const dir = useTempDataDir("status-media");
const { prepare, StatusMediaError } = require("./src/messaging/statusMedia.cjs");
const { ffmpegPath } = require("./src/utils/thumbnail.cjs");
const out = join(dir, "out");
mkdirSync(out);
const bin = ffmpegPath();

const ffmpeg = (args) => spawnSync(bin, ["-hide_banner", "-loglevel", "error", "-y", ...args]);
const probe = (file) => spawnSync(bin, ["-hide_banner", "-i", file]).stderr.toString();
const outputs = () => readdirSync(out).length;

function make(name, args) {
  const file = join(dir, name);
  const r = ffmpeg([...args, file]);
  if (r.status !== 0) throw new Error(`${name}: ${r.stderr}`);
  return file;
}
const tone = (seconds) => ["-f", "lavfi", "-i", `sine=frequency=440:duration=${seconds}`];
const picture = (seconds, size = "320x240") => [
  "-f",
  "lavfi",
  "-i",
  `testsrc=s=${size}:r=10:d=${seconds}`,
];

/** The typed reason a call is refused with, and that it left no file behind. */
async function refused(label, options, code) {
  const before = outputs();
  try {
    await prepare({ outputDir: out, ...options });
    ok(label, false, "expected a refusal");
  } catch (error) {
    ok(
      label,
      error instanceof StatusMediaError && error.code === code,
      `${error.code}: ${error.cause?.message || error.cause || ""}`,
    );
  }
  equal(`${label}: no output left`, outputs(), before);
}

section("options");
await refused("a relative input path", { inputPath: "-i", kind: "voice" }, "INVALID_OPTIONS");
await refused(
  "a URL",
  { inputPath: "https://example.com/a.mp3", kind: "voice" },
  "INVALID_OPTIONS",
);
await refused("an unknown kind", { inputPath: "/x", kind: "sticker" }, "INVALID_OPTIONS");
const playlist = join(dir, "list.mp4");
writeFileSync(playlist, "#EXTM3U\n#EXTINF:1,\nfile:///etc/hostname\n");
await refused("a playlist", { inputPath: playlist, kind: "video" }, "UNSUPPORTED_TYPE");
await refused("a directory", { inputPath: dir, kind: "video" }, "UNSUPPORTED_TYPE");

if (spawnSync(bin, ["-version"]).status !== 0) {
  console.log("    SKIP  ffmpeg is not available");
} else {
  section("voice");
  const wav = make("tone.wav", tone(2));
  const note = await prepare({ inputPath: wav, kind: "voice", outputDir: out, waveform: true });
  equal("mimetype", note.mimetype, "audio/ogg; codecs=opus");
  equal("seconds", note.seconds, 2);
  equal("waveform length", note.waveform.length, 64);
  const plain = await prepare({ inputPath: wav, kind: "voice", outputDir: out });
  equal("no waveform unless asked", plain.waveform, undefined);
  equal("seconds without a waveform", plain.seconds, 2);
  ok("waveform range", note.waveform.every((v) => v <= 100) && note.waveform.includes(100));
  ok("mono Opus", /Audio: opus, 48000 Hz, mono/.test(probe(note.path)), probe(note.path));
  for (const [ext, extra] of [
    ["mp3", []],
    ["m4a", []],
    ["ogg", ["-c:a", "libopus"]],
  ]) {
    const source = make(`tone.${ext}`, [...tone(1), ...extra]);
    const result = await prepare({ inputPath: source, kind: "voice", outputDir: out });
    equal(`${ext} input`, result.seconds, 1);
  }

  section("the limit");
  const long = make("long.wav", tone(95));
  await refused("95 s without a selection", { inputPath: long, kind: "voice" }, "TOO_LONG");
  await refused(
    "a 91 s selection",
    { inputPath: long, kind: "voice", duration: 91 },
    "SELECTION_TOO_LONG",
  );
  await refused(
    "a start that leaves 93 s",
    { inputPath: long, kind: "voice", start: 2 },
    "TOO_LONG",
  );
  await refused(
    "a start past the end",
    { inputPath: long, kind: "voice", start: 200 },
    "INVALID_SELECTION",
  );
  await refused(
    "a negative start",
    { inputPath: long, kind: "voice", start: -1 },
    "INVALID_SELECTION",
  );
  const part = await prepare({
    inputPath: long,
    kind: "voice",
    start: 10,
    duration: 3,
    outputDir: out,
  });
  equal("a chosen part", part.seconds, 3);
  const tail = await prepare({ inputPath: long, kind: "voice", start: 92, outputDir: out });
  equal("a start with a short rest", tail.seconds, 3);
  const whole = await prepare({
    inputPath: long,
    kind: "voice",
    outputDir: out,
    maxSeconds: null,
  });
  equal("no limit for other recipients", whole.seconds, 95);
  // A WebM written to a pipe has no duration, as a browser recording has none.
  const piped = join(dir, "piped.webm");
  writeFileSync(piped, ffmpeg([...tone(6), "-c:a", "libopus", "-f", "webm", "pipe:1"]).stdout);
  await refused(
    "too long with no duration in the header",
    { inputPath: piped, kind: "voice", maxSeconds: 3 },
    "TOO_LONG",
  );

  section("bounds");
  await refused(
    "output over the size limit",
    { inputPath: long, kind: "voice", maxSeconds: null, maxBytes: 20_000 },
    "OUTPUT_TOO_LARGE",
  );
  await refused("run time", { inputPath: wav, kind: "voice", timeoutMs: 1 }, "TIMEOUT");
  await refused(
    "aborted before it starts",
    { inputPath: wav, kind: "voice", signal: AbortSignal.abort() },
    "CANCELLED",
  );
  const stop = new AbortController();
  setTimeout(() => stop.abort(), 150);
  await refused(
    "aborted while running",
    { inputPath: long, kind: "voice", maxSeconds: null, signal: stop.signal },
    "CANCELLED",
  );

  section("waveform limit");
  const epic = make("epic.wav", tone(601));
  const epicNote = await prepare({
    inputPath: epic,
    kind: "voice",
    outputDir: out,
    maxSeconds: null,
    waveform: true,
  });
  equal("a 601 s voice note keeps its length", epicNote.seconds, 601);
  equal("and gets no waveform", epicNote.waveform, undefined);

  section("image");
  const png = make("wide.png", [...picture(1, "2400x1200"), "-frames:v", "1"]);
  const photo = await prepare({ inputPath: png, kind: "image", outputDir: out });
  equal("mimetype", photo.mimetype, "image/jpeg");
  equal("width", photo.width, 1920);
  equal("height", photo.height, 960);
  ok("thumbnail is a JPEG", photo.thumbnail.readUInt16BE(0) === 0xffd8);
  const clear = make("clear.png", [
    "-f",
    "lavfi",
    "-i",
    "color=c=black@0.0:s=16x16,format=rgba",
    "-frames:v",
    "1",
  ]);
  const white = await prepare({ inputPath: clear, kind: "image", outputDir: out });
  const pixel = ffmpeg(["-i", white.path, "-f", "rawvideo", "-pix_fmt", "gray", "pipe:1"]).stdout;
  ok("transparency becomes white", pixel[0] > 240, String(pixel[0]));
  // EXIF orientation 6: the camera was turned a quarter.
  const jpg = readFileSync(make("flat.jpg", [...picture(1, "64x32"), "-frames:v", "1"]));
  const exif = Buffer.from(
    "ffe100224578696600004d4d002a000000080001011200030000000100060000" + "00000000",
    "hex",
  );
  const turned = join(dir, "turned.jpg");
  writeFileSync(turned, Buffer.concat([jpg.subarray(0, 2), exif, jpg.subarray(2)]));
  const upright = await prepare({ inputPath: turned, kind: "image", outputDir: out });
  equal("EXIF turned width", upright.width, 32);
  equal("EXIF turned height", upright.height, 64);
  ok("no EXIF in the output", !readFileSync(upright.path).includes("Exif"));
  await refused("a video as an image", { inputPath: wav, kind: "image" }, "UNSUPPORTED_TYPE");

  section("video");
  const listing = spawnSync(bin, ["-hide_banner", "-encoders"]).stdout.toString();
  const clip = make("clip.mp4", [
    ...picture(3),
    ...tone(3),
    "-c:v",
    "mpeg4",
    "-metadata",
    "title=secret place",
  ]);
  await refused("audio as a video", { inputPath: wav, kind: "video" }, "UNSUPPORTED_TYPE");
  const m4a = join(dir, "tone.m4a");
  await refused("an MP4 with sound only", { inputPath: m4a, kind: "video" }, "NO_VIDEO");
  const silent = make("silent.mp4", [...picture(1), "-c:v", "mpeg4"]);
  await refused("a video with no sound as voice", { inputPath: silent, kind: "voice" }, "NO_AUDIO");

  if (!/ libx264 /.test(listing)) {
    console.log("    SKIP  no libx264 in this ffmpeg");
  } else {
    const movie = await prepare({ inputPath: clip, kind: "video", outputDir: out });
    const info = probe(movie.path);
    equal("mimetype", movie.mimetype, "video/mp4");
    equal("seconds", movie.seconds, 3);
    equal("width", movie.width, 320);
    equal("height", movie.height, 240);
    ok("H.264 and AAC", /Video: h264/.test(info) && /Audio: aac/.test(info), info);
    ok("metadata removed", !info.includes("secret place"), info);
    ok("thumbnail is a JPEG", movie.thumbnail.readUInt16BE(0) === 0xffd8);
    const muted = await prepare({
      inputPath: clip,
      kind: "video",
      start: 1,
      duration: 1,
      mute: true,
      outputDir: out,
    });
    equal("trimmed seconds", muted.seconds, 1);
    ok("muted", !/Audio:/.test(probe(muted.path)));

    section("no H.264 encoder");
    if (process.platform === "win32") {
      console.log("    SKIP  needs a shell wrapper");
    } else {
      const h264 = make("source.mp4", [
        ...picture(3),
        ...tone(3),
        "-c:v",
        "libx264",
        "-pix_fmt",
        "yuv420p",
        "-g",
        "10",
      ]);
      const wrapper = join(dir, "ffmpeg-no-h264");
      writeFileSync(
        wrapper,
        `#!/bin/sh\ncase "$*" in *-encoders*) '${bin}' "$@" | grep -v 264 ;; *) exec '${bin}' "$@" ;; esac\n`,
      );
      chmodSync(wrapper, 0o755);
      process.env.LEVIX_FFMPEG_PATH = wrapper;
      const copied = await prepare({ inputPath: h264, kind: "video", outputDir: out });
      ok("compatible streams are copied", existsSync(copied.path) && copied.seconds === 3);
      await refused("other codecs", { inputPath: clip, kind: "video" }, "ENCODER_MISSING");
      await refused(
        "a start point cannot be copied exactly",
        { inputPath: h264, kind: "video", start: 1 },
        "ENCODER_MISSING",
      );
      await refused(
        "a copy over the limit",
        { inputPath: h264, kind: "video", maxSeconds: 2 },
        "TOO_LONG",
      );
      delete process.env.LEVIX_FFMPEG_PATH;
    }
  }
}

finish();
