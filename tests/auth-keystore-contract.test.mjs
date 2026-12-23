// SignalKeyStore contract for Baileys' commit retry.
//
// keys.set of one call is one transaction. null/undefined deletes the row.
// A storage or parse failure rejects with the original error. Creds load and
// saveCreds still swallow, because they run where a throw takes the process
// down (socket build, and the creds.update listener in src/core/events.js).

import fs from "node:fs";
import {
  addTransactionCapability,
  BufferJSON,
  getMessageSecretKeyId,
} from "@whiskeysockets/baileys";
import { createAddress, senderKeyId } from "libsignal";
import { equal, finish, ok, require, section, useTempDataDir } from "./harness.mjs";

useTempDataDir("levix-auth-keystore");

const store = require("./src/db/store.cjs");
const vault = require("./src/config/vault.cjs");
const logger = require("./src/utils/logger.cjs");
const { createAuthStorage } = require("./src/auth/auth-storage.cjs");
const { AUTH_STORE_FENCED, SIGNAL_DATA_TYPES, useDatabaseAuthState } = await import(
  "../src/auth/use-database-auth-state.js"
);

function canon(value) {
  return JSON.stringify(value, BufferJSON.replacer);
}

function sameValue(label, actual, expected) {
  equal(label, canon(actual), canon(expected));
}

async function catchError(fn) {
  try {
    await fn();
    return null;
  } catch (error) {
    return error;
  }
}

const txLogger = {
  trace() {},
  debug() {},
  info() {},
  warn() {},
  error() {},
  fatal() {},
  child() {
    return txLogger;
  },
};

const sessionValue = {
  registrationId: 1,
  noiseKey: { private: Buffer.from([1, 2, 3, 4]), public: Buffer.from([5, 6]) },
  flag: false,
  count: 0,
};
const senderKeyValue = {
  senderKey: Buffer.from([9, 8, 7, 6]),
  chain: [Buffer.from([1]), Buffer.from([2, 2])],
};
const preKeyValue = { private: Buffer.from([7, 7, 7]), public: Buffer.from([8, 8]) };
const memoryValue = {
  "201000000001@s.whatsapp.net": true,
  blob: Buffer.from("mem"),
};
const appStateValue = { keyData: Buffer.from([4, 4, 4, 4]), fingerprint: Buffer.from([3]) };

const { state, saveCreds } = await useDatabaseAuthState();
const { keys } = state;

section("typed set/get round trip");

{
  const originalApply = store.authApply;
  let batch = null;
  store.authApply = (entries) => {
    batch = entries.map((entry) => entry.key);
    return originalApply(entries);
  };
  const setError = await catchError(() =>
    keys.set({
      session: { s1: sessionValue },
      "sender-key": { sk1: senderKeyValue },
      "pre-key": { 1: preKeyValue },
      "sender-key-memory": { g1: memoryValue },
      "app-state-sync-key": { as1: appStateValue },
    }),
  );
  store.authApply = originalApply;

  ok("typed set resolves", setError === null);
  equal("typed set is one authApply", batch ? batch.length : 0, 5);
  equal(
    "typed batch key order",
    batch ? batch.join(",") : "",
    "session-s1,sender-key-sk1,pre-key-1,sender-key-memory-g1,app-state-sync-key-as1",
  );

  const session = await keys.get("session", ["s1"]);
  const sender = await keys.get("sender-key", ["sk1"]);
  const pre = await keys.get("pre-key", ["1"]);
  const mem = await keys.get("sender-key-memory", ["g1"]);
  const app = await keys.get("app-state-sync-key", ["as1"]);
  sameValue("session round trip", session.s1, sessionValue);
  sameValue("sender-key round trip", sender.sk1, senderKeyValue);
  sameValue("pre-key round trip", pre["1"], preKeyValue);
  sameValue("sender-key-memory round trip", mem.g1, memoryValue);
  sameValue("app-state round trip", app.as1, appStateValue);
  ok(
    "session private key is a Buffer",
    Buffer.isBuffer(session.s1?.noiseKey?.private) &&
      session.s1.noiseKey.private.equals(Buffer.from([1, 2, 3, 4])),
  );
  equal("false survives", session.s1?.flag, false);
  equal("zero survives", session.s1?.count, 0);

  const planted = canon(sessionValue);
  store.authWrite("session-planted", planted);
  const legacy = await keys.get("session", ["planted", "missing"]);
  sameValue("row written by authWrite reads back", legacy.planted, sessionValue);
  ok("missing id is omitted", legacy.missing === undefined);
  equal("missing id creates no row", store.authRead("session-missing"), null);
  equal("keys.set stores the same BufferJSON text", store.authRead("session-s1"), planted);

  const auth = createAuthStorage("sqlite");
  await auth.writeData("session-via-write", sessionValue);
  const via = await keys.get("session", ["via-write"]);
  sameValue("writeData row reads through keys.get", via["via-write"], sessionValue);
  sameValue("readData sees keys.set", await auth.readData("session-s1"), sessionValue);
}

