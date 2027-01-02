// Backend tests for pdf.imagesToPdf (JPEG/PNG to PDF).
// Uses local synthetic images, synthetic PDFs and fake sockets only.
import { execFileSync } from "node:child_process";
import { deflateSync } from "node:zlib";
import { inspectPdf } from "@leviro/toolkit-pdf";
import { equal, finish, ok, require, section, useTempDataDir } from "./harness.mjs";
import { pdf } from "./pdf-fixture.mjs";

useTempDataDir("levix-pdf-images");
const settings = require("./src/config/settings.cjs");
const runtime = require("./src/config/runtime-config.cjs");
const store = require("./src/db/store.cjs");
const { primePermissions } = require("./src/utils/permissions.cjs");
const { actorFromMessage } = require("./src/capabilities/actors.cjs");
const artifacts = require("./src/capabilities/artifacts.cjs");
const cap = require("./src/capabilities/index.cjs");
const {
  LIMITS,
  deriveLimits,
  imagesToPdf,
  mergePdf,
  sendPdf,
} = require("./src/capabilities/pdf.cjs");
const { runInWorker } = require("./src/capabilities/worker.cjs");
await primePermissions();

runtime.setPermission("pdf", "MEMBERS");

const MiB = 1024 * 1024;
const BOT = "201070000099@s.whatsapp.net";
const USER = "201070000001@s.whatsapp.net";
const OTHER = "201070000002@s.whatsapp.net";
const sent = [];
const sock = {
  user: { id: BOT },
  async sendMessage(chat, content, options) {
    if (options?.deliveryGuard) {
      await options.deliveryGuard.refresh();
      options.deliveryGuard.assert();
    }
    sent.push({ chat, content });
    return { key: { remoteJid: chat, id: `sent-${sent.length}` } };
  },
};
const actorOf = (jid) =>
  actorFromMessage({ key: { remoteJid: jid, id: "in", fromMe: false } }, sock);
const user = actorOf(USER);
const other = actorOf(OTHER);

const ctx = (overrides = {}) => ({
  source: "command",
  actor: user,
  chat: USER,
  sock,
  accountEpoch: store.accountEpoch(),
  ...overrides,
});
const same = (name, result, status, reason) =>
  equal(name, `${result.status} ${result.reason}`, `${status} ${reason}`);

// Synthetic PNG helper (8-bit RGB; header-only when withRealPixels is false).
function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) {
    c ^= buf[i];
    for (let k = 0; k < 8; k += 1) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const tag = Buffer.from(type, "ascii");
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([tag, data])), 0);
  return Buffer.concat([len, tag, data, crc]);
}

function makePng(width, height, withRealPixels = true) {
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // RGB
  const raw = withRealPixels ? Buffer.alloc(height * (1 + width * 3)) : Buffer.alloc(4);
  const idat = deflateSync(raw);
  return Buffer.concat([
    sig,
    pngChunk("IHDR", ihdr),
    pngChunk("IDAT", idat),
    pngChunk("IEND", Buffer.alloc(0)),
  ]);
}

// Synthetic baseline JPEG helper (1x1 base with SOF0 dimensions patched).
const BASE_JPEG = Buffer.from(
  "/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/wAALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAACf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AVN//2Q==",
  "base64",
);

function makeJpeg(width, height) {
  const buf = Buffer.from(BASE_JPEG);
  for (let i = 2; i < buf.length - 8; i += 1) {
    if (buf[i] === 0xff && buf[i + 1] === 0xc0) {
      buf.writeUInt16BE(height, i + 5);
      buf.writeUInt16BE(width, i + 7);
      return buf;
    }
  }
  throw new Error("SOF0 marker not found");
}

function makeExifRotatedJpeg() {
  const exif = Buffer.from([
    0xff, 0xe1, 0x00, 0x22, 0x45, 0x78, 0x69, 0x66, 0x00, 0x00, 0x4d, 0x4d, 0x00, 0x2a, 0x00, 0x00,
    0x00, 0x08, 0x00, 0x01, 0x01, 0x12, 0x00, 0x03, 0x00, 0x00, 0x00, 0x01, 0x00, 0x06, 0x00, 0x00,
    0x00, 0x00, 0x00, 0x00,
  ]);
  return Buffer.concat([BASE_JPEG.subarray(0, 2), exif, BASE_JPEG.subarray(2)]);
}

