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

import { readFileSync } from "node:fs";
import { equal, finish, ok, ROOT, section } from "./harness.mjs";
import { join } from "node:path";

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
const EXCEPTIONS = {
  "ffmpeg-static":
    "GPL-3.0-or-later. A separate executable, run with spawn and never linked " +
    "into the process, which is mere aggregation. Removed from the Docker " +
    "image, which installs Debian's own ffmpeg instead, and absent from the " +
    "SEA, which uses the host's. The Android build compiles its own ffmpeg " +
    "without --enable-gpl.",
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
  "parse-cache-control": "BSD-3-Clause in LICENSE, with no license field in package.json.",
  "qrcode-terminal": "Apache-2.0 in LICENSE, written as 'Apache 2.0' in package.json.",
};

function LIBVIPS() {
  return (
    "LGPL-3.0-or-later. libvips as its own shared library, loaded by sharp " +
    "(Apache-2.0) at runtime, which is the use LGPL permits. Required: " +
    "`!group setpp` calls Baileys' updateProfilePicture, which resizes " +
    "through generateProfilePicture and needs sharp or jimp."
  );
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
  if (Object.hasOwn(EXCEPTIONS, pkg.name)) continue;
  offenders.push(`${pkg.name}@${pkg.version ?? "?"} :: ${license ?? "no license field"}`);
}
equal(
  `no unreviewed licence ships (${offenders.join(" | ")})`,
  offenders.length,
  0,
);

section("no copyleft arrives without a recorded reason");
// Named separately from the check above, because these are the licences that
// would change what Levix may distribute rather than merely being unfamiliar.
const COPYLEFT = /\b(A?GPL|LGPL|SSPL|OSL|EUPL|CDDL|EPL)\b/i;
const copyleft = packages.filter((pkg) => COPYLEFT.test(String(pkg.license ?? "")));
ok(`copyleft packages are present and accounted for (${copyleft.length})`, copyleft.length > 0);
for (const pkg of copyleft) {
  ok(
    `${pkg.name} has a recorded reason`,
    Object.hasOwn(EXCEPTIONS, pkg.name) && EXCEPTIONS[pkg.name].length > 40,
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
ok(
  "and they point somewhere a source request can be answered",
  notices.includes("github.com/libvips/libvips") && notices.includes("git.ffmpeg.org"),
);

section("packages with no SPDX identifier are written down");
// npm reports these as unknown. An automated scan cannot classify them, so
// the notices carry what the licence text actually says.
for (const pkg of packages.filter((entry) => !entry.license)) {
  ok(`${pkg.name} has its licence recorded in the notices`, notices.includes(pkg.name));
}
ok(
  "qrcode-terminal's non-SPDX string is recorded too",
  notices.includes("qrcode-terminal"),
);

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
const seaBuild = readFileSync(join(ROOT, "scripts", "build-sea.mjs"), "utf8");
ok("the SEA inlines it as an asset", seaBuild.includes("THIRD-PARTY-NOTICES.md"));

section("an exception that no longer applies is removed");
const names = new Set(packages.map((pkg) => pkg.name));
for (const name of Object.keys(EXCEPTIONS)) {
  ok(`${name} is still in the tree`, names.has(name));
}

finish();
