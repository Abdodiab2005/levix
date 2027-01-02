// The one path of v6: invoke, authorize, deliver and ctx.effect
// (docs/plans/v6/A1-PLAN.md, step 3). A small job stands in for PDF merge, and
// the send goes through the real wrapper of core/socket.js.
import { EventEmitter } from "node:events";
import { registerHooks } from "node:module";
import { setTimeout as sleep } from "node:timers/promises";
import { Worker } from "node:worker_threads";
import { equal, finish, ok, require, section, throws, useTempDataDir } from "./harness.mjs";

useTempDataDir("levix-capabilities");
const runtime = require("./src/config/runtime-config.cjs");
const store = require("./src/db/store.cjs");
const cache = require("./src/utils/groupMetadataCache.cjs");
const entitlement = require("./src/extensions/entitlement/index.cjs");
const { primePermissions } = require("./src/utils/permissions.cjs");
const perms = await import("../src/utils/permissions.esm.js");
const { actorFromMessage, isSameActor } = require("./src/capabilities/actors.cjs");
const { authorize } = require("./src/capabilities/authorize.cjs");
const artifacts = require("./src/capabilities/artifacts.cjs");
const { Refused, failure } = require("./src/capabilities/errors.cjs");
const { MAX_WAITING, runInWorker } = require("./src/capabilities/worker.cjs");
const cap = require("./src/capabilities/index.cjs");
await primePermissions();

const SLOT = Symbol.for("levix-capabilities-test-socket");
const socketUrl = new URL("../src/core/socket.js", import.meta.url).href;
const hook = registerHooks({
  load(url, context, nextLoad) {
    const result = nextLoad(url, context);
    if (url !== socketUrl) return result;
    const needle = 'import { makeWASocket } from "@whiskeysockets/baileys";';
    if (!String(result.source).includes(needle)) throw new Error("socket interception failed");
    const fake =
      'const makeWASocket = () => globalThis[Symbol.for("levix-capabilities-test-socket")];';
    return { ...result, source: String(result.source).replace(needle, fake) };
  },
});
const { createWhatsAppSocket } = await import("../src/core/socket.js");
hook.deregister();

const BOT = "201070000099@s.whatsapp.net";
const USER = "201070000001@s.whatsapp.net";
const OWNER = "201070000004@s.whatsapp.net";
const FRIEND = "201070000006@s.whatsapp.net";
const GROUP = "120363700000001@g.us";
const OTHER_GROUP = "120363700000009@g.us";
perms.grantRole(OWNER, "owner");

const group = {
  announce: false,
  linkedAdmin: "admin",
  userAdmin: null,
  members: [BOT, USER, OWNER],
};
const sent = [];
let onSend = null;
globalThis[SLOT] = {
  ev: new EventEmitter(),
  user: { id: BOT },
  async groupMetadata(id) {
    const members = id === GROUP ? group.members : [BOT];
    return {
      id,
      announce: group.announce,
      participants: members.map((jid) => ({
        id: jid,
        admin: jid === BOT ? group.linkedAdmin : jid === USER ? group.userAdmin : null,
      })),
    };
  },
  async sendPresenceUpdate() {},
  async sendMessage(jid) {
    sent.push(jid);
    await onSend?.();
    return { key: { remoteJid: jid, id: `sent-${sent.length}` } };
  },
};
const { sock } = await createWhatsAppSocket();
let ready = true;
sock[Symbol.for("levix.socketLive")] = () => ready;

const from = (jid, chat = jid) =>
  actorFromMessage(
    {
      key: {
        remoteJid: chat,
        id: "in",
        fromMe: jid === BOT,
        ...(chat.endsWith("@g.us") ? { participant: jid } : {}),
      },
    },
    sock,
  );
const user = from(USER);
const owner = from(OWNER);

// The job joins its inputs, and can wait, so a test can change things meanwhile.
const source = `
const { parentPort, workerData } = require("node:worker_threads");
setTimeout(() => {
  if (workerData.fail) return parentPort.postMessage({ ok: false, code: workerData.fail });
  const bytes = Uint8Array.from(workerData.parts.flatMap((part) => [...part])).buffer;
  parentPort.postMessage({ ok: true, result: bytes }, [bytes]);
}, workerData.wait || 0);`;
const definition = {
  id: "test.join",
  schemaVersion: 1,
  permissionKey: "ping",
  effects: ["touch"],
  parse(params) {
    if (!Array.isArray(params?.parts) || params.parts.length < 2) throw failure("INVALID_INPUT");
    return params;
  },
  async handler(ctx, input) {
    const bytes = await runInWorker({ source, data: input, signal: ctx.signal });
    return { bytes: Buffer.from(bytes), mime: "text/plain", name: "joined.txt" };
  },
};
cap.register(definition);
cap.register({ ...definition, id: "test.join.plus", entitlement: "plus" });
cap.register({ ...definition, id: "test.group", chat: "group", userAdminRequired: true });
cap.register({ ...definition, id: "test.private", chat: "private" });
cap.register({ ...definition, id: "test.botAdmin", chat: "group", botAdminRequired: true });
let touched = 0;
cap.register({
  ...definition,
  id: "test.effect",
  async handler(ctx, input) {
    await input.before?.();
    await ctx.effect(input.name || "touch", () => {
      touched += 1;
    });
    return { bytes: Buffer.from("done"), mime: "text/plain", name: "done.txt" };
  },
});