const VALID_GIF = Buffer.from("R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7", "base64");
const VALID_WEBP = Buffer.from("UklGRh4AAABXRUJQVlA4TBEAAAAvAAAAAAfQ//73v/+BiOh/AAA=", "base64");

const pngSmall = makePng(30, 40);
const jpegSmall = makeJpeg(120, 80);
const pngSnapshot = Buffer.from(pngSmall);
const jpegSnapshot = Buffer.from(jpegSmall);

section("pdf.imagesToPdf: assemble JPEG and PNG into a PDF");
{
  const single = await imagesToPdf({ ...ctx(), files: [pngSmall] });
  equal("single PNG succeeds", single.status, "ok");
  const singleFile = cap.ownArtifact(single.artifact, user);
  ok("single artifact stored", Boolean(singleFile));
  equal("capabilityId", singleFile?.capabilityId, "pdf.imagesToPdf");
  equal("artifact name", singleFile?.name, "images.pdf");
  equal("artifact mime", singleFile?.mime, "application/pdf");
  equal("other actor cannot read artifact", cap.ownArtifact(single.artifact, other), null);
  const singleInfo = await inspectPdf(singleFile.bytes);
  equal("single page count", singleInfo.pageCount, 1);
  equal("single fit width", singleInfo.pages[0].width, 30);
  equal("single fit height", singleInfo.pages[0].height, 40);

  // Mixed JPEG + PNG preserve order and leave caller buffers unchanged.
  const mixed = await imagesToPdf({ ...ctx(), files: [jpegSmall, pngSmall] });
  equal("mixed JPEG + PNG succeeds", mixed.status, "ok");
  equal("PNG caller buffer unchanged", pngSmall.equals(pngSnapshot), true);
  equal("JPEG caller buffer unchanged", jpegSmall.equals(jpegSnapshot), true);
  const mixedInfo = await inspectPdf(cap.ownArtifact(mixed.artifact, user).bytes);
  equal("mixed page count", mixedInfo.pageCount, 2);
  equal(
    "mixed page sizes preserve order",
    mixedInfo.pages.map((p) => `${p.width}x${p.height}`).join(","),
    "120x80,30x40",
  );

  // Layout presets: fit + margin, a4, a4-landscape, imageFit scale-down.
  const withMargin = await imagesToPdf({ ...ctx(), files: [pngSmall], margin: 18 });
  equal("fit with margin succeeds", withMargin.status, "ok");
  const marginInfo = await inspectPdf(cap.ownArtifact(withMargin.artifact, user).bytes);
  equal("fit + margin width", marginInfo.pages[0].width, 66);
  equal("fit + margin height", marginInfo.pages[0].height, 76);

  const a4 = await imagesToPdf({
    ...ctx(),
    files: [jpegSmall, pngSmall],
    pageSize: "a4",
    imageFit: "scale-down",
    margin: 20,
  });
  equal("a4 preset succeeds", a4.status, "ok");
  const a4Info = await inspectPdf(cap.ownArtifact(a4.artifact, user).bytes);
  equal("a4 width", Math.round(a4Info.pages[0].width * 100) / 100, 595.28);
  equal("a4 height", Math.round(a4Info.pages[0].height * 100) / 100, 841.89);

  const landscape = await imagesToPdf({
    ...ctx(),
    files: [pngSmall],
    pageSize: "a4-landscape",
    imageFit: "contain",
  });
  equal("a4-landscape preset succeeds", landscape.status, "ok");
  const landInfo = await inspectPdf(cap.ownArtifact(landscape.artifact, user).bytes);
  equal("a4-landscape width", Math.round(landInfo.pages[0].width * 100) / 100, 841.89);
  equal("a4-landscape height", Math.round(landInfo.pages[0].height * 100) / 100, 595.28);

  // Delivers through shared sendPdf path.
  const delivered = await sendPdf({
    artifact: mixed.artifact,
    actor: user,
    target: USER,
    sock,
  });
  equal("images.pdf delivers via sendPdf", delivered.status, "ok");
  equal("delivered filename", sent.at(-1)?.content.fileName, "images.pdf");
  artifacts.clear();
}