section("null and undefined delete the row");

{
  await keys.set({ session: { n1: sessionValue, u1: { n: 1 } } });
  const originalApply = store.authApply;
  let batch = null;
  store.authApply = (entries) => {
    batch = entries;
    return originalApply(entries);
  };
  const setError = await catchError(() => keys.set({ session: { n1: null, u1: undefined } }));
  store.authApply = originalApply;

  ok("delete set resolves", setError === null);
  ok(
    "null is a delete marker in the one batch",
    !!batch && batch.some((entry) => entry.key === "session-n1" && entry.value === null),
  );
  ok(
    "undefined is a delete marker in the same batch",
    !!batch && batch.some((entry) => entry.key === "session-u1" && entry.value == null),
  );
  equal("null deletes the row", store.authRead("session-n1"), null);
  equal("undefined deletes the row", store.authRead("session-u1"), null);
  const gone = await keys.get("session", ["n1", "u1"]);
  ok("deleted ids are absent", gone.n1 === undefined && gone.u1 === undefined);
}

section("legacy null text stays absent and stays stored");

{
  store.authWrite("session-legacy-null", "null");
  const got = await keys.get("session", ["legacy-null"]);
  ok("legacy null text reads as absent", got["legacy-null"] === undefined);
  equal("legacy null row is not rewritten", store.authRead("session-legacy-null"), "null");
}

section("read and write failures reject");

{
  await keys.set({ session: { good: { n: 1 } } });
  store.authWrite("session-bad", "{");
  const parseError = await catchError(() => keys.get("session", ["good", "bad"]));
  ok("unparseable row rejects keys.get", parseError instanceof SyntaxError);
  equal("unparseable row is kept", store.authRead("session-bad"), "{");
  const good = await keys.get("session", ["good"]);
  equal("sibling row still reads", good.good?.n, 1);

  await keys.set({ session: { stable: { n: 1 } } });
  const originalApply = store.authApply;
  store.authApply = () => {
    throw new Error("disk-full");
  };
  const writeError = await catchError(() =>
    keys.set({ session: { stable: { n: 2 }, extra: { n: 3 } } }),
  );
  store.authApply = originalApply;
  equal("keys.set rejects the storage error", writeError && writeError.message, "disk-full");
  const still = await keys.get("session", ["stable", "extra"]);
  equal("previous value kept", still.stable?.n, 1);
  ok("failed insert is absent", still.extra === undefined);

  const originalRead = store.authRead;
  store.authRead = () => {
    throw new Error("read-down");
  };
  const readError = await catchError(() => keys.get("session", ["stable"]));
  store.authRead = originalRead;
  equal("keys.get rejects the storage error", readError && readError.message, "read-down");
}

section("a failure on the 2nd of 3 entries rolls back");

{
  store.authWrite("session-sentinel", JSON.stringify({ keep: true }));
  const originalSeal = vault.seal;
  let seals = 0;
  vault.seal = (plaintext) => {
    seals += 1;
    if (seals === 2) throw new Error("second-entry");
    return originalSeal(plaintext);
  };
  const error = await catchError(() =>
    keys.set({
      session: { a1: { n: 1 }, a2: { n: 2 }, a3: { n: 3 } },
    }),
  );
  vault.seal = originalSeal;

  equal("keys.set rejects the 2nd entry", error && error.message, "second-entry");
  ok("the 2nd seal is where it failed", seals >= 2);
  equal("1st entry rolled back", store.authRead("session-a1"), null);
  equal("2nd entry absent", store.authRead("session-a2"), null);
  equal("3rd entry absent", store.authRead("session-a3"), null);
  equal("unrelated row kept", store.authRead("session-sentinel"), JSON.stringify({ keep: true }));
}

section("legacy untyped keys.set");

