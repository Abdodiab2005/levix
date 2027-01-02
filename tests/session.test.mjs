// The WhatsApp session state machine (src/core/session.js).
//
// No network, no phone, no Baileys: the socket factory, the listener wiring and
// the post-connect work are all injected, so what is under test here is the
// lifecycle itself — how many sockets get made, when a retry is scheduled and
// for how long, and which closes are terminal.
//
// That is the whole point of pulling the state machine out of the connection
// handler: the rules can be stated as facts instead of hoped for.

import { EventEmitter } from "node:events";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  equal,
  finish,
  require as harnessRequire,
  ok,
  section,
  useTempDataDir,
} from "./harness.mjs";

useTempDataDir("levix-session");

const { WhatsAppSession, SESSION_STATES, parseStartOptions, normalizePairingPhone } = await import(
  "../src/core/session.js"
);
const { accountEpoch, advanceAccountEpoch } = await import("../src/utils/storage.esm.js");
const { RETRY_SCHEDULE_MS, MAX_RETRIES, PAIRING_CODE_REQUEST_TIMEOUT_MS } = await import(
  "../src/config/constants.js"
);
const {
  classifyDisconnect,
  CONNECTION_FAILURE_405,
  RUNTIME_READY,
  runConnectionBarrier,
  warmGroupMetadata,
} = await import("../src/core/connection.js");
const { getErrorCodeFromStreamError } = await import("@whiskeysockets/baileys");
const { DisconnectReason } = await import("@whiskeysockets/baileys");

const S = SESSION_STATES;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** A Boom-shaped close, the way Baileys reports one. */
const closedWith = (statusCode, message = "test") => ({
  error: { message, output: { statusCode, payload: { error: message } } },
  date: new Date(),
});

const silent = { info() {}, warn() {}, error() {}, debug() {}, trace() {} };

/**
 * A session wired to fake sockets.
 *
 * `harness.sockets` is every socket ever created, in order — the count is what
 * proves "start is idempotent" and "a stale close cannot make a second one".
 * `harness.push(update)` delivers a connection.update to the CURRENT socket, so
 * a test can also aim one at an old socket on purpose.
 */
function makeHarness({
  paired = false,
  retryDelaysMs,
  clearAll,
  isLinked,
  realClear = false,
} = {}) {
  const sockets = [];
  const events = [];

  const createSocket = async (opts = {}) => {
    const sock = {
      index: sockets.length,
      user: null,
      ended: 0,
      loggedOut: 0,
      fenced: 0,
      ev: new EventEmitter(),
      async end() {
        this.ended += 1;
      },
      async logout() {
        this.loggedOut += 1;
      },
      async requestPairingCode(phone) {
        this.pairingPhone = phone;
        return "ABCD1234";
      },
      pairingCodeOption: Boolean(opts.pairingCode),
      updates: null,
    };
    sockets.push(sock);
    return {
      sock,
      saveCreds: async () => {},
      clearAll,
      fence: () => {
        sock.fenced += 1;
      },
      isPaired: paired,
    };
  };

  const attachListeners = (sock, { onConnectionUpdate }) => {
    sock.updates = onConnectionUpdate;
  };

  const session = new WhatsAppSession({
    createSocket,
    attachListeners,
    onOpen: async () => {},
    emit: (event, payload) => events.push({ event, payload }),
    retryDelaysMs,
    checkConsent: () => ({ ok: true }),
    log: silent,
    pairingCodeDelayMs: 0,
    isLinked: isLinked ?? (() => paired),
    clearDirectory: realClear
      ? undefined
      : () => {
          events.push({ event: "directory_cleared", payload: null });
        },
  });

  return {
    session,
    sockets,
    events,
    latest: () => sockets[sockets.length - 1],
    push: (update, socket = sockets[sockets.length - 1]) => socket.updates(update),
  };
}

// ---------------------------------------------------------------------------

section("the retry schedule is 5/10/15/20/25 seconds, staged and linear");

equal(
  "the exact ladder",
  JSON.stringify([...RETRY_SCHEDULE_MS]),
  JSON.stringify([5000, 10000, 15000, 20000, 25000]),
);
equal("five attempts", MAX_RETRIES, 5);
ok("the schedule is frozen", Object.isFrozen(RETRY_SCHEDULE_MS));
{
  const steps = RETRY_SCHEDULE_MS.map((ms, i) => (i ? ms - RETRY_SCHEDULE_MS[i - 1] : ms));
  ok(
    "every step is the same 5s — linear, not exponential",
    steps.every((s) => s === 5000),
  );
}

section("a session does nothing until it is asked to");

{
  const h = makeHarness();
  equal("it starts idle", h.session.state, S.IDLE);
  equal("no socket was created", h.sockets.length, 0);
  ok("and it says it can be started", h.session.getState().canStart);
}

section("Start creates exactly one socket, however many times it is pressed");

{
  const h = makeHarness();
  await h.session.start();
  equal("one socket", h.sockets.length, 1);

  await h.session.start();
  await h.session.start();
  equal("pressing it again creates nothing", h.sockets.length, 1);

  // Five callers racing, none of them awaited before the next one starts.
  const h2 = makeHarness();
  await Promise.all(Array.from({ length: 5 }, () => h2.session.start()));
  equal("five concurrent starts still make one socket", h2.sockets.length, 1);

  // …and once it is open.
  h2.latest().user = { id: "1@s.whatsapp.net" };
  await h2.push({ connection: "open" });
  equal("it is connected", h2.session.state, S.CONNECTED);
  await h2.session.start();
  equal("starting a connected session is a no-op", h2.sockets.length, 1);
  ok("and it reports it cannot be started", !h2.session.getState().canStart);
}

section("a command that overtakes a start in flight wins cleanly");

{
  // A socket that takes a while to build — the window in which stop/logout can
  // land between "start was asked for" and "the socket exists".
  let release;
  const gate = new Promise((resolve) => {
    release = resolve;
  });

  const h = makeHarness({ paired: true });
  const realCreate = h.session.createSocket;
  h.session.createSocket = async (...args) => {
    await gate;
    return realCreate(...args);
  };

  const starting = h.session.start();
  const stopping = h.session.stop();
  release();
  await Promise.all([starting, stopping]);

  equal("the session really is stopped", h.session.state, S.IDLE);
  equal("no socket was left adopted", h.session.socket, null);
  equal("the one that was built got ended", h.sockets[0].ended, 1);
  await sleep(60);
  equal("and nothing reconnected behind the stop", h.sockets.length, 1);
}

{
  // The same window, but the operator unlinks instead of stopping. The
  // in-flight create adopts its socket; logout() and clearAll() each run once.
  let release;
  const gate = new Promise((resolve) => {
    release = resolve;
  });

  let cleared = 0;
  const h = makeHarness({
    paired: true,
    clearAll: async () => {
      cleared += 1;
    },
  });
  const realCreate = h.session.createSocket;
  h.session.createSocket = async (...args) => {
    await gate;
    return realCreate(...args);
  };

  const starting = h.session.start();
  const unlinking = h.session.logout();
  release();
  await Promise.all([starting, unlinking]);

  equal("the account is unlinked", h.session.state, S.LOGGED_OUT);
  equal("no live socket survived the unlink", h.session.socket, null);
  equal("the adopted socket logged out once", h.sockets[0].loggedOut, 1);
  equal("the credentials were cleared once", cleared, 1);
  await sleep(60);
  equal("and nothing came back", h.sockets.length, 1);
}

section("pairing: a QR that nobody scans is not replaced by another one");

{
  const h = makeHarness({ paired: false });
  await h.session.start();
  await h.push({ qr: "QR-ONE" });

  equal("the state says a code is waiting", h.session.state, S.WAITING_FOR_QR);
  equal("the code is readable for a dashboard that loads late", h.session.qr, "QR-ONE");
  ok(
    "the QR went out to whoever is listening",
    h.events.some((e) => e.event === "qr"),
  );

  // The connection drops before a phone ever scanned it.
  await h.push({ connection: "close", lastDisconnect: closedWith(DisconnectReason.timedOut) });

  equal("the pairing attempt ends", h.session.state, S.DISCONNECTED);
  equal("no second socket was created", h.sockets.length, 1);
  equal("the stale code is gone", h.session.qr, null);
  ok(
    "the panel is told the code is gone",
    h.events.some((e) => e.event === "qr_cleared"),
  );
  ok("and it can be started by hand again", h.session.getState().canStart);

  await sleep(60);
  equal("still no reconnect after waiting", h.sockets.length, 1);

  await h.session.start();
  equal("a manual start begins a fresh attempt", h.sockets.length, 2);
  await h.session.stop();
}

section("pairing: a scan is not a failed attempt");

{
  const h = makeHarness({ paired: false, retryDelaysMs: [30, 60] });
  await h.session.start();
  await h.push({ qr: "QR-TWO" });

  // WhatsApp's own login handshake: the phone scans, then the server asks for
  // the connection to be made again.
  await h.push({ isNewLogin: true });
  equal("the session is linking", h.session.state, S.LINKING);
  equal("the code is cleared once it has been used", h.session.qr, null);

  await h.push({
    connection: "close",
    lastDisconnect: closedWith(DisconnectReason.restartRequired),
  });
  equal("a restart-required close is retried, not abandoned", h.session.state, S.RECONNECTING);

  await sleep(120);
  equal("the retry actually made a second socket", h.sockets.length, 2);
  await h.session.stop();
}

section("an authenticated session reconnects on its own");

{
  const h = makeHarness({ paired: true });
  await h.session.start();
  h.latest().user = { id: "1@s.whatsapp.net" };
  await h.push({ connection: "open" });
  equal("connected", h.session.state, S.CONNECTED);
  equal("the retry counter is clear", h.session.getState().attempt, 0);

  await h.push({
    connection: "close",
    lastDisconnect: closedWith(DisconnectReason.connectionClosed),
  });

  const state = h.session.getState();
  equal("it is reconnecting", state.state, S.RECONNECTING);
  equal("this is attempt one", state.attempt, 1);

  const wait = state.nextRetryAt - Date.now();
  ok(`attempt 1 waits ~5s (got ${Math.round(wait)}ms)`, wait > 4500 && wait <= 5000);

  // The retry is the backend's, not a browser's. Nothing in this file has ever
  // constructed a socket.io server, an Express app or a browser client — the
  // whole ladder above ran with no listener but a recording array.
  ok(
    "the retry was scheduled with nothing listening but a plain array",
    Array.isArray(h.events) && h.session.getState().nextRetryAt !== null,
  );

  await h.session.stop();
  equal("stopping cancels the pending retry", h.session.getState().nextRetryAt, null);
  await sleep(80);
  equal("and no socket appeared", h.sockets.length, 1);
}

section("…in order, and only one at a time, until it gives up");

{
  // The same ladder, shrunk so the test does not take 75 seconds. The real
  // numbers are asserted at the top of this file.
  const delays = [20, 40, 60, 80, 100];
  const h = makeHarness({ paired: true, retryDelaysMs: delays });
  await h.session.start();
  h.latest().user = { id: "1@s.whatsapp.net" };
  await h.push({ connection: "open" });

  const observed = [];
  for (let attempt = 1; attempt <= delays.length; attempt += 1) {
    await h.push({
      connection: "close",
      lastDisconnect: closedWith(DisconnectReason.connectionLost),
    });
    const state = h.session.getState();
    equal(`attempt ${attempt} is counted`, state.attempt, attempt);
    observed.push(Math.round(state.nextRetryAt - Date.now()));
    // Exactly one retry is pending at any moment.
    equal(`only one socket is alive at attempt ${attempt}`, h.sockets.length, attempt);
    await sleep(delays[attempt - 1] + 40);
    equal(`the retry produced socket ${attempt + 1}`, h.sockets.length, attempt + 1);
  }

  ok(
    `the delays climb in order (${observed.join(", ")})`,
    observed.every((ms, i) => i === 0 || ms > observed[i - 1]),
  );

  // One more close, with the schedule used up.
  await h.push({
    connection: "close",
    lastDisconnect: closedWith(DisconnectReason.connectionLost),
  });
  equal("it gives up", h.session.state, S.RETRY_EXHAUSTED);
  ok("but says it can be started again", h.session.getState().canStart);
  await sleep(160);
  equal("and really stopped trying", h.sockets.length, delays.length + 1);

  // Retry exhaustion must never take Levix down with it. Two ways of saying so:
  // this process is still here to run the line, and there is no exit in the
  // module that would have ended it.
  {
    const { readFileSync } = await import("node:fs");
    const { fileURLToPath } = await import("node:url");
    const source = readFileSync(
      fileURLToPath(new URL("../src/core/session.js", import.meta.url)),
      "utf8",
    );
    ok("the session never exits the process", !/process\.exit/.test(source));
  }
}

section("a reconnect re-binds the scheduled jobs, and only once each");

{
  // Two halves of one guarantee.
  //
  // (1) the session hands initializeScheduledJobs to EVERY open, including a
  //     reconnect, because the jobs have to be bound to the new socket; and
  // (2) the scheduler stops the previous cron task for the same id before it
  //     schedules it again. Without (2), a weekly message goes out twice after
  //     the first reconnect and three times after the second.

  const { scheduleNewJob } = harnessRequire("./scheduler.cjs");
  const { saveSchedule } = await import("../src/utils/storage.esm.js");

  const job = {
    id: "reconnect-dupe-check",
    type: "recurring",
    targetJid: "1@s.whatsapp.net",
    message: "hello",
    cronString: "0 0 * * *",
    status: "active",
    creatorJid: "1@s.whatsapp.net",
  };
  saveSchedule(job);

  // The same module object the scheduler resolved, so patching it is visible
  // there. `import cron from "node-cron"` is a DIFFERENT object under CJS
  // interop and patching that one silently does nothing.
  const cron = harnessRequire("node-cron");
  const realSchedule = cron.schedule;
  let created = 0;
  let stopped = 0;
  // Every task made here is kept so it can be stopped again: a live cron task
  // holds a ref'd timer, and one left running keeps this process alive forever.
  const madeHere = [];

  cron.schedule = (...args) => {
    created += 1;
    const task = realSchedule.apply(cron, args);
    const realStop = task.stop.bind(task);
    madeHere.push(realStop);
    task.stop = (...stopArgs) => {
      stopped += 1;
      return realStop(...stopArgs);
    };
    return task;
  };

  try {
    const sock = { async sendMessage() {} };

    scheduleNewJob(sock, job);
    equal("the job is scheduled once", created, 1);
    equal("nothing has been stopped yet", stopped, 0);

    // Exactly what a reconnect does to an already-scheduled job.
    scheduleNewJob(sock, job);
    equal("scheduling it again makes a new task", created, 2);
    equal("…after stopping the old one", stopped, 1);
    equal("so one task is live, not two", created - stopped, 1);

    scheduleNewJob(sock, job);
    equal("and still one after a third", created - stopped, 1);
  } finally {
    cron.schedule = realSchedule;
    for (const stop of madeHere) {
      try {
        stop();
      } catch {}
    }
  }

  // The session side: every open re-binds, against the socket that is live now.
  const bound = [];
  const h = makeHarness({ paired: true, retryDelaysMs: [20, 40] });
  h.session.initializeScheduledJobs = (sock) => bound.push(sock);
  // The default onOpen is a stub in this harness, so wire the one part of the
  // real handler under test here: it is handed the scheduler and the socket.
  h.session.onOpen = async (sock, initializeScheduledJobs) => {
    if (initializeScheduledJobs) initializeScheduledJobs(sock);
  };

  await h.session.start();
  const firstSocket = h.latest();
  firstSocket.user = { id: "1@s.whatsapp.net" };
  await h.push({ connection: "open" });
  equal("the first open binds the jobs", bound.length, 1);

  await h.push({
    connection: "close",
    lastDisconnect: closedWith(DisconnectReason.connectionLost),
  });
  await sleep(60);
  const secondSocket = h.latest();
  secondSocket.user = { id: "1@s.whatsapp.net" };
  await h.push({ connection: "open" });

  equal("so does the reconnect", bound.length, 2);
  ok("…and against the NEW socket", bound[1] === secondSocket && bound[1] !== firstSocket);

  await h.session.stop();
}

section("a successful open clears the counter");

{
  const h = makeHarness({ paired: true, retryDelaysMs: [20, 40, 60, 80, 100] });
  await h.session.start();
  h.latest().user = { id: "1@s.whatsapp.net" };
  await h.push({ connection: "open" });

  await h.push({
    connection: "close",
    lastDisconnect: closedWith(DisconnectReason.connectionLost),
  });
  equal("one attempt used", h.session.getState().attempt, 1);
  await sleep(60);

  h.latest().user = { id: "1@s.whatsapp.net" };
  await h.push({ connection: "open" });
  equal("connected again", h.session.state, S.CONNECTED);
  equal("the counter is back to zero", h.session.getState().attempt, 0);

  await h.push({
    connection: "close",
    lastDisconnect: closedWith(DisconnectReason.connectionLost),
  });
  equal("so the next failure is attempt one again", h.session.getState().attempt, 1);
  await h.session.stop();
}

section("a replaced socket cannot reach back");

{
  const h = makeHarness({ paired: true, retryDelaysMs: [20, 40] });
  await h.session.start();
  const first = h.sockets[0];
  h.latest().user = { id: "1@s.whatsapp.net" };
  await h.push({ connection: "open" });

  await h.push({
    connection: "close",
    lastDisconnect: closedWith(DisconnectReason.connectionLost),
  });
  await sleep(60);
  equal("a second socket exists", h.sockets.length, 2);
  h.sockets[1].user = { id: "1@s.whatsapp.net" };
  await h.push({ connection: "open" });
  equal("and it is the live one", h.session.state, S.CONNECTED);

  // The old socket finally gets round to reporting its own death.
  await h.push(
    { connection: "close", lastDisconnect: closedWith(DisconnectReason.connectionLost) },
    first,
  );
  equal("the stale close changed nothing", h.session.state, S.CONNECTED);
  await sleep(80);
  equal("and scheduled nothing", h.sockets.length, 2);

  // Same for a QR from a socket nobody is using any more.
  await h.push({ qr: "STALE-QR" }, first);
  equal("a stale QR is ignored too", h.session.qr, null);
  await h.session.stop();
}

section("terminal closes: logged out");

{
  let cleared = 0;
  const h = makeHarness({
    paired: true,
    retryDelaysMs: [20, 40],
    clearAll: async () => {
      cleared += 1;
    },
  });
  await h.session.start();
  h.latest().user = { id: "1@s.whatsapp.net" };
  await h.push({ connection: "open" });
  await h.push({ qr: "SHOULD-NOT-SURVIVE" });

  await h.push({ connection: "close", lastDisconnect: closedWith(DisconnectReason.loggedOut) });

  equal("the state is logged out", h.session.state, S.LOGGED_OUT);
  equal("the credentials were cleared", cleared, 1);
  equal("the QR state is clean", h.session.qr, null);
  ok("it is startable by hand", h.session.getState().canStart);

  await sleep(120);
  equal("nothing reconnected", h.sockets.length, 1);

  await h.session.start();
  equal("a manual start pairs again", h.sockets.length, 2);
  await h.session.stop();
}

section("terminal closes: 405");

{
  let cleared = 0;
  const h = makeHarness({
    paired: true,
    retryDelaysMs: [20, 40],
    clearAll: async () => {
      cleared += 1;
    },
  });
  await h.session.start();
  h.latest().user = { id: "1@s.whatsapp.net" };
  await h.push({ connection: "open" });

  await h.push({
    connection: "close",
    lastDisconnect: closedWith(CONNECTION_FAILURE_405, "Connection Failure"),
  });

  equal("it stops rather than hammering WhatsApp", h.session.state, S.DISCONNECTED);
  equal("the pairing was left alone", cleared, 0);
  ok("the reason is reported", h.session.getState().reason === "connection_failure");

  await sleep(120);
  equal("no automatic reconnect", h.sockets.length, 1);
  ok("and it can still be started by hand", h.session.getState().canStart);
}

section("classifying a close");

{
  const loggedOut = classifyDisconnect(DisconnectReason.loggedOut);
  ok("loggedOut is terminal", loggedOut.terminal && loggedOut.loggedOut);
  equal("…and comes from the Baileys enum, not a magic number", DisconnectReason.loggedOut, 401);

  const failure = classifyDisconnect(CONNECTION_FAILURE_405);
  equal("405 is a named constant", CONNECTION_FAILURE_405, 405);
  ok("405 is terminal", failure.terminal);
  ok("…but never a credential wipe", !failure.loggedOut);

  ok("403 is terminal", classifyDisconnect(DisconnectReason.forbidden).terminal);
  ok("…and is not treated as a logout", !classifyDisconnect(DisconnectReason.forbidden).loggedOut);

  ok("515 is recoverable", !classifyDisconnect(DisconnectReason.restartRequired).terminal);
  ok(
    "…and marked as the pairing handshake",
    classifyDisconnect(DisconnectReason.restartRequired).restartRequired,
  );

  for (const code of [
    DisconnectReason.connectionClosed,
    DisconnectReason.connectionLost,
    DisconnectReason.badSession,
    DisconnectReason.unavailableService,
    undefined,
  ]) {
    ok(`${code ?? "no status"} is retried`, !classifyDisconnect(code).terminal);
  }
}

// What a `<stream:error>` node turns into, which is what decides whether a
// working pairing survives. Baileys 7.2.0 rewrote this mapping to follow
// WhatsApp Web: a `<conflict>` whose type is not `replaced`, and a stream
// error with `code="516"`, are device removal and now report 401, so Levix
// clears the credentials on both. In 7.0.2 the first reported 440 and the
// second fell through as unmapped, and neither wiped anything. A code-less
// stream error reported 500 then and reports 408 now; both are retried.
//
// Driven through Baileys' own mapper, so a later change to it fails here
// rather than on someone's phone.
section("a stream error decides whether the pairing survives");