section("shared permission gate and busy lock");
{
  runtime.setEnabled("pdf", false);
  same(
    "disabled blocks imagesToPdf",
    await imagesToPdf({ ...ctx(), files: [pngSmall] }),
    "disabled",
    "disabled",
  );
  runtime.setEnabled("pdf", true);

  runtime.setPermission("pdf", "OWNER_ONLY");
  same(
    "permission gate blocks imagesToPdf",
    await imagesToPdf({ ...ctx(), files: [pngSmall] }),
    "denied",
    "permission",
  );
  runtime.setPermission("pdf", "MEMBERS");

  const docA = await pdf(2, 300);
  const docB = await pdf(2, 400);
  const both = await Promise.all([
    imagesToPdf({ ...ctx(), files: [jpegSmall, pngSmall] }),
    mergePdf({ ...ctx(), files: [docA, docB] }),
  ]);
  equal("one concurrent PDF op succeeds", both.filter((r) => r.status === "ok").length, 1);
  equal("other concurrent PDF op returns BUSY", both.filter((r) => r.reason === "BUSY").length, 1);
  artifacts.clear();
}

section("invalid inputs, unsupported formats and malformed headers");
same("missing files", await imagesToPdf({ ...ctx() }), "failed", "INVALID_INPUT");
same("empty files array", await imagesToPdf({ ...ctx(), files: [] }), "failed", "INVALID_INPUT");
same(
  "non-array files",
  await imagesToPdf({ ...ctx(), files: pngSmall }),
  "failed",
  "INVALID_INPUT",
);
same(
  "non-buffer item",
  await imagesToPdf({ ...ctx(), files: ["not-a-buffer"] }),
  "failed",
  "INVALID_INPUT",
);
same(
  "empty buffer item",
  await imagesToPdf({ ...ctx(), files: [Buffer.alloc(0)] }),
  "failed",
  "INVALID_INPUT",
);
same(
  "invalid pageSize",
  await imagesToPdf({ ...ctx(), files: [pngSmall], pageSize: "letter" }),
  "failed",
  "INVALID_INPUT",
);
same(
  "invalid imageFit",
  await imagesToPdf({ ...ctx(), files: [pngSmall], imageFit: "cover" }),
  "failed",
  "INVALID_INPUT",
);
same(
  "negative margin",
  await imagesToPdf({ ...ctx(), files: [pngSmall], margin: -1 }),
  "failed",
  "INVALID_INPUT",
);
same(
  "margin above 200",
  await imagesToPdf({ ...ctx(), files: [pngSmall], margin: 201 }),
  "failed",
  "INVALID_INPUT",
);
same(
  "NaN margin",
  await imagesToPdf({ ...ctx(), files: [pngSmall], margin: Number.NaN }),
  "failed",
  "INVALID_INPUT",
);
same(
  "string margin",
  await imagesToPdf({ ...ctx(), files: [pngSmall], margin: "10" }),
  "failed",
  "INVALID_INPUT",
);

// Non-image, PDF, GIF and WebP are rejected (no silent sharp conversion).
same(
  "plain text rejected",
  await imagesToPdf({ ...ctx(), files: [Buffer.from("plain text")] }),
  "failed",
  "UNSUPPORTED_FORMAT",
);
same(
  "PDF input rejected as image",
  await imagesToPdf({ ...ctx(), files: [await pdf(1, 200)] }),
  "failed",
  "UNSUPPORTED_FORMAT",
);
same(
  "GIF rejected (JPEG/PNG only)",
  await imagesToPdf({ ...ctx(), files: [VALID_GIF] }),
  "failed",
  "UNSUPPORTED_FORMAT",
);
same(
  "WebP rejected (JPEG/PNG only)",
  await imagesToPdf({ ...ctx(), files: [VALID_WEBP] }),
  "failed",
  "UNSUPPORTED_FORMAT",
);

