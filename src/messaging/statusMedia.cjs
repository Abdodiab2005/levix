// Puts a file in the format WhatsApp reads, for status posts and scheduled
// media: OGG/Opus voice notes, H.264/AAC MP4 and JPEG. It sends nothing.
//
// Input is never cut silently. Without an explicit duration, the output is
// encoded one second past the limit and measured, so a source whose header
// understates its length is refused instead of truncated. `-fs` stops FFmpeg at
// the size limit; an output that reaches it is refused.
const fs = require("node:fs");
const path = require("node:path");
const { randomUUID } = require("node:crypto");
const { run } = require("../stickers/ffmpeg.cjs");
const { generateThumbnail, readImageMeta } = require("../utils/thumbnail.cjs");

const STATUS_MAX_SECONDS = 90;
// Scheduled media is capped at 20 MB.
const MAX_OUTPUT_BYTES = 20 * 1024 * 1024;
const TIMEOUT_MS = 180_000;
// Container rounding and encoder padding. Below 0.5 so a status never reports
// more than its limit in whole seconds.
const TOLERANCE_SECONDS = 0.4;
// Above a 50 MP phone photo; the decoder refuses larger frames before allocating.
const MAX_INPUT_PIXELS = 8192 * 8192;
// The only values a caller can pick. Anything else is refused before FFmpeg.
// `q` is the MJPEG quality scale: higher is a smaller file.
const IMAGE_SIZES = {
  large: { side: 1920, q: "3" },
  medium: { side: 1280, q: "5" },
  small: { side: 800, q: "8" },
};
const IMAGE_CROPS = { "1:1": [1, 1], "4:5": [4, 5], "9:16": [9, 16], "16:9": [16, 9] };
const IMAGE_ROTATIONS = { 90: "transpose=clock", 180: "hflip,vflip", 270: "transpose=cclock" };
// `compress` picks the second preset.
const VIDEO_PRESETS = {
  standard: { side: 1280, crf: "26", rate: "1200k", buffer: "2400k", audio: "96k" },
  small: { side: 854, crf: "30", rate: "600k", buffer: "1200k", audio: "64k" },
};
const WAVEFORM_SAMPLES = 64;
const PCM_RATE = 4000;
const PCM_MAX_BYTES = 128 * 1024 * 1024;
// A longer voice note keeps its audio but gets no waveform, so no PCM is decoded.
const WAVEFORM_MAX_SECONDS = 600;
// x264 is used where the installed FFmpeg already has it. Levix does not ship
// it on Android.
const H264_ENCODERS = ["libx264", "libopenh264", "h264_mediacodec"];
const VOICE_MIME = "audio/ogg; codecs=opus";

// EXIF orientation to filters. The input runs with -noautorotate so FFmpeg
// versions that read EXIF themselves do not rotate twice.
const ORIENTATION = {
  2: "hflip",
  3: "hflip,vflip",
  4: "vflip",
  5: "transpose=cclock_flip",
  6: "transpose=clock",
  7: "transpose=clock_flip",
  8: "transpose=cclock",
};

const ACCEPTED = {
  voice: new Set(["ogg", "mp3", "aac", "amr", "wav", "flac", "mov", "matroska"]),
  video: new Set(["mov", "matroska"]),
  image: new Set(["jpeg_pipe", "png_pipe", "webp_pipe", "gif"]),
};

/** `code` is the typed reason; `details` holds numbers only, never paths. */
class StatusMediaError extends Error {
  constructor(code, details = {}, options = {}) {
    super(code, options.cause === undefined ? undefined : { cause: options.cause });
    this.name = "StatusMediaError";
    this.code = code;
    this.details = details;
  }
}

/** The demuxer for a file, from its first bytes. Playlists match nothing. */
function sniff(head) {
  const ascii = (from, to) => head.toString("latin1", from, to);
  if (head.length < 12) return null;
  if (head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff) return "jpeg_pipe";
  if (ascii(0, 8) === "\x89PNG\r\n\x1a\n") return "png_pipe";
  if (ascii(0, 6) === "GIF87a" || ascii(0, 6) === "GIF89a") return "gif";
  if (ascii(0, 4) === "RIFF" && ascii(8, 12) === "WEBP") return "webp_pipe";
  if (ascii(0, 4) === "RIFF" && ascii(8, 12) === "WAVE") return "wav";
  if (ascii(4, 8) === "ftyp") return "mov";
  if (head.readUInt32BE(0) === 0x1a45dfa3) return "matroska";
  if (ascii(0, 4) === "OggS") return "ogg";
  if (ascii(0, 4) === "fLaC") return "flac";
  if (ascii(0, 5) === "#!AMR") return "amr";
  if (head[0] === 0xff && (head[1] & 0xf6) === 0xf0) return "aac";
  if (ascii(0, 3) === "ID3" || (head[0] === 0xff && (head[1] & 0xe0) === 0xe0)) return "mp3";
  return null;
}

