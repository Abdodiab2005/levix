// Every package that can ship must carry a licence this project can ship.
//
// Levix is MIT and distributes its tree in four artifacts (npm tarball, SEA
// executable, Docker image, Android APK/AAB), so a copyleft dependency is a
// release question, not a detail. libsignal was GPL-3.0 at 6.0.1 and sat
// inside those artifacts unnoticed until Baileys 7.1.0 rewrote it as MIT
// 7.0.1. This file is what makes the next one announce itself.
//
// The set checked is every package the lockfile does not mark `dev: true`.
// That is a superset of any one platform's `npm ci --omit=dev`: 290 entries
// here against 265 installed on linux x64, the difference being optional
// packages for other platforms. The superset is the right basis, because a
// copyleft package that ships only on Windows still ships.
//
// `devOptional` counts as production on purpose: npm keeps such a package
// under `--omit=dev` when a non-dev path reaches it. sharp is the live
// example. Levix declares it as a devDependency for
// scripts/build-brand-assets.mjs, and Baileys declares it as an optional
// peerDependency, so it lands in a production install and its libvips
// binary comes with it.

import { spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { equal, finish, ok, ROOT, section } from "./harness.mjs";

const lock = JSON.parse(readFileSync(join(ROOT, "package-lock.json"), "utf8"));

// Permissive, and compatible with shipping inside an MIT artifact.
const ALLOWED = new Set([
  "0BSD",
  "Apache-2.0",
  "BSD-2-Clause",
  "BSD-3-Clause",
  "BlueOak-1.0.0",
  "CC0-1.0",
  "ISC",
  "MIT",
  "MIT-0",
  "MPL-2.0",
  "Python-2.0",
  "Unlicense",
]);

// A package whose licence is outside that set ships only with a reason
// recorded here. Each one is a deliberate decision, not an oversight.
// Each entry binds a package to **the licence string that was reviewed**.
// Keying on the name alone would let a package relicense itself into the tree:
// if qrcode-terminal published a proprietary licence tomorrow, a name-only
// exception would wave it through on the strength of an Apache-2.0 review.
// Found by an adversarial review of this branch.
const EXCEPTIONS = {
  "ffmpeg-static": reviewed(
    "GPL-3.0-or-later",
    "GPL-3.0-or-later. A separate executable, run with spawn and never linked " +
      "into the process, which is mere aggregation. Removed from the Docker " +
      "image, which installs Debian's own ffmpeg instead, and absent from the " +
      "SEA, which uses the host's. The Android build compiles its own ffmpeg " +
      "without --enable-gpl.",
  ),
  "@img/sharp-libvips-darwin-arm64": LIBVIPS(),
  "@img/sharp-libvips-darwin-x64": LIBVIPS(),
  "@img/sharp-libvips-linux-arm": LIBVIPS(),
  "@img/sharp-libvips-linux-arm64": LIBVIPS(),
  "@img/sharp-libvips-linux-ppc64": LIBVIPS(),
  "@img/sharp-libvips-linux-riscv64": LIBVIPS(),
  "@img/sharp-libvips-linux-s390x": LIBVIPS(),
  "@img/sharp-libvips-linux-x64": LIBVIPS(),
  "@img/sharp-libvips-linuxmusl-arm64": LIBVIPS(),
  "@img/sharp-libvips-linuxmusl-x64": LIBVIPS(),
  "@img/sharp-win32-arm64": LIBVIPS(),
  "@img/sharp-win32-ia32": LIBVIPS(),
  "@img/sharp-win32-x64": LIBVIPS(),
  "@img/sharp-wasm32": LIBVIPS(),
  // No SPDX string in the manifest; the licence file says what it is.
  // `null` is the reviewed value for both, because both use the deprecated
  // `licenses: [{type}]` array that npm's lockfile ignores, so the lockfile
  // genuinely carries no licence for them. A package that starts declaring a
  // `license` string has changed something and comes back for review.
  "parse-cache-control": reviewed(
    null,
    "No `license` field; the deprecated `licenses` array says 'BSD' and the " +
      "LICENSE file is BSD-3-Clause (Walmart). Permissive, no source offer needed.",
  ),
  "qrcode-terminal": reviewed(
    null,
    "No `license` field; the deprecated `licenses` array says 'Apache 2.0' " +
      "and the LICENSE file is the full Apache License 2.0. Permissive.",
  ),
};

// The windows and wasm variants declare a combined string, so each accepted
// spelling is listed rather than matched loosely.
function LIBVIPS() {
  return reviewed(
    [
      "LGPL-3.0-or-later",
      "Apache-2.0 AND LGPL-3.0-or-later",
      "Apache-2.0 AND LGPL-3.0-or-later AND MIT",
    ],
    "LGPL-3.0-or-later. libvips as its own shared library, loaded by sharp " +
      "(Apache-2.0) at runtime, which is the use LGPL permits. Required: " +
      "`!group setpp` calls Baileys' updateProfilePicture, which resizes " +
      "through generateProfilePicture and needs sharp or jimp.",
  );
}

/** An exception is a reviewed licence plus the reason it ships. */
function reviewed(licence, reason) {
  return { licences: Array.isArray(licence) ? licence : [licence], reason };
}

function shippablePackages() {
  const out = [];
  for (const [path, entry] of Object.entries(lock.packages)) {
    if (!path.startsWith("node_modules/")) continue;
    if (entry.dev === true) continue;
    const name = path.replace(/^node_modules\//, "").replace(/.*node_modules\//, "");
    out.push({ name, path, license: entry.license, version: entry.version });
  }
  return out;
}

section("every shippable package carries a licence this project can ship");
const packages = shippablePackages();
ok(`the lockfile lists shippable packages (${packages.length})`, packages.length > 100);

const offenders = [];
for (const pkg of packages) {
  const license = pkg.license;
  if (license && ALLOWED.has(license)) continue;
  const exception = EXCEPTIONS[pkg.name];
  if (exception && exception.licences.includes(license ?? null)) continue;
  if (exception) {
    offenders.push(
      `${pkg.name}@${pkg.version ?? "?"} :: relicensed to ${license ?? "no license field"}, ` +
        `reviewed as ${exception.licences.map((l) => l ?? "no license field").join(" or ")}`,
    );
    continue;
  }
  offenders.push(`${pkg.name}@${pkg.version ?? "?"} :: ${license ?? "no license field"}`);
}
equal(`no unreviewed licence ships (${offenders.join(" | ")})`, offenders.length, 0);

section("no copyleft arrives without a recorded reason");
// Named separately from the check above, because these are the licences that
// would change what Levix may distribute rather than merely being unfamiliar.
const COPYLEFT = /\b(A?GPL|LGPL|SSPL|OSL|EUPL|CDDL|EPL)\b/i;
const copyleft = packages.filter((pkg) => COPYLEFT.test(String(pkg.license ?? "")));
ok(`copyleft packages are present and accounted for (${copyleft.length})`, copyleft.length > 0);
for (const pkg of copyleft) {
  ok(
    `${pkg.name} has a recorded reason`,
    Object.hasOwn(EXCEPTIONS, pkg.name) && EXCEPTIONS[pkg.name].reason.length > 40,
  );
}
// The one that must never come back without a decision.
const gpl3 = copyleft.filter((pkg) => /^GPL-3/.test(String(pkg.license)));
equal(
  `only ffmpeg-static is GPL-3 (${gpl3.map((p) => p.name).join(",")})`,
  gpl3.map((pkg) => pkg.name).join(","),
  "ffmpeg-static",
);

section("libsignal is the MIT one");
const libsignal = packages.filter((pkg) => pkg.name === "libsignal");
equal("libsignal ships once", libsignal.length, 1);
equal("libsignal is MIT", libsignal[0].license, "MIT");
ok(
  `libsignal is 7.x or later, where the rewrite relicensed it (${libsignal[0].version})`,
  Number.parseInt(String(libsignal[0].version), 10) >= 7,
);

section("THIRD-PARTY-NOTICES.md names every copyleft package");
// The notices file is the LGPL's and GPL's "give them a notice" obligation.
// A copyleft package that enters the tree without an entry there is a
// distribution problem, not a paperwork one, so it fails here.
const notices = readFileSync(join(ROOT, "THIRD-PARTY-NOTICES.md"), "utf8");
for (const pkg of copyleft) {
  // Platform variants are named by their shared prefix, which is how anyone
  // reading the file would write it.
  const stem = pkg.name.replace(/-(darwin|linux|linuxmusl|win32|wasm32)[-\w]*$/, "");
  ok(`${pkg.name} is covered (as ${stem})`, notices.includes(stem));
}
// And the obligations themselves, not just the names.
for (const phrase of ["LGPL", "GPL-3.0-or-later", "GPL-2.0-or-later", "Source"]) {
  ok(`the notices state ${phrase}`, notices.includes(phrase));
}
// Full URLs rather than bare hostnames. A bare `includes("git.ffmpeg.org")`
// is the shape of a host check, so CodeQL reported it as
// js/incomplete-url-substring-sanitization (high). Nothing here sanitizes a
// URL: `notices` is this repository's own file and the assertion is that the
// document names a source. Matching the whole URL says that more precisely
// and leaves no pattern to misread.
for (const source of ["https://github.com/libvips/libvips", "https://git.ffmpeg.org/ffmpeg.git"]) {
  ok(`the notices point at ${source} for source`, notices.includes(source));
}

section("packages with no SPDX identifier are written down");
// npm reports these as unknown. An automated scan cannot classify them, so
// the notices carry what the licence text actually says.
for (const pkg of packages.filter((entry) => !entry.license)) {
  ok(`${pkg.name} has its licence recorded in the notices`, notices.includes(pkg.name));
}
ok("qrcode-terminal's non-SPDX string is recorded too", notices.includes("qrcode-terminal"));

section("every artifact delivers the notices");
// A notice nobody receives satisfies nothing. Each packaging path has to
// carry the file, and each is checked where that path is defined.
const manifest = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8"));
ok(
  "the npm tarball lists it in files[]",
  (manifest.files ?? []).includes("THIRD-PARTY-NOTICES.md"),
);
const dockerfile = readFileSync(join(ROOT, "Dockerfile"), "utf8");
ok("the Docker image copies it", dockerfile.includes("THIRD-PARTY-NOTICES.md"));
// A COPY is not enough: `.dockerignore` excludes `*.md`, so without an
// explicit exception the file is absent from the build context and the image
// fails to build at all. That is how CI found this, and the check is here so
// the next notice-carrying COPY does not repeat it.
const dockerignore = readFileSync(join(ROOT, ".dockerignore"), "utf8")
  .split("\n")
  .map((line) => line.trim());
ok(
  "and the build context is allowed to carry it",
  dockerignore.includes("!THIRD-PARTY-NOTICES.md"),
);
const seaBuild = readFileSync(join(ROOT, "scripts", "build-sea.mjs"), "utf8");
ok("the SEA inlines it as an asset", seaBuild.includes("THIRD-PARTY-NOTICES.md"));
// The APK was the one this check was written without, and it was the one
// missing the file. Four artifacts means four.
const androidStage = readFileSync(join(ROOT, "android", "scripts", "stage-levix-app.sh"), "utf8");
ok("the Android stage copies it", androidStage.includes("THIRD-PARTY-NOTICES.md"));

section("Android native runtime licence texts are staged and guarded");
const require = createRequire(import.meta.url);
const { NATIVE_LICENSE_FILES } = require("../src/config/native-licenses.cjs");
const archivePy = readFileSync(join(ROOT, "android", "scripts", "node-runtime-archive.py"), "utf8");
const fetchScript = readFileSync(join(ROOT, "android", "scripts", "fetch-node-android.sh"), "utf8");
const gradleKts = readFileSync(join(ROOT, "android", "app", "build.gradle.kts"), "utf8");
const gitignore = readFileSync(join(ROOT, ".gitignore"), "utf8");

const archiveLicensePaths = [...archivePy.matchAll(/"path":\s*"licenses\/([^"]+)"/g)].map(
  (match) => match[1],
);
const expectedNativeLicenses = ["README.md", ...archiveLicensePaths].sort();
equal(
  "native-licenses.cjs matches README.md plus all 7 archive licence files",
  [...NATIVE_LICENSE_FILES].sort().join("\n"),
  expectedNativeLicenses.join("\n"),
);
equal("there are 8 native runtime licence files", NATIVE_LICENSE_FILES.length, 8);
ok(
  "fetch-node-android.sh extracts licences from the pinned runtime archive",
  fetchScript.includes('"$SCRIPTS/node-runtime-archive.py" extract-licenses'),
);
for (const file of NATIVE_LICENSE_FILES) {
  ok(`fetch-node-android.sh checks ${file}`, fetchScript.includes(file));
  ok(`stage-levix-app.sh checks ${file}`, androidStage.includes(file));
  ok(`build.gradle.kts checks ${file}`, gradleKts.includes(`"${file}"`));
}
ok(
  "THIRD-PARTY-NOTICES.md documents assets/native-licenses/",
  notices.includes("assets/native-licenses/") && notices.includes("native-licenses/"),
);
ok(
  ".gitignore ignores staged android/app/src/main/assets/native-licenses/",
  gitignore.includes("android/app/src/main/assets/native-licenses/"),
);

const haveShellAndZip =
  spawnSync("bash", ["--version"], { stdio: "ignore" }).status === 0 &&
  spawnSync("zip", ["-v"], { stdio: "ignore" }).status === 0;
if (!haveShellAndZip) {
  console.log("    (bash or zip not on PATH — skipping the stage-levix-app.sh guard run)");
} else {
  const stageScript = join(ROOT, "android", "scripts", "stage-levix-app.sh");
  const zipTree = join(ROOT, "android", "scripts", "zip-tree.mjs");
  const tmp = mkdtempSync(join(tmpdir(), "levix-native-licenses-"));
  try {
    const assetsDir = join(tmp, "assets");
    const stageDir = join(tmp, "stage");
    const zipPath = join(tmp, "levix-app.zip");
    mkdirSync(join(assetsDir, "native-licenses"), { recursive: true });
    mkdirSync(join(stageDir, "native-licenses"), { recursive: true });
    for (const file of NATIVE_LICENSE_FILES) {
      writeFileSync(join(assetsDir, "native-licenses", file), `text for ${file}\n`);
      writeFileSync(join(stageDir, "native-licenses", file), `text for ${file}\n`);
    }
    const packed = spawnSync(process.execPath, [zipTree, stageDir, zipPath], { encoding: "utf8" });
    equal("fixture zip builds", packed.status, 0);

    const check = (zipFile = zipPath) =>
      spawnSync("bash", [stageScript, "--check-native-licenses", assetsDir, zipFile], {
        encoding: "utf8",
      });

    const full = check();
    equal("guard passes when all 8 native licences are staged", full.status, 0);

    // 1. Missing from top-level assets/native-licenses/
    const missingAsset = "openssl-3.6.5-LICENSE.txt";
    unlinkSync(join(assetsDir, "native-licenses", missingAsset));
    const missAssetRun = check();
    equal("guard fails when a native licence is missing from assets", missAssetRun.status, 1);
    ok(
      "missing asset failure names the missing file",
      missAssetRun.stderr.includes(missingAsset),
      missAssetRun.stderr.trim(),
    );
    writeFileSync(join(assetsDir, "native-licenses", missingAsset), `text for ${missingAsset}\n`);

    // 2. Empty file in assets/native-licenses/
    const emptyAsset = "icu-78.3-LICENSE";
    writeFileSync(join(assetsDir, "native-licenses", emptyAsset), "");
    const emptyRun = check();
    equal("guard fails when a staged native licence is empty", emptyRun.status, 1);
    writeFileSync(join(assetsDir, "native-licenses", emptyAsset), `text for ${emptyAsset}\n`);

    // 3. Symlink in assets/native-licenses/
    const linkAsset = "zlib-1.3.2-LICENSE";
    unlinkSync(join(assetsDir, "native-licenses", linkAsset));
    symlinkSync(
      join(assetsDir, "native-licenses", "README.md"),
      join(assetsDir, "native-licenses", linkAsset),
    );
    const linkRun = check();
    equal("guard fails when a staged native licence is a symlink", linkRun.status, 1);
    unlinkSync(join(assetsDir, "native-licenses", linkAsset));
    writeFileSync(join(assetsDir, "native-licenses", linkAsset), `text for ${linkAsset}\n`);

    // 4. Missing from levix-app.zip
    const missingZip = "libcxx-llvm-9f872551-LICENSE.TXT";
    unlinkSync(join(stageDir, "native-licenses", missingZip));
    const badZipPath = join(tmp, "levix-app-missing.zip");
    const repacked = spawnSync(process.execPath, [zipTree, stageDir, badZipPath], {
      encoding: "utf8",
    });
    equal("incomplete fixture zip builds", repacked.status, 0);
    const missZipRun = check(badZipPath);
    equal("guard fails when a native licence is missing from levix-app.zip", missZipRun.status, 1);
    ok(
      "missing zip failure names the missing file",
      missZipRun.stderr.includes(missingZip),
      missZipRun.stderr.trim(),
    );
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

section("an exception that no longer applies is removed");
const names = new Set(packages.map((pkg) => pkg.name));
for (const name of Object.keys(EXCEPTIONS)) {
  ok(`${name} is still in the tree`, names.has(name));
}

finish();
