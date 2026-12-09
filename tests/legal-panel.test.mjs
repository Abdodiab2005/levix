import { mkdirSync, mkdtempSync, readFileSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  equal,
  finish,
  httpClient,
  ok,
  ROOT,
  section,
  startServer,
  useTempDataDir,
} from "./harness.mjs";

const dataDir = useTempDataDir("levix-legal-panel");
const require = createRequire(import.meta.url);
const { documentFor, LINKS } = require("../src/legal/terms.cjs");
const { NATIVE_LICENSE_FILES } = require("../src/config/native-licenses.cjs");
const server = await startServer({ dataDir, trust: "", routes: true });
const http = httpClient(server.base);
const expected = documentFor("en");
const valid = { version: expected.version, sha256: expected.sha256, locale: "en" };

function acceptanceRow() {
  const db = new DatabaseSync(join(dataDir, "levix.db"), { readOnly: true });
  try {
    const row = db.prepare("SELECT value FROM bot_settings WHERE key = ?").get("legal:acceptance");
    return row ? JSON.parse(row.value) : null;
  } finally {
    db.close();
  }
}

try {
  section("panel authentication and origin checks");
  let res = await http.call("/dashboard/api/legal/terms");
  equal("GET requires login", res.status, 401);
  res = await http.call("/dashboard/api/legal/notices");
  equal("GET notices requires login", res.status, 401);
  res = await http.call("/dashboard/api/legal/native-licenses");
  equal("GET native-licenses requires login", res.status, 401);
  res = await http.json("/dashboard/api/legal/accept", valid);
  equal("POST requires login", res.status, 401);

  res = await http.form("/setup", { password: "a-good-password", confirm: "a-good-password" });
  equal("setup signs in", res.status, 303);

  for (const origin of ["https://foreign.example", "null"]) {
    res = await http.call("/dashboard/api/legal/accept", {
      method: "POST",
      headers: { origin, "content-type": "application/json" },
      body: JSON.stringify(valid),
    });
    equal(`${origin} is refused`, res.status, 403);
  }
  equal("origin refusals wrote nothing", acceptanceRow(), null);

  section("document and locale fallback");
  res = await http.call("/dashboard/api/legal/terms?locale=en");
  equal("GET succeeds", res.status, 200);
  const english = await res.json();
  equal("English locale", english.locale, "en");
  equal("requested locale", english.requestedLocale, "en");
  equal("English hash", english.sha256, expected.sha256);
  equal("English Terms", JSON.stringify(english.terms), JSON.stringify(expected.document.terms));
  equal(
    "English Privacy",
    JSON.stringify(english.privacy),
    JSON.stringify(expected.document.privacy),
  );
  equal("links are code owned", JSON.stringify(english.links), JSON.stringify(LINKS));
  equal("consent starts invalid", english.consent.ok, false);
  equal("nothing accepted yet", english.consent.accepted, null);

  res = await http.call("/dashboard/api/legal/terms?locale=xx");
  const fallback = await res.json();
  equal("unknown locale falls back", fallback.locale, "en");
  equal("unknown request is reported", fallback.requestedLocale, "xx");

  section("acceptance validates current bytes");
  res = await http.json("/dashboard/api/legal/accept", { ...valid, sha256: "0".repeat(64) });
  equal("wrong hash is conflict", res.status, 409);
  const changed = await res.json();
  equal("conflict code", changed.code, "TERMS_CHANGED");
  equal("conflict returns current hash", changed.sha256, expected.sha256);
  equal(
    "conflict returns current Terms",
    JSON.stringify(changed.terms),
    JSON.stringify(expected.document.terms),
  );
  equal("wrong hash wrote nothing", acceptanceRow(), null);

  res = await http.json("/dashboard/api/legal/accept", { version: valid.version, locale: "en" });
  equal("missing hash is bad request", res.status, 400);
  res = await http.json("/dashboard/api/legal/accept", { ...valid, locale: "xx" });
  equal("unknown locale is bad request", res.status, 400);

  res = await http.json("/dashboard/api/legal/accept", valid);
  equal("current document is accepted", res.status, 200);
  const accepted = await res.json();
  equal("success is reported", accepted.success, true);
  ok("session state is returned", accepted.session && typeof accepted.session.state === "string");
  const stored = acceptanceRow();
  equal("stored channel is panel", stored.via, "panel");
  equal("stored hash is current", stored.sha256, expected.sha256);

  res = await http.call("/dashboard/api/legal/terms?locale=en");
  const after = await res.json();
  equal("consent is valid", after.consent.ok, true);
  equal("accepted version is returned", after.consent.accepted.termsVersion, expected.version);
  ok("GET does not expose via", !("via" in after.consent.accepted));

  section("third-party notices");
  res = await http.call("/dashboard/api/legal/notices");
  equal("GET notices succeeds", res.status, 200);
  const notices = await res.json();
  equal("notices success is reported", notices.success, true);
  equal(
    "notices content matches THIRD-PARTY-NOTICES.md",
    notices.content,
    readFileSync(join(ROOT, "THIRD-PARTY-NOTICES.md"), "utf8"),
  );

  section("native runtime licences");
  res = await http.call("/dashboard/api/legal/native-licenses");
  equal("GET native-licenses succeeds without staged dir", res.status, 200);
  const absent = await res.json();
  equal("absent native-licenses reports available false", absent.available, false);
  equal("absent native-licenses returns empty list", absent.files.length, 0);
} finally {
  await server.stop();
}

