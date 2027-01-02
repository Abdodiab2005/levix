// The media tools of the schedule form: which ones a request may use, and the
// conversion of an upload into the file a schedule stores. Conversion itself is
// statusMedia.prepare.
const fs = require("node:fs");
const path = require("node:path");

const { ensureDataDir } = require("../config/paths.cjs");
const {
  IMAGE_CROPS,
  IMAGE_ROTATIONS,
  IMAGE_SIZES,
  prepare,
  StatusMediaError,
  STATUS_MAX_SECONDS,
} = require("./statusMedia.cjs");

const MAX_SECONDS_VALUE = 24 * 60 * 60;

/** The conversion a file type has, or null. Documents have none. */
function toolKind(mime) {
  const type = String(mime || "")
    .split("/")[0]
    .toLowerCase();
  if (type === "image" || type === "video") return type;
  return type === "audio" ? "voice" : null;
}

// A string of only whitespace counts as absent.
const blank = (value) =>
  value === undefined || value === null || (typeof value === "string" && value.trim() === "");

function flag(value) {
  if (blank(value) || value === false || value === "false") return false;
  if (value === true || value === "true") return true;
  throw new StatusMediaError("INVALID_OPTIONS");
}

function choice(value, allowed) {
  if (blank(value)) return undefined;
  if (typeof value !== "string" || !Object.hasOwn(allowed, value)) {
    throw new StatusMediaError("INVALID_OPTIONS");
  }
  return value;
}

/**
 * Seconds rounded to milliseconds, so FFmpeg never sees exponent notation.
 * `positive` refuses a value that rounds to 0.
 */
function seconds(value, { positive = false } = {}) {
  if (blank(value)) return undefined;
  const number = typeof value === "string" || typeof value === "number" ? Number(value) : NaN;
  if (!(number >= 0 && number <= MAX_SECONDS_VALUE)) {
    throw new StatusMediaError("INVALID_SELECTION");
  }
  const rounded = Math.round(number * 1000) / 1000;
  if (positive && !(rounded > 0)) throw new StatusMediaError("INVALID_SELECTION");
  return rounded;
}

/**
 * Read the tool fields of a schedule request. Returns only the chosen tools, or
 * null when none was chosen. A tool the file type does not have is refused, so a
 * choice is never dropped silently. Throws StatusMediaError.
 */
function parseMediaTools(fields, { mimeType, isStatus }) {
  const picked = {
    start: seconds(fields.trimStart),
    duration: seconds(fields.trimDuration, { positive: true }),
    mute: flag(fields.mute) || undefined,
    compress: flag(fields.compress) || undefined,
    voiceNote: flag(fields.voiceNote) || undefined,
    crop: choice(fields.crop, IMAGE_CROPS),
    rotate: choice(fields.rotate, IMAGE_ROTATIONS),
    size: choice(fields.imageSize, IMAGE_SIZES),
  };
  const tools = Object.fromEntries(Object.entries(picked).filter(([, v]) => v !== undefined));
  const names = Object.keys(tools);
  if (!names.length) return null;

  const kind = toolKind(mimeType);
  const allowed = {
    image: ["crop", "rotate", "size"],
    video: ["start", "duration", "mute", "compress"],
    // A voice status is always a voice note, so the choice is not offered there.
    voice: isStatus ? ["start", "duration"] : ["start", "duration", "voiceNote"],
  }[kind];
  if (!allowed || !names.every((name) => allowed.includes(name))) {
    throw new StatusMediaError("INVALID_OPTIONS");
  }
  // A converted GIF would lose its animation.
  if (!isStatus && String(mimeType).toLowerCase() === "image/gif") {
    throw new StatusMediaError("UNSUPPORTED_TYPE");
  }
  return tools;
}

/**
 * Convert upload bytes into `target`. Returns the metadata a schedule stores.
 * `maxSeconds` is the status limit by default and null for other recipients.
 */
async function convertUpload({
  bytes,
  kind,
  fileName,
  target,
  maxSeconds = STATUS_MAX_SECONDS,
  start,
  duration,
  mute,
  compress,
  crop,
  rotate,
  size,
  waveform = false,
}) {
  const dir = fs.mkdtempSync(path.join(ensureDataDir("media"), "convert-"));
  const number = (value) => (blank(value) ? undefined : Number(value));
  try {
    const input = path.join(dir, "upload");
    fs.writeFileSync(input, bytes);
    const result = await prepare({
      inputPath: input,
      kind,
      outputDir: dir,
      maxSeconds,
      start: kind === "image" ? undefined : number(start),
      duration: kind === "image" ? undefined : number(duration),
      mute,
      compress,
      crop,
      rotate,
      size,
      waveform,
    });
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.renameSync(result.path, target);
    return {
      kind: kind === "voice" ? "audio" : kind,
      mimeType: result.mimetype,
      fileName: fileName || null,
      seconds: result.seconds,
      width: result.width,
      height: result.height,
      waveform: result.waveform?.toString("base64"),
    };
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

module.exports = { convertUpload, parseMediaTools, toolKind };