cap.register({
  id: "test.data",
  schemaVersion: 1,
  permissionKey: "ping",
  resultType: "data",
  parse(params) {
    if (typeof params?.value !== "number") throw failure("INVALID_INPUT");
    return params;
  },
  async handler(_ctx, input) {
    if (input.wait) await sleep(input.wait);
    if (input.fail) throw failure(input.fail);
    return { doubled: input.value * 2 };
  },
});
cap.register({
  id: "test.data.plus",
  schemaVersion: 1,
  permissionKey: "ping",
  resultType: "data",
  entitlement: "plus",
  parse: (params) => params,
  handler: async () => ({ ok: true }),
});

const parts = [Buffer.from("one "), Buffer.from("two")];
const call = (overrides = {}) =>
  cap.invoke({
    capabilityId: "test.join",
    params: { parts },
    source: "command",
    actor: user,
    chat: USER,
    sock,
    accountEpoch: store.accountEpoch(),
    ...overrides,
  });
const same = (name, result, status, reason) =>
  equal(name, `${result.status} ${result.reason}`, `${status} ${reason}`);
const inGroup = { chat: GROUP };

section("the registry");
throws("the same id twice", () => cap.register(definition));
throws("an unknown schema version", () =>
  cap.register({ ...definition, id: "test.v2", schemaVersion: 2 }),
);
throws("an unknown resultType", () =>
  cap.register({ ...definition, id: "test.badResult", resultType: "stream" }),
);

section("every source takes the same path");
for (const name of ["command", "dashboard", "ai"])
  same(name, await call({ source: name }), "ok", undefined);
const joined = await call();
equal("the file", cap.ownArtifact(joined.artifact, user).bytes.toString(), "one two");
same("a group member", await call(inGroup), "ok", undefined);
same("an unknown capability", await call({ capabilityId: "x" }), "denied", "unknown");
same("invalid input", await call({ params: { parts: [] } }), "failed", "INVALID_INPUT");
same("a job that fails", await call({ params: { parts, fail: "BROKEN" } }), "failed", "BROKEN");

section("who may run it");
runtime.setPermission("ping", "OWNER_ONLY");
same("a member, owner only", await call(), "denied", "permission");
same("the AI gets no wider right", await call({ source: "ai" }), "denied", "permission");
same("the owner", await call({ actor: owner, chat: OWNER }), "ok", undefined);
runtime.setPermission("ping", "MEMBERS");
runtime.setEnabled("ping", false);
same("a disabled command", await call(), "disabled", "disabled");
runtime.setEnabled("ping", true);
same("a forged actor", await call({ actor: { id: OWNER } }), "denied", "actor");
same("a copied actor", await call({ actor: { ...owner } }), "denied", "actor");
same("no account epoch", await call({ accountEpoch: undefined }), "stale", "account");
throws("a message without a sender makes no actor", () => actorFromMessage({ key: {} }, sock));

section("chat rules");
same("a group command in private", await call({ capabilityId: "test.group" }), "denied", "scope");
same(
  "a private command in a group",
  await call({ capabilityId: "test.private", ...inGroup }),
  "denied",
  "scope",
);
same(
  "an admin command from a member",
  await call({ capabilityId: "test.group", ...inGroup }),
  "denied",
  "admin",
);
same(
  "an admin command from an owner who is not a group admin",
  await call({ capabilityId: "test.group", actor: owner, ...inGroup }),
  "denied",
  "admin",
);
same(
  "the linked account is admin",
  await call({ capabilityId: "test.botAdmin", ...inGroup }),
  "ok",
);
same("a group the person is not in", await call({ chat: OTHER_GROUP }), "denied", "destination");

