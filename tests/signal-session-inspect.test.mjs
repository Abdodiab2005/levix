// The installed libsignal must keep Signal session secrets out of logs.

import { randomBytes } from "node:crypto";
import { createRequire } from "node:module";
import util from "node:util";
import { finish, ok, require, section } from "./harness.mjs";

const requireFromBaileys = createRequire(require.resolve("@whiskeysockets/baileys"));
const { SessionRecord } = requireFromBaileys("libsignal");

function hidesKeys(label, text, privKey, rootKey) {
  ok(`${label} hides privKey hex`, !text.includes(privKey.toString("hex")));
  ok(`${label} hides privKey base64`, !text.includes(privKey.toString("base64")));
  ok(`${label} hides rootKey hex`, !text.includes(rootKey.toString("hex")));
  ok(`${label} hides rootKey base64`, !text.includes(rootKey.toString("base64")));
}

section("inspect");
const privKey = randomBytes(32);
const rootKey = randomBytes(32);
const now = Date.now();
const entry = SessionRecord.createEntry();
entry.registrationId = 1;
entry.currentRatchet = {
  ephemeralKeyPair: { pubKey: randomBytes(33), privKey },
  lastRemoteEphemeralKey: randomBytes(33),
  previousCounter: 0,
  rootKey,
};
entry.indexInfo = {
  baseKey: randomBytes(33),
  baseKeyType: 1,
  closed: -1,
  used: now,
  created: now,
  remoteIdentityKey: randomBytes(33),
};
const inspected = util.inspect(entry);
ok("uses a redacted SessionEntry representation", inspected.includes("SessionEntry"));
ok("inspect hides the ratchet fields", !inspected.includes("currentRatchet"));
hidesKeys("inspect", inspected, privKey, rootKey);

section("libsignal console");
const recorded = [];
function capture(...args) {
  recorded.push(args);
}
const originalInfo = console.info;
const originalWarn = console.warn;
try {
  console.info = capture;
  console.warn = capture;
  const record = new SessionRecord();
  record.setSession(entry);
  record.closeSession(entry);
  record.closeSession(entry);
  record.openSession(entry);
} finally {
  console.info = originalInfo;
  console.warn = originalWarn;
}
const text = recorded.map((args) => util.format(...args)).join("\n");
ok("logs Closing session", text.includes("Closing session"));
ok("logs Session already closed", text.includes("Session already closed"));
ok("logs Opening session", text.includes("Opening session"));
ok("never passes the session entry to the logger", recorded.every((args) => !args.includes(entry)));
hidesKeys("console", text, privKey, rootKey);

finish();
