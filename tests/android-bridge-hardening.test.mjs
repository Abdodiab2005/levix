// Android bridge and share-surface guards from the security audit (Phase 2b,
// Group 1). Like the release-signing file, these are static source
// assertions plus semantic ports of the small pure Kotlin functions, so the
// Kotlin side stays honest without the Android SDK.

import { readFileSync } from "node:fs";
import { finish, ok, ROOT, section } from "./harness.mjs";

function join(...parts) {
  return parts.join("/");
}

const kotlin = (name) =>
  readFileSync(
    join(ROOT, "android", "app", "src", "main", "java", "net", "leviro", "levix", name),
    "utf8",
  );

const filePaths = readFileSync(
  join(ROOT, "android", "app", "src", "main", "res", "xml", "file_paths.xml"),
  "utf8",
);
const hostLogSrc = kotlin("HostLog.kt");
const crashSrc = kotlin("CrashSanitizer.kt");
const bridgeSrc = kotlin("PanelBridge.kt");
const mediaRepoSrc = kotlin(join("media", "MediaRepository.kt"));

section("the internal_logs FileProvider path cannot address filesDir (F-9bd0f0b5b1)");

ok(
  "internal_logs is narrowed to the logs/ sub-directory",
  /<files-path name="internal_logs" path="logs(?:\/)?" \/>/.test(filePaths),
);
ok(
  "the old filesDir-wide root is gone",
  !/<files-path name="internal_logs" path="\." \/>/.test(filePaths),
);
ok(
  "the internal host log is created inside that sub-directory",
  hostLogSrc.includes('private const val INTERNAL_DIR = "logs"') &&
    hostLogSrc.includes("File(app.filesDir, INTERNAL_DIR)") &&
    hostLogSrc.includes("val internalDir = internalLogDir(app)") &&
    hostLogSrc.includes("internalFile = File(internalDir, FILE_NAME)"),
);
ok(
  "no fallback still writes beside the database at the filesDir root",
  !hostLogSrc.includes("File(app.filesDir, FILE_NAME)"),
);
ok(
  "a legacy flat log migrates into logs/ on upgrade",
  /private fun migrateLegacyInternal\(/.test(hostLogSrc) &&
    hostLogSrc.includes("listOf(FILE_NAME, \"$FILE_NAME.1\")") &&
    /legacy\.renameTo\(fresh\)/.test(hostLogSrc),
);

section("purely alphabetic secrets are redacted too (F-a24871c88a)");

ok(
  "the pure-alpha threshold is defined",
  crashSrc.includes("PURE_ALPHA_SECRET_MIN = 32"),
);
ok(
  "the replacement checks both the token-charset and the length branches",
  /if \(value\.any \{ it\.isDigit\(\) \|\| it in "_-\/\+=" \}\) "<secret>"\n\s*else if \(value\.length >= PURE_ALPHA_SECRET_MIN\) "<secret>"/.test(
    crashSrc,
  ),
);

// Semantic port of the CrashSanitizer secret replacement: a run of token
// characters is redacted when it contains a digit or one of "_-/+="; a
// purely alphabetic run is redacted from PURE_ALPHA_SECRET_MIN chars up.
const PURE_ALPHA_SECRET_MIN = 32;
const secretRe = /[A-Za-z0-9_\-+/=]{24,}/g;
function redactSecrets(value) {
  return value.replace(secretRe, (match) => {
    if ([...match].some((ch) => /[0-9]/.test(ch) || "_-/+=".includes(ch))) return "<secret>";
    return match.length >= PURE_ALPHA_SECRET_MIN ? "<secret>" : match;
  });
}

ok(
  "a digit-free 32+ char alphabetic token is redacted",
  redactSecrets("k abcdefghijklmnopqrstuvwxyzabcdef end") === "k <secret> end",
);
ok(
  "an alphabetic token under the threshold survives",
  redactSecrets("k abcdefghijklmnopqrstuvwx end") === "k abcdefghijklmnopqrstuvwx end",
);
ok(
  "a mixed-charset 24-char token is still redacted",
  redactSecrets("id sk-FAKE9999KEY8888ZZZZ1234 done") === "id <secret> done",
);
ok(
  "ordinary camel-case identifiers survive (log fuel, not secrets)",
  redactSecrets("called OnScreenCaptureGuardListener") === "called OnScreenCaptureGuardListener",
);

section("hostLog() requires a panel session like clearHostLogs() (F-4f4e07077f)");

ok(
  "the shared session probe exists and checks the health endpoint",
  /private fun hasPanelSession\(\): Boolean = try \{[\s\S]*?\/dashboard\/api\/health[\s\S]*?optBoolean\("success"\)/.test(
    bridgeSrc,
  ),
);
{
  const hostLogBody = /fun hostLog\(maxLines: Int\): String \{([\s\S]*?)\n {4}\}/.exec(
    bridgeSrc,
  )?.[1] ?? "";
  ok("the hostLog() body exists", hostLogBody.length > 0);
  ok(
    "hostLog() refuses without a session before reading any lines",
    hostLogBody.includes('if (!hasPanelSession()) return ""') &&
      hostLogBody.indexOf("hasPanelSession()") < hostLogBody.indexOf("readRecentLines"),
  );
}
{
  const clearBody = /fun clearHostLogs\(\): String \{([\s\S]*?)\n {4}\}/.exec(bridgeSrc)?.[1] ?? "";
  ok(
    "clearHostLogs() now goes through the same probe",
    clearBody.includes("check(hasPanelSession())") &&
      !clearBody.includes("/dashboard/api/health"),
  );
}

section("saveExportFile() verifies the session and caps the payload (X-610008efa4)");

ok(
  "the payload cap is defined and used before decoding",
  bridgeSrc.includes("MAX_EXPORT_BASE64_CHARS = 8 * 1024 * 1024") &&
    bridgeSrc.includes("require(base64.length <= MAX_EXPORT_BASE64_CHARS)"),
);
{
  const body =
    /fun saveExportFile\(fileName: String, base64: String\): String \{([\s\S]*?)\n {4}\}/.exec(
      bridgeSrc,
    )?.[1] ?? "";
  const sessionAt = body.indexOf("hasPanelSession()");
  const capAt = body.indexOf("MAX_EXPORT_BASE64_CHARS");
  // The call site, not the comment that also mentions Base64.decode.
  const decodeAt = body.indexOf("Base64.decode(base64");
  ok(
    "session, then size cap, then decode — in that order",
    sessionAt >= 0 && capAt > sessionAt && decodeAt > capAt,
  );
  ok(
    "a dots-only export name cannot escape Downloads/Levix",
    body.includes(".trimStart('.')"),
  );
}

section("the saved-media display name cannot carry path segments (F-e699341f22)");

ok(
  "save() sanitizes the name through the shared helper",
  mediaRepoSrc.includes("sanitizeMediaFileName(item.displayName)"),
);
ok(
  "the helper strips segments, traversal dots and control characters",
  /internal fun sanitizeMediaFileName\(raw: String\): String \{[\s\S]*?substringAfterLast\('\/'\)[\s\S]*?\.replace\("\.\.", ""\)[\s\S]*?\.filter \{ it\.code >= 0x20 && it\.code != 0x7f \}[\s\S]*?ifBlank \{ "levix-media" \}/.test(
    mediaRepoSrc,
  ),
);

// Semantic port of sanitizeMediaFileName.
function sanitizeMediaFileName(raw) {
  let segment = raw.slice(raw.lastIndexOf("/") + 1);
  segment = segment.slice(segment.lastIndexOf("\\") + 1);
  const cleaned = segment
    .replaceAll("..", "")
    .split("")
    .filter((ch) => ch.codePointAt(0) >= 0x20 && ch.codePointAt(0) !== 0x7f)
    .join("")
    .trim();
  return cleaned || "levix-media";
}

ok(
  "a traversal name keeps only its last segment",
  sanitizeMediaFileName("../../etc/passwd") === "passwd" &&
    sanitizeMediaFileName("a/b\\..\\..\\report.pdf") === "report.pdf",
);
ok(
  "an all-dots name falls back to a neutral file name",
  sanitizeMediaFileName("..") === "levix-media" && sanitizeMediaFileName("") === "levix-media",
);
ok(
  "control characters and embedded traversal dots are stripped",
  sanitizeMediaFileName("ph\u0000oto.jpg") === "photo.jpg" &&
    sanitizeMediaFileName("x..y.png") === "xy.png",
);
ok(
  "an ordinary name passes through unchanged",
  sanitizeMediaFileName("IMG-2026-1223-WA0001.jpg") === "IMG-2026-1223-WA0001.jpg",
);

finish();
