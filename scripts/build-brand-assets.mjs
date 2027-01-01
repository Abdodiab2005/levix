// Turns the raw logo exports in assets/brand/source/ into the sizes the
// dashboard, the browser tab and the README actually need.
//
//   npm run brand:assets
//
// Sharp is a devDependency: the generated files under public/brand/ are
// committed, so a normal install never needs it.

import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import sharp from "sharp";

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = join(__dirname, "..");
const SRC = join(ROOT, "assets", "brand", "source");
const KIT = join(SRC, "levix-2027");
const OUT = join(ROOT, "public", "brand");
const ANDROID_MIPMAP = join(ROOT, "android", "app", "src", "main", "res", "mipmap-xxxhdpi");

// The wordmark and the plain mark were exported on a white card. Anything that
// close to white becomes transparent so they sit on a dark dashboard without a
// white box around them; the 235..250 band is feathered so the rounded strokes
// don't get a hard staircase edge.
async function whiteToAlpha(input) {
  const { data, info } = await sharp(input)
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });

  for (let i = 0; i < data.length; i += 4) {
    const lum = (data[i] + data[i + 1] + data[i + 2]) / 3;
    if (lum >= 250) data[i + 3] = 0;
    else if (lum > 235) data[i + 3] = Math.round(((250 - lum) / 15) * 255);
  }

  return sharp(data, {
    raw: { width: info.width, height: info.height, channels: 4 },
  })
    .png()
    .toBuffer();
}

async function writeAt(dest, label, buffer) {
  await writeFile(dest, buffer);
  console.log(`  ${label}  ${(buffer.length / 1024).toFixed(1)} KB`);
}

async function write(name, buffer) {
  await writeAt(join(OUT, name), name, buffer);
}

await mkdir(OUT, { recursive: true });
await mkdir(ANDROID_MIPMAP, { recursive: true });

// --- Canonical mark + app icon --------------------------------------------
// The 2027 icon kit in assets/brand/source/levix-2027/ is the source of truth:
// levix-icon.svg for the mark, levix-icon-small.svg for 16/32px favicons, and
// levix-app-icon-1024.png for large app icons and the Android launcher.
const markSvgBuffer = await readFile(join(KIT, "levix-icon.svg"));
const smallMarkSvgBuffer = await readFile(join(KIT, "levix-icon-small.svg"));
const appIconSource = await readFile(join(KIT, "levix-app-icon-1024.png"));

await write("mark.svg", markSvgBuffer);
await writeAt(join(ROOT, "public", "logo.svg"), "public/logo.svg", markSvgBuffer);

const markRaster = await sharp(markSvgBuffer).resize(512, 512, { fit: "contain" }).png().toBuffer();

for (const size of [512, 192, 180]) {
  const name = size === 180 ? "apple-touch-icon.png" : `icon-${size}.png`;
  const buf = await sharp(appIconSource)
    .resize(size, size, { fit: "cover" })
    .png({ compressionLevel: 9 })
    .toBuffer();
  await write(name, buf);
  if (size === 192) {
    await writeAt(join(ANDROID_MIPMAP, "ic_launcher.png"), "android/ic_launcher.png", buf);
  }
}
await write(
  "icon-512.webp",
  await sharp(appIconSource).resize(512, 512, { fit: "cover" }).webp({ quality: 90 }).toBuffer(),
);

// Round Android launcher icon: circular #070C17 badge with the canonical mark.
const roundLauncher = await sharp({
  create: { width: 192, height: 192, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } },
})
  .composite([
    { input: Buffer.from('<svg width="192" height="192"><circle cx="96" cy="96" r="96" fill="#070C17"/></svg>') },
    { input: await sharp(markRaster).resize(130, 130).png().toBuffer(), left: 31, top: 31 },
  ])
  .png({ compressionLevel: 9 })
  .toBuffer();
await writeAt(join(ANDROID_MIPMAP, "ic_launcher_round.png"), "android/ic_launcher_round.png", roundLauncher);

// Small favicons (32px, 16px) use the dedicated small-size mark on the app icon tile.
const smallMarkRaster = await sharp(smallMarkSvgBuffer)
  .resize(348, 348, { fit: "contain" })
  .png()
  .toBuffer();
const smallIcon = await sharp({
  create: { width: 512, height: 512, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } },
})
  .composite([
    {
      input: Buffer.from(
        '<svg width="512" height="512"><rect width="512" height="512" rx="118" fill="#070C17"/></svg>',
      ),
    },
    { input: smallMarkRaster, left: 82, top: 82 },
  ])
  .png()
  .toBuffer();
for (const size of [32, 16]) {
  await write(
    `icon-${size}.png`,
    await sharp(smallIcon)
      .resize(size, size, { fit: "cover" })
      .png({ compressionLevel: 9 })
      .toBuffer(),
  );
}

// --- Wordmark (logo + "Levix") --------------------------------------------
const wordmark = await whiteToAlpha(join(SRC, "wordmark.png"));
const wordmarkTrimmed = await sharp(wordmark).trim({ threshold: 1 }).toBuffer();
await write(
  "wordmark.png",
  await sharp(wordmarkTrimmed).resize({ height: 160 }).png({ compressionLevel: 9 }).toBuffer(),
);
await write(
  "wordmark.webp",
  await sharp(wordmarkTrimmed).resize({ height: 160 }).webp({ quality: 92 }).toBuffer(),
);

// --- Mark raster fallbacks -------------------------------------------------
await write("mark.png", await sharp(markRaster).png({ compressionLevel: 9 }).toBuffer());
await write("mark.webp", await sharp(markRaster).webp({ quality: 92 }).toBuffer());

// --- Banner (README hero / GitHub social preview) --------------------------
const banner = join(SRC, "banner.png");
// JPEG, not PNG: it is a soft gradient, and the PNG of it was ~850 KB.
await write(
  "banner.jpg",
  await sharp(banner).resize({ width: 1280 }).jpeg({ quality: 88, mozjpeg: true }).toBuffer(),
);
await write(
  "banner.webp",
  await sharp(banner).resize({ width: 1280 }).webp({ quality: 88 }).toBuffer(),
);

console.log("\nBrand assets written to public/brand/");