function reloadGroup(change) {
  Object.assign(group, change);
  cache.flushAll();
}
reloadGroup({ linkedAdmin: null });
same(
  "the linked account is not admin",
  await call({ capabilityId: "test.botAdmin", ...inGroup }),
  "denied",
  "botAdmin",
);
reloadGroup({ linkedAdmin: "admin", announce: true });
same("an admins-only group (A0-5)", await call(inGroup), "denied", "adminsOnly");
same(
  "a Levix role is not a WhatsApp admin",
  await call({ actor: owner, ...inGroup }),
  "denied",
  "adminsOnly",
);
reloadGroup({ announce: true, userAdmin: "admin" });
same("a group admin there", await call(inGroup), "ok", undefined);
reloadGroup({ announce: undefined, userAdmin: null });
same("unknown posting rights", await call(inGroup), "denied", "adminsOnly");
reloadGroup({ announce: false });

section("Plus");
const plus = { capabilityId: "test.join.plus" };
same("on a Free install", await call(plus), "denied", "entitlement");
const { isActive } = entitlement;
entitlement.isActive = () => true;
same("with Plus", await call(plus), "ok", undefined);
entitlement.isActive = isActive;

section("changes while the job runs");
const slow = { params: { parts, wait: 80 } };
{
  const job = call(slow);
  await sleep(20);
  runtime.setPermission("ping", "OWNER_ONLY");
  same("the role is removed", await job, "denied", "permission");
  runtime.setPermission("ping", "MEMBERS");
}
{
  const controller = new AbortController();
  const job = call({ params: { parts, wait: 20_000 }, signal: controller.signal });
  await sleep(50);
  const started = performance.now();
  controller.abort();
  same("cancel", await job, "cancelled", "aborted");
  ok("the thread ends at once", performance.now() - started < 2000);
}

section("the worker slot");
{
  const order = [];
  const first = runInWorker({ source, data: { parts, wait: 100 } }).then(() => order.push("first"));
  const controller = new AbortController();
  const waiting = runInWorker({ source, data: { parts }, signal: controller.signal }).catch(
    (error) => order.push(error.code),
  );
  const third = runInWorker({ source, data: { parts } }).then(() => order.push("third"));
  controller.abort();
  await Promise.all([first, waiting, third]);
  equal("a waiting job is cancelled, and the rest take turns", order.join(), "ABORTED,first,third");
}
for (const [name, options, code] of [
  ["a job over its time", { source: "setInterval(() => {}, 1000)", timeoutMs: 100 }, "TIMEOUT"],
  ["a job that ends without an answer", { source: "0" }, "WORKER_EXIT"],
  ["a job that throws", { source: "throw new Error('x')" }, "WORKER"],
  [
    "a job over its memory",
    { source: "const a = []; for (;;) a.push(new Array(1e5).fill({}));", heapMb: 16 },
    "ERR_WORKER_OUT_OF_MEMORY",
  ],
  [
    // The heap limit does not count these, as with decompressed PDF streams.
    "a job that fills buffers",
    {
      source: `const held = [];
        const pause = new Int32Array(new SharedArrayBuffer(4));
        while (held.length < 64) {
          held.push(Buffer.alloc(8 << 20, 1));
          Atomics.wait(pause, 0, 0, 20);
        }`,
      growthMb: 96,
    },
    "LIMIT_EXCEEDED",
  ],
]) {
  equal(name, await runInWorker(options).catch((error) => error.code), code);
}
{
  const env = await runInWorker({
    source: `require("node:worker_threads").parentPort.postMessage({ ok: true, result: Object.keys(process.env).length });`,
  });
  equal("a job sees no environment", env, 0);
}
{
  const origTerminate = Worker.prototype.terminate;
  Worker.prototype.terminate = function () {
    origTerminate.call(this).catch(() => {});
    return Promise.reject(new Error("terminate failed"));
  };
  try {
    const settled = await Promise.race([
      runInWorker({ source, data: { parts } }).then((buf) => Buffer.from(buf).toString()),
      sleep(1500).then(() => "STUCK"),
    ]);
    equal("a rejecting terminate() still settles the job", settled, "one two");
    const next = await Promise.race([
      runInWorker({ source, data: { parts } }).then((buf) => Buffer.from(buf).toString()),
      sleep(1500).then(() => "STUCK"),
    ]);
    equal("the single slot is released after terminate() rejects", next, "one two");
  } finally {
    Worker.prototype.terminate = origTerminate;
  }
}
{
  const sab = new SharedArrayBuffer(4);
  const gate = new Int32Array(sab);
  const blockerSource = `
    const { parentPort, workerData } = require("node:worker_threads");
    Atomics.wait(new Int32Array(workerData), 0, 0, 5000);
    parentPort.postMessage({ ok: true, result: 1 });`;
  const running = runInWorker({ source: blockerSource, data: sab });
  const queued = [];
  const abortable = new AbortController();
  for (let i = 0; i < MAX_WAITING; i += 1) {
    queued.push(
      runInWorker({
        source,
        data: { parts },
        ...(i === 0 ? { signal: abortable.signal } : {}),
      }),
    );
  }
  const overflow = await runInWorker({ source, data: { parts } }).catch((err) => err.code);
  equal("waiting queue cap returns BUSY", overflow, "BUSY");
  abortable.abort();
  equal("aborted queued job rejects with ABORTED", await queued[0].catch((e) => e.code), "ABORTED");
  const replacement = runInWorker({ source, data: { parts } });
  Atomics.store(gate, 0, 1);
  Atomics.notify(gate, 0);
  await running;
  const done = await Promise.all([...queued.slice(1), replacement]);
  equal("queued jobs finish after blocker exits", done.length, MAX_WAITING);
}

