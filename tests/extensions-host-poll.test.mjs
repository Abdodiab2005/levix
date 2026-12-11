// The extension host's idle cadence, without waiting real minutes: the host is
// driven by a fake clock that intercepts the global setTimeout/clearTimeout it
// reads at call time.

import { equal, finish, ok, require, section, useTempDataDir } from "./harness.mjs";

useTempDataDir("levix-extensions-host-poll");

const { createExtensionHost } = require("./src/extensions/host.cjs");

const silent = {
  child() {
    return silent;
  },
  info() {},
  warn() {},
  error() {},
  debug() {},
};

function fakeEntitlement(initial = false) {
  let active = initial;
  const listeners = new Set();
  return {
    isActive: () => active,
    status() {
      return { state: active ? "active" : "none", until: null, reason: null };
    },
    subscribe(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    start() {
      return () => {};
    },
    setActive(next) {
      active = next;
      const snap = this.status();
      for (const fn of listeners) fn(snap);
    },
  };
}

function handlers() {
  return {
    templates: { resolve: () => null },
    watermark: { hide: () => false },
    progress: { hide: () => false },
    autoReply: { scope: () => [], consider: async () => ({ reply: false }) },
    panelApi: { handle: async () => ({ status: 200, body: {} }) },
  };
}

function validMod(overrides = {}) {
  return {
    apiVersion: 1,
    id: "levix-plus",
    version: "1.0.0",
    requiresEntitlement: "plus",
    capabilities: ["templates", "watermark", "progress", "autoReply", "panelApi"],
    async activate() {
      return handlers();
    },
    async deactivate() {},
    onAccountReset() {},
    ...overrides,
  };
}

const realSetTimeout = globalThis.setTimeout;
const realClearTimeout = globalThis.clearTimeout;

function flush() {
  return new Promise((resolve) => setImmediate(resolve));
}

/**
 * A deterministic clock over the two global timer functions the host uses.
 * Timers fire in due order; each callback is followed by a microtask flush so
 * the host's promise chain (which arms the next tick) settles inside advance().
 */
function installClock() {
  let now = 0;
  let nextId = 0;
  const timers = new Map();
  const fakeSetTimeout = (fn, ms = 0) => {
    const id = ++nextId;
    timers.set(id, { at: now + Math.max(0, Number(ms) || 0), fn });
    return { id, unref() {} };
  };
  const fakeClearTimeout = (handle) => {
    if (handle && typeof handle === "object" && typeof handle.id === "number") {
      timers.delete(handle.id);
    }
  };
  globalThis.setTimeout = fakeSetTimeout;
  globalThis.clearTimeout = fakeClearTimeout;
  return {
    get now() {
      return now;
    },
    get pending() {
      return timers.size;
    },
    async advance(ms) {
      const target = now + ms;
      for (;;) {
        let best = null;
        for (const entry of timers) {
          if (!best || entry[1].at < best[1].at) best = entry;
        }
        if (!best || best[1].at > target) break;
        timers.delete(best[0]);
        now = best[1].at;
        best[1].fn();
        await flush();
      }
      now = target;
      await flush();
    },
    uninstall() {
      globalThis.setTimeout = realSetTimeout;
      globalThis.clearTimeout = realClearTimeout;
    },
  };
}

// One settingsGet call per reconcile (plusEnabled() runs first in
// reconcileNow), so it counts ticks without touching the host contract.
function countingHost({ loadModule, entitlement, pollMs, absentPollMs, plusEnabled = true, ...rest }) {
  const counter = { reconciles: 0 };
  const host = createExtensionHost({
    entitlement: entitlement || fakeEntitlement(false),
    loadModule,
    settingsGet: (key) => {
      if (key === "plus_enabled") counter.reconciles += 1;
      return plusEnabled;
    },
    log: silent,
    pollMs,
    absentPollMs,
    ...rest,
  });
  return { host, counter };
}

section("with no Plus module the host polls at absentPollMs, not pollMs");

{
  const clock = installClock();
  try {
    const { host, counter } = countingHost({
      loadModule: () => null,
      pollMs: 5000,
      absentPollMs: 60_000,
    });
    await host.start();
    equal("state", host.status().state, "absent");
    equal("start reconciles once", counter.reconciles, 1);

    await clock.advance(600_000); // ten minutes
    const ticks = counter.reconciles - 1;
    ok("at most 10 ticks in ten minutes", ticks <= 10, `saw ${ticks}`);
    ok("at least 9 ticks (the poll is not stalled)", ticks >= 9, `saw ${ticks}`);
    ok("far below the 120 a 5 s poll would make", ticks < 120, `saw ${ticks}`);
    equal("still absent", host.status().state, "absent");
    await host.stop();
  } finally {
    clock.uninstall();
  }
}

section("a module that appears is picked up on the next slow tick, then cadence is pollMs");

{
  const clock = installClock();
  try {
    let moduleReady = false;
    const { host, counter } = countingHost({
      loadModule: () => (moduleReady ? validMod() : null),
      pollMs: 5000,
      absentPollMs: 60_000,
    });
    await host.start();
    await clock.advance(60_000);
    equal("still absent while the module is missing", host.status().state, "absent");

    moduleReady = true;
    await clock.advance(60_000);
    equal("the next slow tick loads it", host.status().state, "inactive");

    const baseline = counter.reconciles;
    await clock.advance(60_000);
    equal("12 ticks in a minute at 5 s", counter.reconciles - baseline, 12);
    await host.stop();
  } finally {
    clock.uninstall();
  }
}

section("stop() cancels the pending poll");

{
  const clock = installClock();
  try {
    const { host, counter } = countingHost({
      loadModule: () => null,
      pollMs: 5000,
      absentPollMs: 60_000,
    });
    await host.start();
    await clock.advance(120_000);
    ok("the poll ran while running", counter.reconciles > 1);

    const before = counter.reconciles;
    await host.stop();
    equal("no timer left behind", clock.pending, 0);
    await clock.advance(600_000);
    equal("no reconcile after stop", counter.reconciles - before, 0);
  } finally {
    clock.uninstall();
  }
}

section("a slow reconcile never overlaps the next tick");

{
  const clock = installClock();
  try {
    let activations = 0;
    let finishActivation;
    const { host } = countingHost({
      entitlement: fakeEntitlement(true),
      loadModule: () =>
        validMod({
          activate() {
            activations += 1;
            return new Promise((resolve) => {
              finishActivation = () => resolve(handlers());
            });
          },
        }),
      pollMs: 1000,
      absentPollMs: 1000,
      activateTimeoutMs: 3_600_000,
    });

    const started = host.start();
    await flush();
    equal("activation entered once", activations, 1);

    await clock.advance(100_000);
    equal("no second activation while one is pending", activations, 1);

    finishActivation();
    await flush();
    await flush();
    equal("state after activation", host.status().state, "active");
    await started;
    await host.stop();
  } finally {
    clock.uninstall();
  }
}

section("entitlement.subscribe still reconciles immediately while absent");

{
  const clock = installClock();
  try {
    const entitlement = fakeEntitlement(false);
    const { host, counter } = countingHost({
      entitlement,
      loadModule: () => null,
      pollMs: 600_000,
      absentPollMs: 600_000,
    });
    await host.start();
    const before = counter.reconciles;

    entitlement.setActive(true);
    await flush();
    equal("subscribe triggers one immediate reconcile", counter.reconciles - before, 1);
    equal("the clock never advanced", clock.now, 0);
    equal("still absent without a module", host.status().state, "absent");
    await host.stop();
  } finally {
    clock.uninstall();
  }
}

finish();