{
  const streamError = (attrs, children = []) => ({
    tag: "stream:error",
    attrs,
    content: children.map((child) => ({ tag: child, attrs: {}, content: undefined })),
  });
  const conflict = (type) => ({
    tag: "stream:error",
    attrs: {},
    content: [{ tag: "conflict", attrs: type ? { type } : {}, content: undefined }],
  });

  const expected = [
    ["a replaced conflict", conflict("replaced"), 440, { terminal: false, wipes: false }],
    ["a device_removed conflict", conflict("device_removed"), 401, { terminal: true, wipes: true }],
    ["a conflict with no type", conflict(null), 401, { terminal: true, wipes: true }],
    [
      "code 516",
      streamError({ code: "516" }, ["not-authorized"]),
      401,
      { terminal: true, wipes: true },
    ],
    ["code 515", streamError({ code: "515" }), 515, { terminal: false, wipes: false }],
    ["code 500", streamError({ code: "500" }), 500, { terminal: false, wipes: false }],
    ["no code with an ack child", streamError({}, ["ack"]), 408, { terminal: false, wipes: false }],
    ["no code and no child", streamError({}), 408, { terminal: false, wipes: false }],
  ];

  for (const [label, node, code, effect] of expected) {
    const mapped = getErrorCodeFromStreamError(node);
    equal(`${label} maps to ${code}`, mapped.statusCode, code);
    const verdict = classifyDisconnect(mapped.statusCode);
    equal(
      `${label} is ${effect.terminal ? "terminal" : "retried"}`,
      verdict.terminal,
      effect.terminal,
    );
    equal(
      `${label} ${effect.wipes ? "clears" : "keeps"} the credentials`,
      verdict.loggedOut,
      effect.wipes,
    );
  }

  // 440 is deliberately on the recoverable side even though Baileys 7.2.0
  // says not to reconnect: the ladder stops at five attempts, so the two ends
  // stop fighting inside about 75 seconds, and a network blip WhatsApp happens
  // to report as 440 does not need a person to press Start.
  equal("440 keeps the credentials", classifyDisconnect(440).loggedOut, false);
}

section("unlinking from the panel");

{
  let cleared = 0;
  const h = makeHarness({
    paired: true,
    clearAll: async () => {
      cleared += 1;
    },
  });
  await h.session.start();
  const sock = h.latest();
  sock.user = { id: "1@s.whatsapp.net" };
  await h.push({ connection: "open" });

  await h.session.logout();
  equal("WhatsApp was asked to drop the device", sock.loggedOut, 1);
  equal("the credentials went with it", cleared, 1);
  equal("the state is logged out", h.session.state, S.LOGGED_OUT);
  equal("there is no live socket left", h.session.socket, null);

  await sleep(80);
  equal("and nothing reconnected", h.sockets.length, 1);
}

section("unlink keeps staged account data pending");

{
  const { dataPath } = harnessRequire("./src/config/paths.cjs");
  const pending = dataPath("restore", "pending");
  mkdirSync(pending, { recursive: true });
  writeFileSync(join(pending, "pending.json"), "pending marker");
  const h = makeHarness({ paired: true, clearAll: async () => {}, realClear: true });
  await h.session.start();
  h.latest().user = { id: "1@s.whatsapp.net" };
  await h.push({ connection: "open" });
  const files = harnessRequire("./src/capabilities/artifacts.cjs");
  const file = files.putArtifact({ bytes: Buffer.from("x") });
  await h.session.logout();
  equal("unlink clears the files that capabilities made", files.getArtifact(file), null);
  ok("unlink leaves pending directory", existsSync(join(pending, "pending.json")));
}

section("unlinking works when there is no socket to unlink through");

{
  // 403 and 405 are terminal without clearing anything, so the dead pairing sits
  // in the database with no connection to unlink through. If unlink needed a
  // live socket the install would be stuck there.
  let socketClear = 0;
  let storeClear = 0;
  const h = makeHarness({
    paired: true,
    clearAll: async () => {
      socketClear += 1;
    },
  });
  h.session.clearCredentials = async () => {
    storeClear += 1;
  };

  await h.session.start();
  h.latest().user = { id: "1@s.whatsapp.net" };
  await h.push({ connection: "open" });
  await h.push({ connection: "close", lastDisconnect: closedWith(CONNECTION_FAILURE_405) });

  equal("the session is stuck on a refusal", h.session.state, S.DISCONNECTED);
  equal("with no socket", h.session.socket, null);
  ok("but it still offers to unlink", h.session.getState().canUnlink);

  await h.session.logout();
  equal("the credentials were cleared anyway", socketClear + storeClear, 1);
  equal("and the session says so", h.session.state, S.LOGGED_OUT);
  ok("there is nothing left to unlink", !h.session.getState().canUnlink);
}

{
  // The harder case: nothing is holding the socket's own clearAll any more —
  // the session was stopped, or this is a fresh process that has never
  // connected. Only the store-level wipe can reach the credentials now.
  let storeClear = 0;
  const h = makeHarness({
    paired: true,
    clearAll: async () => {
      throw new Error("this socket is long gone");
    },
  });
  h.session.clearCredentials = async () => {
    storeClear += 1;
  };

  await h.session.start();
  await h.session.stop();
  equal("stopped, with no socket and no clearAll", h.session.socket, null);
  ok("unlink is still on offer", h.session.getState().canUnlink);

  await h.session.logout();
  equal("the store-level wipe ran", storeClear, 1);
  equal("and the session is unlinked", h.session.state, S.LOGGED_OUT);
}

section("a pairing code never outlives the attempt that issued it");

{
  const { getQrCode } = await import("../src/utils/storage.esm.js");

  const h = makeHarness({ paired: false });
  await h.session.start();
  await h.push({ qr: "QR-PERSISTED" });
  equal("the code is on disk for GET /qr", getQrCode(), "QR-PERSISTED");

  // Ctrl+C, or systemd restarting the unit. The row must not survive: the next
  // process would serve a code nobody can scan.
  await h.session.shutdown();
  equal("shutdown took the code with it", getQrCode(), null);
}

{
  const { getQrCode, saveQrCode } = await import("../src/utils/storage.esm.js");

  // A code left behind by an older process, before this session ever ran.
  saveQrCode("QR-FROM-A-DEAD-PROCESS");
  const h = makeHarness({ paired: false });
  await h.session.start();
  equal("starting an attempt drops whatever was there", getQrCode(), null);
  await h.session.stop();
}

section("shutdown leaves nothing running");

{
  const h = makeHarness({ paired: true, retryDelaysMs: [20, 40] });
  await h.session.start();
  const sock = h.latest();
  sock.user = { id: "1@s.whatsapp.net" };
  await h.push({ connection: "open" });
  await h.push({
    connection: "close",
    lastDisconnect: closedWith(DisconnectReason.connectionLost),
  });
  equal("a retry is pending", h.session.state, S.RECONNECTING);

  await h.session.shutdown();
  equal("the pending retry is cancelled", h.session.getState().nextRetryAt, null);
  await sleep(120);
  equal("nothing reconnected during shutdown", h.sockets.length, 1);

  await h.session.start();
  equal("and a start after shutdown does nothing", h.sockets.length, 1);
}

section("a pending reconnect keeps a headless process alive");