section("sending");
ready = false;
const made = await call();
same("a local file needs no session", made, "ok", undefined);
const content = (artifact) => ({ text: artifact.bytes.toString() });
const send = (overrides = {}) =>
  cap.deliver({ artifact: made.artifact, actor: user, target: USER, sock, content, ...overrides });
same("a send needs a session", await send(), "denied", "session");
ready = true;
sent.length = 0;
same("to the source chat", await send(), "ok", undefined);
same("to another chat without approval", await send({ target: GROUP }), "denied", "approval");
same("somebody else's file", await send({ actor: owner }), "denied", "artifact");
same("a forged actor", await send({ actor: { id: USER } }), "denied", "artifact");
equal("the same person from a group", (await send({ actor: from(USER, GROUP) })).status, "ok");
same(
  "a send that throws first",
  await send({
    content: () => {
      throw failure("BAD");
    },
  }),
  "failed",
  "BAD",
);

section("identity matching");
{
  const pn = "201070000055@s.whatsapp.net";
  const sameDigitsLid = "201070000055@lid";
  const verifiedLid = "999000555@lid";
  const pnActor = from(pn);
  const sameDigitsActor = from(sameDigitsLid);
  const verifiedLidActor = from(verifiedLid);
  equal(
    "same numeric local part across PN and LID does not match without a verified mapping",
    isSameActor(pnActor, sameDigitsActor),
    false,
  );
  store.saveUserMetadata({ jid: pn, lid: sameDigitsLid });
  equal(
    "unverified user_metadata lid column does not establish actor identity",
    isSameActor(pnActor, sameDigitsActor),
    false,
  );
  equal(
    "unmapped PN and LID actors do not match before mapping exists",
    isSameActor(pnActor, verifiedLidActor),
    false,
  );
  store.storeLidPnMapping(verifiedLid, pn);
  equal(
    "verified lid_mapping matches PN and LID actors via shared helper",
    isSameActor(pnActor, verifiedLidActor),
    true,
  );
}

section("approvals");
const ask = (overrides = {}) =>
  cap.requestApproval({ artifact: made.artifact, actor: user, target: GROUP, sock, ...overrides });
const approved = async (overrides) => {
  const { approval } = await ask(overrides);
  cap.approve(approval, user);
  return approval;
};
const toGroup = async (approval) => send({ target: GROUP, approval });
same("asking does not approve", await toGroup((await ask()).approval), "denied", "pending");
same("another person", cap.approve((await ask()).approval, owner), "denied", "approval");
same("a group the person is not in", await ask({ target: OTHER_GROUP }), "denied", "destination");
{
  // The check is about the sender. The receiver being the owner changes nothing.
  same("a stranger's private chat", await ask({ target: FRIEND }), "denied", "destination");
  same("the owner's private chat", await ask({ target: OWNER }), "denied", "destination");
  const own = await call({ actor: owner, chat: OWNER });
  const request = { artifact: own.artifact, actor: owner, target: FRIEND, sock };
  equal("the owner may ask for one", (await cap.requestApproval(request)).status, "awaiting");
}
{
  const approval = await approved();
  reloadGroup({ announce: true });
  same("the group closed after the yes", await toGroup(approval), "denied", "adminsOnly");
  reloadGroup({ announce: false });
  same("a refused send keeps the approval", await toGroup(approval), "ok", undefined);
  same("it works once", await toGroup(approval), "denied", "approval");
}
{
  // No event reached Levix, so the cache still says the group is open.
  const approval = await approved();
  group.announce = true;
  same("the group closed without an event", await toGroup(approval), "denied", "adminsOnly");
  reloadGroup({ announce: false });
  const query = globalThis[SLOT].groupMetadata;
  globalThis[SLOT].groupMetadata = async () => {
    throw new Error("offline");
  };
  same("WhatsApp does not answer about the group", await toGroup(approval), "denied", "roster");
  same("asking needs that answer too", await ask(), "denied", "roster");
  globalThis[SLOT].groupMetadata = query;
  reloadGroup({ announce: false });
  same("and the approval still works after that", await toGroup(approval), "ok", undefined);
}
{
  const approval = await approved();
  const both = await Promise.all([toGroup(approval), toGroup(approval)]);
  equal(
    "two sends at once",
    both
      .map((r) => r.status)
      .sort()
      .join(),
    "denied,ok",
  );
}
same("an expired yes", await toGroup(await approved({ ttlMs: -1 })), "denied", "expired");
{
  const { approval } = await ask({ ttlMs: -1 });
  same("approve() refuses an expired approval", cap.approve(approval, user), "denied", "expired");
  equal("expired approval stays unapproved", artifacts.getApproval(approval)?.approved, false);
}
{
  const other = await call();
  same(
    "a yes for another file",
    await send({ artifact: other.artifact, target: GROUP, approval: await approved() }),
    "denied",
    "approval",
  );
}