{
  const longId = "A".repeat(24);
  const originalApply = store.authApply;
  let batch = null;
  store.authApply = (entries) => {
    batch = entries;
    return originalApply(entries);
  };
  const error = await catchError(() =>
    keys.set({
      "user@s.whatsapp.net": "sess",
      7: 7,
      [longId]: "app",
      "plain-name": false,
    }),
  );
  store.authApply = originalApply;

  ok("untyped set resolves", error === null);
  equal("untyped set is one authApply", batch ? batch.length : 0, 4);
  equal(
    "untyped key names",
    // Object.keys lists integer-like keys ("7") first, so compare as sets.
    batch
      ? batch
          .map((entry) => entry.key)
          .sort()
          .join(",")
      : "",
    [`session-user@s.whatsapp.net`, `pre-key-7`, `app-state-sync-key-${longId}`, `plain-name`]
      .sort()
      .join(","),
  );
  equal("untyped session value", JSON.parse(store.authRead("session-user@s.whatsapp.net")), "sess");
  equal("untyped pre-key value", JSON.parse(store.authRead("pre-key-7")), 7);
  equal(
    "untyped app-state value",
    JSON.parse(store.authRead(`app-state-sync-key-${longId}`)),
    "app",
  );
  equal("untyped plain value", JSON.parse(store.authRead("plain-name")), false);

  await keys.set({ "plain-name": null });
  equal("untyped null deletes", store.authRead("plain-name"), null);
}

section("Baileys commit retry");

{
  const tx = addTransactionCapability(keys, txLogger, {
    maxCommitRetries: 3,
    delayBetweenTriesMs: 1,
  });
  const originalApply = store.authApply;

  let attempts = 0;
  store.authApply = (entries) => {
    attempts += 1;
    if (attempts === 1) throw new Error("transient");
    return originalApply(entries);
  };
  const transient = await catchError(() =>
    tx.transaction(async () => {
      await tx.set({ session: { "retry@s.whatsapp.net": sessionValue } });
    }, "session"),
  );
  store.authApply = originalApply;
  equal("one transient failure still commits", transient, null);
  equal("commit retried once", attempts, 2);
  const committed = await keys.get("session", ["retry@s.whatsapp.net"]);
  sameValue("retry commit reads back", committed["retry@s.whatsapp.net"], sessionValue);

  attempts = 0;
  store.authApply = () => {
    attempts += 1;
    throw new Error("persistent");
  };
  const persistent = await catchError(() =>
    tx.transaction(async () => {
      await tx.set({ session: { "persist@s.whatsapp.net": sessionValue } });
    }, "session"),
  );
  store.authApply = originalApply;
  equal("persistent failure rejects", persistent && persistent.message, "persistent");
  equal("persistent failure uses every retry", attempts, 3);
  equal(
    "persistent failure writes nothing",
    store.authRead("session-persist@s.whatsapp.net"),
    null,
  );
}

section("memory backend");

{
  const memory = await useDatabaseAuthState("memory");
  const memKeys = memory.state.keys;
  await memKeys.set({ session: { m1: sessionValue, m2: { n: 2 } } });
  const round = await memKeys.get("session", ["m1"]);
  sameValue("memory session round trip", round.m1, sessionValue);

  const originalStringify = JSON.stringify;
  let encodedNullish = false;
  JSON.stringify = (value, replacer, space) => {
    if (value == null && typeof replacer === "function") encodedNullish = true;
    return originalStringify.call(JSON, value, replacer, space);
  };
  const deleteError = await catchError(() => memKeys.set({ session: { m1: null, m2: undefined } }));
  JSON.stringify = originalStringify;
  ok("memory null delete resolves", deleteError === null);
  ok("memory null deletes without JSON null", encodedNullish === false);
  const gone = await memKeys.get("session", ["m1", "m2"]);
  ok("memory deleted ids are absent", gone.m1 === undefined && gone.m2 === undefined);

  await memKeys.set({ session: { keep: { n: 9 } } });
  const bad = {
    toJSON() {
      throw new Error("memory-write");
    },
  };
  const writeError = await catchError(() =>
    memKeys.set({ session: { a: { n: 1 }, b: bad, c: { n: 3 } } }),
  );
  equal("memory write error propagates", writeError && writeError.message, "memory-write");
  const left = await memKeys.get("session", ["keep", "a", "b", "c"]);
  equal("memory failure keeps the previous row", left.keep?.n, 9);
  ok(
    "memory failure writes none of the batch",
    left.a === undefined && left.b === undefined && left.c === undefined,
  );
}

section("saveCreds swallows; the initial creds load must not");

{
  const originalWrite = store.authWrite;
  store.authWrite = () => {
    throw new Error("creds-disk");
  };
  const saveError = await catchError(() => saveCreds());
  store.authWrite = originalWrite;
  ok("saveCreds does not reject", saveError === null);

  // The load path is different: it runs while the socket is built, where a
  // rejection is contained by the session's init-failure ladder. A read
  // fault must surface — treating it as "no credentials" would mint fresh
  // creds and overwrite the stored WhatsApp identity (security audit
  // F-4566021da8).
  const originalRead = store.authRead;
  store.authRead = (key) => {
    if (key === "creds") throw new Error("creds-unreadable");
    return originalRead(key);
  };
  const loadedError = await catchError(() => useDatabaseAuthState());
  store.authRead = originalRead;
  ok("initial creds load rejects on a read fault", loadedError !== null);
  equal("with the storage error", loadedError?.message, "creds-unreadable");
}