/** The orientation tag of a JPEG's EXIF block, 1 when there is none. */
function jpegOrientation(head) {
  let at = 2;
  while (at + 4 <= head.length && head[at] === 0xff && head[at + 1] !== 0xda) {
    const length = head.readUInt16BE(at + 2);
    if (head[at + 1] === 0xe1 && head.toString("latin1", at + 4, at + 10) === "Exif\0\0") {
      const tiff = head.subarray(at + 10, at + 2 + length);
      if (tiff.length < 8) return 1;
      const little = tiff.toString("latin1", 0, 2) === "II";
      const u16 = (o) => (little ? tiff.readUInt16LE(o) : tiff.readUInt16BE(o));
      const ifd = little ? tiff.readUInt32LE(4) : tiff.readUInt32BE(4);
      if (ifd + 2 > tiff.length) return 1;
      for (
        let i = 0, entry = ifd + 2;
        i < u16(ifd) && entry + 12 <= tiff.length;
        i++, entry += 12
      ) {
        if (u16(entry) === 0x0112) return u16(entry + 8);
      }
      return 1;
    }
    if (length < 2) break;
    at += 2 + length;
  }
  return 1;
}

async function readHead(file) {
  let handle;
  try {
    handle = await fs.promises.open(file, "r");
    if (!(await handle.stat()).isFile()) throw new StatusMediaError("UNSUPPORTED_TYPE");
    const buffer = Buffer.alloc(256 * 1024);
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
    return buffer.subarray(0, bytesRead);
  } catch (error) {
    if (error instanceof StatusMediaError) throw error;
    throw new StatusMediaError("CORRUPT", {}, { cause: error });
  } finally {
    await handle?.close();
  }
}

function inputArgs(demux, file, { before = [] } = {}) {
  const decodesPictures = !["ogg", "mp3", "aac", "amr", "wav", "flac"].includes(demux);
  return [
    ...(decodesPictures ? ["-max_pixels", String(MAX_INPUT_PIXELS)] : []),
    "-f",
    demux,
    "-protocol_whitelist",
    "file,pipe",
    ...before,
    "-i",
    file,
  ];
}

