// The installed libsignal must keep Signal session secrets out of logs, and
// Levix's own redaction must hide them whatever shape they arrive in.
//
// libsignal 6 kept the session in a SessionRecord class with a redacted
// util.inspect hook, and logged "Closing session" lines to the console
// itself. libsignal 7 removed the class, the hook and the console calls: the
// session is plain data in Levix's own store, and Levix's sanitizer is the
// only thing between it and a log file. These checks pin both halves.

import { randomBytes } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import {
  createAddress,
  decrypt,
  encrypt,
  generateIdentityKeyPair,
  generatePreKey,
  generateRegistrationId,
  generateSignedPreKey,
  hasSession,
  processPreKeyBundle,
} from "libsignal";
import { equal, finish, ok, require, section, useTempDataDir } from "./harness.mjs";

useTempDataDir("levix-signal-privacy");

const { sanitizeRecord } = require("./src/diagnostics/debugLog.cjs");
const baileysLog = require("./src/diagnostics/baileysLog.cjs");

const LIBSIGNAL_DIST = path.join(path.dirname(require.resolve("libsignal/package.json")), "dist");

function distFiles() {
  const out = [];
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.name.endsWith(".js") || entry.name.endsWith(".cjs")) out.push(full);
    }
  };
  walk(LIBSIGNAL_DIST);
  return out;
}