section("changes while the send is prepared");
// `content` runs after the first check and before the guard in core/socket.js.
const during = async (change, overrides) =>
  send({
    target: GROUP,
    approval: await approved(),
    content(artifact) {
      change();
      return content(artifact);
    },
    ...overrides,
  });
{
  const before = sent.length;
  same(
    "the role is removed",
    await during(() => runtime.setPermission("ping", "OWNER_ONLY")),
    "denied",
    "permission",
  );
  runtime.setPermission("ping", "MEMBERS");
  const controller = new AbortController();
  same(
    "cancel",
    await during(() => controller.abort(), { signal: controller.signal }),
    "cancelled",
    "aborted",
  );
  same(
    "the group closes",
    await during(() => reloadGroup({ announce: true })),
    "denied",
    "adminsOnly",
  );
  reloadGroup({ announce: false });
  same("the connection drops", await during(() => (ready = false)), "denied", "session");
  ready = true;
  same("the files are cleared", await during(() => artifacts.clear()), "denied", "artifact");
  equal("nothing was sent", sent.length, before);
}
Object.assign(made, await call());
{
  const before = sent.length;
  onSend = () => {
    throw new Error("timeout");
  };
  same("a send that fails halfway is not repeated", await send(), "uncertain", "send");
  equal("one attempt", sent.length, before + 1);
  onSend = null;
}
{
  const bare = { user: sock.user, sendMessage: async () => ({ key: {} }) };
  same("a socket without the guard", await send({ sock: bare }), "uncertain", "guard");
}

section("ctx.effect");
const effect = (params = {}) => call({ capabilityId: "test.effect", params: { parts, ...params } });
same("allowed", await effect(), "ok", undefined);
same("a name that is not declared", await effect({ name: "kick" }), "denied", "effect");
same(
  "the role is removed first",
  await effect({ before: () => runtime.setPermission("ping", "OWNER_ONLY") }),
  "denied",
  "permission",
);
runtime.setPermission("ping", "MEMBERS");
{
  const controller = new AbortController();
  same(
    "cancelled first",
    await call({
      capabilityId: "test.effect",
      params: { parts, before: () => controller.abort() },
      signal: controller.signal,
    }),
    "cancelled",
    "aborted",
  );
}
ready = false;
same("without a session", await effect(), "denied", "session");
ready = true;
equal("only the allowed one ran", touched, 1);

section("the file store");
{
  const big = Buffer.alloc(artifacts.MAX_BYTES / 2 - 100);
  const put = () => artifacts.putArtifact({ bytes: big, actor: user, chat: USER });
  const [first, second] = [put(), put()];
  ok("two files fit", cap.ownArtifact(first, user) && cap.ownArtifact(second, user));
  const third = put();
  equal("the oldest makes room", cap.ownArtifact(first, user), null);
  ok("the newer ones stay", cap.ownArtifact(second, user) && cap.ownArtifact(third, user));
  const tooBig = Buffer.alloc(artifacts.MAX_BYTES + 1);
  const error = throws("a file over the budget", () => artifacts.putArtifact({ bytes: tooBig }));
  equal("its code", error?.code, "LIMIT_EXCEEDED");
  const now = Date.now;
  Date.now = () => now() + artifacts.TTL_MS + 1;
  equal("a file expires", cap.ownArtifact(third, user), null);
  Date.now = now;
}

