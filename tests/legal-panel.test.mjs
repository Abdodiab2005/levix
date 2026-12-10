import fs, {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import httpModule from "node:http";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  equal,
  finish,
  httpClient,
  listen,
  ok,
  ROOT,
  section,
  startServer,
  useTempDataDir,
} from "./harness.mjs";

const dataDir = useTempDataDir("levix-legal-panel");
const require = createRequire(import.meta.url);
const express = require("express");
const paths = require("../src/config/paths.cjs");
const { documentFor, LINKS } = require("../src/legal/terms.cjs");
const {
  NATIVE_LICENSE_ENTRIES,
  NATIVE_LICENSE_FILES,
} = require("../src/config/native-licenses.cjs");
const legalAssetsPath = require.resolve("../src/panel/legal-assets.cjs");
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

function loadLegalAssetsFrom(assetRoot) {
  paths.setAssetRoot(assetRoot);
  delete require.cache[legalAssetsPath];
  return require("../src/panel/legal-assets.cjs");
}

const incompleteAssetRoot = mkdtempSync(join(tmpdir(), "levix-legal-incomplete-"));
const incompleteDataDir = useTempDataDir("levix-legal-incomplete-panel");
const missingNativeFile = "openssl-3.6.5-LICENSE.txt";
mkdirSync(join(incompleteAssetRoot, "native-licenses"), { recursive: true });
for (const file of NATIVE_LICENSE_FILES) {
  if (file === missingNativeFile) continue;
  writeFileSync(join(incompleteAssetRoot, "native-licenses", file), `licence body: ${file}\n`);
}
const nonDirAssetRoot = mkdtempSync(join(tmpdir(), "levix-legal-nondir-"));
writeFileSync(join(nonDirAssetRoot, "native-licenses"), "not a directory\n");

const incompleteServer = await startServer({
  dataDir: incompleteDataDir,
  trust: "",
  routes: true,
  assetRoot: incompleteAssetRoot,
});
try {
  section("incomplete asset tree loads without throwing");
  const loadedIncomplete = loadLegalAssetsFrom(incompleteAssetRoot);
  equal("incomplete tree module sets notices status 404", loadedIncomplete.notices.status, 404);
  equal(
    "incomplete tree module sets notices 404 body",
    loadedIncomplete.notices.body,
    JSON.stringify({ success: false, error: "Third-party notices not found" }),
  );
  equal(
    "incomplete tree module sets native-licenses status 404",
    loadedIncomplete.nativeLicenses.status,
    404,
  );
  equal(
    "incomplete tree module sets native-licenses 404 body",
    loadedIncomplete.nativeLicenses.body,
    JSON.stringify({
      success: false,
      error: `Native runtime licence missing: ${missingNativeFile}`,
    }),
  );

  const loadedNonDir = loadLegalAssetsFrom(nonDirAssetRoot);
  equal(
    "non-directory native-licenses loads with status 200",
    loadedNonDir.nativeLicenses.status,
    200,
  );
  equal(
    "non-directory native-licenses returns available false body",
    loadedNonDir.nativeLicenses.body,
    JSON.stringify({ success: true, available: false, files: [] }),
  );

  const incompleteHttp = httpClient(incompleteServer.base);
  let res = await incompleteHttp.form("/setup", {
    password: "a-good-password",
    confirm: "a-good-password",
  });
  equal("incomplete asset server setup signs in", res.status, 303);

  res = await incompleteHttp.call("/dashboard/api/legal/notices");
  equal("GET notices returns 404 when file is missing", res.status, 404);
  equal(
    "missing notices response matches exact JSON body",
    await res.text(),
    JSON.stringify({ success: false, error: "Third-party notices not found" }),
  );

  res = await incompleteHttp.call("/dashboard/api/legal/native-licenses");
  equal("GET native-licenses returns 404 when a file is missing", res.status, 404);
  equal(
    "missing native licence response matches exact JSON body",
    await res.text(),
    JSON.stringify({
      success: false,
      error: `Native runtime licence missing: ${missingNativeFile}`,
    }),
  );
} finally {
  paths.setAssetRoot(ROOT);
  delete require.cache[legalAssetsPath];
  await incompleteServer.stop();
  rmSync(incompleteAssetRoot, { recursive: true, force: true });
  rmSync(nonDirAssetRoot, { recursive: true, force: true });
}

