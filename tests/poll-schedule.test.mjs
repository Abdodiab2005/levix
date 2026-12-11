import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createVisiblePoller, statusPollDelay } from "../frontend/src/utils/pollSchedule.ts";
import { equal, finish, ok, ROOT, section } from "./harness.mjs";

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

async function flushMicrotasks(turns = 8) {
  for (let i = 0; i < turns; i += 1) {
    await Promise.resolve();
  }
}

function makeClock() {
  let now = 0;
  let nextId = 0;
  const timers = new Map();

  function setTimer(fn, ms) {
    const id = nextId;
    nextId += 1;
    timers.set(id, { id, at: now + Math.max(0, ms), fn });
    return id;
  }

  function clearTimer(id) {
    timers.delete(id);
  }

  function earliest() {
    let best = null;
    for (const entry of timers.values()) {
      if (!best || entry.at < best.at || (entry.at === best.at && entry.id < best.id)) {
        best = entry;
      }
    }
    return best;
  }

  async function advance(ms) {
    const target = now + ms;
    await flushMicrotasks();
    for (;;) {
      const next = earliest();
      if (!next || next.at > target) break;
      timers.delete(next.id);
      now = next.at;
      next.fn();
      await flushMicrotasks();
    }
    now = target;
    await flushMicrotasks();
  }

  return {
    get now() {
      return now;
    },
    get pendingCount() {
      return timers.size;
    },
    setTimer,
    clearTimer,
    advance,
    flush: flushMicrotasks,
  };
}

function makeVisibility(initialVisible = true) {
  let visible = initialVisible;
  const listeners = new Set();

  return {
    isVisible: () => visible,
    subscribeVisibility(onChange) {
      listeners.add(onChange);
      return () => {
        listeners.delete(onChange);
      };
    },
    set(nextVisible) {
      visible = nextVisible;
      for (const listener of [...listeners]) {
        listener();
      }
    },
    emit() {
      for (const listener of [...listeners]) {
        listener();
      }
    },
    get listenerCount() {
      return listeners.size;
    },
  };
}

section("statusPollDelay cadence table");
{
  const table = [
    { label: "idle", state: "idle", qr: false, code: false, expected: 15000 },
    { label: "starting", state: "starting", qr: false, code: false, expected: 2000 },
    { label: "linking", state: "linking", qr: false, code: false, expected: 2000 },
    {
      label: "waiting_for_qr without QR or code",
      state: "waiting_for_qr",
      qr: false,
      code: false,
      expected: 2000,
    },
    {
      label: "waiting_for_qr with QR only",
      state: "waiting_for_qr",
      qr: true,
      code: false,
      expected: 15000,
    },
    {
      label: "waiting_for_qr with pairing code only",
      state: "waiting_for_qr",
      qr: false,
      code: true,
      expected: 15000,
    },
    {
      label: "waiting_for_qr with both QR and code",
      state: "waiting_for_qr",
      qr: true,
      code: true,
      expected: 15000,
    },
    { label: "reconnecting", state: "reconnecting", qr: false, code: false, expected: 2000 },
    { label: "connected", state: "connected", qr: false, code: false, expected: 15000 },
    {
      label: "connected while stage is initializing",
      state: "connected",
      qr: false,
      code: false,
      stage: "initializing",
      expected: 2000,
    },
    {
      label: "connected while stage is ready",
      state: "connected",
      qr: false,
      code: false,
      stage: "ready",
      expected: 15000,
    },
    {
      label: "consent_required",
      state: "consent_required",
      qr: false,
      code: false,
      expected: 15000,
    },
    { label: "error", state: "error", qr: false, code: false, expected: 15000 },
  ];

  for (const row of table) {
    equal(row.label, statusPollDelay(row.state, row.qr, row.code, row.stage), row.expected);
  }
}

section("no overlap when run takes longer than delay and schedules after settle");
{
  const clock = makeClock();
  const visibility = makeVisibility(true);
  const gates = [];
  let active = 0;
  let maxConcurrent = 0;
  const startedAt = [];

  const poller = createVisiblePoller({
    run: () => {
      active += 1;
      if (active > maxConcurrent) maxConcurrent = active;
      startedAt.push(clock.now);
      const gate = deferred();
      gates.push(gate);
      return gate.promise.finally(() => {
        active -= 1;
      });
    },
    delay: 2000,
    isVisible: visibility.isVisible,
    subscribeVisibility: visibility.subscribeVisibility,
    setTimer: clock.setTimer,
    clearTimer: clock.clearTimer,
  });

  await clock.advance(2000);
  equal("first run starts at 2000ms", startedAt.length, 1);
  equal("first run timestamp", startedAt[0], 2000);

  // Run takes 6000ms (3x the 2000ms delay); no second run or timer may overlap.
  await clock.advance(6000);
  equal("no overlapping call while first run is pending", startedAt.length, 1);
  equal("no timer queued while in flight", clock.pendingCount, 0);
  equal("single-flight concurrency", maxConcurrent, 1);

  // Settle at t=8000ms -> next setTimeout must fire at t=10000ms.
  gates[0].resolve("done-1");
  await clock.flush();
  equal("next timer scheduled after settle", clock.pendingCount, 1);

  await clock.advance(1999);
  equal("not fired before 2000ms post-settle", startedAt.length, 1);

  await clock.advance(1);
  equal("second run starts 2000ms after first settled", startedAt.length, 2);
  equal("second run timestamp is 10000ms", startedAt[1], 10000);
  equal("still single-flight", maxConcurrent, 1);

  gates[1].resolve("done-2");
  poller.stop();
}