section(
  "fence() rejects keys.set and keys.get, writes nothing, and makes saveCreds a log-once no-op",
);

{
  store.authClearAll();
  const auth = await useDatabaseAuthState();
  equal("fence is exposed as a function", typeof auth.fence, "function");

  await auth.state.keys.set({ session: { "before-fence@s.whatsapp.net": sessionValue } });
  const beforeFence = await auth.state.keys.get("session", ["before-fence@s.whatsapp.net"]);
  sameValue("reads work before fence", beforeFence["before-fence@s.whatsapp.net"], sessionValue);

  auth.fence();

  let readCalls = 0;
  let applyCalls = 0;
  let writeCalls = 0;
  const originalRead = store.authRead;
  const originalApply = store.authApply;
  const originalWrite = store.authWrite;
  store.authRead = (key) => {
    readCalls += 1;
    return originalRead(key);
  };
  store.authApply = (entries) => {
    applyCalls += 1;
    return originalApply(entries);
  };
  store.authWrite = (key, value) => {
    writeCalls += 1;
    return originalWrite(key, value);
  };

  let setErr;
  let emptySetErr;
  let getErr;
  const debugCalls = [];
  const originalDebug = logger.debug;
  logger.debug = (...args) => {
    debugCalls.push(args);
  };
  try {
    setErr = await catchError(() =>
      auth.state.keys.set({
        session: { "after-fence@s.whatsapp.net": sessionValue },
        "pre-key": { 77: preKeyValue },
      }),
    );
    emptySetErr = await catchError(() => auth.state.keys.set({}));
    getErr = await catchError(() =>
      auth.state.keys.get("session", ["before-fence@s.whatsapp.net"]),
    );

    auth.state.creds.me = { id: "111@s.whatsapp.net", name: "Fenced" };
    await auth.saveCreds();
    await auth.saveCreds();
    await auth.saveCreds();
  } finally {
    logger.debug = originalDebug;
    store.authRead = originalRead;
    store.authApply = originalApply;
    store.authWrite = originalWrite;
  }

  equal("fenced keys.set rejects with AUTH_STORE_FENCED", setErr?.code, AUTH_STORE_FENCED);
  equal(
    "fenced keys.set({}) also rejects with AUTH_STORE_FENCED",
    emptySetErr?.code,
    AUTH_STORE_FENCED,
  );
  equal("fenced keys.get rejects with AUTH_STORE_FENCED", getErr?.code, AUTH_STORE_FENCED);
  equal("fenced keys.get performs no storage read", readCalls, 0);
  equal("fenced keys.set performs no storage apply", applyCalls, 0);
  equal("fenced saveCreds performs no storage write", writeCalls, 0);
  equal("fenced saveCreds logs once at debug", debugCalls.length, 1);
  equal(
    "fenced keys.set wrote nothing to sqlite",
    store.authRead("session-after-fence@s.whatsapp.net"),
    null,
  );
  equal("fenced pre-key write did not land", store.authRead("pre-key-77"), null);
  ok(
    "existing row before fence is untouched",
    store.authRead("session-before-fence@s.whatsapp.net") !== null,
  );

  // A new auth state instance created for a reconnect or next account is unfenced.
  const nextAuth = await useDatabaseAuthState();
  await nextAuth.state.keys.set({ session: { "next-instance@s.whatsapp.net": sessionValue } });
  const nextRead = await nextAuth.state.keys.get("session", ["next-instance@s.whatsapp.net"]);
  sameValue(
    "new auth state instance is unaffected by old fence",
    nextRead["next-instance@s.whatsapp.net"],
    sessionValue,
  );

  // Memory backend also supports fence().
  const memAuth = await useDatabaseAuthState("memory");
  memAuth.fence();
  const memSetErr = await catchError(() =>
    memAuth.state.keys.set({ session: { m1: sessionValue } }),
  );
  const memGetErr = await catchError(() => memAuth.state.keys.get("session", ["m1"]));
  equal("memory fenced keys.set rejects", memSetErr?.code, AUTH_STORE_FENCED);
  equal("memory fenced keys.get rejects", memGetErr?.code, AUTH_STORE_FENCED);
}