section("the account changes");
{
  const file = await call();
  const pendingApproval = (await ask({ artifact: file.artifact })).approval;
  const big = Buffer.alloc(Math.floor(artifacts.MAX_BYTES * 0.7));
  const oldBudgetFile = artifacts.putArtifact({
    bytes: big,
    actor: user,
    chat: USER,
    accountEpoch: store.accountEpoch(),
  });
  const job = call(slow);
  await sleep(20);
  store.advanceAccountEpoch();
  same("while the job runs", await job, "stale", "account");
  equal(
    "old-epoch artifact is unreadable via getArtifact",
    artifacts.getArtifact(file.artifact),
    null,
  );
  equal(
    "old-epoch artifact is unreadable via ownArtifact",
    cap.ownArtifact(file.artifact, user),
    null,
  );
  same("a file from before is gone", await send({ artifact: file.artifact }), "denied", "artifact");
  same(
    "approve() refuses an old-epoch approval",
    cap.approve(pendingApproval, user),
    "stale",
    "account",
  );
  equal(
    "old-epoch approval stays unapproved",
    artifacts.getApproval(pendingApproval)?.approved,
    false,
  );
  const nextEpochFile = artifacts.putArtifact({ bytes: big, actor: owner, chat: OWNER });
  ok(
    "old-epoch artifacts do not count against the budget",
    Boolean(artifacts.getArtifact(nextEpochFile)),
  );
  equal("evicted old-epoch budget file is gone", artifacts.getArtifact(oldBudgetFile), null);
  artifacts.clear();
}
{
  const file = await call();
  const midSend = await send({
    artifact: file.artifact,
    content(artifact) {
      store.advanceAccountEpoch();
      return content(artifact);
    },
  });
  same("account change mid-send is stale", midSend, "stale", "account");
}
{
  const file = await call();
  const approval = (await ask({ artifact: file.artifact })).approval;
  artifacts.clear();
  equal("cleared files are gone", cap.ownArtifact(file.artifact, user), null);
  equal("and their approvals", artifacts.getApproval(approval), null);
}