section("hidden means zero runs over 10 minutes; visible again runs once immediately");
{
  const clock = makeClock();
  const visibility = makeVisibility(false);
  let runs = 0;

  const poller = createVisiblePoller({
    run: async () => {
      runs += 1;
    },
    delay: 2000,
    isVisible: visibility.isVisible,
    subscribeVisibility: visibility.subscribeVisibility,
    setTimer: clock.setTimer,
    clearTimer: clock.clearTimer,
  });

  await clock.advance(10 * 60 * 1000);
  equal("zero runs over 10 minutes when starting hidden", runs, 0);
  equal("zero timers scheduled while hidden", clock.pendingCount, 0);

  const visibleAt = clock.now;
  visibility.set(true);
  await clock.flush();
  equal("runs immediately when visibility returns", runs, 1);
  equal("immediate run did not wait for timer", clock.now, visibleAt);

  // Spurious visibility event while already visible must not double-fire.
  visibility.emit();
  await clock.flush();
  equal("duplicate visible event does not run again", runs, 1);

  // Resumes normal cadence after becoming visible.
  await clock.advance(2000);
  equal("cadence resumes at +2000ms", runs, 2);

  // Hiding cancels the scheduled timer and stays silent over 10 minutes.
  visibility.set(false);
  equal("hiding cancels pending timer", clock.pendingCount, 0);
  await clock.advance(10 * 60 * 1000);
  equal("zero runs over 10 minutes after hiding", runs, 2);

  visibility.set(true);
  await clock.flush();
  equal("runs once immediately on second return", runs, 3);

  poller.stop();
}

section("visibility returning during an in-flight run never starts a second concurrent run");
{
  const clock = makeClock();
  const visibility = makeVisibility(true);
  let started = 0;
  let concurrent = 0;
  let maxConcurrent = 0;
  const gates = [];

  const poller = createVisiblePoller({
    run: () => {
      started += 1;
      concurrent += 1;
      maxConcurrent = Math.max(maxConcurrent, concurrent);
      const gate = deferred();
      gates.push(gate);
      return gate.promise.finally(() => {
        concurrent -= 1;
      });
    },
    delay: 2000,
    immediate: true,
    isVisible: visibility.isVisible,
    subscribeVisibility: visibility.subscribeVisibility,
    setTimer: clock.setTimer,
    clearTimer: clock.clearTimer,
  });

  await clock.flush();
  equal("first run started and is still pending", started, 1);

  visibility.set(false);
  visibility.set(true);
  await clock.flush();
  equal("return to visible while a run is pending starts nothing", started, 1);
  equal("concurrency stays at one", maxConcurrent, 1);

  gates[0].resolve();
  await clock.flush();
  equal("one catch-up run follows the pending run", started, 2);
  equal("concurrency still one after the catch-up", maxConcurrent, 1);

  gates[1].resolve();
  await clock.flush();
  await clock.advance(2000);
  equal("normal cadence resumes after the catch-up", started, 3);

  gates[2]?.resolve();
  poller.stop();
}

section("stop() during a pending run cancels timers and drops late results");
{
  const clock = makeClock();
  const visibility = makeVisibility(true);
  const gate = deferred();
  let runs = 0;
  const results = [];

  const poller = createVisiblePoller({
    run: () => {
      runs += 1;
      return gate.promise;
    },
    onResult: (value) => {
      results.push(value);
    },
    delay: 2000,
    isVisible: visibility.isVisible,
    subscribeVisibility: visibility.subscribeVisibility,
    setTimer: clock.setTimer,
    clearTimer: clock.clearTimer,
  });

  await clock.advance(2000);
  equal("run started", runs, 1);

  poller.stop();
  equal("unsubscribed visibility listener", visibility.listenerCount, 0);
  equal("no pending timers after stop", clock.pendingCount, 0);

  gate.resolve("late-value");
  await clock.flush();
  equal("late result dropped", results.length, 0);
  equal("no follow-up timer scheduled after late settle", clock.pendingCount, 0);

  visibility.set(false);
  visibility.set(true);
  await clock.advance(60_000);
  equal("no further runs after stop", runs, 1);
}