section(
  "pending Baileys commitWithRetry after fence writes nothing into cleared or next account state",
);

{
  store.authClearAll();
  const oldAccount = await useDatabaseAuthState();
  const txKeys = addTransactionCapability(oldAccount.state.keys, txLogger, {
    maxCommitRetries: 4,
    delayBetweenTriesMs: 25,
  });

  let applyAttempts = 0;
  const originalApply = store.authApply;
  let nextAccount;
  store.authApply = (entries) => {
    // Count only the old account's commits; the next account's own write is legitimate.
    const fromOldAccount = entries.some((entry) => /old-account|::old@/.test(entry.key));
    if (!fromOldAccount) return originalApply(entries);
    applyAttempts += 1;
    if (applyAttempts === 1) {
      // Simulate a transient SQLite failure on the first commit attempt, then
      // the operator unlinks and pairs a new account while Baileys waits to retry.
      setTimeout(async () => {
        oldAccount.fence();
        await oldAccount.clearAll();
        nextAccount = await useDatabaseAuthState();
        await nextAccount.state.keys.set({
          session: { "new-account@s.whatsapp.net": { n: 200 } },
        });
      }, 5);
      throw new Error("transient-before-unlink");
    }
    return originalApply(entries);
  };

  let txError;
  try {
    txError = await catchError(() =>
      txKeys.transaction(async () => {
        await txKeys.set({
          session: { "old-account@s.whatsapp.net": sessionValue },
          "sender-key": { "120363001@g.us::old@lid::0": senderKeyValue },
        });
      }, "old-account-send"),
    );
  } finally {
    store.authApply = originalApply;
  }

  equal(
    "pending commit retry rejects with AUTH_STORE_FENCED after fence",
    txError?.code,
    AUTH_STORE_FENCED,
  );
  equal("storage apply was only called once before fence blocked retries", applyAttempts, 1);
  equal(
    "old account session key is absent from baileys_auth",
    store.authRead("session-old-account@s.whatsapp.net"),
    null,
  );
  equal(
    "old account sender-key is absent from baileys_auth",
    store.authRead("sender-key-120363001@g.us::old@lid::0"),
    null,
  );
  ok("next account auth state was created during retry window", Boolean(nextAccount));
  const nextCheck = await nextAccount.state.keys.get("session", [
    "new-account@s.whatsapp.net",
    "old-account@s.whatsapp.net",
  ]);
  equal("next account keeps its own key", nextCheck["new-account@s.whatsapp.net"]?.n, 200);
  equal(
    "old account key did not leak into next account",
    nextCheck["old-account@s.whatsapp.net"],
    undefined,
  );
}

section("clearAll rejects a failed wipe and keeps the fence");

{
  store.authClearAll();
  const creds = '{"me":{"id":"2015550199:1@s.whatsapp.net"},"registered":true}';
  store.authWrite("creds", creds);
  store.authWrite("session-fence-keep", "stay");
  const auth = await useDatabaseAuthState();
  const original = store.authClearAll;
  store.authClearAll = () => {
    const error = new Error("database or disk is full");
    error.code = "SQLITE_FULL";
    throw error;
  };
  const error = await catchError(() => auth.clearAll());
  store.authClearAll = original;
  equal("clearAll rejects SQLITE_FULL", error?.code, "SQLITE_FULL");
  const setErr = await catchError(() =>
    auth.state.keys.set({ session: { "after-failed-wipe": { n: 1 } } }),
  );
  equal("fence stays set after the rejected wipe", setErr?.code, AUTH_STORE_FENCED);
  equal("creds row was not deleted", store.authRead("creds"), creds);
  equal("session row was not deleted", store.authRead("session-fence-keep"), "stay");
  await auth.saveCreds();
  equal("fenced saveCreds did not rewrite creds", store.authRead("creds"), creds);
}

section("authClearAll rolls back and leaves rows when the delete aborts");

{
  store.authClearAll();
  store.clearUnlinkPending();
  const creds = '{"keep":true}';
  const sessionKey = '{"chain":1}';
  store.authWrite("creds", creds);
  store.authWrite("session-rollback", sessionKey);
  store.markUnlinkPending();
  const { db } = require("./src/db/db.cjs");
  db.exec(
    `CREATE TEMP TRIGGER unlink_wipe_abort BEFORE DELETE ON baileys_auth
     BEGIN SELECT RAISE(ABORT, 'database or disk is full'); END`,
  );
  let error = null;
  try {
    store.authClearAll();
  } catch (err) {
    error = err;
  } finally {
    db.exec("DROP TRIGGER IF EXISTS unlink_wipe_abort");
  }
  ok("aborted delete throws", error instanceof Error);
  equal("creds row survived the rollback", store.authRead("creds"), creds);
  equal("session row survived the rollback", store.authRead("session-rollback"), sessionKey);
  ok("pending marker is outside the credential transaction", store.isUnlinkPending());
  store.clearUnlinkPending();
  store.authClearAll();
  equal("a later clear removes the rows", store.authRead("creds"), null);
  ok("the marker clear removes the row", !store.isUnlinkPending());
}