{
  // Not a style point: with an unref'd timer this child exits during the wait
  // and a headless Levix silently stops reconnecting. Only a separate process
  // can answer "did it stay alive".
  const { spawnSync } = await import("node:child_process");
  const { mkdtempSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { fileURLToPath } = await import("node:url");

  const here = fileURLToPath(new URL(".", import.meta.url));
  const result = spawnSync(
    process.execPath,
    [
      join(here, "fixtures", "reconnect-liveness.mjs"),
      "--data",
      mkdtempSync(join(tmpdir(), "levix-liveness-")),
    ],
    { encoding: "utf8", timeout: 30000, env: { ...process.env, LEVIX_DATA_DIR: "" } },
  );

  const out = `${result.stdout || ""}${result.stderr || ""}`;
  ok(
    "the process was still there when the retry fired",
    out.includes("RECONNECTED"),
    out.trim().split("\n").slice(-3).join(" | "),
  );
  ok("…and not because it never left", !out.includes("EXITED_BEFORE_RETRY"));
}

section("a socket that will not even be created");

{
  const h = makeHarness();
  h.session.createSocket = async () => {
    throw new Error("no network");
  };
  await h.session.start();
  equal("the failure is a state, not a crash", h.session.state, S.ERROR);
  ok("and it can be retried by hand", h.session.getState().canStart);
}

section("pairing phone numbers are digits with a country code");

{
  equal("strips plus and spaces", normalizePairingPhone("+20 10 1234 5678"), "201012345678");
  equal("accepts Arabic-Indic digits", normalizePairingPhone("٢٠١٠١٢٣٤٥٦٧٨"), "201012345678");
  let leadingZero = false;
  try {
    normalizePairingPhone("01012345678");
  } catch (error) {
    leadingZero = error.code === "PAIRING_PHONE";
  }
  ok("a local number starting with 0 is rejected", leadingZero);
  equal("qr is the default method", parseStartOptions({}).method, "qr");
  equal(
    "pairing keeps the number",
    parseStartOptions({ method: "pairing", phone: "201012345678" }).phone,
    "201012345678",
  );
  let threw = false;
  try {
    parseStartOptions({ method: "pairing", phone: "12" });
  } catch (error) {
    threw = error.code === "PAIRING_PHONE";
  }
  ok("a short number is rejected before a socket exists", threw);
}

section("pairing code is chosen before the socket is created");

{
  const h = makeHarness();
  let threw = false;
  try {
    await h.session.start({ method: "pairing", phone: "99" });
  } catch (error) {
    threw = error.code === "PAIRING_PHONE";
  }
  ok("invalid pairing start throws", threw);
  equal("and creates no socket", h.sockets.length, 0);
}

{
  const h = makeHarness();
  await h.session.start({ method: "pairing", phone: "201012345678" });
  equal("one socket", h.sockets.length, 1);
  await h.push({ qr: "should-not-be-shown" });
  equal("the pairing code is on offer", h.session.pairingCode, "ABCD1234");
  equal("the QR is not stored", h.session.qr, null);
  ok("no qr event was emitted", !h.events.some((e) => e.event === "qr"));
  ok(
    "the pairing_code event carries the code",
    h.events.some(
      (e) =>
        e.event === "pairing_code" &&
        e.payload.code === "ABCD1234" &&
        e.payload.phone === "201012345678",
    ),
  );
  equal("the number was given to Baileys", h.latest().pairingPhone, "201012345678");
  ok("getState does not include the code", h.session.getState().hasPairingCode === true);
  ok("the snapshot has no code field", h.session.getState().pairingCode === undefined);
}

{
  const h = makeHarness({ paired: true });
  await h.session.start({ method: "pairing", phone: "201012345678" });
  equal("a paired install still just connects", h.session.state, S.STARTING);
  equal("it never asked for a code", h.latest().pairingPhone, undefined);
  equal("createSocket was not asked for a pairing code", h.latest().pairingCodeOption, false);
  ok("getState.linked is true for a known session", h.session.getState().linked === true);
}

section("internet state: pausing when offline and restarting when online");

{
  const h = makeHarness({ paired: true, retryDelaysMs: [100, 200, 300] });
  await h.session.start();
  await h.push({ connection: "open" });
  equal("starts connected", h.session.state, S.CONNECTED);

  // Device goes offline
  await h.session.setInternetOnline(false);
  equal("session is paused when offline", h.session.state, S.PAUSED);
  equal("isOnline is false in state", h.session.getState().isOnline, false);
  equal("socket was ended", h.latest().ended, 1);

  // A close while offline stays paused and does not burn retries
  await h.push(closedWith(500, "network down"));
  equal("stays paused after close", h.session.state, S.PAUSED);
  equal("retry count stays 0", h.session.getState().attempt, 0);

  // Device comes back online
  await h.session.setInternetOnline(true);
  equal("restoring internet restarts session", h.session.state, S.STARTING);
  equal("new socket created", h.sockets.length, 2);
  await h.push({ connection: "open" });
  equal("connected again", h.session.state, S.CONNECTED);
}

section("a network change never starts a session nobody asked to run");

for (const [label, setup, expected] of [
  ["a new install that was never started", async () => {}, S.IDLE],
  [
    "a session the operator stopped",
    async (h) => {
      await h.session.start();
      await h.push({ connection: "open" });
      await h.session.stop();
    },
    S.IDLE,
  ],
  [
    "an unlinked session",
    async (h) => {
      await h.session.start();
      await h.push({ connection: "open" });
      await h.session.logout();
    },
    S.LOGGED_OUT,
  ],
]) {
  const h = makeHarness({ paired: true });
  await setup(h);
  equal(`${label}: starting state`, h.session.state, expected);
  const sockets = h.sockets.length;
  await h.session.setInternetOnline(false);
  equal(`${label}: going offline keeps the state`, h.session.state, expected);
  equal(`${label}: offline is still reported`, h.session.getState().isOnline, false);
  await h.session.setInternetOnline(true);
  equal(`${label}: coming back online keeps the state`, h.session.state, expected);
  equal(`${label}: no socket is created`, h.sockets.length, sockets);
}

{
  // Start pressed while offline is still honoured once the network returns.
  const h = makeHarness({ paired: true });
  await h.session.setInternetOnline(false);
  await h.session.start();
  equal("start while offline waits paused", h.session.state, S.PAUSED);
  equal("start while offline opens no socket", h.sockets.length, 0);
  await h.session.setInternetOnline(true);
  equal("network restore runs the requested start", h.session.state, S.STARTING);
  equal("one socket after restore", h.sockets.length, 1);
}

{
  // A paired bot whose retries ran out still recovers when the network returns.
  const h = makeHarness({ paired: true, retryDelaysMs: [10] });
  await h.session.start();
  await h.push({ connection: "open" });
  await h.push({
    connection: "close",
    lastDisconnect: closedWith(DisconnectReason.connectionLost),
  });
  await sleep(40);
  await h.push({
    connection: "close",
    lastDisconnect: closedWith(DisconnectReason.connectionLost),
  });
  equal("retries exhausted", h.session.state, S.RETRY_EXHAUSTED);
  const sockets = h.sockets.length;
  await h.session.setInternetOnline(false);
  equal("exhausted session pauses offline", h.session.state, S.PAUSED);
  await h.session.setInternetOnline(true);
  equal("exhausted session restarts on restore", h.session.state, S.STARTING);
  equal("one new socket", h.sockets.length, sockets + 1);
}

section(
  "auth fence closes before clearing credentials and on socket teardown, without affecting reconnect",
);

{
  // 1. logout() fences the old auth state before clearAll and clearDirectory run.
  const order = [];
  const h = makeHarness({
    paired: true,
    clearAll: async () => {
      order.push(`clearAll:fenced=${h.sockets[0].fenced}`);
    },
  });
  const realCreate = h.session.createSocket;
  h.session.createSocket = async (...args) => {
    const created = await realCreate(...args);
    const origFence = created.fence;
    created.fence = () => {
      order.push("fence");
      origFence();
    };
    return created;
  };
  h.session.clearDirectory = () => {
    order.push(`clearDirectory:fenced=${h.sockets[0].fenced}`);
  };

  await h.session.start();
  await h.push({ connection: "open" });
  equal("active socket is not fenced while connected", h.sockets[0].fenced, 0);

  await h.session.logout();
  equal("logout fenced the socket auth state", h.sockets[0].fenced, 1);
  equal(
    "logout fenced before clearAll and clearDirectory",
    order.join(","),
    "fence,clearAll:fenced=1,clearDirectory:fenced=1",
  );
}

{
  // 2. DisconnectReason.loggedOut close fences before clearAll and clearDirectory.
  const order = [];
  const h = makeHarness({
    paired: true,
    clearAll: async () => {
      order.push(`clearAll:fenced=${h.sockets[0].fenced}`);
    },
  });
  const realCreate = h.session.createSocket;
  h.session.createSocket = async (...args) => {
    const created = await realCreate(...args);
    const origFence = created.fence;
    created.fence = () => {
      order.push("fence");
      origFence();
    };
    return created;
  };
  h.session.clearDirectory = () => {
    order.push(`clearDirectory:fenced=${h.sockets[0].fenced}`);
  };

  await h.session.start();
  await h.push({ connection: "open" });
  await h.push({ connection: "close", lastDisconnect: closedWith(DisconnectReason.loggedOut) });

  equal("loggedOut close fenced the socket auth state", h.sockets[0].fenced, 1);
  equal(
    "loggedOut close fenced before clearAll and clearDirectory",
    order.join(","),
    "fence,clearAll:fenced=1,clearDirectory:fenced=1",
  );
}

{
  // 3. Reconnect and stop fence the old socket without fencing the new socket.
  const h = makeHarness({ paired: true, retryDelaysMs: [20, 40] });
  await h.session.start();
  await h.push({ connection: "open" });
  equal("first socket starts unfenced", h.sockets[0].fenced, 0);

  await h.session.reconnect();
  equal("reconnect created second socket", h.sockets.length, 2);
  equal("first socket was fenced on teardown", h.sockets[0].fenced, 1);
  equal("second socket auth state is unfenced", h.sockets[1].fenced, 0);

  await h.session.stop();
  equal("stop fenced the second socket", h.sockets[1].fenced, 1);
}

{
  // 4. Overtaken start fences the discarded socket.
  let release;
  const gate = new Promise((resolve) => {
    release = resolve;
  });
  const h = makeHarness({ paired: true });
  const realCreate = h.session.createSocket;
  h.session.createSocket = async (...args) => {
    await gate;
    return realCreate(...args);
  };

  const starting = h.session.start();
  const stopping = h.session.stop();
  release();
  await Promise.all([starting, stopping]);
  equal("overtaken socket auth state was fenced when discarded", h.sockets[0].fenced, 1);
}

{
  // 5. Real useDatabaseAuthState wired into WhatsAppSession: a pending Baileys
  // commitWithRetry from the old socket is blocked when session.logout() runs.
  const { addTransactionCapability } = await import("@whiskeysockets/baileys");
  const { AUTH_STORE_FENCED, useDatabaseAuthState } = await import(
    "../src/auth/use-database-auth-state.js"
  );
  const store = harnessRequire("./src/db/store.cjs");
  store.authClearAll();

  const authStates = [];
  const session = new WhatsAppSession({
    createSocket: async () => {
      const auth = await useDatabaseAuthState();
      authStates.push(auth);
      const sock = {
        user: { id: "1@s.whatsapp.net" },
        ev: new EventEmitter(),
        async end() {},
        async logout() {},
      };
      return {
        sock,
        saveCreds: auth.saveCreds,
        clearAll: auth.clearAll,
        fence: auth.fence,
        isPaired: true,
      };
    },
    attachListeners: (sock, { onConnectionUpdate }) => {
      sock.updates = onConnectionUpdate;
    },
    onOpen: async () => {},
    checkConsent: () => ({ ok: true }),
    log: silent,
    isLinked: () => true,
    clearDirectory: () => {},
  });

  await session.start();
  equal("session starts in starting state", session.state, S.STARTING);
  equal("one real auth state created", authStates.length, 1);
  const oldAuth = authStates[0];
  const txKeys = addTransactionCapability(oldAuth.state.keys, silent, {
    maxCommitRetries: 4,
    delayBetweenTriesMs: 25,
  });

  let attempts = 0;
  let logoutPromise = null;
  const originalApply = store.authApply;
  store.authApply = (entries) => {
    attempts += 1;
    if (attempts === 1) {
      setTimeout(() => {
        logoutPromise = session.logout();
      }, 5);
      throw new Error("sqlite-busy-before-logout");
    }
    return originalApply(entries);
  };

  let commitErr = null;
  try {
    await txKeys.transaction(async () => {
      await txKeys.set({ session: { "stale-peer@s.whatsapp.net": { v: 1 } } });
    }, "send-before-logout");
  } catch (err) {
    commitErr = err;
  } finally {
    store.authApply = originalApply;
  }

  if (logoutPromise) await logoutPromise;
  equal("session is logged out", session.state, S.LOGGED_OUT);
  equal("commitWithRetry rejected with AUTH_STORE_FENCED", commitErr?.code, AUTH_STORE_FENCED);
  equal(
    "stale key was not written after session.logout()",
    store.authRead("session-stale-peer@s.whatsapp.net"),
    null,
  );
}

{
  // 6. Pairing-code failure leaves socket A in ERROR; calling start() while
  // logout() awaits A's teardown must not leave an unfenced socket B or
  // repopulate auth after unlink.
  const { AUTH_STORE_FENCED, useDatabaseAuthState } = await import(
    "../src/auth/use-database-auth-state.js"
  );
  const store = harnessRequire("./src/db/store.cjs");
  store.authClearAll();

  let notifyEnteredTeardown;
  const enteredTeardown = new Promise((resolve) => {
    notifyEnteredTeardown = resolve;
  });
  let releaseTeardown;
  const teardownGate = new Promise((resolve) => {
    releaseTeardown = resolve;
  });

  const sockets = [];
  const authStates = [];
  const session = new WhatsAppSession({
    createSocket: async () => {
      const auth = await useDatabaseAuthState();
      const idx = sockets.length;
      const sock = {
        index: idx,
        user: null,
        ended: 0,
        loggedOut: 0,
        fenced: 0,
        ev: new EventEmitter(),
        async logout() {
          this.loggedOut += 1;
          if (idx === 0) {
            notifyEnteredTeardown();
            await teardownGate;
          }
        },
        async end() {
          this.ended += 1;
        },
        async requestPairingCode() {
          throw new Error("pairing code rejected");
        },
        updates: null,
      };
      sockets.push(sock);
      authStates.push(auth);
      return {
        sock,
        saveCreds: auth.saveCreds,
        clearAll: auth.clearAll,
        fence: () => {
          sock.fenced += 1;
          auth.fence();
        },
        isPaired: false,
      };
    },
    attachListeners: (sock, { onConnectionUpdate }) => {
      sock.updates = onConnectionUpdate;
    },
    onOpen: async () => {},
    checkConsent: () => ({ ok: true }),
    log: silent,
    pairingCodeDelayMs: 0,
    isLinked: () => false,
    clearDirectory: () => {},
  });

  await session.start({ method: "pairing", phone: "201012345678" });
  await sockets[0].updates({ qr: "pair-device-stanza" });
  equal("pairing failure puts session in ERROR", session.state, S.ERROR);
  equal("socket A is still present in ERROR", session.socket, sockets[0]);
  ok("creds row exists before unlink", store.authRead("creds") !== null);

  const unlinking = session.logout();
  await enteredTeardown;
  equal("socket A is fenced as soon as logout starts", sockets[0].fenced, 1);
  equal("canStart is false while logout is in flight", session.getState().canStart, false);
  equal("canUnlink is false while logout is in flight", session.getState().canUnlink, false);

  // Attempt to start while logout() is still awaiting socket A's teardown.
  const overlappingStart = session.start();
  releaseTeardown();
  const [logoutState, startState] = await Promise.all([unlinking, overlappingStart]);

  equal("logout finishes in LOGGED_OUT", logoutState.state, S.LOGGED_OUT);
  equal("overlapping start resolves to LOGGED_OUT", startState.state, S.LOGGED_OUT);
  equal("no live socket remains on session", session.socket, null);
  ok(
    "every created socket was ended and fenced",
    sockets.every((s) => s.ended >= 1 && s.fenced >= 1),
  );
  for (const auth of authStates) {
    await auth.saveCreds();
    let setCode = null;
    try {
      await auth.state.keys.set({ session: { "after-overlap@s.whatsapp.net": { v: 1 } } });
    } catch (err) {
      setCode = err?.code;
    }
    equal("fenced auth state rejects keys.set after overlap", setCode, AUTH_STORE_FENCED);
  }
  equal("auth creds stay cleared after overlapping start", store.authRead("creds"), null);
  equal(
    "no session key written after overlapping start",
    store.authRead("session-after-overlap@s.whatsapp.net"),
    null,
  );
}

section("logout closes reaction automation before it waits for the socket");

{
  const { attachReactionIntake } = await import("../src/automation/reactions.js");
  const h = makeHarness({ paired: true });
  await h.session.start();
  await h.push({ connection: "open" });
  const sock = h.sockets[0];

  let reactionCloses = 0;
  attachReactionIntake(sock, { onClose: () => (reactionCloses += 1) });

  let resolveLogout;
  sock.logout = () => {
    sock.loggedOut += 1;
    return new Promise((resolve) => {
      resolveLogout = resolve;
    });
  };

  const unlinking = h.session.logout();
  await sleep(10);
  equal("logout() was called on the socket and is still pending", sock.loggedOut, 1);
  equal("reaction intake closed while socket logout() is pending", reactionCloses, 1);

  resolveLogout();
  const state = await unlinking;
  equal("logout finishes in LOGGED_OUT", state.state, S.LOGGED_OUT);
  equal("reaction intake closed exactly once", reactionCloses, 1);
  equal("no live socket remains on session", h.session.socket, null);
}

section("logout advances accountEpoch before its first await");

{
  const before = accountEpoch();
  let atLogout = null;
  const h = makeHarness({ paired: true });
  await h.session.start();
  await h.push({ connection: "open" });
  h.sockets[0].logout = async () => {
    h.sockets[0].loggedOut += 1;
    atLogout = accountEpoch();
  };
  await h.session.logout();
  equal("epoch advanced before socket logout", atLogout, before + 1);
}

section("a logged-out close advances accountEpoch before clearAll");

{
  const before = accountEpoch();
  let atClear = null;
  const h = makeHarness({
    paired: true,
    clearAll: async () => {
      atClear = accountEpoch();
    },
  });
  await h.session.start();
  await h.push({ connection: "open" });
  // #onConnectionUpdate only closes on connection === "close".
  await h.push({
    connection: "close",
    lastDisconnect: closedWith(DisconnectReason.loggedOut, "logged out"),
  });
  equal("epoch advanced before clearAll", atClear, before + 1);
}

section("work started after the first epoch advance writes nothing after the wipe");

{
  const { handleIncomingMessage } = await import("../src/handlers/message.handler.js");
  const { getUserMetadata, listAutoDeleteLog } = await import("../src/utils/storage.esm.js");
  const autoDelete = harnessRequire("./src/services/autoDelete.cjs");
  const realIncoming = autoDelete.handleIncoming;
  const matchSender = "201888888889@s.whatsapp.net";
  const plainSender = "201888888888@s.whatsapp.net";
  let rule;
  let releaseLogout;
  let releaseDelete;
  let releasePlain;
  let plainWaiting = false;
  const plainGate = new Promise((resolve) => {
    releasePlain = resolve;
  });
  autoDelete.handleIncoming = async function (...args) {
    if (String(args[2]).includes("plain hello")) {
      plainWaiting = true;
      await plainGate;
      return false;
    }
    return realIncoming.apply(this, args);
  };

  try {
    rule = autoDelete.createRule({ keywords: ["epochword"], keepCopy: true });
    const before = accountEpoch();
    const h = makeHarness({
      paired: true,
      realClear: true,
      clearAll: async () => {},
    });
    await h.session.start();
    await h.push({ connection: "open" });
    const sock = h.sockets[0];
    sock.logout = () =>
      new Promise((resolve) => {
        releaseLogout = resolve;
      });
    sock.chatModify = () =>
      new Promise((resolve) => {
        releaseDelete = resolve;
      });

    const unlinking = h.session.logout();
    equal("first advance is before the wipe", accountEpoch(), before + 1);

    const matchPending = handleIncomingMessage(sock, {
      type: "notify",
      messages: [
        {
          key: { remoteJid: matchSender, fromMe: false, id: "epoch-late-match" },
          messageTimestamp: 1_700_000_000,
          message: { conversation: "epochword please" },
          pushName: "Match",
        },
      ],
    });
    const plainPending = handleIncomingMessage(sock, {
      type: "notify",
      messages: [
        {
          key: { remoteJid: plainSender, fromMe: false, id: "epoch-late-plain" },
          messageTimestamp: 1_700_000_000,
          message: { conversation: "plain hello" },
          pushName: "Plain",
        },
      ],
    });

    const started = Date.now();
    while (!releaseDelete || !plainWaiting) {
      if (Date.now() - started > 1000) throw new Error("late work did not park before the wipe");
      await sleep(5);
    }
    equal("both handlers sampled the post-advance epoch", accountEpoch(), before + 1);

    releaseLogout();
    await unlinking;
    equal("clearAccountScopedState advances the epoch again", accountEpoch(), before + 2);
    equal("logout finished", h.session.state, S.LOGGED_OUT);

    releaseDelete();
    releasePlain();
    await matchPending;
    await plainPending;

    equal("late counter write did not land", autoDelete.getRule(rule.id).deletedCount, 0);
    equal("late keepCopy did not land", listAutoDeleteLog({ ruleId: rule.id, limit: 5 }).length, 0);
    equal("late metadata write did not land", getUserMetadata(plainSender), null);
    equal("match sender metadata did not land", getUserMetadata(matchSender), null);
  } finally {
    autoDelete.handleIncoming = realIncoming;
    if (rule) autoDelete.deleteRule(rule.id);
  }
}

section("offline during socket creation discards the socket and stays paused");

{
  let release;
  const gate = new Promise((resolve) => {
    release = resolve;
  });
  const h = makeHarness({ paired: true });
  const real = h.session.createSocket;
  h.session.createSocket = async (opts) => {
    await gate;
    return real(opts);
  };
  const starting = h.session.start();
  await h.session.setInternetOnline(false);
  release();
  await starting;
  equal("state stays paused", h.session.state, S.PAUSED);
  equal("the late socket was ended", h.sockets[0].ended, 1);
  equal("no socket was adopted", h.session.socket, null);
  equal("only the discarded socket exists", h.sockets.length, 1);
  ok("offline creation does not become ERROR", h.session.state !== S.ERROR);
}

section("a late createSocket rejection during offline does not become ERROR");

{
  let rejectGate;
  const gate = new Promise((_, reject) => {
    rejectGate = reject;
  });
  const h = makeHarness({ paired: true });
  h.session.createSocket = () => gate;
  const starting = h.session.start();
  await h.session.setInternetOnline(false);
  rejectGate(new Error("late failure"));
  await starting;
  equal("rejection while offline stays paused", h.session.state, S.PAUSED);
  equal("no socket was created", h.sockets.length, 0);
  equal("the reason stays offline", h.session.getState().reason, "offline");
}

section("offline then online during creation starts exactly one replacement");

{
  let release;
  const gate = new Promise((resolve) => {
    release = resolve;
  });
  let creates = 0;
  const h = makeHarness({ paired: true });
  const real = h.session.createSocket;
  h.session.createSocket = async (opts) => {
    creates += 1;
    if (creates === 1) await gate;
    return real(opts);
  };
  const starting = h.session.start();
  await h.session.setInternetOnline(false);
  const restored = h.session.setInternetOnline(true);
  release();
  await starting;
  await restored;
  equal("exactly one replacement socket", h.sockets.length, 2);
  equal("the overtaken socket was ended", h.sockets[0].ended, 1);
  equal("the replacement is the live socket", h.session.socket, h.sockets[1]);
  equal("the replacement is starting", h.session.state, S.STARTING);
}

section("stop during a resume leaves no socket installed");

{
  // A blocks in createSocket. Offline invalidates A. Online starts waiter B.
  // Stop starts waiter C. A must not let B install a socket after Stop.
  let release;
  const gate = new Promise((resolve) => {
    release = resolve;
  });
  let creates = 0;
  const h = makeHarness({ paired: true });
  const real = h.session.createSocket;
  h.session.createSocket = async (opts) => {
    creates += 1;
    if (creates === 1) await gate;
    return real(opts);
  };
  const starting = h.session.start();
  await h.session.setInternetOnline(false);
  const restored = h.session.setInternetOnline(true);
  const stopping = h.session.stop();
  release();
  await starting;
  await restored;
  await stopping;
  equal("stop leaves no socket", h.session.socket, null);
  equal("stop leaves the session idle", h.session.state, S.IDLE);
  equal("the blocked attempt was ended", h.sockets[0].ended, 1);
  equal("no replacement socket was created", h.sockets.length, 1);
}

section("detach disposes listeners and a queued contained callback does not run");

{
  let disposed = 0;
  const h = makeHarness({ paired: true });
  h.session.attachListeners = () => () => {
    disposed += 1;
  };
  await h.session.start();
  await h.session.stop();
  equal("stop calls the disposer", disposed, 1);
}

{
  const h = makeHarness({ paired: true });
  await h.session.start();
  await h.session.stop();
  equal("a listener factory that returns undefined still reaches idle", h.session.state, S.IDLE);
}

{
  const { setupEventListeners } = await import("../src/core/events.js");
  const { disposeReactionIntake } = await import("../src/automation/reactions.js");
  const ev = new EventEmitter();
  const ws = new EventEmitter();
  const sock = { ev, ws, user: { id: "201000000099@s.whatsapp.net" } };
  let updates = 0;
  let handshake = null;
  const dispose = setupEventListeners(sock, {
    onConnectionUpdate: () => {
      updates += 1;
    },
    onHandshakeRejected: (response) => {
      handshake = response;
    },
  });
  try {
    ws.emit("unexpected-response", { url: "https://example.invalid" }, { statusCode: 407 });
    await Promise.resolve();
    equal("407 reaches onHandshakeRejected", handshake?.statusCode, 407);
    ev.emit("connection.update", { connection: "close" });
    dispose();
    await Promise.resolve();
    equal("a disposed connection update does not run", updates, 0);
  } finally {
    dispose();
    disposeReactionIntake(sock);
  }
}

const UNLINK_INCOMPLETE_DETAIL =
  "Unlink did not finish: the stored WhatsApp credentials could not be deleted. " +
  "Press Unlink again to retry.";

function sqliteFull() {
  const error = new Error("database or disk is full");
  error.code = "SQLITE_FULL";
  return error;
}

section("a failed credential wipe is not a successful unlink");

{
  const { AUTH_STORE_FENCED, useDatabaseAuthState } = await import(
    "../src/auth/use-database-auth-state.js"
  );
  const store = harnessRequire("./src/db/store.cjs");
  const ownerJid = "2015550199@s.whatsapp.net";
  const credsText = JSON.stringify({
    me: { id: "2015550199:1@s.whatsapp.net" },
    registered: true,
  });
  const sessionKey = JSON.stringify({ chain: 1 });
  store.authClearAll();
  store.clearUnlinkPending();
  store.authWrite("creds", credsText);
  store.authWrite("session-2015550199@s.whatsapp.net", sessionKey);
  store.saveUserMetadata({ jid: ownerJid, isOwner: true, displayName: "Owner" });

  const originalClear = store.authClearAll;
  let wipes = 0;
  store.authClearAll = () => {
    wipes += 1;
    throw sqliteFull();
  };

  const sockets = [];
  let directoryCalls = 0;
  let heldAuth = null;
  const epochBefore = accountEpoch();
  const session = new WhatsAppSession({
    createSocket: async () => {
      const auth = await useDatabaseAuthState();
      heldAuth = auth;
      const sock = {
        user: { id: "2015550199@s.whatsapp.net" },
        ended: 0,
        loggedOut: 0,
        fenced: 0,
        ev: new EventEmitter(),
        async logout() {
          this.loggedOut += 1;
        },
        async end() {
          this.ended += 1;
        },
        updates: null,
      };
      sockets.push(sock);
      return {
        sock,
        saveCreds: auth.saveCreds,
        clearAll: auth.clearAll,
        fence: () => {
          sock.fenced += 1;
          auth.fence();
        },
        isPaired: true,
      };
    },
    attachListeners: (sock, { onConnectionUpdate }) => {
      sock.updates = onConnectionUpdate;
    },
    onOpen: async () => {},
    checkConsent: () => ({ ok: true }),
    log: silent,
    isLinked: () => true,
    clearDirectory: () => {
      directoryCalls += 1;
    },
  });

  try {
    await session.start();
    await sockets[0].updates({ connection: "open" });
    const failed = await session.logout();

    equal("WhatsApp was asked to drop the device", sockets[0].loggedOut, 1);
    equal("the socket was fenced", sockets[0].fenced >= 1, true);
    equal("the socket is stopped", session.socket, null);
    equal("one wipe was attempted", wipes, 1);
    equal("the state is error", failed.state, S.ERROR);
    equal("the reason is unlink_incomplete", failed.reason, "unlink_incomplete");
    equal("the detail tells the operator to retry", failed.detail, UNLINK_INCOMPLETE_DETAIL);
    ok("the pending marker is set", store.isUnlinkPending());
    equal("creds row is still there", store.authRead("creds"), credsText);
    equal(
      "session key row is still there",
      store.authRead("session-2015550199@s.whatsapp.net"),
      sessionKey,
    );
    equal("account directory was not cleared", directoryCalls, 0);
    equal("owner role remains", store.getUserMetadata(ownerJid)?.isOwner, true);
    ok("epoch still advanced so in-flight writes drop", accountEpoch() > epochBefore);
    equal("linked does not claim the surviving credentials", failed.linked, false);
    equal("start is refused", failed.canStart, false);
    equal("unlink stays available", failed.canUnlink, true);
    const logoutRoute = readFileSync(
      new URL("../src/routes/dashboard.api.esm.js", import.meta.url),
      "utf8",
    );
    ok(
      "the panel unlink route is gated on canUnlink, which stays true in ERROR",
      logoutRoute.includes("if (!sessionState().canUnlink)"),
    );

    let setCode = null;
    try {
      await heldAuth.state.keys.set({ session: { "late-after-failed-wipe": { n: 1 } } });
    } catch (error) {
      setCode = error?.code;
    }
    equal("fenced auth state rejects keys.set", setCode, AUTH_STORE_FENCED);
    equal("the late key was not written", store.authRead("session-late-after-failed-wipe"), null);

    const started = await session.start();
    equal("start stays in unlink_incomplete", started.state, S.ERROR);
    equal("start does not change the reason", started.reason, "unlink_incomplete");
    equal("start created no socket", sockets.length, 1);

    // No live socket: the same session's second logout retries through the store.
    const retryFailed = await session.logout();
    equal("the no-socket retry attempted the store wipe", wipes, 2);
    equal("a failed retry stays unlink_incomplete", retryFailed.state, S.ERROR);
    equal("creds survive the failed retry", store.authRead("creds"), credsText);
    equal("roles survive the failed retry", store.getUserMetadata(ownerJid)?.isOwner, true);
    equal("directory still not cleared", directoryCalls, 0);
    equal("still no socket", session.socket, null);

    // A new instance on the same data dir retries once and, while the wipe
    // still fails, does not resume.
    const { hasPairedCredentials, sessionStartupPolicy } = await import(
      "../src/bootstrap/session-startup-policy.js"
    );
    let bootSockets = 0;
    const boot = new WhatsAppSession({
      createSocket: async () => {
        bootSockets += 1;
        throw new Error("must not connect");
      },
      attachListeners: () => {},
      onOpen: async () => {},
      checkConsent: () => ({ ok: true }),
      log: silent,
      isLinked: () => true,
      clearDirectory: () => {
        directoryCalls += 1;
      },
    });
    const pendingPolicy = sessionStartupPolicy({
      autoStart: true,
      wasPaired: hasPairedCredentials(store.authRead("creds")),
      unlinkPending: store.isUnlinkPending(),
    });
    equal("boot policy does not start while the marker exists", pendingPolicy.start, false);
    equal("boot policy reason is unlink_incomplete", pendingPolicy.reason, "unlink_incomplete");
    equal("boot recovery reports a pending unlink", await boot.recoverPendingUnlink(), true);
    const bootFailed = boot.getState();
    equal("boot retry ran once", wipes, 3);
    equal("boot retry failure stays unlink_incomplete", bootFailed.state, S.ERROR);
    equal("boot retry created no socket", bootSockets, 0);
    equal("boot retry did not clear the account", directoryCalls, 0);
    ok("marker remains after the failed boot retry", store.isUnlinkPending());

    store.authClearAll = originalClear;
    const epochBeforeSuccess = accountEpoch();
    const restarted = new WhatsAppSession({
      createSocket: async () => {
        bootSockets += 1;
        throw new Error("must not connect");
      },
      attachListeners: () => {},
      onOpen: async () => {},
      checkConsent: () => ({ ok: true }),
      log: silent,
      isLinked: () => true,
    });
    const done = await restarted.logout();
    equal("a successful retry is logged out", done.state, S.LOGGED_OUT);
    equal("the marker is gone", store.isUnlinkPending(), false);
    equal("creds are gone", store.authRead("creds"), null);
    equal("the session key is gone", store.authRead("session-2015550199@s.whatsapp.net"), null);
    equal("the owner role was cleared", store.getUserMetadata(ownerJid), null);
    ok("epoch advanced again when the unlink finished", accountEpoch() >= epochBeforeSuccess + 2);
    equal("the successful retry did not open a socket", bootSockets, 0);
    const after = sessionStartupPolicy({
      autoStart: false,
      wasPaired: hasPairedCredentials(store.authRead("creds")),
      unlinkPending: store.isUnlinkPending(),
    });
    equal("boot will not resume after the wipe", after.start, false);
  } finally {
    store.authClearAll = originalClear;
    store.clearUnlinkPending();
  }
}

section("account cleanup failure keeps unlink pending until a successful retry");

{
  const store = harnessRequire("./src/db/store.cjs");
  const { db } = harnessRequire("./src/db/db.cjs");
  const memory = harnessRequire("./src/utils/memory.cjs");
  const jid = "2015550110@s.whatsapp.net";
  store.clearUnlinkPending();
  store.authWrite("creds", JSON.stringify({ me: { id: jid }, registered: true }));
  store.saveUserMetadata({ jid, isOwner: true });
  store.saveChatHistory(jid, [{ role: "user", content: "old account" }]);
  store.saveSchedule({
    id: "cleanup-retry",
    type: "once",
    targetJid: jid,
    creatorJid: jid,
    message: "old account",
    status: "pending",
  });
  mkdirSync(memory.CHATS_DIR, { recursive: true });
  writeFileSync(memory.GLOBAL_FILE, "old account memory");

  // Fail after directory deletion, so retry must tolerate partially cleared data.
  db.exec(`CREATE TEMP TRIGGER fail_unlink_history BEFORE DELETE ON ai_history
    BEGIN SELECT RAISE(FAIL, 'account cleanup failed'); END`);
  let socketWipes = 0;
  let retryWipes = 0;
  let cleanupCalls = 0;
  const h = makeHarness({
    paired: true,
    realClear: true,
    clearAll: async () => {
      socketWipes += 1;
      store.authClearAll();
    },
  });
  const clearDirectory = h.session.clearDirectory;
  h.session.clearDirectory = () => {
    cleanupCalls += 1;
    clearDirectory();
  };
  h.session.clearCredentials = () => {
    retryWipes += 1;
    store.authClearAll();
  };
  try {
    await h.session.start();
    await h.push({ connection: "open" });
    const failed = await h.session.logout();
    equal("socket credentials were wiped once", socketWipes, 1);
    equal("credentials are gone despite cleanup failure", store.authRead("creds"), null);
    equal("cleanup failure is ERROR", failed.state, S.ERROR);
    equal("cleanup failure uses unlink_incomplete", failed.reason, "unlink_incomplete");
    equal("cleanup failure keeps the existing detail", failed.detail, UNLINK_INCOMPLETE_DETAIL);
    ok("cleanup failure keeps the marker", store.isUnlinkPending());
    equal("linked stays false", failed.linked, false);
    equal("start is unavailable", failed.canStart, false);
    equal("unlink remains available", failed.canUnlink, true);
    equal("old history remains behind the gate", store.getChatHistory(jid).length, 1);
    equal("later cleanup has not run", store.getSchedule("cleanup-retry").status, "pending");
    const refused = await h.session.start();
    equal("start stays ERROR", refused.state, S.ERROR);
    equal("start creates no replacement socket", h.sockets.length, 1);

    const retryFailed = await h.session.logout();
    equal("retry wipes already empty credentials", retryWipes, 1);
    equal("retry runs the whole cleanup again", cleanupCalls, 2);
    equal("a second cleanup failure stays ERROR", retryFailed.state, S.ERROR);
    equal("retry keeps unlink_incomplete", retryFailed.reason, "unlink_incomplete");
    ok("failed retry keeps the marker", store.isUnlinkPending());

    db.exec("DROP TRIGGER fail_unlink_history");
    const done = await h.session.logout();
    equal("successful retry wipes credentials again", retryWipes, 2);
    equal("successful retry repeats cleanup", cleanupCalls, 3);
    equal("successful retry is LOGGED_OUT", done.state, S.LOGGED_OUT);
    equal("successful cleanup removes the marker", store.isUnlinkPending(), false);
    equal("the old role is gone", store.getUserMetadata(jid), null);
    equal("the old history is gone", store.getChatHistory(jid).length, 0);
    equal("the old schedule is paused", store.getSchedule("cleanup-retry").status, "paused");
    equal("the old memory file is gone", existsSync(memory.GLOBAL_FILE), false);
    equal("successful retry creates no socket", h.sockets.length, 1);
  } finally {
    db.exec("DROP TRIGGER IF EXISTS fail_unlink_history");
    store.clearUnlinkPending();
    store.deleteSchedule("cleanup-retry");
    await h.session.shutdown();
  }
}

section("partial unlink still clears capability artifacts and staged PDF inputs");

{
  const { Readable } = await import("node:stream");
  const store = harnessRequire("./src/db/store.cjs");
  const { db } = harnessRequire("./src/db/db.cjs");
  const files = harnessRequire("./src/capabilities/artifacts.cjs");
  const pdfInputs = harnessRequire("./src/capabilities/pdf-inputs.cjs");
  const { actorFromMessage } = harnessRequire("./src/capabilities/actors.cjs");
  await harnessRequire("./src/utils/permissions.cjs").primePermissions();
  const userJid = "2015550199@s.whatsapp.net";
  const fakePdf = Buffer.from("%PDF-1.4\n%%EOF\n");
  const readySock = { user: { id: userJid } };
  const stageOne = (sock, actor) =>
    pdfInputs.addSelected({
      actor,
      chat: userJid,
      sock,
      accountEpoch: accountEpoch(),
      source: "command",
      document: {
        bytes: fakePdf,
        mimetype: "application/pdf",
        fileLength: fakePdf.length,
        url: "https://mmg.whatsapp.net/unlink",
      },
      download: async (d) => Readable.from([d.bytes]),
    });
  const startPendingDownload = (sock, actor) => {
    let entered;
    const started = new Promise((resolve) => {
      entered = resolve;
    });
    const promise = pdfInputs.addSelected({
      actor,
      chat: userJid,
      sock,
      accountEpoch: accountEpoch(),
      source: "command",
      document: {
        bytes: fakePdf,
        mimetype: "application/pdf",
        fileLength: fakePdf.length,
        url: "https://mmg.whatsapp.net/unlink-pending",
      },
      download: async () => {
        entered();
        return new Readable({ read() {} });
      },
    });
    return { started, promise };
  };

  // 1. Failed credential wipe during manual logout.
  store.clearUnlinkPending();
  const h1 = makeHarness({
    paired: true,
    clearAll: async () => {
      throw new Error("wipe failed");
    },
  });
  await h1.session.start();
  h1.latest().user = { id: userJid };
  await h1.push({ connection: "open" });
  const a1 = actorFromMessage({ key: { remoteJid: userJid, id: "u1", fromMe: true } }, h1.latest());
  const art1 = files.putArtifact({ bytes: Buffer.from("a1"), actor: a1, chat: userJid });
  const dl1 = startPendingDownload(h1.latest(), a1);
  await dl1.started;
  const failedLogout = await h1.session.logout();
  equal("failed wipe enters unlink_incomplete", failedLogout.reason, "unlink_incomplete");
  equal("failed wipe still cleared artifacts", files.getArtifact(art1), null);
  equal("failed wipe cancelled in-flight pdf-inputs", (await dl1.promise).status, "cancelled");
  equal("failed wipe left pdf-inputs empty", (await stageOne(readySock, a1)).count, 1);
  pdfInputs.clear();
  store.clearUnlinkPending();
  await h1.session.shutdown();

  // 2. Failed credential wipe during logged-out (401) close.
  const h2 = makeHarness({
    paired: true,
    clearAll: async () => {
      throw new Error("wipe failed on 401");
    },
  });
  await h2.session.start();
  h2.latest().user = { id: userJid };
  await h2.push({ connection: "open" });
  const a2 = actorFromMessage({ key: { remoteJid: userJid, id: "u2", fromMe: true } }, h2.latest());
  const art2 = files.putArtifact({ bytes: Buffer.from("a2"), actor: a2, chat: userJid });
  const dl2 = startPendingDownload(h2.latest(), a2);
  await dl2.started;
  await h2.push({ connection: "close", lastDisconnect: closedWith(DisconnectReason.loggedOut) });
  equal(
    "failed 401 wipe enters unlink_incomplete",
    h2.session.getState().reason,
    "unlink_incomplete",
  );
  equal("failed 401 wipe still cleared artifacts", files.getArtifact(art2), null);
  equal("failed 401 wipe cancelled in-flight pdf-inputs", (await dl2.promise).status, "cancelled");
  equal("failed 401 wipe left pdf-inputs empty", (await stageOne(readySock, a2)).count, 1);
  pdfInputs.clear();
  store.clearUnlinkPending();
  await h2.session.shutdown();

  // 3. Earlier persistent step throwing inside clearAccountScopedState.
  store.saveChatHistory(userJid, [{ role: "user", content: "x" }]);
  db.exec(`CREATE TEMP TRIGGER fail_unlink_cap BEFORE DELETE ON ai_history
    BEGIN SELECT RAISE(FAIL, 'earlier cleanup threw'); END`);
  let a3 = null;
  let midArt = null;
  let midDownload = null;
  const h3 = makeHarness({
    paired: true,
    realClear: true,
    clearAll: async () => {
      // Seed state right before clearAccountScopedState runs to prove it clears
      // artifacts and pdf-inputs before the failing ai_history delete.
      midArt = files.putArtifact({ bytes: Buffer.from("mid"), actor: a3, chat: userJid });
      midDownload = startPendingDownload(readySock, a3);
      await midDownload.started;
    },
  });
  try {
    await h3.session.start();
    h3.latest().user = { id: userJid };
    await h3.push({ connection: "open" });
    a3 = actorFromMessage({ key: { remoteJid: userJid, id: "u3", fromMe: true } }, h3.latest());
    const art3 = files.putArtifact({ bytes: Buffer.from("a3"), actor: a3, chat: userJid });
    const dl3 = startPendingDownload(h3.latest(), a3);
    await dl3.started;
    const failedCleanup = await h3.session.logout();
    equal("throwing cleanup stays unlink_incomplete", failedCleanup.reason, "unlink_incomplete");
    equal("earlier throw did not skip pre-existing artifacts", files.getArtifact(art3), null);
    equal(
      "earlier throw cancelled pre-existing pdf-inputs",
      (await dl3.promise).status,
      "cancelled",
    );
    equal(
      "earlier throw did not skip clearAccountScopedState artifacts",
      files.getArtifact(midArt),
      null,
    );
    equal(
      "earlier throw did not skip clearAccountScopedState pdf-inputs",
      (await midDownload.promise).status,
      "cancelled",
    );
    equal("earlier throw left pdf-inputs empty", (await stageOne(readySock, a3)).count, 1);
  } finally {
    db.exec("DROP TRIGGER IF EXISTS fail_unlink_cap");
    pdfInputs.clear();
    files.clear();
    store.clearUnlinkPending();
    await h3.session.shutdown();
  }
}

section("boot retries account cleanup with already empty credentials");

{
  const store = harnessRequire("./src/db/store.cjs");
  const { sessionStartupPolicy } = await import("../src/bootstrap/session-startup-policy.js");
  const jid = "2015550111@s.whatsapp.net";
  store.clearUnlinkPending();
  store.authClearAll();
  store.saveUserMetadata({ jid, isOwner: true });
  store.saveChatHistory(jid, [{ role: "user", content: "old boot account" }]);
  store.markUnlinkPending();
  const failedBoot = makeHarness({ realClear: true });
  const clearDirectory = failedBoot.session.clearDirectory;
  failedBoot.session.clearDirectory = () => {
    throw sqliteFull();
  };
  const boot = makeHarness({ realClear: true });
  let wipes = 0;
  boot.session.clearCredentials = () => {
    wipes += 1;
    store.authClearAll();
  };
  try {
    const failed = await failedBoot.session.logout();
    equal("failed boot cleanup stays ERROR", failed.state, S.ERROR);
    equal("failed boot cleanup reason", failed.reason, "unlink_incomplete");
    equal("failed boot cleanup detail", failed.detail, UNLINK_INCOMPLETE_DETAIL);
    ok("failed boot cleanup keeps the marker", store.isUnlinkPending());
    await failedBoot.session.start();
    equal("failed boot cannot open a socket", failedBoot.sockets.length, 0);
    equal("failed boot keeps account data", store.getUserMetadata(jid)?.isOwner, true);

    const policy = sessionStartupPolicy({
      autoStart: true,
      wasPaired: false,
      unlinkPending: store.isUnlinkPending(),
    });
    equal("boot policy refuses start while cleanup is pending", policy.start, false);
    // bootstrapCore calls logout once when it finds the marker, before any start.
    const done = await boot.session.logout();
    equal("boot wipes empty credentials once", wipes, 1);
    equal("working boot cleanup completes unlink", done.state, S.LOGGED_OUT);
    equal("boot cleanup removes the marker", store.isUnlinkPending(), false);
    equal("boot cleanup removes old roles", store.getUserMetadata(jid), null);
    equal("boot cleanup removes old history", store.getChatHistory(jid).length, 0);
    equal("boot cleanup never opens a socket", boot.sockets.length, 0);
  } finally {
    failedBoot.session.clearDirectory = clearDirectory;
    store.clearUnlinkPending();
    await failedBoot.session.shutdown();
    await boot.session.shutdown();
  }
}

section("concurrent logout calls share one credential wipe");

{
  let wipes = 0;
  let release;
  const gate = new Promise((resolve) => {
    release = resolve;
  });
  const h = makeHarness({
    paired: true,
    clearAll: async () => {
      wipes += 1;
      await gate;
      throw sqliteFull();
    },
  });
  await h.session.start();
  await h.push({ connection: "open" });
  const first = h.session.logout();
  const second = h.session.logout();
  await sleep(20);
  equal("the second logout waited on the first wipe", wipes, 1);
  release();
  const [a, b] = await Promise.all([first, second]);
  equal("both callers see unlink_incomplete", a.state, S.ERROR);
  equal("the shared attempt has one reason", b.reason, "unlink_incomplete");
  equal("the wipe ran once", wipes, 1);
  equal("a is the error state", a.reason, "unlink_incomplete");
}

section("a logged-out close that cannot delete credentials stays unlink_incomplete");

{
  const store = harnessRequire("./src/db/store.cjs");
  store.clearUnlinkPending();
  const credsText = JSON.stringify({ me: { id: "2015550101:1@s.whatsapp.net" }, registered: true });
  store.authWrite("creds", credsText);
  let directoryCalls = 0;
  const h = makeHarness({
    paired: true,
    clearAll: async () => {
      throw sqliteFull();
    },
  });
  h.session.clearDirectory = () => {
    directoryCalls += 1;
  };
  await h.session.start();
  await h.push({ connection: "open" });
  await h.push({ connection: "close", lastDisconnect: closedWith(DisconnectReason.loggedOut) });
  equal("the close is unlink_incomplete", h.session.state, S.ERROR);
  equal("the reason is unlink_incomplete", h.session.getState().reason, "unlink_incomplete");
  equal("the detail names the retry", h.session.getState().detail, UNLINK_INCOMPLETE_DETAIL);
  equal("the socket was fenced", h.sockets[0].fenced >= 1, true);
  equal("no socket remains", h.session.socket, null);
  ok("the marker is set", store.isUnlinkPending());
  equal("creds remain", store.authRead("creds"), credsText);
  equal("the account directory was not cleared", directoryCalls, 0);
  equal("linked is false", h.session.getState().linked, false);
  await h.session.start();
  equal("start does not reconnect that account", h.sockets.length, 1);
  store.clearUnlinkPending();
}

section("a marker write failure leaves manual unlink unstarted across restart");

{
  const store = harnessRequire("./src/db/store.cjs");
  store.clearUnlinkPending();
  const credsText = JSON.stringify({ me: { id: "2015550102:1@s.whatsapp.net" }, registered: true });
  store.authWrite("creds", credsText);
  store.authWrite("session-marker-fail", "stay");
  const jid = "2015550102@s.whatsapp.net";
  store.saveUserMetadata({ jid, isOwner: true });
  const original = store.markUnlinkPending;
  let wipes = 0;
  let directoryCalls = 0;
  store.markUnlinkPending = () => {
    throw sqliteFull();
  };
  const h = makeHarness({
    paired: true,
    clearAll: async () => {
      wipes += 1;
      store.authClearAll();
    },
  });
  h.session.clearDirectory = () => {
    directoryCalls += 1;
  };
  const restarted = makeHarness({ paired: true, realClear: true });
  try {
    await h.session.start();
    await h.push({ connection: "open" });
    const before = JSON.stringify(h.session.getState());
    const epoch = accountEpoch();
    const results = await Promise.allSettled([h.session.logout(), h.session.logout()]);
    for (const result of results) {
      equal("each unlink caller rejects", result.status, "rejected");
      equal("the rejection has a stable code", result.reason?.code, "UNLINK_NOT_STARTED");
      equal(
        "the rejection explains storage recovery",
        result.reason?.message,
        "Unlink could not start: Levix could not save its progress. " +
          "Check free storage and try again.",
      );
    }
    equal("WhatsApp logout did not run", h.sockets[0].loggedOut, 0);
    equal("the socket was not fenced", h.sockets[0].fenced, 0);
    equal("the socket was not ended", h.sockets[0].ended, 0);
    equal("the socket is still installed", h.session.socket, h.sockets[0]);
    equal("the epoch did not advance", accountEpoch(), epoch);
    equal("the session state is unchanged", JSON.stringify(h.session.getState()), before);
    equal("no credential delete ran", wipes, 0);
    ok("no marker was stored", !store.isUnlinkPending());
    equal("creds were not deleted", store.authRead("creds"), credsText);
    equal("the session key was not deleted", store.authRead("session-marker-fail"), "stay");
    equal("the account directory was not cleared", directoryCalls, 0);
    equal("the old role stays intact", store.getUserMetadata(jid)?.isOwner, true);

    await h.session.shutdown();
    equal(
      "restart has no unlink to recover",
      await restarted.session.recoverPendingUnlink(),
      false,
    );
    const { hasPairedCredentials, sessionStartupPolicy } = await import(
      "../src/bootstrap/session-startup-policy.js"
    );
    const policy = sessionStartupPolicy({
      wasPaired: hasPairedCredentials(store.authRead("creds")),
      unlinkPending: store.isUnlinkPending(),
    });
    equal("restart resumes the still-valid pairing", policy.reason, "resume-paired");
    if (policy.start) await restarted.session.start({ reason: policy.reason });
    equal("restart opened one socket", restarted.sockets.length, 1);
    store.markUnlinkPending = original;
    const done = await restarted.session.logout();
    equal("retry with healthy storage completes unlink", done.state, S.LOGGED_OUT);
    equal("retry removes the credentials", store.authRead("creds"), null);
    equal("retry clears the account", store.getUserMetadata(jid), null);
    equal("retry removes the marker", store.isUnlinkPending(), false);
  } finally {
    store.markUnlinkPending = original;
    store.clearUnlinkPending();
    await h.session.shutdown();
    await restarted.session.shutdown();
  }
}

section("manual unlink saves intent before epoch advance, fencing and server logout");

{
  const store = harnessRequire("./src/db/store.cjs");
  store.clearUnlinkPending();
  const original = store.markUnlinkPending;
  const h = makeHarness({ paired: true, clearAll: async () => {} });
  await h.session.start();
  await h.push({ connection: "open" });
  const epoch = accountEpoch();
  const sock = h.sockets[0];
  const order = [];
  store.markUnlinkPending = () => {
    equal("intent is saved before epoch advance", accountEpoch(), epoch);
    equal("intent is saved before fencing", sock.fenced, 0);
    equal("intent is saved before detaching the socket", h.session.socket, sock);
    original();
    order.push("intent");
  };
  sock.logout = async () => {
    ok("server logout sees durable intent", store.isUnlinkPending());
    order.push("server logout");
  };
  try {
    equal("unlink completes", (await h.session.logout()).state, S.LOGGED_OUT);
    equal("intent precedes server logout", order.join(","), "intent,server logout");
  } finally {
    store.markUnlinkPending = original;
    store.clearUnlinkPending();
    await h.session.shutdown();
  }
}

section("marker read failures refuse start and boot recovery without deleting data");

{
  const store = harnessRequire("./src/db/store.cjs");
  store.clearUnlinkPending();
  const creds = JSON.stringify({ me: { id: "2015550103@s.whatsapp.net" }, registered: true });
  store.authWrite("creds", creds);
  const original = store.isUnlinkPending;
  const h = makeHarness({ paired: true });
  const boot = makeHarness({ paired: true });
  store.isUnlinkPending = () => {
    throw sqliteFull();
  };
  try {
    const state = await h.session.start();
    equal("start fails closed", state.state, S.ERROR);
    equal("start reports incomplete unlink", state.reason, "unlink_incomplete");
    equal("start reports unlinked", state.linked, false);
    equal("start opens no socket", h.sockets.length, 0);
    equal(
      "boot recovery fails closed without throwing",
      await boot.session.recoverPendingUnlink(),
      true,
    );
    equal("boot is ERROR", boot.session.state, S.ERROR);
    equal("boot reports incomplete unlink", boot.session.getState().reason, "unlink_incomplete");
    equal("boot opens no socket", boot.sockets.length, 0);
    equal("read failure leaves credentials intact", store.authRead("creds"), creds);
  } finally {
    store.isUnlinkPending = original;
    store.clearUnlinkPending();
    await h.session.shutdown();
    await boot.session.shutdown();
  }
}

section("a marker write failure after a WhatsApp 401 is retried after restart");

{
  const store = harnessRequire("./src/db/store.cjs");
  store.clearUnlinkPending();
  const creds = JSON.stringify({ me: { id: "2015550104@s.whatsapp.net" }, registered: true });
  store.authWrite("creds", creds);
  const original = store.markUnlinkPending;
  let markerAttempts = 0;
  let wipes = 0;
  store.markUnlinkPending = () => {
    markerAttempts += 1;
    throw sqliteFull();
  };
  const h = makeHarness({ paired: true });
  const restarted = makeHarness({
    paired: true,
    clearAll: async () => {
      wipes += 1;
      store.authClearAll();
    },
  });
  try {
    await h.session.start();
    await h.push({ connection: "open" });
    await h.push({ connection: "close", lastDisconnect: closedWith(DisconnectReason.loggedOut) });
    equal(
      "401 marker failure is incomplete unlink",
      h.session.getState().reason,
      "unlink_incomplete",
    );
    equal("401 marker failure is ERROR", h.session.state, S.ERROR);
    equal("no intent was saved", store.isUnlinkPending(), false);
    equal("credentials survived the failed marker", store.authRead("creds"), creds);
    await h.session.shutdown();

    equal("restart sees no saved intent", await restarted.session.recoverPendingUnlink(), false);
    await restarted.session.start({ reason: "resume-paired" });
    equal("restart attempts the surviving pairing", restarted.sockets.length, 1);
    await restarted.push({
      connection: "close",
      lastDisconnect: closedWith(DisconnectReason.loggedOut),
    });
    equal("the resumed socket's 401 retries the marker", markerAttempts, 2);
    equal("the repeated failure stays ERROR", restarted.session.state, S.ERROR);
    equal("no wipe bypassed the failed marker", wipes, 0);
    store.markUnlinkPending = original;
    equal(
      "a healthy retry completes unlink",
      (await restarted.session.logout()).state,
      S.LOGGED_OUT,
    );
    equal("the rejected credentials are gone", store.authRead("creds"), null);
  } finally {
    store.markUnlinkPending = original;
    store.clearUnlinkPending();
    await h.session.shutdown();
    await restarted.session.shutdown();
  }
}

section("the unlink route returns 503 when manual unlink could not start");

{
  const store = harnessRequire("./src/db/store.cjs");
  const { default: router, setSession } = await import("../src/routes/dashboard.api.esm.js");
  const original = store.markUnlinkPending;
  const h = makeHarness({ paired: true });
  store.clearUnlinkPending();
  await h.session.start();
  await h.push({ connection: "open" });
  setSession(h.session);
  store.markUnlinkPending = () => {
    throw sqliteFull();
  };
  try {
    const handler = router.stack.find((layer) => layer.route?.path === "/bot/logout").route.stack[0]
      .handle;
    let status = 200;
    const body = await new Promise((resolve) => {
      handler(
        { method: "POST", path: "/bot/logout" },
        {
          status(code) {
            status = code;
            return this;
          },
          json: resolve,
        },
      );
    });
    equal("unstarted unlink returns HTTP 503", status, 503);
    equal("the response is unsuccessful", body.success, false);
    equal("the response preserves the error code", body.code, "UNLINK_NOT_STARTED");
    equal(
      "the response explains recovery",
      body.error,
      "Unlink could not start: Levix could not save its progress. " +
        "Check free storage and try again.",
    );
    equal("the route leaves the socket running", h.session.socket, h.sockets[0]);
  } finally {
    store.markUnlinkPending = original;
    setSession(null);
    store.clearUnlinkPending();
    await h.session.shutdown();
  }
}

// ---------------------------------------------------------------------------

section("one start announces itself once");

// A paired install reached `starting` twice per attempt: once before the
// socket was created and once after, the second carrying only a detail
// string. Six weeks of a real device's host.log shows every reconnect as a
// doubled line about 30 ms apart. The panel's state feed had the same pair.
{
  const h = makeHarness({ paired: true });
  await h.session.start();

  const starting = h.events.filter(
    (entry) => entry.event === "session" && entry.payload.state === SESSION_STATES.STARTING,
  );
  equal("a paired start emits one starting", starting.length, 1);
  equal("and it carries the detail", starting[0]?.payload?.detail, "Connecting to WhatsApp");

  const statusStarting = h.events.filter(
    (entry) => entry.event === "status_update" && entry.payload.state === SESSION_STATES.STARTING,
  );
  equal("status_update agrees", statusStarting.length, 1);
  await h.session.stop();
}

// An unpaired install does change state after the socket exists, so it still
// reports both: `starting`, then `waiting_for_qr`.
{
  const h = makeHarness({ paired: false });
  await h.session.start();

  const states = h.events
    .filter((entry) => entry.event === "session")
    .map((entry) => entry.payload.state);
  equal("starting once", states.filter((state) => state === SESSION_STATES.STARTING).length, 1);
  ok(
    "then waiting_for_qr",
    states.indexOf(SESSION_STATES.WAITING_FOR_QR) > states.indexOf(SESSION_STATES.STARTING),
  );
  await h.session.stop();
}

// A close that never reaches `open` used to stay on `#lastDisconnect` until
// the next success. The panel and the Android host then printed that 408 on
// the following `starting` and `waiting_for_qr`, which had not failed.
section("a new attempt drops the failure from the previous one");

{
  const dns = "WebSocket Error (getaddrinfo ENOTFOUND web.whatsapp.com)";
  const h = makeHarness({ paired: false });
  await h.session.start();
  await h.push({ qr: "QR-OFFLINE" });
  equal("the first code carries no failure", h.session.getState().lastDisconnect, null);

  await h.push({ connection: "close", lastDisconnect: closedWith(408, dns) });
  equal("the pairing attempt ends disconnected", h.session.state, S.DISCONNECTED);
  const failed = h.session.getState().lastDisconnect;
  equal("the failure stays visible while disconnected", failed?.statusCode, 408);
  equal("and it keeps the DNS reason", failed?.reason, dns);

  const marked = h.events.length;
  await h.session.start();
  const starting = h.events
    .slice(marked)
    .find((entry) => entry.event === "session" && entry.payload.state === S.STARTING);
  equal("the second attempt emits starting", starting?.payload.state, S.STARTING);
  equal("starting carries no lastDisconnect", starting?.payload.lastDisconnect, null);

  await h.push({ qr: "QR-AGAIN" });
  equal("it is waiting for a code", h.session.state, S.WAITING_FOR_QR);
  equal("waiting_for_qr carries no lastDisconnect", h.session.getState().lastDisconnect, null);
  await h.session.stop();
}

section("an automatic retry drops the failure when the next attempt starts");

{
  const dns = "WebSocket Error (getaddrinfo ENOTFOUND web.whatsapp.com)";
  const h = makeHarness({ paired: true, retryDelaysMs: [30] });
  await h.session.start();
  h.latest().user = { id: "1@s.whatsapp.net" };
  await h.push({ connection: "open" });
  await h.push({ connection: "close", lastDisconnect: closedWith(408, dns) });

  equal("it waits in reconnecting", h.session.state, S.RECONNECTING);
  equal(
    "the failure stays visible until the retry starts",
    h.session.getState().lastDisconnect?.statusCode,
    408,
  );

  const marked = h.events.length;
  await sleep(80);
  const starting = h.events
    .slice(marked)
    .filter((entry) => entry.event === "session" && entry.payload.state === S.STARTING);
  equal("the retry opened a new attempt", starting.length, 1);
  equal(
    "the retry's starting carries no lastDisconnect",
    starting[0]?.payload.lastDisconnect,
    null,
  );
  await h.session.stop();
}

// ---------------------------------------------------------------------------
// Phase 02a: transport connectivity and runtime readiness are two facts.
// `connected` is published only when the core barrier has finished for the
// socket that is still current. Every barrier below is a promise the test
// holds, so nothing here depends on a timer.

const defer = () => {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
};

/** One macrotask: every microtask already queued has run when this resolves. */
const flush = () => new Promise((resolve) => setImmediate(resolve));

const sessionStates = (h) =>
  h.events.filter((entry) => entry.event === "session").map((entry) => entry.payload.state);
const statusStates = (h) =>
  h.events.filter((entry) => entry.event === "status_update").map((entry) => entry.payload.state);
const connectedCount = (h) => sessionStates(h).filter((state) => state === S.CONNECTED).length;
const ME = { id: "201000000001:1@s.whatsapp.net" };

section("readiness: the same Symbol.for key links the session, the socket and the handlers");

ok(
  "connection.js exports the key the handler reads",
  RUNTIME_READY === Symbol.for("levix.runtimeReady"),
);

section("readiness: open is not connected until the core barrier resolves");

{
  const barrier = defer();
  const h = makeHarness({ paired: true });
  h.session.onOpen = () => barrier.promise;
  await h.session.start();
  const sock = h.latest();
  sock.user = ME;

  const idle = h.session.getState();
  equal("before open: transport is down", idle.transportConnected, false);
  equal("before open: runtime is not ready", idle.runtimeReady, false);
  equal("a freshly adopted socket is marked not ready", sock[RUNTIME_READY], false);

  const opening = h.push({ connection: "open" });
  await flush();

  const mid = h.session.getState();
  equal("open keeps the state it was in", mid.state, S.STARTING);
  equal("the reason says initializing", mid.reason, "initializing");
  equal("the transport is connected", mid.transportConnected, true);
  equal("the runtime is not ready", mid.runtimeReady, false);
  equal("connected stays false", mid.connected, false);
  equal("the legacy status is not Connected", mid.status, "Connecting");
  equal("the socket is still marked not ready", sock[RUNTIME_READY], false);
  equal("no connected was emitted", connectedCount(h), 0);
  ok("status_update never said connected either", !statusStates(h).includes(S.CONNECTED));
  ok("the detail is a short sentence", typeof mid.detail === "string" && mid.detail.length > 0);

  barrier.resolve();
  await opening;

  const done = h.session.getState();
  equal("then connected", done.state, S.CONNECTED);
  equal("with the open reason", done.reason, "open");
  equal("and no detail", done.detail, null);
  equal("runtime is ready", done.runtimeReady, true);
  equal("transport is still connected", done.transportConnected, true);
  equal("connected is true", done.connected, true);
  equal("the socket is marked ready", sock[RUNTIME_READY], true);
  equal("connected was emitted exactly once", connectedCount(h), 1);

  await h.session.stop();
  const stopped = h.session.getState();
  equal("stop clears transportConnected", stopped.transportConnected, false);
  equal("stop clears runtimeReady", stopped.runtimeReady, false);
  equal("and the stopped socket is marked not ready", sock[RUNTIME_READY], false);
}

{
  // A pairing handshake: the state the session is in is linking, and it stays
  // linking while the barrier runs.
  const barrier = defer();
  const h = makeHarness({ paired: false });
  h.session.onOpen = () => barrier.promise;
  await h.session.start();
  await h.push({ qr: "QR-READY" });
  await h.push({ isNewLogin: true });
  equal("scanned: linking", h.session.state, S.LINKING);

  const opening = h.push({ connection: "open" });
  await flush();
  const mid = h.session.getState();
  equal("linking is kept while initializing", mid.state, S.LINKING);
  equal("with the initializing reason", mid.reason, "initializing");
  equal("runtime is not ready", mid.runtimeReady, false);
  barrier.resolve();
  await opening;
  equal("then connected", h.session.state, S.CONNECTED);
  await h.session.stop();
}

{
  // A second open for the same socket is not published over a connected state.
  const h = makeHarness({ paired: true });
  await h.session.start();
  await h.push({ connection: "open" });
  const before = h.events.length;
  await h.push({ connection: "open" });
  equal("a repeated open emits nothing", h.events.length, before);
  equal("and the session stays connected and ready", h.session.getState().runtimeReady, true);
  await h.session.stop();
}

section("readiness: a close during the barrier decides the outcome, not the barrier");

for (const [label, code, expectedState, expectedReason] of [
  ["a recoverable close", DisconnectReason.connectionLost, S.RECONNECTING, "connection_closed"],
  ["a 405", CONNECTION_FAILURE_405, S.DISCONNECTED, "connection_failure"],
]) {
  const barrier = defer();
  const h = makeHarness({ paired: true, retryDelaysMs: [60_000] });
  h.session.onOpen = () => barrier.promise;
  await h.session.start();
  const sock = h.latest();
  sock.user = ME;
  const opening = h.push({ connection: "open" });
  await flush();

  await h.push({ connection: "close", lastDisconnect: closedWith(code) });
  const verdict = h.session.getState();
  equal(`${label}: the close's own verdict applies`, verdict.state, expectedState);
  equal(`${label}: with its own reason`, verdict.reason, expectedReason);
  equal(`${label}: transport is down`, verdict.transportConnected, false);

  barrier.resolve();
  await opening;
  const after = h.session.getState();
  equal(`${label}: the barrier changed nothing`, after.state, expectedState);
  equal(`${label}: the reason is still the close's`, after.reason, expectedReason);
  equal(`${label}: runtime stays not ready`, after.runtimeReady, false);
  equal(`${label}: no late connected`, connectedCount(h), 0);
  equal(`${label}: the dead socket is marked not ready`, sock[RUNTIME_READY], false);
  equal(`${label}: no second socket`, h.sockets.length, 1);
  await h.session.stop();
}

section("readiness: stop() during the barrier");

for (const requested of [S.IDLE, S.ERROR]) {
  const barrier = defer();
  const h = makeHarness({ paired: true });
  h.session.onOpen = () => barrier.promise;
  await h.session.start();
  h.latest().user = ME;
  const opening = h.push({ connection: "open" });
  await flush();

  const stopping = h.session.stop({ reason: "test_stop", state: requested });
  barrier.resolve();
  await Promise.all([opening, stopping]);

  const after = h.session.getState();
  equal(`stop(${requested}): the state stop asked for`, after.state, requested);
  equal(`stop(${requested}): its reason`, after.reason, "test_stop");
  equal(`stop(${requested}): runtime not ready`, after.runtimeReady, false);
  equal(`stop(${requested}): transport down`, after.transportConnected, false);
  equal(`stop(${requested}): no late connected`, connectedCount(h), 0);
  equal(`stop(${requested}): the socket was ended once`, h.sockets[0].ended, 1);
}

section("readiness: logout during the barrier");

{
  const barrier = defer();
  let cleared = 0;
  const h = makeHarness({
    paired: true,
    clearAll: async () => {
      cleared += 1;
    },
  });
  h.session.onOpen = () => barrier.promise;
  await h.session.start();
  const sock = h.latest();
  sock.user = ME;
  const opening = h.push({ connection: "open" });
  await flush();

  const unlinking = h.session.logout();
  await unlinking;
  equal("unlinked", h.session.state, S.LOGGED_OUT);

  barrier.resolve();
  await opening;
  const after = h.session.getState();
  equal("the late barrier did not overwrite logged_out", after.state, S.LOGGED_OUT);
  equal("runtime stays not ready", after.runtimeReady, false);
  equal("transport stays down", after.transportConnected, false);
  equal("no connected was ever emitted", connectedCount(h), 0);
  equal("the credentials were wiped as always", cleared, 1);
  equal("WhatsApp was asked to drop the device once", sock.loggedOut, 1);
  equal("the socket is marked not ready", sock[RUNTIME_READY], false);
}

section("readiness: a second socket replaces the first during the barrier");

{
  const barriers = [defer(), defer()];
  let calls = 0;
  const h = makeHarness({ paired: true });
  h.session.onOpen = () => barriers[calls++].promise;
  await h.session.start();
  const first = h.sockets[0];
  first.user = ME;
  const firstOpening = h.push({ connection: "open" });
  await flush();

  await h.session.stop();
  await h.session.start();
  const second = h.sockets[1];
  second.user = ME;
  const secondOpening = h.push({ connection: "open" });
  await flush();
  equal("two sockets exist", h.sockets.length, 2);
  equal("the new one is initializing", h.session.getState().reason, "initializing");

  barriers[0].resolve();
  await firstOpening;
  const mid = h.session.getState();
  equal("the old continuation published nothing", connectedCount(h), 0);
  equal("the new socket is still initializing", mid.reason, "initializing");
  equal("runtime is not ready on the strength of the old one", mid.runtimeReady, false);
  equal("the old socket is not ready", first[RUNTIME_READY], false);

  barriers[1].resolve();
  await secondOpening;
  const done = h.session.getState();
  equal("the new socket reaches connected", done.state, S.CONNECTED);
  equal("and runtime ready", done.runtimeReady, true);
  equal("exactly one connected in the sequence", connectedCount(h), 1);
  equal("the new socket is ready", second[RUNTIME_READY], true);
  equal("the old socket is still not ready", first[RUNTIME_READY], false);
  await h.session.stop();
}

section("readiness: an update that waited on a pairing code is stale after a stop");

{
  const code = defer();
  const h = makeHarness({ paired: false });
  await h.session.start({ method: "pairing", phone: "201012345678" });
  h.latest().requestPairingCode = () => code.promise;
  h.latest().user = ME;

  const update = h.push({ qr: "QR-PAIRING-MODE", connection: "open" });
  await flush();
  await h.session.stop();
  equal("stopped while the code request was pending", h.session.state, S.IDLE);

  code.resolve("ABCD1234");
  await update;
  equal("the stale update did not open anything", h.session.state, S.IDLE);
  equal(
    "no initializing snapshot was published",
    h.session.getState().reason !== "initializing",
    true,
  );
  equal("no connected was emitted", connectedCount(h), 0);
  equal("runtime is not ready", h.session.getState().runtimeReady, false);
}

section("readiness: ACTIVATION_UNSAFE never publishes connected");

{
  let cleared = 0;
  let storeCleared = 0;
  const h = makeHarness({
    paired: true,
    retryDelaysMs: [30],
    clearAll: async () => {
      cleared += 1;
    },
  });
  h.session.clearCredentials = async () => {
    storeCleared += 1;
  };
  h.session.onOpen = async () => {
    await flush();
    throw Object.assign(new Error("rollback incomplete"), { code: "ACTIVATION_UNSAFE" });
  };
  await h.session.start();
  const sock = h.latest();
  sock.user = ME;
  await h.push({ connection: "open" });

  const states = sessionStates(h);
  ok("the sequence never contains connected", !states.includes(S.CONNECTED));
  ok("nor does the status feed", !statusStates(h).includes(S.CONNECTED));
  ok(
    "it did publish initializing first",
    h.events.some((e) => e.event === "session" && e.payload.reason === "initializing"),
  );
  const after = h.session.getState();
  equal("final state is error", after.state, S.ERROR);
  equal("with the activation reason", after.reason, "activation_unsafe");
  equal("runtime is not ready", after.runtimeReady, false);
  equal("transport is down", after.transportConnected, false);
  equal("the socket was ended", sock.ended, 1);
  equal("credentials untouched (socket wipe)", cleared, 0);
  equal("credentials untouched (store wipe)", storeCleared, 0);
  ok("no directory was cleared", !h.events.some((e) => e.event === "directory_cleared"));
  equal("no retry is armed", after.nextRetryAt, null);
  equal("and no second socket appeared", h.sockets.length, 1);
}

{
  // The same error arriving after the socket was stopped is not acted on: the
  // fence runs before the ACTIVATION_UNSAFE stop.
  const barrier = defer();
  const h = makeHarness({ paired: true });
  h.session.onOpen = () => barrier.promise;
  await h.session.start();
  h.latest().user = ME;
  const opening = h.push({ connection: "open" });
  await flush();
  await h.session.stop({ reason: "manual", state: S.IDLE });
  barrier.reject(Object.assign(new Error("late"), { code: "ACTIVATION_UNSAFE" }));
  await opening;
  equal("a stale ACTIVATION_UNSAFE does not stop again", h.session.getState().reason, "manual");
  equal("the state is the one stop asked for", h.session.state, S.IDLE);
  equal("the socket was ended once, not twice", h.sockets[0].ended, 1);
}

section("readiness: any other barrier failure is init_failed, with no retry");

{
  let cleared = 0;
  let storeCleared = 0;
  const h = makeHarness({
    paired: true,
    retryDelaysMs: [30],
    clearAll: async () => {
      cleared += 1;
    },
  });
  h.session.clearCredentials = async () => {
    storeCleared += 1;
  };
  h.session.onOpen = async () => {
    throw new Error("SQLITE_IOERR: disk I/O error");
  };
  await h.session.start();
  const sock = h.latest();
  sock.user = ME;
  await h.push({ connection: "open" });

  const after = h.session.getState();
  equal("final state is error", after.state, S.ERROR);
  equal("the reason is init_failed", after.reason, "init_failed");
  ok(
    "the detail is an operator sentence",
    typeof after.detail === "string" && after.detail.length > 0,
  );
  ok("and does not echo the raw error", !after.detail.includes("SQLITE"));
  equal("no connected was emitted", connectedCount(h), 0);
  equal("runtime is not ready", after.runtimeReady, false);
  equal("transport is down", after.transportConnected, false);
  equal("the socket was ended", sock.ended, 1);
  equal("credentials untouched (socket wipe)", cleared, 0);
  equal("credentials untouched (store wipe)", storeCleared, 0);
  equal("the ladder was not engaged: no retry time", after.nextRetryAt, null);
  equal("the ladder was not engaged: attempt 0", after.attempt, 0);
  equal("only one socket was made", h.sockets.length, 1);
  ok("Start is offered as the retry", after.canStart);
  equal("the dead socket is marked not ready", sock[RUNTIME_READY], false);
}

section("readiness: the group warm-up is not part of it");

{
  // Rejecting, throwing, and never finishing all leave the session ready.
  for (const [label, warmUp] of [
    [
      "rejecting",
      async () => {
        throw new Error("groups unavailable");
      },
    ],
    [
      "throwing at once",
      () => {
        throw new Error("groups unavailable");
      },
    ],
    ["never settling", () => new Promise(() => {})],
  ]) {
    const warns = [];
    const h = makeHarness({ paired: true });
    h.session.log = { ...silent, warn: (...args) => warns.push(args) };
    h.session.warmUp = warmUp;
    await h.session.start();
    h.latest().user = ME;
    await h.push({ connection: "open" });
    await flush();
    const after = h.session.getState();
    equal(`warm-up ${label}: the session is connected`, after.state, S.CONNECTED);
    equal(`warm-up ${label}: and ready`, after.runtimeReady, true);
    equal(`warm-up ${label}: connected once`, connectedCount(h), 1);
    equal(
      `warm-up ${label}: a failure is one warning`,
      warns.length,
      label === "never settling" ? 0 : 1,
    );
    await h.session.stop();
  }
}

section("readiness: the warm-up is fenced on the generation and the account epoch");

{
  const fences = [];
  const h = makeHarness({ paired: true });
  h.session.warmUp = async (sock, { isCurrent }) => {
    fences.push({ sock, isCurrent });
  };
  await h.session.start();
  h.latest().user = ME;
  await h.push({ connection: "open" });
  await flush();
  equal("the warm-up started once", fences.length, 1);
  ok("it was handed the live socket", fences[0].sock === h.latest());
  ok("it is current while the session is", fences[0].isCurrent() === true);

  await h.push({
    connection: "close",
    lastDisconnect: closedWith(DisconnectReason.connectionLost),
  });
  ok("a close moves the generation: stale", fences[0].isCurrent() === false);
  await h.session.stop();
}

{
  const fences = [];
  const h = makeHarness({ paired: true });
  h.session.warmUp = async (sock, { isCurrent }) => {
    fences.push(isCurrent);
  };
  await h.session.start();
  h.latest().user = ME;
  await h.push({ connection: "open" });
  await flush();
  ok("current before the account moves", fences[0]() === true);
  advanceAccountEpoch();
  ok(
    "an unlink or activation moves the epoch: stale, though the socket is still live",
    fences[0]() === false,
  );
  equal("the session itself is unaffected", h.session.state, S.CONNECTED);
  await h.session.stop();
}

{
  const fences = [];
  const h = makeHarness({ paired: true });
  h.session.warmUp = async (sock, { isCurrent }) => {
    fences.push(isCurrent);
  };
  await h.session.start();
  h.latest().user = ME;
  await h.push({ connection: "open" });
  await flush();
  await h.session.stop();
  ok("stop moves the generation: stale", fences[0]() === false);
}

{
  // The real warm-up, through the same seam: a late answer writes nothing.
  const cache = harnessRequire("./src/utils/groupMetadataCache.cjs");
  const dbStore = harnessRequire("./src/db/store.cjs");
  const late = "120363000000009001@g.us";
  const live = "120363000000009002@g.us";
  const group = (id, subject) => ({
    id,
    subject,
    participants: [{ id: "201000000002@s.whatsapp.net", admin: null }],
  });

  let current = true;
  const gate = defer();
  const pending = warmGroupMetadata(
    { groupFetchAllParticipating: () => gate.promise },
    { force: true, isCurrent: () => current },
  );
  await flush();
  current = false;
  gate.resolve({ [late]: group(late, "Previous account") });
  await pending;
  equal(
    "a fetch that finished after the fence turned stale cached nothing",
    cache.getCached(late),
    undefined,
  );
  ok("and wrote no directory row", !dbStore.getGroupDirectory(late));

  let fetches = 0;
  await warmGroupMetadata(
    {
      groupFetchAllParticipating: async () => {
        fetches += 1;
        return {};
      },
    },
    { force: true, isCurrent: () => false },
  );
  equal("a stale warm-up does not even ask WhatsApp", fetches, 0);

  await warmGroupMetadata(
    { groupFetchAllParticipating: async () => ({ [live]: group(live, "Current account") }) },
    { force: true, isCurrent: () => true },
  );
  equal("control: a current warm-up caches", cache.getCached(live)?.subject, "Current account");
  equal(
    "control: and writes the directory row",
    dbStore.getGroupDirectory(live)?.subject,
    "Current account",
  );
}

section("readiness: a saveBotOwnerMetadata failure fails the barrier (init_failed)");

{
  let cleared = 0;
  let storeCleared = 0;
  const h = makeHarness({
    paired: true,
    retryDelaysMs: [30],
    clearAll: async () => {
      cleared += 1;
    },
  });
  h.session.clearCredentials = async () => {
    storeCleared += 1;
  };
  // Real barrier, but a socket with no owner identity makes saveBotOwnerMetadata
  // return false (no primaryJid) — the barrier must treat that as init_failed.
  h.session.onOpen = (sock, init, opts) => runConnectionBarrier(sock, init, opts);
  await h.session.start();
  const sock = h.latest();
  sock.user = {}; // no id/lid => owner cannot be recorded
  await h.push({ connection: "open" });

  const after = h.session.getState();
  equal("final state is error", after.state, S.ERROR);
  equal("reason is init_failed", after.reason, "init_failed");
  ok("detail is operator-facing", typeof after.detail === "string" && after.detail.length > 0);
  ok(
    "detail does not leak internals",
    typeof after.detail === "string" && !after.detail.includes("saveBotOwnerMetadata"),
  );
  equal("no connected emitted", connectedCount(h), 0);
  equal("runtime not ready", after.runtimeReady, false);
  equal("transport down", after.transportConnected, false);
  equal("socket ended", sock.ended, 1);
  equal("credentials untouched (socket wipe)", cleared, 0);
  equal("credentials untouched (store wipe)", storeCleared, 0);
  equal("no retry scheduled", after.nextRetryAt, null);
  equal("attempt stays 0", after.attempt, 0);
  equal("only one socket made", h.sockets.length, 1);
  ok("Start offered as retry", after.canStart);
  equal("dead socket marked not ready", sock[RUNTIME_READY], false);
}

section("readiness: a primePermissions failure fails the barrier (init_failed)");

{
  const perms = harnessRequire("./src/utils/permissions.cjs");
  const realPrime = perms.primePermissions;
  perms.primePermissions = async () => false;
  try {
    let cleared = 0;
    const h = makeHarness({
      paired: true,
      retryDelaysMs: [30],
      clearAll: async () => {
        cleared += 1;
      },
    });
    h.session.onOpen = (sock, init, opts) => runConnectionBarrier(sock, init, opts);
    await h.session.start();
    const sock = h.latest();
    sock.user = ME;
    await h.push({ connection: "open" });

    const after = h.session.getState();
    equal("final state is error", after.state, S.ERROR);
    equal("reason is init_failed", after.reason, "init_failed");
    ok("detail is operator-facing", typeof after.detail === "string" && after.detail.length > 0);
    ok(
      "detail does not leak internals",
      typeof after.detail === "string" && !after.detail.includes("primePermissions"),
    );
    equal("no connected emitted", connectedCount(h), 0);
    equal("runtime not ready", after.runtimeReady, false);
    equal("transport down", after.transportConnected, false);
    equal("socket ended", sock.ended, 1);
    equal("credentials untouched", cleared, 0);
    equal("no retry scheduled", after.nextRetryAt, null);
    equal("attempt stays 0", after.attempt, 0);
    ok("Start offered as retry", after.canStart);
    equal("dead socket marked not ready", sock[RUNTIME_READY], false);
  } finally {
    perms.primePermissions = realPrime;
  }
}

section("readiness: a barrier failure after the fence turns stale publishes nothing");

{
  const perms = harnessRequire("./src/utils/permissions.cjs");
  const realPrime = perms.primePermissions;
  try {
    const h = makeHarness({ paired: true, retryDelaysMs: [30] });
    h.session.onOpen = (sock, init, opts) => runConnectionBarrier(sock, init, opts);
    await h.session.start();
    const sock = h.latest();
    sock.user = ME;

    // primePermissions fails, but only after stop() has made the fence stale.
    perms.primePermissions = async () => {
      await h.session.stop({ reason: "manual", state: S.IDLE });
      return false;
    };

    await h.push({ connection: "open" });
    const after = h.session.getState();
    equal("stale fence wins: state is the one stop asked for", after.state, S.IDLE);
    equal("reason remains manual", after.reason, "manual");
    equal("no connected emitted", connectedCount(h), 0);
    equal("no retry scheduled", after.nextRetryAt, null);
    equal("socket ended once by stop (not a second stop by init_failed)", sock.ended, 1);
  } finally {
    perms.primePermissions = realPrime;
  }
}

section("readiness: control - both barrier steps succeed and connected publishes once");

{
  const perms = harnessRequire("./src/utils/permissions.cjs");
  const realPrime = perms.primePermissions;
  let primeCalls = 0;
  // Deterministic success: proves the barrier treats `true` as success.
  // saveBotOwnerMetadata runs real (ME has id/lid) and writes to the temp DB.
  perms.primePermissions = async () => {
    primeCalls += 1;
    return true;
  };
  try {
    let jobs = 0;
    const h = makeHarness({ paired: true });
    h.session.onOpen = (sock, _init, opts) =>
      runConnectionBarrier(
        sock,
        () => {
          jobs += 1;
        },
        opts,
      );
    await h.session.start();
    const sock = h.latest();
    sock.user = ME;
    await h.push({ connection: "open" });

    const after = h.session.getState();
    equal("state connected", after.state, S.CONNECTED);
    equal("reason open", after.reason, "open");
    equal("runtime ready", after.runtimeReady, true);
    equal("transport connected", after.transportConnected, true);
    equal("connected emitted once", connectedCount(h), 1);
    equal("jobs armed once", jobs, 1);
    ok("primePermissions was called", primeCalls >= 1);
  } finally {
    perms.primePermissions = realPrime;
  }
}

section("readiness: commands wait for it");

{
  const { processMessage } = await import("../src/handlers/message.handler.js");
  const { getLoadedCommands, loadCommands } = await import("../src/handlers/command.handler.js");
  const { host } = harnessRequire("./src/extensions/host.cjs");
  if (getLoadedCommands().size === 0) await loadCommands();
  const ping = getLoadedCommands().get("ping");
  const realExecute = ping.execute;
  const realDispatch = host.dispatchAutoReply;
  let pings = 0;
  let autoReplies = 0;
  ping.execute = async () => {
    pings += 1;
  };
  host.dispatchAutoReply = async () => {
    autoReplies += 1;
  };

  try {
    const barrier = defer();
    const h = makeHarness({ paired: true });
    h.session.onOpen = () => barrier.promise;
    await h.session.start();
    const sock = h.latest();
    sock.user = { id: "201999999999:7@s.whatsapp.net" };
    sock.sendMessage = async (jid) => ({ key: { id: "sent", remoteJid: jid } });
    sock.sendPresenceUpdate = async () => {};

    const SENDER = "201222222223@s.whatsapp.net";
    const dm = (id, text) => ({
      key: { remoteJid: SENDER, fromMe: false, id },
      pushName: "Tester",
      messageTimestamp: 1,
      message: { conversation: text },
    });

    await processMessage(sock, dm("ready-early", "!ping"), "!ping", accountEpoch());
    equal("before readiness the command did not run", pings, 0);
    equal("nor did an auto-reply answer it", autoReplies, 0);

    const opening = h.push({ connection: "open" });
    await flush();
    await processMessage(sock, dm("ready-mid", "!ping"), "!ping", accountEpoch());
    equal("still initializing: the command did not run", pings, 0);

    barrier.resolve();
    await opening;
    equal("the session is ready", h.session.state, S.CONNECTED);
    await processMessage(sock, dm("ready-late", "!ping"), "!ping", accountEpoch());
    equal("after readiness the command runs", pings, 1);

    await processMessage(sock, dm("ready-plain", "hello"), "hello", accountEpoch());
    equal("an ordinary message reaches auto-reply once ready", autoReplies, 1);

    await h.session.stop();
    await processMessage(sock, dm("ready-after", "!ping"), "!ping", accountEpoch());
    equal("a stopped socket can no longer run commands", pings, 1);
  } finally {
    ping.execute = realExecute;
    host.dispatchAutoReply = realDispatch;
  }
}

section("readiness: the core barrier returns stale before post-fence work (no jobs armed)");

{
  // saveBotOwnerMetadata() runs before the first fence check (by design: the
  // production entry checks currentness before calling the barrier). This test
  // proves only the post-fence contract: a stale fence stops before rosters,
  // permission priming and scheduled jobs. It does not prove "no writes at all".
  let jobs = 0;
  const done = await runConnectionBarrier(
    { user: { id: "201000000009:1@s.whatsapp.net" } },
    () => {
      jobs += 1;
    },
    { isCurrent: () => false },
  );
  equal("a stale barrier reports it did not finish", done, false);
  equal("and armed no scheduled job", jobs, 0);

  const finished = await runConnectionBarrier(
    { user: { id: "201000000009:1@s.whatsapp.net" } },
    () => {
      jobs += 1;
    },
    { isCurrent: () => true },
  );
  equal("control: a current barrier finishes", finished, true);
  equal("and arms the jobs once", jobs, 1);
}

// ---------------------------------------------------------------------------
// Phase 02b: presentation contract (`stage`, `attemptId`,
// `receivedPendingNotifications`, `legacyStatus`), stale-pairing fences,
// QR/code/intent cleanup, and reaction-command readiness gating.
// Deterministic only: controlled timers and deferred promises, no sleeps.

async function withControlledTimeouts(matchDelay, fn) {
  const nativeSetTimeout = globalThis.setTimeout;
  const nativeClearTimeout = globalThis.clearTimeout;
  const captured = [];
  const parked = new Set();
  globalThis.setTimeout = (callback, delay, ...args) => {
    if (matchDelay(delay)) {
      const handle = nativeSetTimeout(() => {}, 60_000);
      handle.unref?.();
      parked.add(handle);
      let active = true;
      captured.push({
        delay,
        isActive: () => active && parked.has(handle),
        fire: () => {
          if (!active || !parked.has(handle)) return;
          active = false;
          parked.delete(handle);
          nativeClearTimeout(handle);
          callback(...args);
        },
      });
      return handle;
    }
    return nativeSetTimeout(callback, delay, ...args);
  };
  globalThis.clearTimeout = (handle) => {
    parked.delete(handle);
    return nativeClearTimeout(handle);
  };
  try {
    return await fn(captured);
  } finally {
    for (const handle of parked) nativeClearTimeout(handle);
    parked.clear();
    globalThis.setTimeout = nativeSetTimeout;
    globalThis.clearTimeout = nativeClearTimeout;
  }
}

const ALL_STAGES = [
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
];

section("stage: all 15 presentation values are derived from driven transitions");

{
  const seen = new Set();
  const note = (label, session, expected) => {
    const actual = session.getState().stage;
    equal(label, actual, expected);
    seen.add(actual);
  };

  // 1. idle, waiting_for_qr (QR without stanza -> starting, with stanza -> awaiting_qr)
  const hQr = makeHarness({ paired: false });
  note("fresh session is idle", hQr.session, "idle");

  await hQr.session.start({ method: "qr" });
  equal("unpaired QR socket is in waiting_for_qr", hQr.session.state, S.WAITING_FOR_QR);
  note("waiting_for_qr without a QR stanza yet is starting", hQr.session, "starting");

  await hQr.push({ qr: "STAGE-QR-1" });
  note("waiting_for_qr with a QR stanza is awaiting_qr", hQr.session, "awaiting_qr");
  await hQr.session.stop();

  // 2. waiting_for_qr (pairing without code -> requesting_code, with code -> awaiting_code),
  //    linking, initializing on first pair, ready, reconnecting, starting (S.STARTING),
  //    initializing on reconnect, and paused.
  await withControlledTimeouts(
    (delay) => delay === 7777,
    async (timers) => {
      const firstBarrier = defer();
      const reconnectBarrier = defer();
      const codeAsk = defer();
      const hPair = makeHarness({ paired: false, retryDelaysMs: [7777] });
      hPair.session.onOpen = () => firstBarrier.promise;

      await hPair.session.start({ method: "pairing", phone: "201012345678" });
      hPair.latest().requestPairingCode = () => codeAsk.promise;
      equal("pairing attempt state is waiting_for_qr", hPair.session.state, S.WAITING_FOR_QR);
      note("pairing attempt before code is requesting_code", hPair.session, "requesting_code");

      const asking = hPair.push({ qr: "STAGE-PAIR-STANZA" });
      await flush();
      note("pairing attempt during RPC is requesting_code", hPair.session, "requesting_code");

      codeAsk.resolve("12345678");
      await asking;
      note("pairing attempt with code is awaiting_code", hPair.session, "awaiting_code");

      await hPair.push({ isNewLogin: true });
      note("scanned handshake is linking", hPair.session, "linking");

      hPair.latest().user = ME;
      const firstOpen = hPair.push({ connection: "open" });
      await flush();
      equal("first-pair open holds linking state", hPair.session.state, S.LINKING);
      note("first-pair barrier window is initializing", hPair.session, "initializing");

      firstBarrier.resolve();
      await firstOpen;
      note("post-barrier connected session is ready", hPair.session, "ready");

      // Reconnect path: reconnecting -> S.STARTING (starting) -> initializing -> ready
      const createGate = defer();
      const baseCreate = hPair.session.createSocket;
      hPair.session.createSocket = async (opts) => {
        await createGate.promise;
        return baseCreate(opts);
      };
      hPair.session.onOpen = () => reconnectBarrier.promise;

      await hPair.push({
        connection: "close",
        lastDisconnect: closedWith(DisconnectReason.connectionLost),
      });
      note("recoverable close is reconnecting", hPair.session, "reconnecting");
      equal("one retry timer captured", timers.length, 1);

      timers[0].fire();
      await flush();
      equal("retry entered S.STARTING", hPair.session.state, S.STARTING);
      note("S.STARTING derives stage starting", hPair.session, "starting");

      createGate.resolve();
      await flush();
      hPair.latest().user = ME;
      const reconnectOpen = hPair.push({ connection: "open" });
      await flush();
      note("reconnect barrier window is initializing", hPair.session, "initializing");

      reconnectBarrier.resolve();
      await reconnectOpen;
      note("reconnect post-barrier is ready", hPair.session, "ready");

      await hPair.session.setInternetOnline(false);
      note("offline pause is paused", hPair.session, "paused");
      await hPair.session.stop();
    },
  );

  // 3. disconnected (405)
  {
    const h = makeHarness({ paired: true });
    await h.session.start();
    h.latest().user = ME;
    await h.push({ connection: "open" });
    await h.push({
      connection: "close",
      lastDisconnect: closedWith(CONNECTION_FAILURE_405),
    });
    note("terminal 405 close is disconnected", h.session, "disconnected");
  }

  // 4. retry_exhausted
  {
    const h = makeHarness({ paired: true, retryDelaysMs: [] });
    await h.session.start();
    h.latest().user = ME;
    await h.push({ connection: "open" });
    await h.push({
      connection: "close",
      lastDisconnect: closedWith(DisconnectReason.connectionLost),
    });
    note("exhausted ladder is retry_exhausted", h.session, "retry_exhausted");
  }

  // 5. logged_out
  {
    const h = makeHarness({ paired: true, clearAll: async () => {} });
    await h.session.start();
    h.latest().user = ME;
    await h.push({ connection: "open" });
    await h.session.logout();
    note("unlinked session is logged_out", h.session, "logged_out");
  }

  // 6. error
  {
    const h = makeHarness({ paired: true });
    h.session.createSocket = async () => {
      throw new Error("no socket");
    };
    await h.session.start();
    note("failed start is error", h.session, "error");
  }

  // 7. consent_required
  {
    const h = makeHarness({ paired: true });
    h.session.checkConsent = () => ({ ok: false, reason: "terms_not_accepted" });
    await h.session.start();
    note("Terms gate is consent_required", h.session, "consent_required");
    await h.session.stop();
  }

  equal("every one of the 15 stages was observed", seen.size, 15);
  ok(
    "observed stages match the contract set",
    ALL_STAGES.every((stage) => seen.has(stage)),
  );
}

section("stage: attemptId tracks the socket generation");

{
  const barrier = defer();
  const h = makeHarness({ paired: true });
  h.session.onOpen = () => barrier.promise;

  const idleA = h.session.getState().attemptId;
  const idleB = h.session.getState().attemptId;
  equal("idle attemptId is a string", typeof idleA, "string");
  equal("two snapshots before start agree", idleA, idleB);

  await h.session.start();
  h.latest().user = ME;
  const gen1Start = h.session.getState().attemptId;
  ok("adopting a socket advances attemptId", gen1Start !== idleA);

  const opening = h.push({ connection: "open" });
  await flush();
  const gen1Init = h.session.getState().attemptId;
  equal("initializing snapshot keeps the same attemptId", gen1Init, gen1Start);

  barrier.resolve();
  await opening;
  const gen1Ready = h.session.getState().attemptId;
  equal("ready snapshot keeps the same attemptId", gen1Ready, gen1Start);

  h.session.onOpen = async () => {};
  await h.session.reconnect();
  const gen2A = h.session.getState().attemptId;
  const gen2B = h.session.getState().attemptId;
  ok("a new socket generation changes attemptId", gen2A !== gen1Start);
  equal("two snapshots in the new generation agree", gen2A, gen2B);
  await h.session.stop();
}

section("stage: receivedPendingNotifications is per generation and diagnostic only");

{
  const h = makeHarness({ paired: true });
  equal(
    "idle starts with receivedPendingNotifications false",
    h.session.getState().receivedPendingNotifications,
    false,
  );

  await h.session.start();
  const first = h.latest();
  first.user = ME;
  equal(
    "new socket generation starts false",
    h.session.getState().receivedPendingNotifications,
    false,
  );

  // Update without the field leaves it false.
  await h.push({ connection: "open" });
  equal(
    "absent field in open update leaves it false",
    h.session.getState().receivedPendingNotifications,
    false,
  );
  equal("session reached ready without the milestone", h.session.getState().stage, "ready");

  await h.push({ receivedPendingNotifications: false });
  equal("explicit false leaves it false", h.session.getState().receivedPendingNotifications, false);

  const eventsBeforeFirst = h.events.length;
  await h.push({ receivedPendingNotifications: true });
  equal(
    "one offline stanza sets receivedPendingNotifications true",
    h.session.getState().receivedPendingNotifications,
    true,
  );
  equal("diagnostic flag triggers no state transition", h.events.length, eventsBeforeFirst);

  await h.push({ receivedPendingNotifications: true });
  equal(
    "a repeated offline stanza leaves it true",
    h.session.getState().receivedPendingNotifications,
    true,
  );
  equal("a repeat emits nothing", h.events.length, eventsBeforeFirst);

  await h.push({});
  equal(
    "a later update without the field does not clear it within the generation",
    h.session.getState().receivedPendingNotifications,
    true,
  );

  // Replacing the socket resets it to false, and the old socket cannot set it back.
  await h.session.reconnect();
  equal(
    "replacement socket generation resets receivedPendingNotifications to false",
    h.session.getState().receivedPendingNotifications,
    false,
  );
  await h.push({ receivedPendingNotifications: true }, first);
  equal(
    "stale offline stanza from the replaced socket is ignored",
    h.session.getState().receivedPendingNotifications,
    false,
  );
  await h.session.stop();

  // Dashboard fallback snapshot when no session manager is attached.
  const { default: router, setSession } = await import("../src/routes/dashboard.api.esm.js");
  setSession(null);
  const handler = router.stack.find((layer) => layer.route?.path === "/session").route.stack[0]
    .handle;
  const fallbackBody = await new Promise((resolve) => {
    handler({ method: "GET", path: "/session" }, { json: resolve });
  });
  equal("fallback snapshot stage is idle", fallbackBody.session.stage, "idle");
  equal("fallback snapshot attemptId is 0", fallbackBody.session.attemptId, "0");
  equal(
    "fallback snapshot receivedPendingNotifications is false",
    fallbackBody.session.receivedPendingNotifications,
    false,
  );
}

section("stage: legacyStatus distinguishes pairing-code states and leaves QR unchanged");

{
  const codeAsk = defer();
  const hPair = makeHarness({ paired: false });
  await hPair.session.start({ method: "pairing", phone: "201012345678" });
  hPair.latest().requestPairingCode = () => codeAsk.promise;

  equal(
    "pairing-code attempt before code reads Requesting Pairing Code",
    hPair.session.getState().status,
    "Requesting Pairing Code",
  );
  const asking = hPair.push({ qr: "LEGACY-PAIR-STANZA" });
  await flush();
  equal(
    "pairing-code attempt while awaiting code still reads Requesting Pairing Code",
    hPair.session.getState().status,
    "Requesting Pairing Code",
  );
  codeAsk.resolve("ABCD1234");
  await asking;
  equal(
    "pairing-code attempt after code reads Pairing Code Received",
    hPair.session.getState().status,
    "Pairing Code Received",
  );
  await hPair.session.stop();

  const hQr = makeHarness({ paired: false });
  await hQr.session.start({ method: "qr" });
  equal(
    "QR attempt before QR stanza still reads Connecting",
    hQr.session.getState().status,
    "Connecting",
  );
  await hQr.push({ qr: "LEGACY-QR-STANZA" });
  equal(
    "QR attempt after QR stanza still reads QR Code Received",
    hQr.session.getState().status,
    "QR Code Received",
  );
  await hQr.session.stop();
}

section(
  "pairing: stop and a new attempt during the pairing-code delay or RPC cannot cross attempts",
);

{
  // 1. Stop + new QR attempt during the pairingCodeDelayMs wait: stale resolve writes nothing.
  await withControlledTimeouts(
    (delay) => delay === 1500,
    async (delays) => {
      let oldSocketAsked = 0;
      const h = makeHarness({ paired: false });
      h.session.pairingCodeDelayMs = 1500;

      await h.session.start({ method: "pairing", phone: "201011111111" });
      h.sockets[0].requestPairingCode = async () => {
        oldSocketAsked += 1;
        return "DEAD1111";
      };

      const staleUpdate = h.push({ qr: "DELAY-STANZA-1" }, h.sockets[0]);
      await flush();
      equal("one pairing-code delay timer is parked", delays.length, 1);

      await h.session.stop();
      h.session.pairingCodeDelayMs = 0;
      await h.session.start({ method: "qr" });
      equal("new QR socket was created without being blocked", h.sockets.length, 2);
      await h.push({ qr: "LIVE-QR-2" });
      equal("new attempt has its QR", h.session.qr, "LIVE-QR-2");
      equal("new attempt stage is awaiting_qr", h.session.getState().stage, "awaiting_qr");

      delays[0].fire();
      await staleUpdate;

      equal("stale attempt never called requestPairingCode after delay", oldSocketAsked, 0);
      equal("stale attempt wrote no pairingCode", h.session.pairingCode, null);
      equal("live QR was untouched", h.session.qr, "LIVE-QR-2");
      equal("session stayed in waiting_for_qr", h.session.state, S.WAITING_FOR_QR);
      ok("no pairing_code event was emitted", !h.events.some((e) => e.event === "pairing_code"));
      await h.session.stop();
    },
  );

  // 2. Stop + new QR attempt while sock.requestPairingCode() is in flight and rejects:
  //    stale reject logs debug only and never pushes the new attempt to S.ERROR.
  {
    const staleRpc = defer();
    const errors = [];
    const debugs = [];
    const h = makeHarness({ paired: false });
    h.session.log = {
      ...silent,
      error: (...args) => errors.push(args),
      debug: (...args) => debugs.push(args),
    };

    await h.session.start({ method: "pairing", phone: "201011111111" });
    h.sockets[0].requestPairingCode = () => staleRpc.promise;
    const staleUpdate = h.push({ qr: "RPC-REJECT-STANZA" }, h.sockets[0]);
    await flush();

    await h.session.stop();
    await h.session.start({ method: "qr" });
    await h.push({ qr: "LIVE-QR-AFTER-REJECT" });

    staleRpc.reject(new Error("old socket torn down"));
    await staleUpdate;

    equal("stale reject never pushed session to S.ERROR", h.session.state, S.WAITING_FOR_QR);
    equal("new QR attempt stays awaiting_qr", h.session.getState().stage, "awaiting_qr");
    equal("stale reject logged no error", errors.length, 0);
    ok("stale reject wrote a debug log", debugs.length >= 1);
    await h.session.stop();
  }

  // 3. Stop + new pairing-code attempt while old generation's RPC is still in flight:
  //    keyed by generation so the new attempt requests immediately and stale resolve is dropped.
  {
    const staleRpc = defer();
    const h = makeHarness({ paired: false });

    await h.session.start({ method: "pairing", phone: "201011111111" });
    h.sockets[0].requestPairingCode = () => staleRpc.promise;
    const staleUpdate = h.push({ qr: "GEN1-STANZA" }, h.sockets[0]);
    await flush();

    await h.session.stop();
    await h.session.start({ method: "pairing", phone: "201022222222" });
    h.sockets[1].requestPairingCode = async (phone) => {
      h.sockets[1].askedPhone = phone;
      return "NEW22222";
    };

    await h.push({ qr: "GEN2-STANZA" }, h.sockets[1]);
    equal(
      "new generation requested immediately despite stale in-flight RPC",
      h.sockets[1].askedPhone,
      "201022222222",
    );
    equal("new generation received its pairing code", h.session.pairingCode, "NEW22222");

    staleRpc.resolve("OLD11111");
    await staleUpdate;

    equal(
      "stale resolve did not overwrite the new generation's code",
      h.session.pairingCode,
      "NEW22222",
    );
    const codeEvents = h.events.filter((e) => e.event === "pairing_code");
    equal("only one pairing_code event was emitted", codeEvents.length, 1);
    equal("emitted code belongs to the second attempt", codeEvents[0].payload.code, "NEW22222");
    await h.session.stop();
  }
}

section("pairing: a phone switch inside one generation drops the previous number's code and error");

{
  const firstAsk = defer();
  const secondAsk = defer();
  const h = makeHarness({ paired: false });

  await h.session.start({ method: "pairing", phone: "201011111111" });
  const sock = h.latest();
  const gen = h.session.getState().attemptId;
  sock.requestPairingCode = (phone) => {
    if (phone === "201011111111") return firstAsk.promise;
    if (phone === "201022222222") return secondAsk.promise;
    throw new Error(`unexpected phone ${phone}`);
  };

  const firstUpdate = h.push({ qr: "SAME-GEN-1" });
  await flush();

  // Switch phone on the same live pairing socket generation.
  await h.session.start({ method: "pairing", phone: "201022222222" });
  equal("same socket was kept", h.sockets.length, 1);
  equal("same generation attemptId was kept", h.session.getState().attemptId, gen);
  equal("snapshot reflects the new phone", h.session.getState().pairingPhone, "201022222222");
  equal("stage remains requesting_code", h.session.getState().stage, "requesting_code");

  const secondUpdate = h.push({ qr: "SAME-GEN-2" });
  await flush();

  // Previous phone resolves after the switch: must be ignored.
  firstAsk.resolve("11111111");
  await firstUpdate;
  equal("previous phone's code was not stored", h.session.pairingCode, null);
  ok(
    "previous phone emitted no pairing_code event",
    !h.events.some((e) => e.event === "pairing_code"),
  );

  // Current phone resolves: accepted.
  secondAsk.resolve("22222222");
  await secondUpdate;
  await flush();
  equal("new phone's code is stored", h.session.pairingCode, "22222222");
  equal("still the same generation", h.session.getState().attemptId, gen);
  const codeEvents = h.events.filter((e) => e.event === "pairing_code");
  equal("one pairing_code event emitted", codeEvents.length, 1);
  equal("event carries the new phone", codeEvents[0]?.payload?.phone, "201022222222");
  equal("event carries the new code", codeEvents[0]?.payload?.code, "22222222");

  // Switching phone again clears the previous phone's issued code.
  await h.session.start({ method: "pairing", phone: "201033333333" });
  equal("switching phone cleared the old pairingCode", h.session.pairingCode, null);

  // Leave a request for that phone genuinely in flight: no code is stored, and
  // production is awaiting the promise through #onQr -> #requestPairingCode.
  const thirdAsk = defer();
  const fourthAsk = defer();
  let thirdAskedPhone = null;
  sock.requestPairingCode = (phone) => {
    thirdAskedPhone = phone;
    if (phone === "201033333333") return thirdAsk.promise;
    if (phone === "201044444444") return fourthAsk.promise;
    throw new Error(`unexpected phone ${phone}`);
  };
  const thirdUpdate = h.push({ qr: "SAME-GEN-3" });
  await flush();
  equal("the previous phone's request is in flight", thirdAskedPhone, "201033333333");
  equal("no code is stored while that request is in flight", h.session.pairingCode, null);
  equal(
    "stage is requesting_code while the request is in flight",
    h.session.getState().stage,
    "requesting_code",
  );

  // Switch while it is still pending. #pairingCode is null at this moment, so
  // the reject below reaches a request production is still awaiting.
  await h.session.start({ method: "pairing", phone: "201044444444" });
  equal("the switch happened with no code stored", h.session.pairingCode, null);
  equal("snapshot reflects the newest phone", h.session.getState().pairingPhone, "201044444444");

  thirdAsk.reject(new Error("abandoned phone failed"));
  await thirdUpdate;

  equal(
    "stale reject from previous phone did not trigger S.ERROR",
    h.session.state,
    S.WAITING_FOR_QR,
  );
  equal(
    "stale reject left the stage requesting_code",
    h.session.getState().stage,
    "requesting_code",
  );
  equal("stale reject stored no code", h.session.pairingCode, null);
  ok(
    "stale reject published no pairing_failed reason",
    !h.events.some((e) => e.event === "session" && e.payload.reason === "pairing_failed"),
  );
  equal(
    "the published reason is not pairing_failed",
    h.session.getState().reason === "pairing_failed",
    false,
  );
  equal(
    "the newest phone's request was issued after the stale reject",
    thirdAskedPhone,
    "201044444444",
  );
  fourthAsk.resolve("44444444");
  await flush();
  await h.session.stop();
}

section("pairing: returning to an earlier phone cannot revive its abandoned request");

{
  const firstA = defer();
  const h = makeHarness({ paired: false });
  const calls = [];
  let aCalls = 0;

  await h.session.start({ method: "pairing", phone: "201011111111" });
  const sock = h.latest();
  sock.requestPairingCode = (phone) => {
    calls.push(phone);
    if (phone !== "201011111111") throw new Error(`unexpected phone ${phone}`);
    aCalls += 1;
    return aCalls === 1 ? firstA.promise : Promise.resolve("NEWAAAA2");
  };

  const firstUpdate = h.push({ qr: "RETURN-A1" });
  await flush();
  equal("A1 is in flight", calls.length, 1);
  equal("A1 asked for the first phone", calls[0], "201011111111");
  equal("no code is stored while A1 is in flight", h.session.pairingCode, null);

  // Step 2: switch to B while A1 is still pending.
  await h.session.start({ method: "pairing", phone: "201022222222" });
  equal("the switch to B stored no code", h.session.pairingCode, null);
  equal("the snapshot names B", h.session.getState().pairingPhone, "201022222222");
  equal("the stage is requesting_code for B", h.session.getState().stage, "requesting_code");

  // Step 3: a QR stanza for B must not start a second RPC while A1 is pending.
  await h.push({ qr: "RETURN-B1" });
  equal("B did not start a second RPC while A1 was pending", calls.length, 1);

  // Step 4: back to A before A1 settles; A1 must not become current again.
  await h.session.start({ method: "pairing", phone: "201011111111" });
  equal("the switch back to A still has no code", h.session.pairingCode, null);

  // Step 5: A1 settles. It was superseded twice and must publish nothing; the
  // follow-up asks for A again and that fresh request supplies the code.
  firstA.resolve("OLDAAAA");
  await firstUpdate;
  await flush();

  equal("the abandoned A1 code was not stored", h.session.pairingCode === "OLDAAAA", false);
  equal("the current A request supplied the code", h.session.pairingCode, "NEWAAAA2");
  equal("A1 settling triggered a fresh request for A", calls.length, 2);
  equal("the fresh request is for A", calls[1], "201011111111");
  const codeEvents = h.events.filter((e) => e.event === "pairing_code");
  equal("one pairing_code event was emitted", codeEvents.length, 1);
  equal(
    "no event carries the abandoned code",
    codeEvents.some((e) => e.payload.code === "OLDAAAA"),
    false,
  );
  equal("the event carries the fresh code", codeEvents[0]?.payload?.code, "NEWAAAA2");
  equal("the event carries the current phone", codeEvents[0]?.payload?.phone, "201011111111");
  await h.session.stop();
}

section("pairing: only one code request is in flight per generation");

{
  const askA = defer();
  const askB = defer();
  const h = makeHarness({ paired: false });
  const calls = [];

  await h.session.start({ method: "pairing", phone: "201011111111" });
  const sock = h.latest();
  sock.requestPairingCode = (phone) => {
    calls.push(phone);
    if (phone === "201011111111") return askA.promise;
    if (phone === "201022222222") return askB.promise;
    throw new Error(`unexpected phone ${phone}`);
  };

  const firstUpdate = h.push({ qr: "ONE-RPC-A" });
  await flush();
  equal("the first phone's request started", calls.length, 1);

  await h.session.start({ method: "pairing", phone: "201022222222" });
  await h.push({ qr: "ONE-RPC-B" });
  equal("a second intent did not call requestPairingCode again", calls.length, 1);
  equal("no code is stored while the first request is pending", h.session.pairingCode, null);
  equal("the stage stays requesting_code", h.session.getState().stage, "requesting_code");

  askA.resolve("OLDAAAA");
  await firstUpdate;
  await flush();
  equal("the socket is asked again only after the first request settled", calls.length, 2);
  equal("the second request is for the current phone", calls[1], "201022222222");
  askB.resolve("BBBB2222");
  await flush();
  await h.session.stop();
}

section("pairing: a phone change with a request in flight still yields the new phone's code");

{
  const askA = defer();
  const askB = defer();
  const h = makeHarness({ paired: false });
  const calls = [];

  await h.session.start({ method: "pairing", phone: "201011111111" });
  const sock = h.latest();
  sock.requestPairingCode = (phone) => {
    calls.push(phone);
    if (phone === "201011111111") return askA.promise;
    if (phone === "201022222222") return askB.promise;
    throw new Error(`unexpected phone ${phone}`);
  };

  const firstUpdate = h.push({ qr: "NEW-PHONE-A" });
  await flush();
  await h.session.start({ method: "pairing", phone: "201022222222" });

  askA.resolve("OLDAAAA");
  await firstUpdate;
  await flush();
  equal("the superseded phone's code was not stored", h.session.pairingCode, null);
  equal("the new phone's request started after the old one settled", calls.length, 2);

  askB.resolve("BBBB2222");
  await flush();
  equal("the new phone's code is stored", h.session.pairingCode, "BBBB2222");
  const codeEvents = h.events.filter((e) => e.event === "pairing_code");
  equal("one pairing_code event was emitted", codeEvents.length, 1);
  equal("the event carries the new phone", codeEvents[0]?.payload?.phone, "201022222222");
  equal("the event carries the new phone's code", codeEvents[0]?.payload?.code, "BBBB2222");
  equal(
    "no event carries the abandoned code",
    codeEvents.some((e) => e.payload.code === "OLDAAAA"),
    false,
  );
  await h.session.stop();
}

section("pairing: a failed request logs no provider text, code or phone number");

{
  const secret = "ABCD1234";
  const phoneA = "201011111111";
  const phoneB = "201022222222";

  // 1. A superseded request rejects: debug only, nothing published.
  {
    const askA = defer();
    const askB = defer();
    const logs = [];
    const h = makeHarness({ paired: false });
    h.session.log = {
      ...silent,
      error: (...args) => logs.push({ level: "error", args }),
      debug: (...args) => logs.push({ level: "debug", args }),
    };
    const failure = new Error(`provider returned ${secret} for ${phoneA}`);
    failure.name = "ProviderError";
    failure.statusCode = 503;

    await h.session.start({ method: "pairing", phone: phoneA });
    const sock = h.latest();
    sock.requestPairingCode = (phone) => {
      if (phone === phoneA) return askA.promise;
      if (phone === phoneB) return askB.promise;
      throw new Error(`unexpected phone ${phone}`);
    };

    const update = h.push({ qr: "LOG-STALE-A" });
    await flush();
    await h.session.start({ method: "pairing", phone: phoneB });
    askA.reject(failure);
    await update;
    await flush();

    const text = JSON.stringify(logs);
    equal("a superseded reject leaves the session waiting", h.session.state, S.WAITING_FOR_QR);
    ok(
      "a superseded reject published no pairing_failed reason",
      !h.events.some((e) => e.event === "session" && e.payload.reason === "pairing_failed"),
    );
    ok(
      "a superseded reject logged no provider code or phone number",
      !text.includes(secret) && !text.includes(phoneA),
    );
    ok(
      "a superseded reject logged no error message string",
      logs.every((entry) =>
        entry.args.every(
          (arg) =>
            typeof arg !== "object" ||
            arg === null ||
            (!("message" in arg) && !(arg.err && "message" in arg.err)),
        ),
      ),
    );
    ok(
      "a superseded reject kept the safe error shape",
      logs.some(
        (entry) =>
          entry.args[0]?.err?.name === "ProviderError" && entry.args[0]?.err?.statusCode === 503,
      ),
    );

    askB.resolve("BBBB2222");
    await flush();
    await h.session.stop();
  }

  // 2. The current request rejects: S.ERROR, unchanged detail, same log rule.
  {
    const ask = defer();
    const logs = [];
    const h = makeHarness({ paired: false });
    h.session.log = {
      ...silent,
      error: (...args) => logs.push({ level: "error", args }),
      debug: (...args) => logs.push({ level: "debug", args }),
    };
    const failure = new Error(`provider returned ${secret} for ${phoneA}`);
    failure.name = "ProviderError";
    failure.statusCode = 500;

    await h.session.start({ method: "pairing", phone: phoneA });
    h.latest().requestPairingCode = () => ask.promise;
    const update = h.push({ qr: "LOG-CURRENT-A" });
    await flush();
    ask.reject(failure);
    await update;

    const text = JSON.stringify(logs);
    equal("a current reject is S.ERROR", h.session.state, S.ERROR);
    equal(
      "a current reject keeps the pairing_failed reason",
      h.session.getState().reason,
      "pairing_failed",
    );
    equal(
      "the operator-facing detail is unchanged",
      h.session.getState().detail,
      "Could not get a pairing code. Check the number and try again.",
    );
    ok(
      "a current reject logged no provider code or phone number",
      !text.includes(secret) && !text.includes(phoneA),
    );
    ok(
      "a current reject logged no error message string",
      logs.every((entry) =>
        entry.args.every(
          (arg) =>
            typeof arg !== "object" ||
            arg === null ||
            (!("message" in arg) && !(arg.err && "message" in arg.err)),
        ),
      ),
    );
    ok(
      "a current reject is logged at error",
      logs.some((entry) => entry.level === "error"),
    );
    await h.session.stop();
  }

  // 3. Baileys throws Boom errors, which carry the status at output.statusCode.
  {
    const ask = defer();
    const logs = [];
    const h = makeHarness({ paired: false });
    h.session.log = {
      ...silent,
      error: (...args) => logs.push({ level: "error", args }),
      debug: (...args) => logs.push({ level: "debug", args }),
    };
    const failure = new Error(`provider returned ${secret} for ${phoneA}`);
    failure.name = "Error";
    failure.isBoom = true;
    failure.output = { statusCode: 500, payload: { error: secret } };

    await h.session.start({ method: "pairing", phone: phoneA });
    h.latest().requestPairingCode = () => ask.promise;
    const update = h.push({ qr: "LOG-BOOM-A" });
    await flush();
    ask.reject(failure);
    await update;

    const text = JSON.stringify(logs);
    ok(
      "a Boom-shaped reject logs its status and no text, code or phone number",
      logs.some((entry) => entry.args[0]?.err?.statusCode === 500) &&
        !text.includes(secret) &&
        !text.includes(phoneA) &&
        logs.every((entry) =>
          entry.args.every(
            (arg) =>
              typeof arg !== "object" ||
              arg === null ||
              (!("message" in arg) && !(arg.err && "message" in arg.err)),
          ),
        ),
    );
    await h.session.stop();
  }
}

section("pairing: a pairing-code RPC that never settles fails the attempt at the deadline");

await withControlledTimeouts(
  (delay) => delay === PAIRING_CODE_REQUEST_TIMEOUT_MS || RETRY_SCHEDULE_MS.includes(delay),
  async (timers) => {
    const hung = defer();
    let wipes = 0;
    const h = makeHarness({
      paired: false,
      clearAll: async () => {
        wipes += 1;
      },
    });

    await h.session.start({ method: "pairing", phone: "201011111111" });
    const sock = h.latest();
    let calls = 0;
    sock.requestPairingCode = () => {
      calls += 1;
      return hung.promise;
    };

    const update = h.push({ qr: "HANG-CURRENT" });
    await flush();
    equal("one request is in flight", calls, 1);
    equal("one deadline is parked", timers.length, 1);
    equal(
      "the deadline uses the configured value",
      timers[0]?.delay,
      PAIRING_CODE_REQUEST_TIMEOUT_MS,
    );

    if (timers.length !== 1) {
      hung.resolve("LATE");
      await h.session.stop();
      return;
    }
    timers[0].fire();
    await update;
    await flush();

    equal("a hung request ends in S.ERROR", h.session.state, S.ERROR);
    equal("the reason is pairing_failed", h.session.getState().reason, "pairing_failed");
    equal(
      "the detail names the timeout",
      h.session.getState().detail,
      "Could not get a pairing code. The request timed out. Try again.",
    );
    equal("no code is stored", h.session.pairingCode, null);
    equal(
      "no pairing_code event was emitted",
      h.events.some((e) => e.event === "pairing_code"),
      false,
    );
    equal("the socket was asked once", calls, 1);
    equal("no retry is scheduled", h.session.getState().nextRetryAt, null);
    equal(
      "no retry or deadline timer is still active",
      timers.every((t) => !t.isActive()),
      true,
    );
    equal("credentials were not cleared", wipes, 0);
    equal("the socket was not logged out", sock.loggedOut, 0);
    equal("the socket was not ended", sock.ended, 0);

    hung.resolve("LATE");
    await flush();
    await h.session.stop();
  },
);

section("pairing: a superseded request that settles releases its slot for the current phone");

{
  const askA = defer();
  const askB = defer();
  const h = makeHarness({ paired: false });
  const calls = [];

  await h.session.start({ method: "pairing", phone: "201011111111" });
  const sock = h.latest();
  sock.requestPairingCode = (phone) => {
    calls.push(phone);
    return phone === "201011111111" ? askA.promise : askB.promise;
  };
  const firstUpdate = h.push({ qr: "RELEASE-A" });
  await flush();
  equal("the first request is in flight", calls.length, 1);
  await h.session.start({ method: "pairing", phone: "201022222222" });
  await h.push({ qr: "RELEASE-B" });
  equal("no second RPC while the first is still live", calls.length, 1);
  askA.resolve("OLDAAAA");
  await firstUpdate;
  await flush();
  equal("the settled request released the slot", calls.length, 2);
  equal("the second RPC is for the current phone", calls[1], "201022222222");
  equal("the same socket is still in use", h.session.socket, sock);
  equal("the socket was not ended", sock.ended, 0);
  equal("the superseded code was dropped", h.session.pairingCode, null);
  equal("the session is still waiting", h.session.state, S.WAITING_FOR_QR);
  await h.push({ qr: "RELEASE-B2" });
  equal("a QR stanza cannot ask again while the second request is live", calls.length, 2);
  askB.resolve("BBBB2222");
  await flush();
  equal("the current phone's code arrives", h.session.pairingCode, "BBBB2222");
  equal("exactly two requests were made", calls.length, 2);
  const events = h.events.filter((e) => e.event === "pairing_code");
  equal("one code event was emitted", events.length, 1);
  equal("the event names the current phone", events[0]?.payload?.phone, "201022222222");
  equal("the event carries the current code", events[0]?.payload?.code, "BBBB2222");
  await h.session.stop();
}

section("pairing: a superseded timeout retires the socket before a fresh start");

await withControlledTimeouts(
  (delay) => delay === PAIRING_CODE_REQUEST_TIMEOUT_MS || RETRY_SCHEDULE_MS.includes(delay),
  async (timers) => {
    const hung = defer();
    const store = harnessRequire("./src/db/store.cjs");
    const previousCreds = store.authRead("creds");
    const creds = {
      me: { id: "201011111111@s.whatsapp.net" },
      registered: false,
      pairingCode: "OLDAAAA",
    };
    const serializedCreds = JSON.stringify(creds);
    let wipes = 0;
    const h = makeHarness({
      paired: false,
      clearAll: async () => {
        wipes += 1;
      },
    });
    const calls = [];
    store.authWrite("creds", serializedCreds);
    try {
      await h.session.start({ method: "pairing", phone: "201011111111" });
      const sock = h.latest();
      sock.authState = { creds };
      sock.requestPairingCode = (phone) => {
        calls.push(phone);
        return hung.promise;
      };
      const firstUpdate = h.push({ qr: "SUPERSEDED-A" });
      await flush();
      equal("one request is in flight", calls.length, 1);
      await h.session.start({ method: "pairing", phone: "201022222222" });
      equal("one deadline is parked", timers.length, 1);
      if (timers.length !== 1) {
        hung.resolve("OLDAAAA");
        await h.session.stop();
        return;
      }
      timers[0].fire();
      await firstUpdate;
      await flush();
      equal("the superseded timeout fails the attempt", h.session.state, S.ERROR);
      equal("the reason is pairing_failed", h.session.getState().reason, "pairing_failed");
      equal(
        "the detail asks the operator to start again",
        h.session.getState().detail,
        "Could not get a pairing code. The request timed out. Press Start to try again.",
      );
      equal("the old socket was ended", sock.ended, 1);
      equal("the old socket was not logged out", sock.loggedOut, 0);
      equal("the old socket is detached", h.session.socket, null);
      equal(
        "socket credentials are untouched",
        JSON.stringify(sock.authState.creds),
        serializedCreds,
      );
      equal("stored credentials are untouched", store.authRead("creds"), serializedCreds);
      equal("credential clear was not called", wipes, 0);
      equal(
        "the credential directory was not cleared",
        h.events.some((e) => e.event === "directory_cleared"),
        false,
      );
      equal("no retry is scheduled", h.session.getState().nextRetryAt, null);
      equal(
        "no pairing deadline remains active",
        timers.every((t) => t.delay !== PAIRING_CODE_REQUEST_TIMEOUT_MS || !t.isActive()),
        true,
      );
      equal("the old socket received no second request", calls.length, 1);
      equal("no code is stored", h.session.pairingCode, null);
      equal(
        "no pairing code was emitted",
        h.events.some((e) => e.event === "pairing_code"),
        false,
      );
      equal("the pairing method was reset", h.session.getState().pairingMethod, "qr");
      equal("the pairing phone was reset", h.session.getState().pairingPhone, null);
      await h.session.start({ method: "pairing", phone: "201022222222" });
      equal("a fresh start creates a new socket", h.sockets.length, 2);
      const fresh = h.latest();
      ok("the new socket differs from the retired socket", fresh !== sock);
      if (h.sockets.length !== 2 || fresh === sock) {
        hung.resolve("OLDAAAA");
        await h.session.stop();
        return;
      }
      await h.push({ qr: "FRESH-B" });
      equal("the new socket asks for the current phone", fresh.pairingPhone, "201022222222");
      equal("the new socket supplies a code", h.session.pairingCode, "ABCD1234");
      equal("the old socket still received only one request", calls.length, 1);
      hung.resolve("OLDAAAA");
      await flush();
      equal("the old late response cannot replace the new code", h.session.pairingCode, "ABCD1234");
      await h.session.stop();
    } finally {
      if (previousCreds === null) store.authRemove("creds");
      else store.authWrite("creds", previousCreds);
    }
  },
);

section("pairing: a hung RPC that settles after the deadline publishes nothing");

await withControlledTimeouts(
  (delay) => delay === PAIRING_CODE_REQUEST_TIMEOUT_MS,
  async (timers) => {
    const hung = defer();
    const h = makeHarness({ paired: false });

    await h.session.start({ method: "pairing", phone: "201011111111" });
    const sock = h.latest();
    sock.requestPairingCode = () => hung.promise;

    const update = h.push({ qr: "LATE-HANG" });
    await flush();
    if (timers.length !== 1) {
      equal("one deadline is parked", timers.length, 1);
      hung.resolve("LATE");
      await h.session.stop();
      return;
    }
    timers[0].fire();
    await update;
    await flush();

    const eventsBefore = h.events.length;
    let unhandled = 0;
    const onUnhandled = () => {
      unhandled += 1;
    };
    process.on("unhandledRejection", onUnhandled);
    try {
      hung.reject(new Error("late pairing failure"));
      await flush();
      await flush();
      equal("a late settle raises no unhandled rejection", unhandled, 0);
      equal("a late settle emits nothing", h.events.length, eventsBefore);
      equal("a late settle keeps the failed state", h.session.state, S.ERROR);
      equal("a late settle stores no code", h.session.pairingCode, null);
    } finally {
      process.off("unhandledRejection", onUnhandled);
    }
    await h.session.stop();
  },
);

section("pairing: pause, offline close and ordinary retry each clear QR and pairing code");

{
  const { getQrCode } = await import("../src/utils/storage.esm.js");

  // 1. setInternetOnline(false) clears QR and pairing code.
  {
    const hQr = makeHarness({ paired: false });
    await hQr.session.start({ method: "qr" });
    await hQr.push({ qr: "PAUSE-QR" });
    equal("QR stored before pause", getQrCode(), "PAUSE-QR");

    const paused = await hQr.session.setInternetOnline(false);
    equal("paused state", paused.state, S.PAUSED);
    equal("paused snapshot hasQr is false", paused.hasQr, false);
    equal("in-memory QR cleared on pause", hQr.session.qr, null);
    equal("persisted QR deleted on pause", getQrCode(), null);
    ok(
      "qr_cleared emitted on pause",
      hQr.events.some((e) => e.event === "qr_cleared"),
    );
    await hQr.session.stop();

    const hCode = makeHarness({ paired: false });
    await hCode.session.start({ method: "pairing", phone: "201012345678" });
    await hCode.push({ qr: "PAUSE-CODE-STANZA" });
    equal("pairingCode stored before pause", hCode.session.pairingCode, "ABCD1234");

    const pausedCode = await hCode.session.setInternetOnline(false);
    equal("pausedCode state", pausedCode.state, S.PAUSED);
    equal("pausedCode snapshot hasPairingCode is false", pausedCode.hasPairingCode, false);
    equal("in-memory pairingCode cleared on pause", hCode.session.pairingCode, null);
    ok(
      "pairing_code_cleared emitted on pause",
      hCode.events.some((e) => e.event === "pairing_code_cleared"),
    );
    await hCode.session.stop();
  }

  // 2. #onClose() offline branch clears QR/code and emits cleared event.
  {
    const h = makeHarness({ paired: false });
    await h.session.start({ method: "pairing", phone: "201012345678" });
    h.sockets[0].requestPairingCode = async () => {
      throw new Error("initial reject");
    };
    await h.push({ qr: "TO-ERROR" });
    equal("session is in S.ERROR with socket still attached", h.session.state, S.ERROR);

    // S.ERROR is outside NETWORK_RESUME_STATES, so setInternetOnline(false)
    // flips #isOnline to false without calling #clearQr() or destroying sockets[0].
    await h.session.setInternetOnline(false);
    equal("still S.ERROR while offline", h.session.state, S.ERROR);

    // A compound update sets QR and closes into #onClose()'s `!this.#isOnline` branch.
    await h.push({
      qr: "OFFLINE-CLOSE-QR",
      connection: "close",
      lastDisconnect: closedWith(DisconnectReason.connectionLost),
    });
    equal("offline close transitioned to S.PAUSED", h.session.state, S.PAUSED);
    equal("offline close cleared in-memory QR", h.session.qr, null);
    equal("offline close deleted stored QR", getQrCode(), null);
    equal("offline close snapshot hasQr is false", h.session.getState().hasQr, false);
    ok(
      "offline close emitted qr_cleared",
      h.events.some((e) => e.event === "qr_cleared"),
    );
    await h.session.stop();
  }

  // 3. Ordinary retry (#scheduleRetry) clears both QR and pairing code immediately.
  {
    const hQr = makeHarness({ paired: false, retryDelaysMs: [60_000] });
    await hQr.session.start({ method: "qr" });
    await hQr.push({ qr: "RETRY-QR" });
    equal("QR present before 515 retry", hQr.session.qr, "RETRY-QR");

    await hQr.push({
      connection: "close",
      lastDisconnect: closedWith(DisconnectReason.restartRequired),
    });
    equal("515 scheduled an ordinary retry", hQr.session.state, S.RECONNECTING);
    equal("ordinary retry cleared in-memory QR", hQr.session.qr, null);
    equal("ordinary retry deleted stored QR", getQrCode(), null);
    equal("reconnecting snapshot hasQr is false", hQr.session.getState().hasQr, false);
    ok(
      "ordinary retry emitted qr_cleared",
      hQr.events.some((e) => e.event === "qr_cleared"),
    );
    await hQr.session.stop();

    const hCode = makeHarness({ paired: false, retryDelaysMs: [60_000] });
    await hCode.session.start({ method: "pairing", phone: "201012345678" });
    await hCode.push({ qr: "RETRY-CODE-STANZA" });
    equal("pairingCode present before 515 retry", hCode.session.pairingCode, "ABCD1234");

    await hCode.push({
      connection: "close",
      lastDisconnect: closedWith(DisconnectReason.restartRequired),
    });
    equal("515 scheduled an ordinary retry from pairing mode", hCode.session.state, S.RECONNECTING);
    equal("ordinary retry cleared pairingCode", hCode.session.pairingCode, null);
    equal(
      "reconnecting snapshot hasPairingCode is false",
      hCode.session.getState().hasPairingCode,
      false,
    );
    ok(
      "ordinary retry emitted pairing_code_cleared",
      hCode.events.some((e) => e.event === "pairing_code_cleared"),
    );
    await hCode.session.stop();
  }
}

section("pairing: unlink clears QR and pairing code before socket teardown awaits");

{
  const { getQrCode } = await import("../src/utils/storage.esm.js");

  // 1. QR cleared before sock.logout() and sock.end() settle.
  {
    const logoutGate = defer();
    const endGate = defer();
    const h = makeHarness({ paired: false, clearAll: async () => {} });
    await h.session.start({ method: "qr" });
    await h.push({ qr: "UNLINK-EARLY-QR" });
    h.sockets[0].logout = async () => {
      h.sockets[0].loggedOut += 1;
      await logoutGate.promise;
    };
    h.sockets[0].end = async () => {
      h.sockets[0].ended += 1;
      await endGate.promise;
    };

    const unlinking = h.session.logout();
    await flush();

    equal("sock.logout() was entered and is still pending", h.sockets[0].loggedOut, 1);
    equal("sock.end() has not even started yet", h.sockets[0].ended, 0);
    equal("QR is already null during sock.logout() wait", h.session.qr, null);
    equal("stored QR row is already deleted during sock.logout() wait", getQrCode(), null);
    equal("snapshot hasQr is already false", h.session.getState().hasQr, false);
    equal(
      "qr_cleared was already emitted once",
      h.events.filter((e) => e.event === "qr_cleared").length,
      1,
    );

    logoutGate.resolve();
    await flush();
    equal("sock.end() is now pending", h.sockets[0].ended, 1);
    equal("QR stays null during sock.end() wait", h.session.qr, null);

    endGate.resolve();
    const done = await unlinking;
    equal("unlink finished in LOGGED_OUT", done.state, S.LOGGED_OUT);
    equal(
      "qr_cleared was not emitted a second time",
      h.events.filter((e) => e.event === "qr_cleared").length,
      1,
    );
  }

  // 2. Pairing code cleared before sock.logout() and sock.end() settle.
  {
    const logoutGate = defer();
    const endGate = defer();
    const h = makeHarness({ paired: false, clearAll: async () => {} });
    await h.session.start({ method: "pairing", phone: "201012345678" });
    await h.push({ qr: "UNLINK-EARLY-CODE" });
    equal("pairingCode active before unlink", h.session.pairingCode, "ABCD1234");

    h.sockets[0].logout = async () => {
      h.sockets[0].loggedOut += 1;
      await logoutGate.promise;
    };
    h.sockets[0].end = async () => {
      h.sockets[0].ended += 1;
      await endGate.promise;
    };

    const unlinking = h.session.logout();
    await flush();

    equal("pairingCode is already null during sock.logout() wait", h.session.pairingCode, null);
    equal("snapshot hasPairingCode is already false", h.session.getState().hasPairingCode, false);
    equal(
      "pairing_code_cleared was already emitted once",
      h.events.filter((e) => e.event === "pairing_code_cleared").length,
      1,
    );

    logoutGate.resolve();
    endGate.resolve();
    const done = await unlinking;
    equal("unlink finished in LOGGED_OUT", done.state, S.LOGGED_OUT);
    equal(
      "pairing_code_cleared was not emitted a second time",
      h.events.filter((e) => e.event === "pairing_code_cleared").length,
      1,
    );
  }
}

section("pairing: stop, unlink and every attempt-ending path reset pairingMethod and pairingPhone");

{
  // 1. stop() resets pairingIntent.
  {
    const h = makeHarness({ paired: false });
    await h.session.start({ method: "pairing", phone: "201012345678" });
    equal("active attempt reports pairing method", h.session.getState().pairingMethod, "pairing");
    equal("active attempt reports pairingPhone", h.session.getState().pairingPhone, "201012345678");

    const stopped = await h.session.stop();
    equal("stop state is idle", stopped.state, S.IDLE);
    equal("stop resets pairingMethod to qr", stopped.pairingMethod, "qr");
    equal("stop resets pairingPhone to null", stopped.pairingPhone, null);
  }

  // 2. manual logout() resets pairingIntent before teardown completes and in LOGGED_OUT.
  {
    const h = makeHarness({ paired: false, clearAll: async () => {} });
    await h.session.start({ method: "pairing", phone: "201012345678" });
    const unlinked = await h.session.logout();
    equal("logout state is logged_out", unlinked.state, S.LOGGED_OUT);
    equal("logout resets pairingMethod to qr", unlinked.pairingMethod, "qr");
    equal("logout resets pairingPhone to null", unlinked.pairingPhone, null);
  }

  // 3. remote 401 (#handleLoggedOut) resets pairingIntent.
  {
    const h = makeHarness({ paired: false, clearAll: async () => {} });
    await h.session.start({ method: "pairing", phone: "201012345678" });
    await h.push({
      connection: "close",
      lastDisconnect: closedWith(DisconnectReason.loggedOut),
    });
    const after = h.session.getState();
    equal("401 state is logged_out", after.state, S.LOGGED_OUT);
    equal("401 resets pairingMethod to qr", after.pairingMethod, "qr");
    equal("401 resets pairingPhone to null", after.pairingPhone, null);
  }

  // 4. unpaired close (pairing_cancelled), pairing_failed, open->connected, and shutdown.
  {
    const hCancel = makeHarness({ paired: false });
    await hCancel.session.start({ method: "pairing", phone: "201012345678" });
    await hCancel.push({
      connection: "close",
      lastDisconnect: closedWith(DisconnectReason.timedOut),
    });
    equal("cancelled pairing resets pairingMethod", hCancel.session.getState().pairingMethod, "qr");
    equal("cancelled pairing resets pairingPhone", hCancel.session.getState().pairingPhone, null);

    const hFail = makeHarness({ paired: false });
    await hFail.session.start({ method: "pairing", phone: "201012345678" });
    hFail.latest().requestPairingCode = async () => {
      throw new Error("rejected");
    };
    await hFail.push({ qr: "FAIL-STANZA" });
    equal("failed pairing resets pairingMethod", hFail.session.getState().pairingMethod, "qr");
    equal("failed pairing resets pairingPhone", hFail.session.getState().pairingPhone, null);
    await hFail.session.shutdown();

    const hOpen = makeHarness({ paired: false });
    await hOpen.session.start({ method: "pairing", phone: "201012345678" });
    hOpen.latest().user = ME;
    await hOpen.push({ connection: "open" });
    equal("connected session resets pairingMethod", hOpen.session.getState().pairingMethod, "qr");
    equal("connected session resets pairingPhone", hOpen.session.getState().pairingPhone, null);
    await hOpen.session.shutdown();

    const hShut = makeHarness({ paired: false });
    await hShut.session.start({ method: "pairing", phone: "201012345678" });
    await hShut.session.shutdown();
    equal("shutdown resets pairingMethod", hShut.session.getState().pairingMethod, "qr");
    equal("shutdown resets pairingPhone", hShut.session.getState().pairingPhone, null);
  }
}

section("readiness: reaction-triggered commands wait for it");

{
  const { createReactionAutomation } = await import("../src/automation/engine.js");
  const { disposeReactionIntake } = await import("../src/automation/reactions.js");
  const { executeCommandInvocation, getLoadedCommands, loadCommands } = await import(
    "../src/handlers/command.handler.js"
  );
  const store = harnessRequire("./src/db/store.cjs");
  const reactionStatus = harnessRequire("./src/automation/status.cjs");
  const perms = harnessRequire("./src/utils/permissions.cjs");
  await perms.primePermissions();
  if (getLoadedCommands().size === 0) await loadCommands();

  const ping = getLoadedCommands().get("ping");
  const realExecute = ping.execute;
  let pings = 0;
  ping.execute = async () => {
    pings += 1;
  };

  const groupJid = "120363700000901@g.us";
  const authorJid = "201070000901@s.whatsapp.net";
  const reactorJid = "201070000902@s.whatsapp.net";
  const botJid = "201070000999@s.whatsapp.net";
  const ruleId = "phase02b-readiness-ping";
  let clock = 1_850_000_000_000;
  let seq = 0;
  let engine = null;
  let unmarkedEngine = null;
  let sock = null;
  let unmarkedSock = null;

  const deliverReaction = (targetEngine, originalMsg, emoji) => {
    clock += 1;
    const rxId = `phase02b-rx-${++seq}`;
    targetEngine.intake.observeUpsert({
      type: "notify",
      messages: [
        {
          key: { remoteJid: groupJid, id: rxId, fromMe: false, participant: reactorJid },
          messageTimestamp: Math.floor(clock / 1000),
          message: { reactionMessage: { text: emoji, key: originalMsg.key } },
        },
      ],
    });
    targetEngine.intake.observeReactions([
      {
        key: { ...originalMsg.key },
        reaction: {
          text: emoji,
          senderTimestampMs: clock,
          key: { remoteJid: groupJid, id: rxId, fromMe: false, participant: reactorJid },
        },
      },
    ]);
  };

  try {
    store.saveBotSetting("command_permissions", {});
    store.saveBotSetting("disabled_commands", []);
    reactionStatus.reset();
    store.saveReactionRule({
      id: ruleId,
      chatJid: groupJid,
      priority: 0,
      definition: {
        version: 2,
        emoji: "🏓",
        transitions: ["add"],
        originalTypes: ["text"],
        senders: { role: "any", ids: [] },
        command: { name: "ping", args: [] },
        destination: { mode: "same_chat" },
      },
    });
    store.setReactionRuleEnabled(ruleId, true, clock);
    store.setReactionAutomationEnabled(true);

    const barrier = defer();
    const h = makeHarness({ paired: true });
    h.session.onOpen = () => barrier.promise;
    await h.session.start();
    sock = h.latest();
    sock.user = { id: botJid };
    sock.groupMetadata = async (chatId) => ({
      id: chatId,
      announce: false,
      participants: [{ id: authorJid }, { id: reactorJid }, { id: botJid }],
    });
    sock.sendPresenceUpdate = async () => {};
    const sent = [];
    sock.sendMessage = async (chatId, content, options) => {
      sent.push({ chatId, content, options });
      return { key: { remoteJid: chatId, id: `phase02b-sent-${++seq}` } };
    };

    engine = createReactionAutomation(sock, {
      now: () => clock,
      dispatch: executeCommandInvocation,
    });

    // Open transport: intake opens, but the session is still in `initializing`
    // (`sock[RUNTIME_READY] === false`).
    const opening = h.push({ connection: "open" });
    await flush();
    clock += 1000;
    engine.intake.open();
    clock = (Math.floor(clock / 1000) + 2) * 1000;

    equal("session is initializing", h.session.getState().stage, "initializing");
    equal("socket is marked not ready", sock[RUNTIME_READY], false);

    const originalMsg = {
      key: { remoteJid: groupJid, id: "phase02b-orig-1", fromMe: false, participant: authorJid },
      messageTimestamp: Math.floor(clock / 1000),
      message: { conversation: "hello world" },
    };
    engine.intake.observeUpsert({ type: "notify", messages: [originalMsg] });

    deliverReaction(engine, originalMsg, "🏓");
    await engine.settled();

    equal("reaction before readiness ran no command", pings, 0);
    equal("reaction before readiness sent no user-visible reply", sent.length, 0);
    // Phase 03: an unready session drops the reaction at intake, before any
    // ledger claim, so the engine never sees a job. The reason is a global
    // RAM diagnostic, not a per-job outcome.
    equal("reaction before readiness reached no engine job", engine.stats().lastCode, null);
    equal(
      "reaction before readiness recorded REACTION_NOT_READY in status.cjs",
      reactionStatus.global()?.lastCode,
      "REACTION_NOT_READY",
    );

    // Finish readiness barrier: same reaction job on the same message now executes.
    barrier.resolve();
    await opening;
    equal("session is now ready", h.session.getState().stage, "ready");
    equal("socket is marked ready", sock[RUNTIME_READY], true);

    deliverReaction(engine, originalMsg, "");
    await engine.settled();
    deliverReaction(engine, originalMsg, "🏓");
    await engine.settled();

    equal("same reaction job runs the command once ready", pings, 1);
    equal("ready reaction job outcome is DELIVERED", engine.stats().lastCode, "DELIVERED");

    // An unmarked socket double (`RUNTIME_READY` absent, not `false`) still runs.
    unmarkedSock = {
      ev: new EventEmitter(),
      user: { id: botJid },
      groupMetadata: sock.groupMetadata,
      sendPresenceUpdate: async () => {},
      sendMessage: sock.sendMessage,
    };
    equal("unmarked double has no RUNTIME_READY flag", unmarkedSock[RUNTIME_READY], undefined);
    unmarkedEngine = createReactionAutomation(unmarkedSock, {
      now: () => clock,
      dispatch: executeCommandInvocation,
    });
    clock += 1000;
    unmarkedEngine.intake.open();
    clock = (Math.floor(clock / 1000) + 2) * 1000;
    const unmarkedMsg = {
      key: { remoteJid: groupJid, id: "phase02b-orig-2", fromMe: false, participant: authorJid },
      messageTimestamp: Math.floor(clock / 1000),
      message: { conversation: "unmarked double" },
    };
    unmarkedEngine.intake.observeUpsert({ type: "notify", messages: [unmarkedMsg] });
    deliverReaction(unmarkedEngine, unmarkedMsg, "🏓");
    await unmarkedEngine.settled();
    equal("unmarked socket double is not held back", pings, 2);

    await h.session.stop();
  } finally {
    ping.execute = realExecute;
    if (engine) {
      engine.close();
      await engine.settled();
    }
    if (unmarkedEngine) {
      unmarkedEngine.close();
      await unmarkedEngine.settled();
    }
    if (sock) disposeReactionIntake(sock);
    if (unmarkedSock) disposeReactionIntake(unmarkedSock);
    try {
      store.deleteReactionRule(ruleId);
      store.setReactionAutomationEnabled(false);
    } catch {}
  }
}

finish();