section("authorize refusal reasons and LID/PN aliases");
{
  const BOT_ADMIN = "201070000003@s.whatsapp.net";
  perms.grantRole(BOT_ADMIN, "admin");
  const botAdminActor = from(BOT_ADMIN, GROUP);
  const authGroup = {
    id: GROUP,
    announce: false,
    participants: [
      { id: BOT, admin: "admin" },
      { id: USER, admin: null },
      { id: BOT_ADMIN, admin: null },
      { id: OWNER, admin: null },
    ],
  };
  const checkAuth = (defOverrides = {}, ctxOverrides = {}, opts = {}) => {
    try {
      authorize(
        { permissionKey: "ping", chat: "all", ...defOverrides },
        {
          actor: user,
          chat: GROUP,
          sourceChat: GROUP,
          source: "text",
          sock,
          accountEpoch: store.accountEpoch(),
          authMetadata: authGroup,
          ...ctxOverrides,
        },
        { effect: true, entitled: () => true, ...opts },
      );
      return { status: "ok", reason: undefined, detail: null };
    } catch (error) {
      if (error instanceof Refused) {
        return { status: error.status, reason: error.reason, detail: error.detail || null };
      }
      throw error;
    }
  };

  same("reason: actor", checkAuth({}, { actor: { id: USER } }), "denied", "actor");
  {
    const controller = new AbortController();
    controller.abort();
    same("reason: aborted", checkAuth({}, { signal: controller.signal }), "cancelled", "aborted");
  }
  same(
    "reason: account",
    checkAuth({}, { accountEpoch: store.accountEpoch() - 1 }),
    "stale",
    "account",
  );
  ready = false;
  same("reason: session", checkAuth(), "denied", "session");
  ready = true;
  runtime.setEnabled("ping", false);
  same("reason: disabled (plain)", checkAuth(), "disabled", "disabled");
  runtime.setEnabled("ping", true);
  runtime.setDisabledCommands(["group:kick"]);
  same("reason: disabled (group:<sub>)", checkAuth({ permissionKey: "group:kick" }), "disabled", "disabled");
  runtime.setDisabledCommands([]);

  {
    const groupScope = checkAuth({ chat: "group" }, { chat: USER, sourceChat: USER, authMetadata: null });
    same("reason: scope (group in private)", groupScope, "denied", "scope");
    equal("scope detail names group", groupScope.detail?.expected, "group");
    const privateScope = checkAuth({ chat: "private" });
    same("reason: scope (private in group)", privateScope, "denied", "scope");
    equal("scope detail names private", privateScope.detail?.expected, "private");
  }

  {
    const noBot = checkAuth(
      {},
      { authMetadata: { id: GROUP, announce: false, participants: [{ id: USER, admin: null }] } },
    );
    same("reason: destination (bot missing)", noBot, "denied", "destination");
    equal("bot missing detail", noBot.detail?.why, "botParticipant");

    const splitSock = { user: { id: BOT, lid: "999000111@lid" } };
    const conflict = checkAuth(
      {},
      {
        sock: splitSock,
        authMetadata: {
          id: GROUP,
          announce: false,
          participants: [
            { id: BOT, admin: "admin" },
            { id: "999000111@lid", admin: "admin" },
            { id: USER, admin: null },
          ],
        },
      },
    );
    same("reason: destination (conflicting bot rows)", conflict, "denied", "destination");
    equal("conflicting bot detail", conflict.detail?.why, "botParticipant");

    const notMember = checkAuth(
      {},
      { authMetadata: { id: GROUP, announce: false, participants: [{ id: BOT, admin: "admin" }] } },
    );
    same("reason: destination (actor missing)", notMember, "denied", "destination");
    equal("actor missing detail", notMember.detail?.why, "participant");

    const crossDm = checkAuth(
      {},
      { chat: FRIEND, sourceChat: USER, authMetadata: null },
    );
    same("reason: destination (other private chat)", crossDm, "denied", "destination");
    equal("other private chat detail", crossDm.detail?.why, "privateChat");
  }

  same(
    "reason: adminsOnly (announce true)",
    checkAuth({}, { authMetadata: { ...authGroup, announce: true } }),
    "denied",
    "adminsOnly",
  );
  same(
    "reason: adminsOnly (community announce)",
    checkAuth({}, { authMetadata: { ...authGroup, isCommunityAnnounce: true } }),
    "denied",
    "adminsOnly",
  );
  same(
    "reason: adminsOnly (bot not admin with effect)",
    checkAuth(
      {},
      {
        authMetadata: {
          id: GROUP,
          announce: true,
          participants: [
            { id: BOT, admin: null },
            { id: USER, admin: "admin" },
          ],
        },
      },
    ),
    "denied",
    "adminsOnly",
  );

  {
    const permDeny = checkAuth({ permissionKey: "status" });
    same("reason: permission", permDeny, "denied", "permission");
    ok("permission detail carries localized message", Boolean(permDeny.detail?.message));
    same("reason: roster (null authMetadata)", checkAuth({}, { authMetadata: null }), "denied", "roster");
    same(
      "reason: roster (mismatched id)",
      checkAuth({}, { authMetadata: { ...authGroup, id: OTHER_GROUP } }),
      "denied",
      "roster",
    );
  }

  {
    // A typed command with no group metadata: open commands run, role
    // requirements stay closed, and the sender is not trusted as an admin.
    const noRoster = (def = {}) =>
      checkAuth(def, { authMetadata: null }, { effect: false, rosterOptional: true });
    same("no roster: open command runs", noRoster(), "ok", undefined);
    same("no roster: admin command refused", noRoster({ userAdminRequired: true }), "denied", "admin");
    same("no roster: bot admin command refused", noRoster({ botAdminRequired: true }), "denied", "botAdmin");

    // An unmapped row must not silence a typed command.
    const typed = (def = {}) =>
      checkAuth(
        def,
        { authMetadata: { id: GROUP, participants: [{ id: "999@lid", admin: null }] } },
        { effect: false, rosterOptional: true },
      );
    same("unknown sender: open command runs", typed(), "ok", undefined);
    same("unknown sender: admin command refused", typed({ userAdminRequired: true }), "denied", "admin");
  }

  same("reason: admin (member)", checkAuth({ userAdminRequired: true }), "denied", "admin");
  same(
    "reason: admin (botAdmin on reaction)",
    checkAuth(
      { permissionKey: "group:kick", userAdminRequired: true, botAdminRequired: true },
      { actor: botAdminActor, source: "reaction" },
    ),
    "denied",
    "admin",
  );
  same(
    "reason: admin (owner on reaction)",
    checkAuth(
      { permissionKey: "group:kick", userAdminRequired: true, botAdminRequired: true },
      { actor: owner, source: "reaction" },
    ),
    "denied",
    "admin",
  );
  same(
    "reason: botAdmin",
    checkAuth(
      { permissionKey: "group:kick", userAdminRequired: true, botAdminRequired: true },
      {
        actor: owner,
        authMetadata: {
          id: GROUP,
          announce: false,
          participants: [
            { id: BOT, admin: null },
            { id: OWNER, admin: "admin" },
          ],
        },
      },
    ),
    "denied",
    "botAdmin",
  );
  same(
    "reason: entitlement",
    checkAuth({ entitlement: "plus" }, {}, { entitled: () => false }),
    "denied",
    "entitlement",
  );

  {
    // LID/phone-number alias verification through authorize.
    const aliasPn = "201070000044@s.whatsapp.net";
    const aliasLid = "777000044@lid";
    const fakeSameDigitsLid = "201070000044@lid";
    const botLid = "777000099@lid";
    perms.grantRole(aliasPn, "owner");
    store.storeLidPnMapping(aliasLid, aliasPn);
    store.storeLidPnMapping(botLid, BOT);
    const aliasRoster = {
      id: GROUP,
      announce: false,
      participants: [
        { id: botLid, admin: "admin" },
        { id: aliasPn, admin: "admin" },
        { id: fakeSameDigitsLid, admin: null },
      ],
    };
    same(
      "verified LID alias matches the PN admin and the bot LID participant",
      checkAuth(
        { permissionKey: "group:kick", userAdminRequired: true, botAdminRequired: true },
        { actor: from(aliasLid, GROUP), source: "reaction", authMetadata: aliasRoster },
      ),
      "ok",
      undefined,
    );
    same(
      "unmapped same-digit LID is refused",
      checkAuth(
        { permissionKey: "status" },
        { actor: from(fakeSameDigitsLid, GROUP), authMetadata: aliasRoster },
      ),
      "denied",
      "permission",
    );
    const adminAliasRoster = {
      id: GROUP,
      announce: true,
      participants: [
        { id: botLid, admin: "admin" },
        { id: aliasPn, admin: "admin" },
      ],
    };
    same(
      "verified LID alias matches PN group admin in admins-only group",
      checkAuth(
        {},
        { actor: from(aliasLid, GROUP), authMetadata: adminAliasRoster },
      ),
      "ok",
      undefined,
    );
  }
}