// --- Baileys 7.1.0 / 7.2.0 key-store surface -------------------------------
//
// 7.1.0 added clear(), list() and listIds() to SignalKeyStore, and 7.2.0
// writes a `message-secret` record per message, which only listIds can
// enumerate for deletion. Levix implements its own store, so none of it
// arrives for free.

async function collect(iterable) {
  const out = [];
  for await (const item of iterable) out.push(item);
  return out;
}

// Every type the installed Baileys declares must be in SIGNAL_DATA_TYPES.
// Extra entries are allowed: Levix lists `message-secret` while the pin is
// still 7.0.2, which does not declare it.
function declaredSignalTypes(dts) {
  const start = dts.indexOf("export type SignalDataTypeMap = {");
  if (start < 0) return [];
  const clean = dts.slice(dts.indexOf("{", start) + 1).replace(/\/\*[\s\S]*?\*\//g, "");
  const out = [];
  let depth = 0;
  for (const raw of clean.split("\n")) {
    const line = raw.trim();
    if (depth === 0 && line === "};") break;
    if (depth === 0) {
      const match =
        line.match(/^'([^']+)'\s*\??\s*:/) || line.match(/^([A-Za-z_$][\w$]*)\s*\??\s*:/);
      if (match) out.push(match[1]);
    }
    depth += (line.match(/\{/g) || []).length - (line.match(/\}/g) || []).length;
  }
  return out;
}

section("SIGNAL_DATA_TYPES covers every type the installed Baileys declares");
{
  const dtsPath = require.resolve("@whiskeysockets/baileys/lib/Types/Auth.d.ts");
  const dts = fs.readFileSync(dtsPath, "utf8");
  const declared = declaredSignalTypes(dts);
  ok("the installed Auth.d.ts declares a type map", declared.length >= 10);
  const missing = declared.filter((type) => !SIGNAL_DATA_TYPES.includes(type));
  equal(
    `no declared type is missing from SIGNAL_DATA_TYPES (${missing.join(", ")})`,
    missing.length,
    0,
  );
  ok("message-secret is listed ahead of the pin", SIGNAL_DATA_TYPES.includes("message-secret"));
  equal(
    "the list is sorted and unique",
    SIGNAL_DATA_TYPES.join(","),
    [...new Set(SIGNAL_DATA_TYPES)].sort().join(","),
  );
}

section("message-secret round trips and lists");
{
  store.authClearAll();
  const auth = await useDatabaseAuthState();
  const { keys } = auth.state;
  const secret = {
    secret: Buffer.from([1, 2, 3, 4]),
    timestampS: 1760000000,
    expiresAtS: 1760086400,
  };
  await keys.set({ "message-secret": { "chat-a:me:MSG1": secret, "chat-b:them:MSG2": secret } });

  const read = await keys.get("message-secret", ["chat-a:me:MSG1"]);
  sameValue("a message-secret survives the round trip", read["chat-a:me:MSG1"], secret);

  const ids = (await collect(keys.listIds("message-secret"))).sort();
  equal("listIds returns both ids", ids.join("|"), "chat-a:me:MSG1|chat-b:them:MSG2");

  const entries = await collect(keys.list("message-secret"));
  equal("list returns both entries", entries.length, 2);
  sameValue("list carries the value with its buffers", entries[0][1], secret);

  await keys.set({ "message-secret": { "chat-a:me:MSG1": null } });
  const afterDelete = await collect(keys.listIds("message-secret"));
  equal("a deleted record leaves the listing", afterDelete.join("|"), "chat-b:them:MSG2");
}