section("the installed libsignal never writes to the console");
const files = distFiles();
ok(`libsignal ships javascript (${files.length} files)`, files.length > 0);
const consoleHits = [];
const loggerCalls = [];
for (const file of files) {
  const text = fs.readFileSync(file, "utf8");
  for (const match of text.matchAll(/console\s*\.\s*\w+/g)) {
    consoleHits.push(`${path.basename(file)}: ${match[0]}`);
  }
  for (const match of text.matchAll(
    /logger\s*\??\s*\.\s*(warn|info|debug|trace|error)\(([^;\n]*)/g,
  )) {
    loggerCalls.push({ file: path.basename(file), args: match[2] });
  }
}
equal(
  `no console call in libsignal's shipped code (${consoleHits.join(", ")})`,
  consoleHits.length,
  0,
);

section("every libsignal logger call passes diagnostics only");
ok(
  `libsignal logs through the injected logger (${loggerCalls.length} call sites)`,
  loggerCalls.length > 0,
);
// The object libsignal hands the logger may name an address and an error.
// Anything else is a field Levix has not reviewed.
const ALLOWED_LOG_FIELDS = /^(address|err|error|id|issue|reason|type)$/;
for (const call of loggerCalls) {
  const fields = [...call.args.matchAll(/([A-Za-z_$][\w$]*)\s*:/g)].map((m) => m[1]);
  const unexpected = fields.filter((field) => !ALLOWED_LOG_FIELDS.test(field));
  equal(
    `${call.file} logs only reviewed fields (${fields.join(",")}${unexpected.length ? ` unexpected: ${unexpected.join(",")}` : ""})`,
    unexpected.length,
    0,
  );
}

section("a real session round trip, with the console captured");

function makeStore(identityKeyPair, registrationId, { preKeys = [], signedPreKeys = [] } = {}) {
  const sessions = new Map();
  const identities = new Map();
  const pre = new Map(preKeys.map((key) => [key.keyId, key.keyPair]));
  const signed = new Map(
    signedPreKeys.map((key) => [key.keyId, { keyPair: key.keyPair, signature: key.signature }]),
  );
  return {
    sessions,
    getLocalIdentity: () => ({ identityKeyPair, registrationId }),
    loadSession: (address) => sessions.get(address) ?? null,
    loadIdentity: (address) => identities.get(address) ?? null,
    loadPreKey: (id) => pre.get(id) ?? null,
    loadSignedPreKey: (id) => signed.get(id) ?? null,
    commit(writes) {
      for (const [address, value] of Object.entries(writes.sessions ?? {})) {
        if (value === null) sessions.delete(address);
        else sessions.set(address, value);
      }
      for (const [address, value] of Object.entries(writes.identities ?? {})) {
        identities.set(address, value);
      }
      for (const id of Object.keys(writes.preKeys ?? {})) pre.delete(Number(id));
    },
  };
}

const aliceIdentity = generateIdentityKeyPair();
const bobIdentity = generateIdentityKeyPair();
const aliceRegistration = generateRegistrationId();
const bobRegistration = generateRegistrationId();
const bobPreKey = generatePreKey(31337);
const bobSignedPreKey = generateSignedPreKey(bobIdentity, 1);

const alice = makeStore(aliceIdentity, aliceRegistration);
const bob = makeStore(bobIdentity, bobRegistration, {
  preKeys: [bobPreKey],
  signedPreKeys: [bobSignedPreKey],
});
const bobAddress = createAddress("bob", 1);
const aliceAddress = createAddress("alice", 1);

const captured = [];
const realConsole = {};
for (const name of ["log", "info", "warn", "error", "debug", "trace"]) {
  realConsole[name] = console[name];
  console[name] = (...args) => captured.push([name, ...args]);
}

let first;
let second;
let plainOne;
let plainTwo;
try {
  await processPreKeyBundle(alice, bobAddress, {
    registrationId: bobRegistration,
    identityKey: bobIdentity.public,
    signedPreKey: {
      keyId: 1,
      publicKey: bobSignedPreKey.keyPair.public,
      signature: bobSignedPreKey.signature,
    },
    preKey: { keyId: bobPreKey.keyId, publicKey: bobPreKey.keyPair.public },
  });
  first = await encrypt(alice, bobAddress, new TextEncoder().encode("hello from alice"));
  plainOne = await decrypt(bob, aliceAddress, first);
  second = await encrypt(bob, aliceAddress, new TextEncoder().encode("hi back"));
  plainTwo = await decrypt(alice, bobAddress, second);
} finally {
  for (const name of Object.keys(realConsole)) console[name] = realConsole[name];
}

equal("the first message is a pkmsg", first.type, "pkmsg");
equal("the reply is a msg", second.type, "msg");
equal("alice to bob decrypts", new TextDecoder().decode(plainOne), "hello from alice");
equal("bob to alice decrypts", new TextDecoder().decode(plainTwo), "hi back");
ok("alice holds a session", await hasSession(alice, bobAddress));
ok("bob holds a session", await hasSession(bob, aliceAddress));
equal(
  `the protocol wrote nothing to the console (${captured.map((entry) => entry[0]).join(",")})`,
  captured.length,
  0,
);

section("the stored session keeps the 6.x shape, so a rollback can read it");
const storedKey = [...alice.sessions.keys()][0];
const stored = alice.sessions.get(storedKey);
ok("a session row was written", stored !== undefined);
ok("the row is json, not the core's native bytes", !(stored instanceof Uint8Array));
ok("the row has the 6.x _sessions map", Object.hasOwn(stored, "_sessions"));
const entry = stored._sessions[Object.keys(stored._sessions)[0]];
ok("the entry carries currentRatchet as 6.x did", Object.hasOwn(entry, "currentRatchet"));
ok("the entry carries indexInfo as 6.x did", Object.hasOwn(entry, "indexInfo"));
ok(
  "the ratchet keys are base64 strings as 6.x wrote them",
  typeof entry.currentRatchet.ephemeralKeyPair.privKey === "string",
);

section("Levix redaction hides the session in every shape it can take");
const privKey = entry.currentRatchet.ephemeralKeyPair.privKey;
const rootKey = entry.currentRatchet.rootKey;
const secrets = [privKey, rootKey].filter((value) => typeof value === "string" && value.length > 0);
equal("the real record yielded two secrets to test with", secrets.length, 2);

const rawBytes = randomBytes(32);
const shapes = {
  "the whole row under session": { session: stored },
  "the row under an innocent key": { row: stored },
  "the entry alone": { entry },
  "the ratchet alone": { currentRatchet: entry.currentRatchet },
  "the ratchet inside an error": {
    err: { message: "decrypt failed", state: entry.currentRatchet },
  },
  "a writes map as libsignal commits it": { writes: { sessions: { [storedKey]: stored } } },
  "key bytes as a Uint8Array": { rootKey: new Uint8Array(rawBytes) },
  "key bytes under an innocent key": { value: new Uint8Array(rawBytes) },
  "key bytes as a number array": { material: Array.from(rawBytes) },
  "key bytes as a Buffer": { material: rawBytes },
};

const rawRun = Array.from(rawBytes).slice(0, 12);

// A Uint8Array serializes to {"0":73,"1":148,...} and Array.from to
// [73,148,...]: the same bytes in the same order, readable either way. So the
// check is for the byte run among the integers of the text, whatever
// punctuation sits between them.
function carriesByteRun(text) {
  // A Uint8Array's JSON form interleaves indices with values
  // ({"0":246,"1":137}), so the indices come out first.
  const values = text.replace(/"\d+"\s*:/g, "");
  const numbers = [...values.matchAll(/\d+/g)].map((match) => Number(match[0]));
  for (let i = 0; i + rawRun.length <= numbers.length; i += 1) {
    let hit = true;
    for (let j = 0; j < rawRun.length; j += 1) {
      if (numbers[i + j] !== rawRun[j]) {
        hit = false;
        break;
      }
    }
    if (hit) return true;
  }
  return false;
}

function leaks(text) {
  const found = secrets.filter((secret) => text.includes(secret));
  if (carriesByteRun(text)) found.push("byte run");
  return found;
}

for (const [label, record] of Object.entries(shapes)) {
  const text = JSON.stringify(sanitizeRecord({ level: 20, msg: "signal", ...record }));
  const found = leaks(text);
  equal(`the debug log hides ${label} (${found.join(",")})`, found.length, 0);
}

// The reducer is the other pass: it runs on the keys Baileys itself logs
// (src/diagnostics/baileysLog.cjs SHAPED_KEYS), reducing each to structure
// before the sanitizer sees it. Sent through its real entry point rather
// than a hand-rolled stand-in.
section("the Baileys reducer reduces the same shapes to structure");
ok(
  `the reducer declares shaped keys (${baileysLog.SHAPED_KEYS.length})`,
  baileysLog.SHAPED_KEYS.length > 0,
);
for (const key of baileysLog.SHAPED_KEYS) {
  for (const [label, record] of Object.entries(shapes)) {
    const found = leaks(JSON.stringify(baileysLog.shape(record, 0, key)));
    equal(`${key} reduced hides ${label} (${found.join(",")})`, found.length, 0);
  }
}

// ---------------------------------------------------------------------------

section("the shape that actually reaches the file, after serialization");

// Found by an adversarial review of this branch, and it is the shape the
// branch claimed to have closed. Pino serializes a record before the debug
// stream parses and sanitizes it, so a Uint8Array never arrives as a view: it
// arrives as {"0":246,"1":137,...}, every byte under a consecutive integer
// key. Checking ArrayBuffer.isView therefore defends a path that does not
// exist in production, and the one that does was wide open.
{
  const serialized = JSON.parse(JSON.stringify(new Uint8Array(rawBytes)));
  ok(
    "the premise: JSON turns a typed array into numeric keys",
    !Array.isArray(serialized) && serialized["0"] === rawBytes[0],
  );

  const viaDebug = JSON.stringify(sanitizeRecord({ level: 20, msg: "signal", blob: serialized }));
  ok(`the debug stream reduces it (${viaDebug.slice(0, 48)})`, !carriesByteRun(viaDebug));
  ok("and says how many bytes it was", viaDebug.includes(`[bytes ${rawBytes.length}]`));

  const viaBaileys = JSON.stringify(baileysLog.shape({ blob: serialized }, 0, "blob"));
  ok("the Baileys reducer does too", !carriesByteRun(viaBaileys));

  // Nested, because a session record is never at the top level.
  const nested = { err: { session: { currentRatchet: { rootKey: serialized } } } };
  ok(
    "nested three deep as well",
    !carriesByteRun(JSON.stringify(sanitizeRecord({ level: 20, ...nested }))),
  );

  // An ordinary small object with numeric keys is data, not a key, and must
  // survive. Sixteen bytes is the floor, so fifteen stays readable.
  const short = JSON.parse(JSON.stringify(new Uint8Array(rawBytes.slice(0, 8))));
  const kept = JSON.stringify(sanitizeRecord({ level: 20, counts: short }));
  ok(`a short run is left alone (${kept.slice(0, 60)})`, kept.includes('"0":'));
  const sparse = JSON.stringify(sanitizeRecord({ level: 20, map: { 0: 1, 2: 3 } }));
  ok("and a gap in the keys is not a byte view", sparse.includes('"2":'));
  const outOfRange = {};
  for (let i = 0; i < 20; i += 1) outOfRange[String(i)] = 1000 + i;
  ok(
    "nor is a run of values above 255",
    JSON.stringify(sanitizeRecord({ level: 20, sizes: outOfRange })).includes("1000"),
  );
}

finish();