const unreadableAssetRoot = mkdtempSync(join(tmpdir(), "levix-legal-unreadable-"));
const unreadableDataDir = useTempDataDir("levix-legal-unreadable-panel");
mkdirSync(join(unreadableAssetRoot, "THIRD-PARTY-NOTICES.md"), { recursive: true });
mkdirSync(join(unreadableAssetRoot, "native-licenses", NATIVE_LICENSE_ENTRIES[0].file), {
  recursive: true,
});
const loopAssetRoot = mkdtempSync(join(tmpdir(), "levix-legal-loop-"));
symlinkSync("native-licenses", join(loopAssetRoot, "native-licenses"));
const internalErrorBody = JSON.stringify({ success: false, error: "Internal server error" });

const unreadableServer = await startServer({
  dataDir: unreadableDataDir,
  trust: "",
  routes: true,
  assetRoot: unreadableAssetRoot,
});
try {
  section("non-ENOENT read failures return 500 with success false");
  const loadedUnreadable = loadLegalAssetsFrom(unreadableAssetRoot);
  equal("EISDIR notices sets status 500", loadedUnreadable.notices.status, 500);
  equal(
    "EISDIR notices body includes success false",
    loadedUnreadable.notices.body,
    internalErrorBody,
  );
  equal("EISDIR native-licenses file sets status 500", loadedUnreadable.nativeLicenses.status, 500);
  equal(
    "EISDIR native-licenses file body includes success false",
    loadedUnreadable.nativeLicenses.body,
    internalErrorBody,
  );

  const loadedLoop = loadLegalAssetsFrom(loopAssetRoot);
  equal("ELOOP native-licenses stat sets status 500", loadedLoop.nativeLicenses.status, 500);
  equal(
    "ELOOP native-licenses stat body includes success false",
    loadedLoop.nativeLicenses.body,
    internalErrorBody,
  );

  const unreadableHttp = httpClient(unreadableServer.base);
  let res = await unreadableHttp.form("/setup", {
    password: "a-good-password",
    confirm: "a-good-password",
  });
  equal("unreadable asset server setup signs in", res.status, 303);

  res = await unreadableHttp.call("/dashboard/api/legal/notices");
  equal("GET notices returns 500 on EISDIR", res.status, 500);
  equal("GET notices 500 body includes success false", await res.text(), internalErrorBody);

  res = await unreadableHttp.call("/dashboard/api/legal/native-licenses");
  equal("GET native-licenses returns 500 on EISDIR", res.status, 500);
  equal("GET native-licenses 500 body includes success false", await res.text(), internalErrorBody);
} finally {
  paths.setAssetRoot(ROOT);
  delete require.cache[legalAssetsPath];
  await unreadableServer.stop();
  rmSync(unreadableAssetRoot, { recursive: true, force: true });
  rmSync(loopAssetRoot, { recursive: true, force: true });
}

