// Release-signing and shareable-log guards from the security audit. These are
// static source assertions: the Gradle gate and the Kotlin log redaction need
// the Android SDK to run, so this file keeps the two sides honest by name.

import { readFileSync } from "node:fs";
import { finish, ok, ROOT, section } from "./harness.mjs";

const gradleSrc = readFileSync(join(ROOT, "android", "app", "build.gradle.kts"), "utf8");
const hostLogSrc = readFileSync(
  join(ROOT, "android", "app", "src", "main", "java", "net", "leviro", "levix", "HostLog.kt"),
  "utf8");
const indexSrc = readFileSync(join(ROOT, "src", "index.js"), "utf8");
const releaseYml = readFileSync(join(ROOT, ".github", "workflows", "release.yml"), "utf8");
const ciYml = readFileSync(join(ROOT, ".github", "workflows", "ci.yml"), "utf8");

function join(...parts) {
  return parts.join("/");
}

section("a release build cannot silently carry the debug signature (F-c88d25c8b7)");

ok(
  "the debug fallback is opt-in",
  gradleSrc.includes("allowDebugSigning") &&
    gradleSrc.includes("LEVIX_ALLOW_DEBUG_SIGNING") &&
    gradleSrc.includes("levixAllowDebugSigning"),
);
const gate =
  /if \(buildsRelease && !hasCustomKeystore\) \{([\s\S]*?)\n\}\n/.exec(gradleSrc)?.[1] ?? "";
ok("the gate fires on release tasks without an upload keystore", gate.length > 0);
ok(
  "it refuses unless the operator opted in",
  gate.includes("if (!allowDebugSigning)") && gate.includes("throw GradleException"),
);
ok(
  "the opt-in path still warns in the build output",
  gate.includes("logger.warn") && gate.includes("DEBUG keystore"),
);
ok(
  "the refusal names both ways out (keystore env, opt-in flag)",
  gate.includes("LEVIX_KEYSTORE_FILE") && gate.includes("LEVIX_ALLOW_DEBUG_SIGNING"),
);
ok(
  "CI still supplies the upload keystore, so the gate never fires there",
  releaseYml.includes("LEVIX_KEYSTORE_FILE=$HOME/.android/release.keystore") &&
    releaseYml.includes("refusing to ship a debug-signed release"),
);

{
  const step =
    /- name: Build Android release APKs and AAB \(debug key\)\n([\s\S]*?)\n {6}- name: /.exec(ciYml)?.[1] ?? "";
  ok("CI debug-key release step exists", step.includes("bundleRelease"));
  ok(
    "only that CI step opts in to debug signing",
    step.includes('LEVIX_ALLOW_DEBUG_SIGNING: "1"') &&
      ciYml.split("LEVIX_ALLOW_DEBUG_SIGNING").length === 2,
  );
  ok("release workflow never opts in", !releaseYml.includes("LEVIX_ALLOW_DEBUG_SIGNING"));
}

section("the host log redacts before either mirror is written (F-98be3d725c)");

ok(
  "append() runs CrashSanitizer before writing",
  /private fun append\(level: String, message: String\) \{[\s\S]*?CrashSanitizer\.text\(/.test(
    hostLogSrc,
  ),
);
ok(
  "the sanitizer gets the data and home roots",
  hostLogSrc.includes("CrashSanitizer.text(message, MAX_LINE_CHARS, redactDataDir, redactHome)"),
);
ok(
  "the roots are resolved at init",
  hostLogSrc.includes("HostState.dataDir(context).absolutePath") &&
    hostLogSrc.includes("System.getProperty(\"user.home\")"),
);
ok(
  "the sanitized line is what gets written, not the raw message",
  /val safe = CrashSanitizer\.text\([^)]*\)\n\s*val line = "\$\{timestamp\.format\(Date\(\)\)\} \$level \$safe\\n"/.test(
    hostLogSrc,
  ),
);

section("the first-run setup code never reaches the Android log (F-0296a1f00f)");

{
  // The first-run block must gate the code print behind the Android check,
  // the same precedent the terminal QR already uses.
  const firstRun = /if \(firstRun\) \{([\s\S]*?)\n {2}\}/.exec(indexSrc)?.[1] ?? "";
  ok("the first-run block exists", firstRun.length > 0);
  ok(
    "Android is detected before the code is printed",
    firstRun.includes("process.env.LEVIX_ANDROID === \"1\""),
  );
  const androidBranch =
    /if \(process\.env\.LEVIX_ANDROID === "1"\) \{([\s\S]*?)\} else \{/.exec(firstRun)?.[1] ?? "";
  ok(
    "the Android branch does not print the code",
    androidBranch.length > 0 && !androidBranch.includes("formatSetupCodeLine"),
  );
  ok(
    "the non-Android branch still prints it",
    firstRun.includes("formatSetupCodeLine()"),
  );
}

finish();