section("data result type");
{
  const callData = (overrides = {}) =>
    call({ capabilityId: "test.data", params: { value: 21 }, ...overrides });

  // Running a data capability neither stores an artifact nor evicts existing ones.
  const kept = [];
  for (let i = 0; i < artifacts.MAX_FILES_PER_ACTOR; i += 1) {
    kept.push(
      artifacts.putArtifact({
        bytes: Buffer.from(`keep-${i}`),
        mime: "text/plain",
        name: `keep-${i}.txt`,
        actor: user,
        chat: USER,
      }),
    );
  }
  const okData = await callData();
  equal("data invoke succeeds", okData.status, "ok");
  equal("data payload returned", okData.data?.doubled, 42);
  equal("no artifact id returned", okData.artifact, undefined);
  equal("no artifacts array returned", okData.artifacts, undefined);
  equal(
    "existing sender artifacts untouched",
    kept.filter((id) => artifacts.getArtifact(id)).length,
    artifacts.MAX_FILES_PER_ACTOR,
  );
  artifacts.clear();

  // Same gate, auth, entitlement, parse, failure, cancel, revocation, and account epoch checks.
  same("data invalid input", await callData({ params: { value: "x" } }), "failed", "INVALID_INPUT");
  same(
    "data handler failure",
    await callData({ params: { value: 1, fail: "BOOM" } }),
    "failed",
    "BOOM",
  );
  same("data forged actor", await callData({ actor: { id: OWNER } }), "denied", "actor");
  same("data missing epoch", await callData({ accountEpoch: undefined }), "stale", "account");
  same(
    "data entitlement refused on Free",
    await call({ capabilityId: "test.data.plus", params: {} }),
    "denied",
    "entitlement",
  );

  runtime.setEnabled("ping", false);
  same("data disabled command", await callData(), "disabled", "disabled");
  runtime.setEnabled("ping", true);

  runtime.setPermission("ping", "OWNER_ONLY");
  same("data permission denied", await callData(), "denied", "permission");
  runtime.setPermission("ping", "MEMBERS");

  // Mid-flight permission revocation suppresses data return.
  {
    const job = callData({ params: { value: 7, wait: 60 } });
    await sleep(15);
    runtime.setPermission("ping", "OWNER_ONLY");
    const revoked = await job;
    same("data mid-flight permission revoke", revoked, "denied", "permission");
    equal("revoked data result has no data", revoked.data, undefined);
    runtime.setPermission("ping", "MEMBERS");
  }

  // Mid-flight cancellation suppresses data return.
  {
    const controller = new AbortController();
    const job = callData({ params: { value: 7, wait: 60 }, signal: controller.signal });
    await sleep(15);
    controller.abort();
    const aborted = await job;
    same("data mid-flight cancel", aborted, "cancelled", "aborted");
    equal("cancelled data result has no data", aborted.data, undefined);
  }

  // Mid-flight account epoch change returns stale with no data.
  {
    const job = callData({ params: { value: 7, wait: 60 } });
    await sleep(15);
    store.advanceAccountEpoch();
    const stale = await job;
    same("data mid-flight account epoch change", stale, "stale", "account");
    equal("stale data result has no data", stale.data, undefined);
  }
}

finish();