// Corrupt/truncated JPEG and PNG headers.
same(
  "truncated PNG rejected",
  await imagesToPdf({ ...ctx(), files: [pngSmall.subarray(0, 12)] }),
  "failed",
  "MALFORMED_INPUT",
);
same(
  "truncated JPEG rejected",
  await imagesToPdf({ ...ctx(), files: [Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00])] }),
  "failed",
  "MALFORMED_INPUT",
);

// EXIF-rotated JPEG requires raster engine, never invokes devDependency sharp.
same(
  "EXIF-rotated JPEG returns ENGINE_MISSING without sharp",
  await imagesToPdf({ ...ctx(), files: [makeExifRotatedJpeg()] }),
  "failed",
  "ENGINE_MISSING",
);

section("oversized inputs and live limits from pdf_merge_max_mb");
{
  // Desktop default (40 MB) -> 40 MP per-image, 80 MP cumulative.
  equal("default maxPixels is 40 MP", LIMITS.maxPixels, 40_000_000);
  equal("default maxTotalPixels is 80 MP", LIMITS.maxTotalPixels, 80_000_000);
  equal("deriveLimits(10).maxPixels", deriveLimits(10).maxPixels, 12_000_000);
  equal("deriveLimits(10).maxTotalPixels", deriveLimits(10).maxTotalPixels, 24_000_000);
  equal("deriveLimits(200).maxPixels capped at 40 MP", deriveLimits(200).maxPixels, 40_000_000);
  equal(
    "deriveLimits(200).maxTotalPixels capped at 160 MP",
    deriveLimits(200).maxTotalPixels,
    160_000_000,
  );

  // Android default (12 MB) derives tighter pixel caps too.
  const androidRaw = execFileSync(
    process.execPath,
    [
      "-e",
      `const { getLimits } = require("./src/capabilities/pdf.cjs"); console.log(JSON.stringify(getLimits()));`,
    ],
    { env: { ...process.env, LEVIX_ANDROID: "1" }, encoding: "utf8" },
  ).trim();
  const androidLimits = JSON.parse(androidRaw.split("\n").at(-1));
  equal("Android default maxPixels is 12 MP", androidLimits.maxPixels, 12_000_000);
  equal("Android default maxTotalPixels is 24 MP", androidLimits.maxTotalPixels, 24_000_000);

  // Over maxFiles count (21 images).
  same(
    "over maxFiles image count",
    await imagesToPdf({ ...ctx(), files: Array(LIMITS.maxFiles + 1).fill(pngSmall) }),
    "failed",
    "LIMIT_EXCEEDED",
  );

  // Lower live setting to 10 MB -> maxFileBytes = 8 MiB, maxTotalBytes = 10 MiB.
  settings.set("pdf_merge_max_mb", 10);
  const nineMb = Buffer.alloc(9 * MiB);
  pngSmall.copy(nineMb);
  same(
    "single image over live maxFileBytes",
    await imagesToPdf({ ...ctx(), files: [nineMb] }),
    "failed",
    "LIMIT_EXCEEDED",
  );

  const sixMb = Buffer.alloc(6 * MiB);
  pngSmall.copy(sixMb);
  same(
    "combined images over live maxTotalBytes",
    await imagesToPdf({ ...ctx(), files: [sixMb, sixMb] }),
    "failed",
    "LIMIT_EXCEEDED",
  );
  settings.set("pdf_merge_max_mb", "");
}

