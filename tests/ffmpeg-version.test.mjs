// Which ffmpeg Levix is running, and the warning when that binary is below 7.1.0.

import { createServer } from "node:http";
import { chmodSync, mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import express from "express";
import {
  equal,
  finish,
  httpClient,
  listen,
  ok,
  require,
  section,
  useTempDataDir,
} from "./harness.mjs";

useTempDataDir("levix-ffmpeg-version");

const thumbnail = require("./src/utils/thumbnail.cjs");
const settings = require("./src/config/settings.cjs");
const logger = require("./src/utils/logger.cjs");

function invoke(name, ...args) {
  const fn = thumbnail[name];
  if (typeof fn !== "function") return undefined;
  return fn(...args);
}

section("parser");

const banners = [
  ["ffmpeg version 7.0.2-static", "7.0.2"],
  ["ffmpeg version n8.1.3", "8.1.3"],
  ["ffmpeg version 8.1.3-1ubuntu1", "8.1.3"],
  ["ffmpeg version 7.1.2-1+deb13u1", "7.1.2"],
  ["ffmpeg version 6.1", "6.1.0"],
];
for (const [line, version] of banners) {
  equal(line, invoke("parseFfmpegVersion", line), version);
}
equal(
  "unparseable banner",
  invoke("parseFfmpegVersion", "ffmpeg version N-91152-gabcdef0"),
  null,
);

section("floor");

equal("7.0.2 is stale", invoke("ffmpegIsStale", "7.0.2"), true);
equal("7.1.0 is not stale", invoke("ffmpegIsStale", "7.1.0"), false);
equal("8.1.3 is not stale", invoke("ffmpegIsStale", "8.1.3"), false);
equal("unparseable is not stale", invoke("ffmpegIsStale", "N-91152-gabcdef0"), false);

section("source");

const scratch = mkdtempSync(join(tmpdir(), "levix-ffmpeg-bin-"));
const envBin = join(scratch, "from-env");
const pathBinDir = join(scratch, "pathbin");
const emptyDir = join(scratch, "empty");
const androidDir = join(scratch, "android");
const androidBin = join(androidDir, "libffmpeg.so");
mkdirSync(pathBinDir);
mkdirSync(emptyDir);
mkdirSync(androidDir);
writeFileSync(envBin, "");
writeFileSync(androidBin, "");
writeFileSync(join(pathBinDir, "ffmpeg"), "#!/bin/sh\nprintf '%s\\n' 'ffmpeg version 8.1.3'\n");
chmodSync(join(pathBinDir, "ffmpeg"), 0o755);

const savedEnv = {
  PATH: process.env.PATH,
  LEVIX_FFMPEG_PATH: process.env.LEVIX_FFMPEG_PATH,
  FFMPEG_PATH: process.env.FFMPEG_PATH,
  LEVIX_ANDROID: process.env.LEVIX_ANDROID,
  LD_LIBRARY_PATH: process.env.LD_LIBRARY_PATH,
};

function restoreEnv(name) {
  if (savedEnv[name] === undefined) delete process.env[name];
  else process.env[name] = savedEnv[name];
}

function ffmpegNow() {
  return invoke("ffmpegInfo") || {};
}

function clearRungs() {
  settings.set("ffmpeg_path", "");
  delete process.env.LEVIX_FFMPEG_PATH;
  delete process.env.FFMPEG_PATH;
  delete process.env.LEVIX_ANDROID;
  delete process.env.LD_LIBRARY_PATH;
  process.env.PATH = savedEnv.PATH;
  if (typeof thumbnail.resetFfmpegLookup === "function") {
    thumbnail.resetFfmpegLookup({ bundled: undefined });
  }
}

try {
  clearRungs();
  settings.set("ffmpeg_path", envBin);
  process.env.LEVIX_FFMPEG_PATH = envBin;
  equal("setting wins over env", ffmpegNow().source, "setting");
  equal("setting path", ffmpegNow().path, envBin);

  clearRungs();
  process.env.LEVIX_FFMPEG_PATH = envBin;
  equal("LEVIX_FFMPEG_PATH is env", ffmpegNow().source, "env");
  equal("LEVIX_FFMPEG_PATH path", ffmpegNow().path, envBin);

  clearRungs();
  process.env.FFMPEG_PATH = envBin;
  equal("FFMPEG_PATH is env", ffmpegNow().source, "env");

  clearRungs();
  process.env.LEVIX_ANDROID = "1";
  process.env.LD_LIBRARY_PATH = androidDir;
  equal("android library", ffmpegNow().source, "android");
  equal("android path", ffmpegNow().path, androidBin);

  clearRungs();
  process.env.PATH = pathBinDir;
  thumbnail.resetFfmpegLookup();
  equal("system binary", ffmpegNow().source, "system");
  equal("system path", ffmpegNow().path, join(pathBinDir, "ffmpeg"));

  clearRungs();
  process.env.PATH = emptyDir;
  thumbnail.resetFfmpegLookup({ bundled: "/opt/levix/ffmpeg-static-test" });
  equal("bundled binary", ffmpegNow().source, "bundled");
  equal("bundled path", ffmpegNow().path, "/opt/levix/ffmpeg-static-test");

  clearRungs();
  process.env.PATH = emptyDir;
  thumbnail.resetFfmpegLookup({ bundled: null });
  equal("missing binary is unknown", ffmpegNow().source, "unknown");
  equal("unknown path is the bare name", ffmpegNow().path, "ffmpeg");
} finally {
  process.env.PATH = savedEnv.PATH;
  restoreEnv("LEVIX_FFMPEG_PATH");
  restoreEnv("FFMPEG_PATH");
  restoreEnv("LEVIX_ANDROID");
  restoreEnv("LD_LIBRARY_PATH");
  try {
    settings.set("ffmpeg_path", "");
  } catch {
    // The temp database is only here so the setting rung can be saved.
  }
  thumbnail.resetFfmpegLookup({ bundled: undefined });
}

section("warning");

const warnings = [];
const infos = [];
const realWarn = logger.warn;
const realInfo = logger.info;
logger.warn = (...args) => {
  warnings.push(args);
};
logger.info = (...args) => {
  infos.push(args);
};
try {
  invoke("resetFfmpegVersionNotice");
  invoke("noteFfmpegVersion", "ffmpeg version 7.1.0");
  equal("7.1.0 does not warn", warnings.length, 0);

  invoke("noteFfmpegVersion", "ffmpeg version 7.0.2-static");
  equal("recorded version", ffmpegNow().version, "7.0.2");
  equal("recorded line", ffmpegNow().versionLine, "ffmpeg version 7.0.2-static");
  equal("recorded stale", ffmpegNow().stale, true);
  invoke("noteFfmpegVersion", "ffmpeg version 7.0.2-static");
  equal("stale warning fires once", warnings.length, 1);
  const message = String(warnings[0]?.at(-1) ?? "");
  ok("warning names 7.0.2", message.includes("7.0.2"));
  const warnedPath = ffmpegNow().path;
  ok("warning names the path", typeof warnedPath === "string" && message.includes(warnedPath));
  ok("warning tells you to install", message.includes("Install a current ffmpeg"));
  ok(
    "warning names Settings, Media, ffmpeg path",
    message.includes("Settings -> Media -> ffmpeg path"),
  );

  const infosBefore = infos.length;
  invoke("noteFfmpegVersion", "ffmpeg version N-91152-gabcdef0");
  invoke("noteFfmpegVersion", "this is not ffmpeg");
  equal("unknown version does not warn", warnings.length, 1);
  equal("unknown version logs info once", infos.length, infosBefore + 1);
  equal("unknown stays not stale", ffmpegNow().stale, false);
  equal("unknown version is null", ffmpegNow().version, null);
  ok(
    "unknown log says unknown",
    String(infos.at(-1)?.at(-1) ?? "").includes("unknown version"),
  );
} finally {
  logger.warn = realWarn;
  logger.info = realInfo;
}

section("panel stats");

if (typeof thumbnail.probeFfmpegVersion === "function") {
  await thumbnail.probeFfmpegVersion();
}
const info = ffmpegNow();
const { default: routes } = await import("../src/routes/dashboard.api.esm.js");
const app = express();
app.use("/dashboard/api", routes);
const server = createServer(app);
try {
  const { base } = await listen(server);
  const http = httpClient(base);
  const response = await http.call("/dashboard/api/stats");
  equal("stats status", response.status, 200);
  const body = await response.json();
  ok("stats success", body.success === true);
  const ffmpeg = body.stats?.ffmpeg;
  const reported = (key) =>
    ffmpeg && typeof ffmpeg === "object" && Object.hasOwn(ffmpeg, key) ? ffmpeg[key] : "missing";
  ok("stats includes ffmpeg", Boolean(ffmpeg) && typeof ffmpeg === "object");
  equal("stats ffmpeg version", reported("version"), info.version);
  equal("stats ffmpeg source", reported("source"), info.source);
  equal("stats ffmpeg stale", reported("stale"), info.stale);
  ok("stats version is a string or null", ffmpeg?.version === null || typeof ffmpeg?.version === "string");
  ok("stats source is named", typeof ffmpeg?.source === "string" && ffmpeg.source.length > 0);
  ok("stats stale is boolean", typeof ffmpeg?.stale === "boolean");
} finally {
  await new Promise((resolve) => server.close(resolve));
}

// ---------------------------------------------------------------------------

section("a system ffmpeg that cannot encode WebP is demoted");

// Found by an adversarial review: ffmpegResolution() picked the first
// executable named ffmpeg on PATH on X_OK and isFile() alone. A distro build
// compiled without libwebp then displaced a bundled binary that had it, and
// every !sticker failed. The banner already carries the configure line, so
// the capability check costs no extra spawn.
{
  // printf is a shell builtin. `cat` is not, and PATH points only at the fake
  // binary's own directory while these checks run.
  const fake = (configuration) =>
    "#!/bin/sh\nprintf '%s\\n' " +
    "'ffmpeg version 7.1.2-1+deb13u1 Copyright (c) 2000-2026 the FFmpeg developers' " +
    `'configuration: ${configuration}'\n`;
  const WITH = fake("--prefix=/usr --enable-gpl --enable-libwebp --enable-libopus");
  const WITHOUT = fake("--prefix=/usr --enable-gpl --enable-libopus");

  const capDir = join(scratch, "capability");
  mkdirSync(capDir, { recursive: true });
  const bin = join(capDir, "ffmpeg");
  const bundled = join(scratch, "bundled-ffmpeg");

  for (const [label, banner, expectSource] of [
    ["a system build with libwebp keeps winning", WITH, "system"],
    ["a system build without libwebp is demoted", WITHOUT, "bundled"],
  ]) {
    writeFileSync(bin, banner, { mode: 0o755 });
    writeFileSync(bundled, "#!/bin/sh\nexit 0\n", { mode: 0o755 });
    process.env.PATH = capDir;
    thumbnail.resetFfmpegLookup({ bundled });
    thumbnail.resetFfmpegVersionNotice();
    const result = await thumbnail.checkFfmpeg();
    ok(`${label} (${thumbnail.ffmpegInfo().source})`, thumbnail.ffmpegInfo().source === expectSource);
    ok(
      `${label}: ok stays true`,
      result.ok === true,
    );
  }

  // With nothing to fall back to, the system binary is still used: a warning
  // beats refusing to run at all.
  writeFileSync(bin, WITHOUT, { mode: 0o755 });
  process.env.PATH = capDir;
  thumbnail.resetFfmpegLookup({ bundled: null });
  thumbnail.resetFfmpegVersionNotice();
  await thumbnail.checkFfmpeg();
  ok(
    `no bundled binary keeps the system one (${thumbnail.ffmpegInfo().source})`,
    thumbnail.ffmpegInfo().source === "system",
  );

  // An explicit setting is the operator's decision and is never demoted.
  writeFileSync(bin, WITHOUT, { mode: 0o755 });
  settings.set("ffmpeg_path", bin);
  thumbnail.resetFfmpegLookup({ bundled });
  thumbnail.resetFfmpegVersionNotice();
  await thumbnail.checkFfmpeg();
  ok(
    `an explicit ffmpeg_path is never demoted (${thumbnail.ffmpegInfo().source})`,
    thumbnail.ffmpegInfo().source === "setting",
  );
  settings.set("ffmpeg_path", "");
}

finish();