const nativeAssetRoot = mkdtempSync(join(tmpdir(), "levix-native-asset-root-"));
const nativeDataDir = useTempDataDir("levix-legal-native-panel");
const missingNativeFile = "openssl-3.6.5-LICENSE.txt";
mkdirSync(join(nativeAssetRoot, "native-licenses"), { recursive: true });
for (const file of NATIVE_LICENSE_FILES) {
  if (file === missingNativeFile) continue;
  writeFileSync(join(nativeAssetRoot, "native-licenses", file), `licence body: ${file}\n`);
}
const nativeServer = await startServer({
  dataDir: nativeDataDir,
  trust: "",
  routes: true,
  assetRoot: nativeAssetRoot,
});
try {
  const nativeHttp = httpClient(nativeServer.base);
  let res = await nativeHttp.form("/setup", {
    password: "a-good-password",
    confirm: "a-good-password",
  });
  equal("native asset server setup signs in", res.status, 303);

  section("notices cache and 404 recovery");
  res = await nativeHttp.call("/dashboard/api/legal/notices");
  equal("GET notices fails 404 when file is missing", res.status, 404);
  const missingNotices = await res.json();
  equal("missing notices error message", missingNotices.error, "Third-party notices not found");

  const noticesPath = join(nativeAssetRoot, "THIRD-PARTY-NOTICES.md");
  writeFileSync(noticesPath, "cached notices body\n");
  res = await nativeHttp.call("/dashboard/api/legal/notices");
  equal("GET notices succeeds after 404 once file exists", res.status, 200);
  const firstNotices = await res.json();
  equal("first notices response reports success", firstNotices.success, true);
  equal("first notices content matches file", firstNotices.content, "cached notices body\n");

  unlinkSync(noticesPath);
  res = await nativeHttp.call("/dashboard/api/legal/notices");
  equal("second GET notices serves cached 200 after file deletion", res.status, 200);
  const secondNotices = await res.json();
  equal("second notices response reports success", secondNotices.success, true);
  equal(
    "second notices content matches cached body",
    secondNotices.content,
    "cached notices body\n",
  );

  section("native licences cache and 404 recovery");
  res = await nativeHttp.call("/dashboard/api/legal/native-licenses");
  equal("GET native-licenses fails 404 when a file is missing", res.status, 404);
  const missingBody = await res.json();
  ok(
    "404 error names the missing native licence file",
    String(missingBody.error).includes(missingNativeFile),
  );

  writeFileSync(
    join(nativeAssetRoot, "native-licenses", missingNativeFile),
    `licence body: ${missingNativeFile}\n`,
  );
  res = await nativeHttp.call("/dashboard/api/legal/native-licenses");
  equal("GET staged native-licenses succeeds", res.status, 200);
  const body = await res.json();
  equal("staged native-licenses reports available true", body.available, true);
  equal(
    "staged native-licenses returns all 8 files",
    body.files.length,
    NATIVE_LICENSE_FILES.length,
  );
  for (const item of body.files) {
    equal(`content matches ${item.file}`, item.content, `licence body: ${item.file}\n`);
  }

  unlinkSync(join(nativeAssetRoot, "native-licenses", missingNativeFile));
  res = await nativeHttp.call("/dashboard/api/legal/native-licenses");
  equal("second GET native-licenses serves cached 200 after file deletion", res.status, 200);
  const cachedNative = await res.json();
  equal("cached native-licenses reports available true", cachedNative.available, true);
  equal(
    "cached native-licenses returns all 8 files",
    cachedNative.files?.length,
    NATIVE_LICENSE_FILES.length,
  );
  equal(
    "cached native-licenses payload matches first response",
    JSON.stringify(cachedNative.files),
    JSON.stringify(body.files),
  );
} finally {
  await nativeServer.stop();
  rmSync(nativeAssetRoot, { recursive: true, force: true });
}

finish();