section("pixel bombs (single-image, overflow and cumulative)");
{
  // 20000x20000 PNG = 400 MP declared in 69 bytes.
  const bombPng = makePng(20_000, 20_000, false);
  ok("bomb PNG is tiny in bytes", bombPng.length < 256);
  same(
    "PNG pixel bomb rejected before decode",
    await imagesToPdf({ ...ctx(), files: [bombPng] }),
    "failed",
    "PIXEL_LIMIT_EXCEEDED",
  );

  // 20000x20000 JPEG = 400 MP declared in < 200 bytes.
  const bombJpeg = makeJpeg(20_000, 20_000);
  ok("bomb JPEG is tiny in bytes", bombJpeg.length < 256);
  same(
    "JPEG pixel bomb rejected before decode",
    await imagesToPdf({ ...ctx(), files: [bombJpeg] }),
    "failed",
    "PIXEL_LIMIT_EXCEEDED",
  );

  // 32-bit IHDR overflow dimensions (0x7fffffff x 0x7fffffff > Number.MAX_SAFE_INTEGER).
  const overflowPng = makePng(0x7fffffff, 0x7fffffff, false);
  same(
    "integer-overflow PNG dimensions rejected",
    await imagesToPdf({ ...ctx(), files: [overflowPng] }),
    "failed",
    "PIXEL_LIMIT_EXCEEDED",
  );

  // Live setting tightens per-image and cumulative pixel budgets.
  settings.set("pdf_merge_max_mb", 10); // maxPixels = 12 MP, maxTotalPixels = 24 MP
  const sixteenMpPng = makePng(4000, 4000, false);
  same(
    "image over live maxPixels rejected",
    await imagesToPdf({ ...ctx(), files: [sixteenMpPng] }),
    "failed",
    "PIXEL_LIMIT_EXCEEDED",
  );

  // Camera photos are copied, not decoded, so the pixel budgets do not apply.
  const camera = makeJpeg(8160, 6120);
  equal(
    "50 MP camera photos are accepted",
    (await imagesToPdf({ ...ctx(), files: [camera, camera, camera] })).status,
    "ok",
  );

  // Each 3500x3000 PNG is 10.5 MP (under 12 MP), but three total 31.5 MP (> 24 MP).
  const tenHalfMpPng = makePng(3500, 3000, false);
  same(
    "cumulative pixel bomb across multiple images rejected",
    await imagesToPdf({ ...ctx(), files: [tenHalfMpPng, tenHalfMpPng, tenHalfMpPng] }),
    "failed",
    "PIXEL_LIMIT_EXCEEDED",
  );
  settings.set("pdf_merge_max_mb", "");
}

section("cancellation and mid-flight revocation");
{
  const aborted = AbortSignal.abort();
  same(
    "pre-aborted imagesToPdf",
    await imagesToPdf({ ...ctx(), files: [pngSmall], signal: aborted }),
    "cancelled",
    "aborted",
  );

  // Hold the shared worker slot so a queued imagesToPdf can be aborted mid-flight.
  const sab = new SharedArrayBuffer(4);
  const gate = new Int32Array(sab);
  const hold = runInWorker({
    source: `
      const { parentPort, workerData } = require("node:worker_threads");
      Atomics.wait(new Int32Array(workerData), 0, 0, 5000);
      parentPort.postMessage({ ok: true, result: 1 });`,
    data: sab,
  });

  const controller = new AbortController();
  const pending = imagesToPdf({
    ...ctx(),
    files: [jpegSmall, pngSmall],
    signal: controller.signal,
  });
  await new Promise((resolve) => setTimeout(resolve, 30));
  controller.abort();
  same("in-flight queued imagesToPdf cancels cleanly", await pending, "cancelled", "aborted");

  // Revoking permission while queued prevents artifact creation.
  const pendingRevoked = imagesToPdf({ ...ctx(), files: [pngSmall] });
  await new Promise((resolve) => setTimeout(resolve, 30));
  runtime.setPermission("pdf", "OWNER_ONLY");
  Atomics.store(gate, 0, 1);
  Atomics.notify(gate, 0);
  await hold;
  same(
    "permission revocation during op denies result",
    await pendingRevoked,
    "denied",
    "permission",
  );
  runtime.setPermission("pdf", "MEMBERS");

  // Shared busy lock is released after cancellation and revocation.
  const after = await imagesToPdf({ ...ctx(), files: [pngSmall] });
  equal("next imagesToPdf succeeds after cancel and revocation", after.status, "ok");
  artifacts.clear();
}

finish();
