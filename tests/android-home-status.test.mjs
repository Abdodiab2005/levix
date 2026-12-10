import { spawn } from "node:child_process";
import {
  copyFileSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { equal, finish, ok, section } from "./harness.mjs";

// Exercise the real Android entry point with a fresh, isolated account. An
// idle session emits no transition, but the home screen still needs its state.
const data = mkdtempSync(join(tmpdir(), "levix-android-home-"));
const boot = join(data, "boot.mjs");
copyFileSync(fileURLToPath(new URL("../android/host-boot.mjs", import.meta.url)), boot);
symlinkSync(fileURLToPath(new URL("../src", import.meta.url)), join(data, "src"), "dir");
const child = spawn(process.execPath, [boot], {
  env: { ...process.env, LEVIX_ANDROID: "1", LEVIX_DATA_DIR: data, LEVIX_OPEN_BROWSER: "0" },
  stdio: ["pipe", "pipe", "pipe"],
});
let output = "";
const closed = new Promise((resolve) => child.once("close", resolve));
try {
  const initial = await new Promise((resolve) => {
    const timer = setTimeout(() => resolve(false), 30_000);
    child.once("close", () => {
      clearTimeout(timer);
      resolve(false);
    });
    child.stdout.on("data", (chunk) => {
      output += chunk;
      // A backend without the stage still prints the same prefix; tokens 4
      // and 5 are simply empty.
      if (output.includes("whatsapp session idle|")) {
        clearTimeout(timer);
        resolve(true);
      }
    });
    child.stderr.resume();
  });
  ok("fresh Android engine reports authoritative idle state without pairing", initial);
  ok("initial WhatsApp state accompanies engine readiness", output.includes("Levix ready"));
  ok(
    "startup does not manufacture a connected state",
    !output.includes("whatsapp session connected|"),
  );
} finally {
  child.kill("SIGTERM");
  const killTimer = setTimeout(() => child.kill("SIGKILL"), 5_000);
  await closed;
  clearTimeout(killTimer);
  rmSync(data, { recursive: true, force: true });
}

// --- the line format -------------------------------------------------------
//
// host-boot.mjs starts Levix as soon as it is imported, so its one formatter is
// lifted out of the source into a throwaway module. That keeps the check on the
// code that actually prints the line instead of a copy of it.

section("the session line carries the stage without moving the first three tokens");

const source = readFileSync(
  fileURLToPath(new URL("../android/host-boot.mjs", import.meta.url)),
  "utf8",
);
const formatter = /function sessionLine\(payload\) \{[\s\S]*?\n\}/.exec(source)?.[0];
ok("host-boot.mjs exposes the one line formatter", Boolean(formatter));

const helperDir = mkdtempSync(join(tmpdir(), "levix-session-line-"));
let sessionLine = () => "";
try {
  if (formatter) {
    const helper = join(helperDir, "session-line.mjs");
    writeFileSync(helper, `${formatter}\nexport { sessionLine };\n`);
    ({ sessionLine } = await import(pathToFileURL(helper).href));
  }

  // Kotlin `split("|", limit = 5)` transcription: split on at most `limit - 1`
  // separators; the last element keeps everything after, `|`s included.
  // (JavaScript's `split("|", 5)` would drop the remainder instead.)
  function kotlinSplit(str, limit) {
    const parts = [];
    let rest = str;
    while (parts.length < limit - 1) {
      const at = rest.indexOf("|");
      if (at === -1) break;
      parts.push(rest.slice(0, at));
      rest = rest.slice(at + 1);
    }
    parts.push(rest);
    return parts;
  }

  // Transcribed from NodeRuntime.kt `parseWhatsAppSessionLine`. Kotlin
  // `split("|", limit = 5)` keeps everything after the fourth `|` in the fifth
  // element. State and reason
  // keep today's reading; stage and pairing method are trimmed, blank is null,
  // and unknown optional tokens are null. The producer emits five tokens with
  // every `|` flattened out of `reason`; a sixth-token case is defence against
  // a future field, not a feature of the wire format.
  const knownWhatsAppStages = new Set([
    "idle",
    "starting",
    "awaiting_qr",
    "requesting_code",
    "awaiting_code",
    "linking",
    "initializing",
    "ready",
    "reconnecting",
    "paused",
    "disconnected",
    "retry_exhausted",
    "logged_out",
    "error",
    "consent_required",
  ]);
  const knownWhatsAppPairingMethods = new Set(["qr", "pairing"]);
  function knownOptional(value, allowed) {
    return value != null && allowed.has(value) ? value : null;
  }

  function parse(line) {
    const data = line.replace(/^whatsapp session /, "");
    const parts = kotlinSplit(data, 5);
    const today = (value) => (value == null || value.trim() === "" ? null : value);
    const optional = (value) => (value == null || value.trim() === "" ? null : value.trim());
    return {
      tokens: parts,
      state: today(parts[0]),
      code: parts[1] == null || parts[1].trim() === "" ? null : Number.parseInt(parts[1], 10),
      reason: today(parts[2]),
      stage: knownOptional(optional(parts[3]), knownWhatsAppStages),
      pairingMethod: knownOptional(optional(parts[4]), knownWhatsAppPairingMethods),
    };
  }

  const five = parse(
    sessionLine({
      state: "waiting_for_qr",
      lastDisconnect: { statusCode: 515, reason: "restart required" },
      stage: "awaiting_code",
      pairingMethod: "pairing",
    }),
  );
  equal("5-token line keeps the state", five.state, "waiting_for_qr");
  equal("5-token line keeps the numeric disconnect code", five.code, 515);
  equal("5-token line keeps the reason", five.reason, "restart required");
  equal("5-token line names the stage", five.stage, "awaiting_code");
  equal("5-token line names the pairing method", five.pairingMethod, "pairing");
  equal("5-token line has exactly five tokens", five.tokens.length, 5);
  equal(
    "Kotlin-semantics pin: split(\"|\", limit = 5) keeps everything after the fourth in element five, not a wire-format feature",
    JSON.stringify(kotlinSplit("a|b|c|d|e|f", 5)),
    JSON.stringify(["a", "b", "c", "d", "e|f"]),
  );

  const legacy = parse("whatsapp session idle|440|refused");
  equal("3-token line keeps the state", legacy.state, "idle");
  equal("3-token line keeps the code", legacy.code, 440);
  equal("3-token line keeps the reason", legacy.reason, "refused");
  equal("3-token line has no stage", legacy.stage, null);
  equal("3-token line has no pairing method", legacy.pairingMethod, null);

  const absent = parse(sessionLine({ state: "idle" }));
  equal("a payload without a stage prints an empty token", absent.tokens[3], "");
  equal("an absent stage is null", absent.stage, null);
  equal("an absent pairing method is null", absent.pairingMethod, null);

  const piped = parse(
    sessionLine({
      state: "disconnected",
      lastDisconnect: { statusCode: 500, reason: "closed|by|peer" },
      stage: "reconnecting",
      pairingMethod: "qr",
    }),
  );
  ok("the printed reason holds no field separator", !piped.tokens[2].includes("|"));
  equal("a literal pipe in the reason cannot become a stage", piped.stage, "reconnecting");
  equal(
    "a pipe in a legacy three-token reason cannot become a stage",
    parse("whatsapp session idle|440|conflict | replaced").stage,
    null,
  );
  equal("the reason text survives with its pipes flattened", piped.reason, "closed by peer");

  const empty = parse(sessionLine({ state: "idle", stage: "", pairingMethod: "" }));
  equal("an empty stage prints an empty token", empty.tokens[3], "");
  equal("an empty stage is null, not the empty string", empty.stage, null);
  ok("the stage is never the empty string", empty.stage !== "");
  equal("an empty pairing method is null", empty.pairingMethod, null);
} finally {
  rmSync(helperDir, { recursive: true, force: true });
}

finish();