section("listing one type never returns a longer type's rows");
{
  store.authClearAll();
  const auth = await useDatabaseAuthState();
  const { keys } = auth.state;
  await keys.set({
    "sender-key": { "group-1@g.us::1": senderKeyValue },
    "sender-key-memory": { "group-1@g.us": memoryValue },
    "app-state-sync-key": { AAAA: appStateValue },
    "app-state-sync-version": {
      critical_block: { version: 3, hash: Buffer.from([1]), indexValueMap: {} },
    },
  });

  const senderKeys = await collect(keys.listIds("sender-key"));
  equal("sender-key lists only its own row", senderKeys.join("|"), "group-1@g.us::1");
  const memories = await collect(keys.listIds("sender-key-memory"));
  equal("sender-key-memory lists its own row", memories.join("|"), "group-1@g.us");

  const syncKeys = await collect(keys.listIds("app-state-sync-key"));
  equal("app-state-sync-key is not confused with the version row", syncKeys.join("|"), "AAAA");
  const syncVersions = await collect(keys.listIds("app-state-sync-version"));
  equal("app-state-sync-version lists its own row", syncVersions.join("|"), "critical_block");

  const empty = await collect(keys.listIds("tctoken"));
  equal("a type with no rows yields nothing", empty.length, 0);
}

section("listing pages past the 500-row window and tolerates deletes mid-walk");
{
  store.authClearAll();
  const auth = await useDatabaseAuthState();
  const { keys } = auth.state;
  const batch = {};
  const total = 1200;
  for (let i = 0; i < total; i += 1) {
    batch[`chat-${String(i).padStart(5, "0")}:me:MSG`] = { secret: Buffer.from([i & 0xff]) };
  }
  await keys.set({ "message-secret": batch });

  const ids = await collect(keys.listIds("message-secret"));
  equal(`listIds crosses the page boundary (${total} rows)`, ids.length, total);
  equal("ids come back unique", new Set(ids).size, total);
  equal("ids are in key order", ids[0], "chat-00000:me:MSG");

  const values = await collect(keys.list("message-secret"));
  equal("list crosses the page boundary too", values.length, total);

  // What Baileys does when a chat is cleared: walk the ids and delete.
  let seen = 0;
  for await (const id of keys.listIds("message-secret")) {
    seen += 1;
    await keys.set({ "message-secret": { [id]: null } });
  }
  equal("every id was seen while deleting through the walk", seen, total);
  const left = await collect(keys.listIds("message-secret"));
  equal("nothing is left after the walk", left.length, 0);
}

section("keys.clear() drops the records and keeps the credentials");
{
  store.authClearAll();
  const auth = await useDatabaseAuthState();
  const { keys } = auth.state;
  await auth.saveCreds();
  const creds = store.authRead("creds");
  ok("creds are stored before the clear", creds !== null);
  await keys.set({
    session: { "200000000000@s.whatsapp.net": sessionValue },
    "pre-key": { 31: preKeyValue },
    "message-secret": { "chat-x:me:MSG": { secret: Buffer.from([5]) } },
  });

  equal("clear is exposed", typeof keys.clear, "function");
  await keys.clear();

  equal("the session row is gone", store.authRead("session-200000000000@s.whatsapp.net"), null);
  equal("the pre-key row is gone", store.authRead("pre-key-31"), null);
  equal("the message-secret row is gone", store.authRead("message-secret-chat-x:me:MSG"), null);
  equal("the credentials survive keys.clear()", store.authRead("creds"), creds);

  // Still usable afterwards: clear is an ordinary operation, not a fence.
  await keys.set({ session: { "after-clear@s.whatsapp.net": sessionValue } });
  const back = await keys.get("session", ["after-clear@s.whatsapp.net"]);
  sameValue(
    "the store still writes after a clear",
    back["after-clear@s.whatsapp.net"],
    sessionValue,
  );
}

section("an unknown type still lists by its own prefix");
{
  store.authClearAll();
  const auth = await useDatabaseAuthState();
  const { keys } = auth.state;
  await keys.set({ "future-type": { "id-1": { v: 1 } } });
  const ids = await collect(keys.listIds("future-type"));
  equal("an unlisted type is enumerated rather than refused", ids.join("|"), "id-1");
}

section("fence() rejects clear, list and listIds");
{
  store.authClearAll();
  const auth = await useDatabaseAuthState();
  const { keys } = auth.state;
  await keys.set({ "message-secret": { "chat-f:me:MSG": { secret: Buffer.from([7]) } } });
  auth.fence();

  const clearErr = await catchError(() => keys.clear());
  equal("fenced keys.clear rejects with AUTH_STORE_FENCED", clearErr?.code, AUTH_STORE_FENCED);
  const listErr = await catchError(() => collect(keys.list("message-secret")));
  equal("fenced keys.list rejects with AUTH_STORE_FENCED", listErr?.code, AUTH_STORE_FENCED);
  const idsErr = await catchError(() => collect(keys.listIds("message-secret")));
  equal("fenced keys.listIds rejects with AUTH_STORE_FENCED", idsErr?.code, AUTH_STORE_FENCED);
  ok("the fenced clear deleted nothing", store.authRead("message-secret-chat-f:me:MSG") !== null);
}