// FFmpeg prints real Duration and Stream lines indented by two spaces and file
// metadata further in, so a title cannot imitate them.
function parseStreams(stderr) {
  const time = /^ {2}Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/m.exec(stderr);
  const lines = stderr.match(/^ {2}Stream #\d+:\d+[^\n]*$/gm) || [];
  const video = lines.find((l) => / Video: /.test(l) && !l.includes("(attached pic)"));
  const audio = lines.find((l) => / Audio: /.test(l));
  const size = video && /,\s*(\d{1,5})x(\d{1,5})(?=\s|,|$)/.exec(video);
  const turn = /^\s*displaymatrix: rotation of (-?\d+(?:\.\d+)?) degrees/m.exec(stderr);
  const sideways = Math.abs(Math.round(Number(turn?.[1] || 0))) % 180 === 90;
  return {
    seconds: time ? Number(time[1]) * 3600 + Number(time[2]) * 60 + Number(time[3]) : null,
    estimated: stderr.includes("Estimating duration from bitrate"),
    hasVideo: Boolean(video),
    hasAudio: Boolean(audio),
    copyableVideo: Boolean(video && / Video: h264\b.*, yuvj?420p\b/.test(video)),
    copyableAudio: Boolean(audio && / Audio: aac\b/.test(audio)),
    width: size ? Number(size[sideways ? 2 : 1]) : 0,
    height: size ? Number(size[sideways ? 1 : 2]) : 0,
  };
}

// `ffmpeg -i file` with no output exits 1 after printing the streams.
async function probe(demux, file, options) {
  try {
    await run(inputArgs(demux, file), { ...options, probe: true, maxStderrBytes: 64 * 1024 });
  } catch (error) {
    if (error.code !== "CONVERSION_FAILED") throw error;
    if (error.cause?.code) throw new StatusMediaError("ENCODER_MISSING", {}, { cause: error });
    return parseStreams(String(error.cause || ""));
  }
  throw new StatusMediaError("CORRUPT");
}

async function encoders(options) {
  try {
    const { buffer } = await run(["-encoders"], {
      ...options,
      probe: true,
      maxOutputBytes: 1024 * 1024,
    });
    const listing = buffer.toString();
    return (name) => new RegExp(`^ [A-Z.]{6} ${name} `, "m").test(listing);
  } catch (error) {
    if (error.code !== "CONVERSION_FAILED") throw error;
    throw new StatusMediaError("ENCODER_MISSING", {}, { cause: error });
  }
}

function checkOptions({ inputPath, kind, outputDir, start, duration, maxSeconds, ...picked }) {
  for (const [value, allowed] of [
    [picked.crop, IMAGE_CROPS],
    [picked.rotate, IMAGE_ROTATIONS],
    [picked.size, IMAGE_SIZES],
  ]) {
    if (value !== undefined && !Object.hasOwn(allowed, value)) {
      throw new StatusMediaError("INVALID_OPTIONS");
    }
  }
  if (!Object.hasOwn(ACCEPTED, kind)) throw new StatusMediaError("INVALID_OPTIONS");
  for (const file of [inputPath, outputDir]) {
    if (typeof file !== "string" || !path.isAbsolute(file)) {
      throw new StatusMediaError("INVALID_OPTIONS");
    }
  }
  if (maxSeconds !== null && !(typeof maxSeconds === "number" && maxSeconds > 0)) {
    throw new StatusMediaError("INVALID_OPTIONS");
  }
  if (start !== undefined && !(Number.isFinite(start) && start >= 0)) {
    throw new StatusMediaError("INVALID_SELECTION");
  }
  if (duration !== undefined && !(Number.isFinite(duration) && duration > 0)) {
    throw new StatusMediaError("INVALID_SELECTION");
  }
}

/** The -ss/-t arguments for a timed source, after refusing what cannot fit. */
function selection(source, { start, duration, limit }) {
  const known = source.seconds !== null && !source.estimated;
  if (known && start !== undefined && start >= source.seconds) {
    throw new StatusMediaError("INVALID_SELECTION");
  }
  if (duration !== undefined) {
    if (duration > limit) {
      throw new StatusMediaError("SELECTION_TOO_LONG", { limitSeconds: limit });
    }
  } else if (known && source.seconds - (start || 0) > limit + TOLERANCE_SECONDS) {
    throw new StatusMediaError("TOO_LONG", { limitSeconds: limit });
  }
  const length = duration ?? (Number.isFinite(limit) ? limit + 1 : undefined);
  return {
    seek: start ? ["-ss", String(start)] : [],
    length: length === undefined ? [] : ["-t", String(length)],
  };
}

function checkLength(seconds, { duration, limit }) {
  if (!(seconds > 0)) throw new StatusMediaError("INVALID_SELECTION");
  if (duration === undefined && seconds > limit + TOLERANCE_SECONDS) {
    throw new StatusMediaError("TOO_LONG", { limitSeconds: limit });
  }
}

const wholeSeconds = (seconds) => Math.max(1, Math.round(seconds));

const STRIP = ["-map_metadata", "-1", "-map_chapters", "-1", "-sn", "-dn"];

async function encode(args, target, maxBytes, options) {
  await run(["-y", ...args, "-fs", String(maxBytes), target], options);
  const { size } = await fs.promises.stat(target);
  if (size >= maxBytes) throw new StatusMediaError("OUTPUT_TOO_LARGE", { limitBytes: maxBytes });
  if (!size) throw new StatusMediaError("CONVERSION_FAILED");
}

// 64 average amplitudes scaled to 0..100, the shape WhatsApp draws.
function waveformOf(pcm) {
  const samples = Math.floor(pcm.length / 2);
  const levels = Array.from({ length: WAVEFORM_SAMPLES }, (_, i) => {
    const from = Math.floor((i * samples) / WAVEFORM_SAMPLES);
    const to = Math.max(from + 1, Math.floor(((i + 1) * samples) / WAVEFORM_SAMPLES));
    let sum = 0;
    for (let s = from; s < to && s < samples; s++) sum += Math.abs(pcm.readInt16LE(s * 2));
    return sum / (to - from);
  });
  const peak = Math.max(...levels) || 1;
  return Buffer.from(levels.map((level) => Math.floor((100 * level) / peak)));
}

async function voice(job) {
  const { demux, inputPath, output, options, maxBytes, waveform } = job;
  const source = await probe(demux, inputPath, options);
  if (!source.hasAudio) throw new StatusMediaError(source.hasVideo ? "NO_AUDIO" : "CORRUPT");
  const { seek, length } = selection(source, job);
  const has = await encoders(options);
  if (!has("libopus")) throw new StatusMediaError("ENCODER_MISSING", { encoder: "libopus" });
  const target = output("ogg");
  await encode(
    [
      ...inputArgs(demux, inputPath, { before: seek }),
      ...["-map", "0:a:0", "-vn", ...STRIP, ...length],
      ...["-ac", "1", "-ar", "48000", "-c:a", "libopus", "-b:a", "32k"],
      ...["-application", "voip", "-f", "ogg"],
    ],
    target,
    maxBytes,
    options,
  );
  // The stream header gives the length. PCM is decoded only for a waveform.
  const { seconds } = await probe("ogg", target, options);
  checkLength(seconds ?? 0, job);
  let levels;
  if (waveform && seconds <= WAVEFORM_MAX_SECONDS) {
    const { buffer } = await run(
      [
        ...inputArgs("ogg", target),
        ...["-map", "0:a:0", "-ac", "1", "-ar", String(PCM_RATE)],
        ...["-c:a", "pcm_s16le", "-f", "wav", "pipe:1"],
      ],
      { ...options, maxOutputBytes: PCM_MAX_BYTES },
    );
    const at = buffer.indexOf("data");
    levels = waveformOf(at < 0 ? Buffer.alloc(0) : buffer.subarray(at + 8));
  }
  return {
    path: target,
    mimetype: VOICE_MIME,
    seconds: wholeSeconds(seconds),
    waveform: levels,
  };
}

async function thumbnailOf(file, kind, signal) {
  const preview = await generateThumbnail(file, kind);
  signal.throwIfAborted();
  if (!preview?.thumbnail) throw new StatusMediaError("CONVERSION_FAILED");
  return preview.thumbnail;
}

const fitWithin = (side) =>
  `scale=w='min(${side},iw)':h='min(${side},ih)':force_original_aspect_ratio=decrease`;

function videoCodecArgs(encoder, preset) {
  const scale = `${fitWithin(preset.side)}:force_divisible_by=2,format=yuv420p`;
  const rate =
    encoder === "libx264"
      ? ["-preset", "veryfast", "-crf", preset.crf, "-maxrate", preset.rate]
      : ["-b:v", preset.rate];
  if (encoder === "libx264") rate.push("-bufsize", preset.buffer);
  return ["-vf", scale, "-fpsmax", "30", "-c:v", encoder, ...rate];
}

async function video(job) {
  const { demux, inputPath, output, options, maxBytes, mute, compress, start, signal } = job;
  const source = await probe(demux, inputPath, options);
  if (!source.hasVideo) throw new StatusMediaError(source.hasAudio ? "NO_VIDEO" : "CORRUPT");
  const { seek, length } = selection(source, job);
  const has = await encoders(options);
  const encoder = H264_ENCODERS.find(has);
  let codecs;
  if (encoder) {
    const preset = VIDEO_PRESETS[compress ? "small" : "standard"];
    codecs = [
      ...videoCodecArgs(encoder, preset),
      ...["-c:a", "aac", "-b:a", preset.audio, "-ac", "2", "-ar", "48000"],
    ];
  } else {
    // A stream copy can only start on a keyframe, which would include footage
    // before the chosen start. A copy cannot compress either.
    const copyable = source.copyableVideo && (mute || !source.hasAudio || source.copyableAudio);
    if (start || compress || !copyable) {
      throw new StatusMediaError("ENCODER_MISSING", { encoder: "h264" });
    }
    codecs = ["-c", "copy"];
  }
  const target = output("mp4");
  await encode(
    [
      ...inputArgs(demux, inputPath, { before: seek }),
      ...["-map", "0:V:0", ...(mute ? ["-an"] : ["-map", "0:a:0?"]), ...STRIP, ...length],
      ...codecs,
      ...["-movflags", "+faststart", "-f", "mp4"],
    ],
    target,
    maxBytes,
    options,
  );
  const result = await probe("mov", target, options);
  if (!result.hasVideo) throw new StatusMediaError("INVALID_SELECTION");
  checkLength(result.seconds, job);
  return {
    path: target,
    mimetype: "video/mp4",
    seconds: wholeSeconds(result.seconds),
    thumbnail: await thumbnailOf(target, "video", signal),
    width: result.width,
    height: result.height,
  };
}

async function image(job) {
  const { demux, head, inputPath, output, options, maxBytes, signal } = job;
  const orientation = demux === "jpeg_pipe" ? ORIENTATION[jpegOrientation(head)] : undefined;
  const { side, q } = IMAGE_SIZES[job.size ?? "large"];
  const [w, h] = IMAGE_CROPS[job.crop] ?? [];
  const filters = [
    orientation,
    IMAGE_ROTATIONS[job.rotate],
    // The crop filter keeps the centre.
    job.crop ? `crop=w='min(iw,ih*${w}/${h})':h='min(ih,iw*${h}/${w})'` : undefined,
    fitWithin(side),
    // JPEG has no transparency: put transparent pictures on white.
    demux === "jpeg_pipe"
      ? undefined
      : "format=rgba,split[a][b];[a]drawbox=color=white:t=fill:replace=1[w];[w][b]overlay=format=auto",
    "format=yuvj420p",
  ];
  const target = output("jpg");
  await encode(
    [
      ...inputArgs(demux, inputPath, { before: ["-noautorotate"] }),
      ...["-vf", filters.filter(Boolean).join(","), "-frames:v", "1", ...STRIP],
      ...["-q:v", q, "-f", "mjpeg"],
    ],
    target,
    maxBytes,
    options,
  );
  const meta = readImageMeta(await fs.promises.readFile(target));
  return {
    path: target,
    mimetype: "image/jpeg",
    thumbnail: await thumbnailOf(target, "image", signal),
    width: meta?.width || 0,
    height: meta?.height || 0,
  };
}

const PREPARERS = { voice, video, image };

/**
 * Convert one local file. `maxSeconds` defaults to the status limit; pass null
 * or Infinity for other recipients. The caller owns and removes `path`.
 * `waveform` decodes the 64-sample waveform of a voice note up to 10 minutes.
 * Throws StatusMediaError.
 *
 * @returns {Promise<{path: string, mimetype: string, seconds?: number,
 *   waveform?: Buffer, thumbnail?: Buffer, width?: number, height?: number}>}
 */
async function prepare({
  inputPath,
  kind,
  start,
  duration,
  mute = false,
  compress = false,
  crop,
  rotate,
  size,
  outputDir,
  signal,
  maxSeconds = STATUS_MAX_SECONDS,
  maxBytes = MAX_OUTPUT_BYTES,
  timeoutMs = TIMEOUT_MS,
  waveform = false,
} = {}) {
  checkOptions({ inputPath, kind, outputDir, start, duration, maxSeconds, crop, rotate, size });
  const deadline = AbortSignal.timeout(timeoutMs);
  const combined = signal ? AbortSignal.any([signal, deadline]) : deadline;
  const outputs = [];
  try {
    combined.throwIfAborted();
    const head = await readHead(inputPath);
    const demux = sniff(head);
    if (!ACCEPTED[kind].has(demux)) throw new StatusMediaError("UNSUPPORTED_TYPE");
    await fs.promises.mkdir(outputDir, { recursive: true });
    return await PREPARERS[kind]({
      demux,
      head,
      inputPath,
      start,
      duration,
      mute,
      compress,
      crop,
      rotate,
      size,
      maxBytes,
      waveform,
      limit: maxSeconds ?? Infinity,
      signal: combined,
      options: { signal: combined, timeoutMs },
      output(ext) {
        const file = path.join(outputDir, `${randomUUID()}.${ext}`);
        outputs.push(file);
        return file;
      },
    });
  } catch (error) {
    await Promise.all(outputs.map((file) => fs.promises.rm(file, { force: true })));
    if (signal?.aborted) throw new StatusMediaError("CANCELLED");
    if (deadline.aborted || error.code === "TIMEOUT") throw new StatusMediaError("TIMEOUT");
    if (error instanceof StatusMediaError) throw error;
    throw new StatusMediaError("CONVERSION_FAILED", {}, { cause: error });
  }
}

module.exports = {
  IMAGE_CROPS,
  IMAGE_ROTATIONS,
  IMAGE_SIZES,
  prepare,
  StatusMediaError,
  STATUS_MAX_SECONDS,
};
