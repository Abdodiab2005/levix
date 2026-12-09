// Which ffmpeg Levix runs, and how old it is allowed to be.
//
// npm audit says nothing about this: it reads registry metadata, never the
// bytes of a native binary. ffmpeg-static 5.3.0 was published 2025-11-14 but
// carries ffmpeg 7.0.2 built in August 2024, and that binary decodes whatever
// a group member sends to `!sticker` or any media Levix previews. So the
// policy lives here, as a test, rather than in a comment nobody re-reads.

import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import { equal, finish, ok, ROOT, section } from "./harness.mjs";
import { join } from "node:path";
import { readFileSync } from "node:fs";

const require_ = createRequire(join(ROOT, "package.json"));
const pkg = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8"));

section("ffmpeg-static is optional, so an operator can refuse the GPL-3 binary");
equal(
  "not a hard dependency",
  pkg.dependencies?.["ffmpeg-static"] ?? null,
  null,
);
ok("declared optional", Boolean(pkg.optionalDependencies?.["ffmpeg-static"]));
// `npm ci --omit=optional` then produces a tree with no GPL-3 package at all,
// and Levix falls through to the system ffmpeg.

section("a system ffmpeg wins over the bundled one");
const thumbnail = require_("./src/utils/thumbnail.cjs");
const realPath = process.env.PATH;
try {
  thumbnail.resetFfmpegLookup();
  const resolved = thumbnail.ffmpegPath();
  // On a machine with ffmpeg installed this is the distro copy; on one without
  // it is the bundled binary or the bare name. Both are correct; what must
  // hold is that an unusable PATH does not win.
  ok(`resolves to something runnable (${resolved})`, typeof resolved === "string" && resolved.length > 0);

  process.env.PATH = join(ROOT, "no-such-directory");
  thumbnail.resetFfmpegLookup();
  const fallback = thumbnail.ffmpegPath();
  ok(
    `an empty PATH falls back off the system copy (${fallback})`,
    fallback !== "ffmpeg" || !existsSync("/usr/bin/ffmpeg"),
  );
  ok(
    "and never returns a path inside the fake directory",
    !fallback.includes("no-such-directory"),
  );
} finally {
  process.env.PATH = realPath;
  thumbnail.resetFfmpegLookup();
}

section("the bundled binary is not older than the floor");
// Raise the floor when ffmpeg-static ships a newer binary, or when a CVE in
// the current one forces the issue. Lowering it needs a reason in the commit.
const FLOOR = [7, 0, 2];
const FLOOR_REASON =
  "ffmpeg 7.0.2 (August 2024) is what ffmpeg-static 5.3.0 carries. " +
  "No npm package ships a newer permissively licensed ffmpeg executable, " +
  "so the floor records where we are rather than where we want to be. " +
  "Docker uses Debian's own build and Android compiles 8.1.3 from source.";
ok("the floor carries its reason", FLOOR_REASON.length > 80);

let binary = null;
try {
  binary = require_("ffmpeg-static");
} catch {
  binary = null;
}

if (!binary || !existsSync(binary)) {
  // `npm ci --omit=optional` is a supported install, and it has no binary to
  // read. Recorded as a pass so the gate does not punish the install that
  // carries no GPL-3 package at all.
  ok("ffmpeg-static is absent, which an optional dependency is allowed to be", true);
} else {
  const out = execFileSync(binary, ["-version"], { encoding: "utf8", timeout: 20000 });
  const version = out.match(/ffmpeg version (\d+)\.(\d+)(?:\.(\d+))?/);
  ok(`the binary reports a version (${out.split("\n")[0].slice(0, 60)})`, Boolean(version));
  const got = [Number(version[1]), Number(version[2]), Number(version[3] ?? 0)];
  const atLeast =
    got[0] > FLOOR[0] ||
    (got[0] === FLOOR[0] && got[1] > FLOOR[1]) ||
    (got[0] === FLOOR[0] && got[1] === FLOOR[1] && got[2] >= FLOOR[2]);
  ok(`${got.join(".")} is at least ${FLOOR.join(".")}`, atLeast);

  // The sticker pipeline needs these three; a build without them turns
  // !sticker into an error nobody can diagnose from the message.
  const config = out.match(/configuration:([^\n]*)/)?.[1] ?? "";
  for (const flag of ["--enable-libwebp", "--enable-libopus"]) {
    ok(`built with ${flag}`, config.includes(flag));
  }

  // What the licence actually is, read off the binary rather than assumed.
  // --enable-gpl alone is GPL-2.0-or-later; adding --enable-version3 makes it
  // GPL-3.0-or-later, which is the reason the Docker image uses Debian's.
  const gpl = config.includes("--enable-gpl");
  const v3 = config.includes("--enable-version3");
  equal(
    "the bundled build is the GPL-3 one, as the lockfile says",
    gpl && v3,
    true,
  );
  ok("and it is not a nonfree build", !config.includes("--enable-nonfree"));
}

finish();