section("memory backend offers the same surface");
{
  const auth = await useDatabaseAuthState("memory");
  const { keys } = auth.state;
  const secret = { secret: Buffer.from([9, 9]) };
  await keys.set({
    "message-secret": { "m-1": secret, "m-2": secret },
    "sender-key": { "sk-1": senderKeyValue },
    "sender-key-memory": { "skm-1": memoryValue },
  });

  const ids = (await collect(keys.listIds("message-secret"))).sort();
  equal("memory listIds returns both ids", ids.join("|"), "m-1|m-2");
  const entries = await collect(keys.list("message-secret"));
  equal("memory list returns both entries", entries.length, 2);
  sameValue("memory list carries buffers", entries[0][1], secret);
  const senderKeys = await collect(keys.listIds("sender-key"));
  equal("memory keeps the nested type apart", senderKeys.join("|"), "sk-1");

  await keys.clear();
  equal(
    "memory clear empties the records",
    (await collect(keys.listIds("message-secret"))).length,
    0,
  );
  const memCreds = await keys.get("session", ["nothing"]);
  equal("memory get still works after clear", Object.keys(memCreds).length, 0);
}

// The ids Baileys and libsignal really produce, through the real store.
//
// A row key is the flat `${type}-${id}`, so `sender-key-memory-<id>` also
// reads as a `sender-key` row whose id starts with `memory-`. The exclusion
// that fixes it would be a bug of its own if a real `sender-key` id could
// start with `memory-`, so the ids here come from the same functions that
// make them in production, not from hand-written strings.
section("listing separates the real id formats of every type");
{
  store.authClearAll();
  const auth = await useDatabaseAuthState();
  const { keys } = auth.state;

  const group = "120363041234567890@g.us";
  const legacyGroup = "201234567890-1577836800@g.us";
  const pn = "201234567890@s.whatsapp.net";
  const lid = "99887766554433@lid";

  const ids = {
    session: ["201234567890.0", "201234567890.5", "99887766554433.0"],
    "identity-key": ["201234567890.0", "99887766554433.12"],
    "pre-key": ["1", "31337", "812"],
    "sender-key": [
      senderKeyId(group, createAddress("201234567890", 0)),
      senderKeyId(legacyGroup, createAddress("99887766554433", 7)),
    ],
    "sender-key-memory": [group, legacyGroup],
    "app-state-sync-key": ["AAAAAFxC", "ChAIARAB"],
    "app-state-sync-version": ["critical_block", "critical_unblock_low", "regular_high", "regular"],
    "lid-mapping": ["201234567890", "99887766554433"],
    "device-list": [pn, lid],
    tctoken: [pn, lid],
    "message-secret": [
      getMessageSecretKeyId(
        { id: "3EB0ABCDEF123456", remoteJid: group, participant: pn, fromMe: false },
        pn,
      ),
      getMessageSecretKeyId({ id: "3EB0ABCDEF123457", remoteJid: pn, fromMe: true }, pn),
      getMessageSecretKeyId({ id: "BAE5-weird_id.with-chars", remoteJid: lid, fromMe: true }, lid),
    ],
  };

  for (const [type, list] of Object.entries(ids)) {
    for (const id of list) {
      ok(`${type} produced a usable id (${String(id)})`, typeof id === "string" && id.length > 0);
    }
  }
  ok(
    "a sender-key id starts with the group, so it can never start with memory-",
    ids["sender-key"].every((id) => !id.startsWith("memory-")),
  );

  // One write, every type at once, the way a busy socket does it.
  const payload = {};
  for (const [type, list] of Object.entries(ids)) {
    payload[type] = Object.fromEntries(
      list.map((id, index) => [id, { marker: `${type}#${index}` }]),
    );
  }
  await keys.set(payload);

  for (const [type, list] of Object.entries(ids)) {
    const listed = (await collect(keys.listIds(type))).sort();
    equal(`${type} lists exactly its own ids`, listed.join("|"), [...list].sort().join("|"));
    const entries = await collect(keys.list(type));
    equal(`${type} lists the same count with values`, entries.length, list.length);
    const got = await keys.get(type, list);
    equal(`${type} reads every id back`, Object.keys(got).length, list.length);
  }

  // The collision itself, stated as a fact about the row keys.
  const memoryRow = `sender-key-memory-${group}`;
  ok("the memory row exists under the flat key", store.authRead(memoryRow) !== null);
  ok(
    "and it would read as a sender-key id without the exclusion",
    memoryRow.startsWith("sender-key-") &&
      memoryRow.slice("sender-key-".length).startsWith("memory-"),
  );
}

finish();