const completeAssetRoot = mkdtempSync(join(tmpdir(), "levix-legal-complete-"));
const completeDataDir = useTempDataDir("levix-legal-complete-panel");
const noticesPath = join(completeAssetRoot, "THIRD-PARTY-NOTICES.md");
writeFileSync(noticesPath, "loaded at startup\n");
mkdirSync(join(completeAssetRoot, "native-licenses"), { recursive: true });
for (const file of NATIVE_LICENSE_FILES) {
  writeFileSync(join(completeAssetRoot, "native-licenses", file), `licence body: ${file}\n`);
}
const completeServer = await startServer({
  dataDir: completeDataDir,
  trust: "",
  routes: true,
  assetRoot: completeAssetRoot,
});
try {
  section("complete asset tree serves require-time payloads after files are removed");
  const completeHttp = httpClient(completeServer.base);
  let res = await completeHttp.form("/setup", {
    password: "a-good-password",
    confirm: "a-good-password",
  });
  equal("complete asset server setup signs in", res.status, 303);

  unlinkSync(noticesPath);
  rmSync(join(completeAssetRoot, "native-licenses"), { recursive: true, force: true });

  res = await completeHttp.call("/dashboard/api/legal/notices");
  equal("first GET notices returns 200 after file removal", res.status, 200);
  const firstNoticesText = await res.text();
  equal(
    "first GET notices matches exact JSON body",
    firstNoticesText,
    JSON.stringify({ success: true, content: "loaded at startup\n" }),
  );

  res = await completeHttp.call("/dashboard/api/legal/notices");
  equal("second GET notices returns 200 after file removal", res.status, 200);
  equal("second GET notices matches first response", await res.text(), firstNoticesText);

  res = await completeHttp.call("/dashboard/api/legal/native-licenses");
  equal("first GET native-licenses returns 200 after dir removal", res.status, 200);
  const firstNativeText = await res.text();
  const expectedFiles = NATIVE_LICENSE_ENTRIES.map((entry) => ({
    id: entry.id,
    label: entry.label,
    file: entry.file,
    content: `licence body: ${entry.file}\n`,
  }));
  equal(
    "first GET native-licenses matches exact JSON body in entry order",
    firstNativeText,
    JSON.stringify({ success: true, available: true, files: expectedFiles }),
  );
  const parsedNative = JSON.parse(firstNativeText);
  equal("staged native-licenses reports available true", parsedNative.available, true);
  equal(
    "staged native-licenses returns all 8 files",
    parsedNative.files.length,
    NATIVE_LICENSE_FILES.length,
  );
  for (let i = 0; i < NATIVE_LICENSE_ENTRIES.length; i += 1) {
    equal(
      `entry ${i} matches ${NATIVE_LICENSE_ENTRIES[i].file}`,
      parsedNative.files?.[i]?.file,
      NATIVE_LICENSE_ENTRIES[i].file,
    );
  }

  res = await completeHttp.call("/dashboard/api/legal/native-licenses");
  equal("second GET native-licenses returns 200 after dir removal", res.status, 200);
  equal("second GET native-licenses matches first response", await res.text(), firstNativeText);
} finally {
  await completeServer.stop();
  rmSync(completeAssetRoot, { recursive: true, force: true });
}

section("handlers perform zero filesystem reads per request");
paths.setAssetRoot(ROOT);
delete require.cache[legalAssetsPath];
const { default: dashboardRoutes } = await import("../src/routes/dashboard.api.esm.js");
const spyApp = express();
spyApp.use(dashboardRoutes);
const spyServer = httpModule.createServer(spyApp);
const { base: spyBase } = await listen(spyServer);
const syncMethods = [
  "readFileSync",
  "readFile",
  "statSync",
  "stat",
  "lstatSync",
  "lstat",
  "existsSync",
  "openSync",
  "open",
];
const promiseMethods = ["readFile", "stat", "lstat", "open"];
const originals = new Map();
const promiseOriginals = new Map();
let fsCallCount = 0;

for (const name of syncMethods) {
  originals.set(name, fs[name]);
  fs[name] = (...args) => {
    fsCallCount += 1;
    return originals.get(name).apply(fs, args);
  };
}
for (const name of promiseMethods) {
  promiseOriginals.set(name, fs.promises[name]);
  fs.promises[name] = (...args) => {
    fsCallCount += 1;
    return promiseOriginals.get(name).apply(fs.promises, args);
  };
}

try {
  const spyHttp = httpClient(spyBase);
  fsCallCount = 0;
  let res = await spyHttp.call("/legal/notices");
  equal("in-process GET notices returns 200", res.status, 200);
  res = await spyHttp.call("/legal/notices");
  equal("second in-process GET notices returns 200", res.status, 200);
  equal("GET notices performs zero fs reads per request", fsCallCount, 0);

  fsCallCount = 0;
  res = await spyHttp.call("/legal/native-licenses");
  equal("in-process GET native-licenses returns 200", res.status, 200);
  res = await spyHttp.call("/legal/native-licenses");
  equal("second in-process GET native-licenses returns 200", res.status, 200);
  equal("GET native-licenses performs zero fs reads per request", fsCallCount, 0);
} finally {
  for (const [name, fn] of originals) fs[name] = fn;
  for (const [name, fn] of promiseOriginals) fs.promises[name] = fn;
  spyServer.closeAllConnections?.();
  spyServer.close();
}

finish();