section("rejecting run keeps the loop alive and dynamic delay is re-evaluated");
{
  const clock = makeClock();
  const visibility = makeVisibility(true);
  let runs = 0;
  let delayMs = 2000;
  const results = [];

  const poller = createVisiblePoller({
    run: async () => {
      runs += 1;
      if (runs === 1) throw new Error("transient network error");
      return `ok-${runs}`;
    },
    onResult: (value) => {
      results.push(value);
    },
    delay: () => delayMs,
    isVisible: visibility.isVisible,
    subscribeVisibility: visibility.subscribeVisibility,
    setTimer: clock.setTimer,
    clearTimer: clock.clearTimer,
  });

  await clock.advance(2000);
  equal("first run rejected", runs, 1);
  equal("no result recorded for rejection", results.length, 0);
  equal("next timer still scheduled after rejection", clock.pendingCount, 1);

  // Switch delay before second run settles to verify function delay evaluation.
  delayMs = 15000;
  await clock.advance(2000);
  equal("second run executed after rejection", runs, 2);
  equal("second run result recorded", results[0], "ok-2");

  await clock.advance(14999);
  equal("respects updated 15000ms delay", runs, 2);
  await clock.advance(1);
  equal("third run fires at +15000ms", runs, 3);

  poller.stop();
}

section("immediate mode, reschedule(), and document-like injection");
{
  const clock = makeClock();
  const docListeners = new Set();
  const fakeDoc = {
    visibilityState: "visible",
    addEventListener(type, fn) {
      if (type === "visibilitychange") docListeners.add(fn);
    },
    removeEventListener(type, fn) {
      if (type === "visibilitychange") docListeners.delete(fn);
    },
  };
  let delayMs = 15000;
  let runs = 0;

  const poller = createVisiblePoller({
    run: async () => {
      runs += 1;
    },
    delay: () => delayMs,
    immediate: true,
    doc: fakeDoc,
    setTimer: clock.setTimer,
    clearTimer: clock.clearTimer,
  });

  await clock.flush();
  equal("immediate mode runs once at creation when visible", runs, 1);

  // Switch from 15s steady to 2s transitional while waiting.
  delayMs = 2000;
  poller.reschedule();
  await clock.advance(2000);
  equal("reschedule shortens pending wait to 2000ms", runs, 2);

  fakeDoc.visibilityState = "hidden";
  for (const fn of [...docListeners]) fn();
  poller.reschedule();
  equal("reschedule while hidden schedules nothing", clock.pendingCount, 0);

  poller.stop();
  equal("stop removes document visibilitychange listener", docListeners.size, 0);
}

section("one-hour simulation: 240 polls visible and connected at 15s, 0 hidden");
{
  const ONE_HOUR_MS = 60 * 60 * 1000;

  const visibleClock = makeClock();
  const visibleState = makeVisibility(true);
  let visiblePolls = 0;
  const connectedPoller = createVisiblePoller({
    run: async () => {
      visiblePolls += 1;
    },
    delay: () => statusPollDelay("connected", false, false),
    isVisible: visibleState.isVisible,
    subscribeVisibility: visibleState.subscribeVisibility,
    setTimer: visibleClock.setTimer,
    clearTimer: visibleClock.clearTimer,
  });

  await visibleClock.advance(ONE_HOUR_MS);
  equal("240 polls over 1 hour visible and connected", visiblePolls, 240);
  connectedPoller.stop();

  const hiddenClock = makeClock();
  const hiddenState = makeVisibility(false);
  let hiddenPolls = 0;
  const hiddenPoller = createVisiblePoller({
    run: async () => {
      hiddenPolls += 1;
    },
    delay: () => statusPollDelay("connected", false, false),
    isVisible: hiddenState.isVisible,
    subscribeVisibility: hiddenState.subscribeVisibility,
    setTimer: hiddenClock.setTimer,
    clearTimer: hiddenClock.clearTimer,
  });

  await hiddenClock.advance(ONE_HOUR_MS);
  equal("0 polls over 1 hour hidden", hiddenPolls, 0);
  hiddenPoller.stop();
}

section("source wiring check across App.tsx, ConnectionView.tsx, and LogsView.tsx");
{
  const appSrc = readFileSync(join(ROOT, "frontend", "src", "App.tsx"), "utf8");
  const connectionSrc = readFileSync(
    join(ROOT, "frontend", "src", "views", "ConnectionView.tsx"),
    "utf8",
  );
  const logsSrc = readFileSync(join(ROOT, "frontend", "src", "views", "LogsView.tsx"), "utf8");

  ok("App.tsx uses createVisiblePoller", appSrc.includes("createVisiblePoller"));
  ok("App.tsx uses statusPollDelay", appSrc.includes("statusPollDelay"));
  ok("App.tsx has no setInterval", !appSrc.includes("setInterval"));
  ok("ConnectionView.tsx has no setInterval", !connectionSrc.includes("setInterval"));
  ok("LogsView.tsx uses createVisiblePoller", logsSrc.includes("createVisiblePoller"));
  ok("LogsView.tsx keeps generation stale-result guard", logsSrc.includes("generation.current"));
}

finish();
