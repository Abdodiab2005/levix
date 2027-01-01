// Fake-based tests for Task 1: Node and panel start immediately without waiting
// for a validated network; only WhatsApp stays paused until the host reports
// "network online", closing early-stdin and startup races.

import { EventEmitter } from "node:events";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { equal, finish, ok, ROOT, section, useTempDataDir } from "./harness.mjs";

useTempDataDir("levix-android-network-startup");

const { WhatsAppSession, SESSION_STATES } = await import("../src/core/session.js");
const { createHostNetworkBridge, initialOnlineFromArgv, NETWORK_OFFLINE_FLAG } = await import(
  "../src/bootstrap/host-network.js"
);
const { sessionStartupPolicy } = await import("../src/bootstrap/session-startup-policy.js");
const { DisconnectReason } = await import("@whiskeysockets/baileys");

const S = SESSION_STATES;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function makeHarness({
  paired = true,
  accepted = true,
  initialOnline = true,
  createGate = null,
  retryDelaysMs = [20, 40, 60],
} = {}) {
  const sockets = [];
  const socketOptions = [];
  const events = [];
  let allowed = accepted;
  let consentChecks = 0;

  const session = new WhatsAppSession({
    initialOnline,
    createSocket: async (opts) => {
      socketOptions.push(opts);
      if (createGate) await createGate.promise;
      const sock = {
        ev: new EventEmitter(),
        ended: 0,
        async end() {
          this.ended += 1;
        },
        async logout() {},
        async requestPairingCode() {
          return "ABCD-1234";
        },
      };
      sockets.push(sock);
      return {
        sock,
        saveCreds: async () => {},
        clearAll: async () => {},
        isPaired: paired,
      };
    },
    attachListeners: (sock, { onConnectionUpdate }) => {
      sock.update = onConnectionUpdate;
    },
    clearCredentials: async () => {},
    clearDirectory: () => {},
    isLinked: () => paired,
    onOpen: async () => {},
    loadProxy: () => null,
    buildProxyAgents: () => null,
    pairingCodeDelayMs: 0,
    retryDelaysMs,
    consentPollMs: 25,
    emit: (event, payload) => events.push({ event, payload }),
    checkConsent: () => {
      consentChecks += 1;
      return { ok: allowed, reason: allowed ? null : "terms_not_accepted" };
    },
    log: { info() {}, warn() {}, error() {}, debug() {} },
    debugLog: { info() {}, warn() {}, error() {}, debug() {} },
  });

  return {
    session,
    sockets,
    socketOptions,
    events,
    get consentChecks() {
      return consentChecks;
    },
    accept() {
      allowed = true;
    },
    reject() {
      allowed = false;
    },
    push(update) {
      return sockets.at(-1).update(update);
    },
  };
}

section("argv flag determines initial network state");
{
  equal("default argv starts online", initialOnlineFromArgv(["node", "boot.mjs"]), true);
  equal(
    "offline flag starts offline",
    initialOnlineFromArgv(["node", "boot.mjs", NETWORK_OFFLINE_FLAG]),
    false,
  );
  equal(
    "play flag alone stays online",
    initialOnlineFromArgv(["node", "boot.mjs", "--levix-play-install"]),
    true,
  );
}

section("boot offline pauses WhatsApp without creating a socket, then connects on network online");
{
  const bridge = createHostNetworkBridge({
    initialOnline: initialOnlineFromArgv(["node", "boot.mjs", NETWORK_OFFLINE_FLAG]),
  });
  const h = makeHarness({ paired: true, initialOnline: bridge.online });
  bridge.attachSession(h.session);

  const policy = sessionStartupPolicy({ autoStart: false, wasPaired: true });
  equal("paired boot wants start", policy.start, true);
  await h.session.start({ reason: policy.reason });

  equal("paused immediately while offline", h.session.state, S.PAUSED);
  equal("isOnline reports false", h.session.getState().isOnline, false);
  equal("no socket opened before network validation", h.sockets.length, 0);
  equal("retry counter stays 0", h.session.getState().attempt, 0);

  await bridge.handleLine("network online");
  equal("connects immediately when host validates network", h.session.state, S.STARTING);
  equal("isOnline reports true", h.session.getState().isOnline, true);
  equal("exactly one socket created", h.sockets.length, 1);

  await h.push({ connection: "open" });
  equal("reaches connected", h.session.state, S.CONNECTED);
  await h.session.stop();
}

section("boot already validated connects immediately with no pause");
{
  const bridge = createHostNetworkBridge({
    initialOnline: initialOnlineFromArgv(["node", "boot.mjs"]),
  });
  const h = makeHarness({ paired: true, initialOnline: bridge.online });
  bridge.attachSession(h.session);

  await h.session.start({ reason: "resume-paired" });
  equal("starts immediately when network is already validated", h.session.state, S.STARTING);
  equal("one socket created right away", h.sockets.length, 1);
  ok(
    "never entered paused state",
    !h.events.some((entry) => entry.event === "session" && entry.payload?.state === S.PAUSED),
  );
  await h.session.stop();
}

section("stdin commands received before session exists are preserved, not dropped");
{
  // Case A: spawned online, host reports offline before session is constructed.
  const bridgeOffline = createHostNetworkBridge({ initialOnline: true });
  await bridgeOffline.handleLine("network offline");
  equal("bridge records early offline", bridgeOffline.online, false);

  const hA = makeHarness({ paired: true, initialOnline: bridgeOffline.online });
  bridgeOffline.attachSession(hA.session);
  await hA.session.start({ reason: "resume-paired" });
  equal("early offline pauses start without opening a socket", hA.session.state, S.PAUSED);
  equal("zero sockets opened", hA.sockets.length, 0);

  await bridgeOffline.handleLine("network online");
  equal("subsequent online opens socket", hA.sockets.length, 1);
  await hA.session.stop();

  // Case B: spawned offline, host validates network before session is constructed.
  const bridgeOnline = createHostNetworkBridge({ initialOnline: false });
  await bridgeOnline.handleLine("network online");
  equal("bridge records early online", bridgeOnline.online, true);

  const hB = makeHarness({ paired: true, initialOnline: bridgeOnline.online });
  bridgeOnline.attachSession(hB.session);
  await hB.session.start({ reason: "resume-paired" });
  equal("early online lets boot connect immediately", hB.session.state, S.STARTING);
  equal("one socket opened", hB.sockets.length, 1);
  await hB.session.stop();

  // Case C: command arrives between construction and attachSession.
  const bridgeSync = createHostNetworkBridge({ initialOnline: true });
  const hC = makeHarness({ paired: true, initialOnline: true });
  bridgeSync.handleLine("network offline");
  await bridgeSync.attachSession(hC.session);
  equal("attachSession syncs diverged session state", hC.session.isOnline, false);
  await hC.session.start({ reason: "resume-paired" });
  equal("session pauses on start after attach sync", hC.session.state, S.PAUSED);
  equal("no socket created", hC.sockets.length, 0);
  await hC.session.stop();
}

section("race: network offline arriving during createSocket discards socket and pauses");
{
  const gate = deferred();
  const bridge = createHostNetworkBridge({ initialOnline: true });
  const h = makeHarness({ paired: true, initialOnline: bridge.online, createGate: gate });
  bridge.attachSession(h.session);

  const startPromise = h.session.start({ reason: "resume-paired" });
  equal("start entered S.STARTING", h.session.state, S.STARTING);

  // Offline arrives before createSocket resolves.
  const offlinePromise = bridge.handleLine("network offline");
  gate.resolve();
  await Promise.all([startPromise, offlinePromise]);

  equal("session ends paused after race", h.session.state, S.PAUSED);
  equal("stale socket was ended and discarded", h.sockets[0]?.ended, 1);
  equal("no live socket attached", h.session.socket, null);

  // Restoring network opens one fresh socket.
  await bridge.handleLine("network online");
  equal("restored network opens replacement socket", h.sockets.length, 2);
  equal("state is S.STARTING", h.session.state, S.STARTING);
  await h.session.stop();
}

section("rapid offline then online while connected applies in order");
{
  const bridge = createHostNetworkBridge({ initialOnline: true });
  const h = makeHarness({ paired: true, initialOnline: bridge.online });
  bridge.attachSession(h.session);

  await h.session.start({ reason: "resume-paired" });
  await h.push({ connection: "open" });
  equal("connected initially", h.session.state, S.CONNECTED);

  // Fire both lines synchronously on the same tick.
  bridge.handleLine("network offline");
  bridge.handleLine("network online");
  await bridge.flush();

  equal("old socket was torn down", h.sockets[0]?.ended, 1);
  equal("replacement socket was created", h.sockets.length, 2);
  equal("session is connecting on fresh socket", h.session.state, S.STARTING);
  await h.session.stop();
}

section("unpaired install offline stays idle and never opens socket or Terms gate on online");
{
  const bridge = createHostNetworkBridge({ initialOnline: false });
  const h = makeHarness({ paired: false, accepted: false, initialOnline: bridge.online });
  bridge.attachSession(h.session);

  const policy = sessionStartupPolicy({ autoStart: false, wasPaired: false });
  equal("unpaired panel boot does not start", policy.start, false);
  equal("starts idle", h.session.state, S.IDLE);
  equal("reports offline", h.session.getState().isOnline, false);

  await bridge.handleLine("network online");
  equal("stays idle on network online", h.session.state, S.IDLE);
  equal("consent gate not tripped", h.consentChecks, 0);
  equal("no socket opened", h.sockets.length, 0);
  await h.session.stop();
}

section("Terms consent gate still runs before offline pause and socket creation");
{
  // 1. Offline + missing consent -> consent_required -> accept while offline -> paused -> online -> socket.
  const bridge = createHostNetworkBridge({ initialOnline: false });
  const h = makeHarness({ paired: true, accepted: false, initialOnline: bridge.online });
  bridge.attachSession(h.session);

  await h.session.start({ reason: "resume-paired" });
  equal("waits on consent first", h.session.state, S.CONSENT_REQUIRED);
  equal("no socket while consent missing", h.sockets.length, 0);

  h.accept();
  await h.session.recheckConsent();
  equal("accepting while still offline transitions to paused", h.session.state, S.PAUSED);
  equal("still no socket while offline", h.sockets.length, 0);

  await bridge.handleLine("network online");
  equal("connects once network validates", h.session.state, S.STARTING);
  equal("one socket created", h.sockets.length, 1);
  await h.session.stop();

  // 2. Offline + accepted -> paused -> consent revoked -> online -> consent_required (no socket).
  const bridge2 = createHostNetworkBridge({ initialOnline: false });
  const h2 = makeHarness({ paired: true, accepted: true, initialOnline: bridge2.online });
  bridge2.attachSession(h2.session);

  await h2.session.start({ reason: "resume-paired" });
  equal("starts paused offline", h2.session.state, S.PAUSED);
  h2.reject();
  await bridge2.handleLine("network online");
  equal("revoked consent blocks socket on network online", h2.session.state, S.CONSENT_REQUIRED);
  equal("no socket opened without consent", h2.sockets.length, 0);
  await h2.session.stop();
}

section("pairing-code intent survives offline pause and network restore");
{
  const bridge = createHostNetworkBridge({ initialOnline: false });
  const h = makeHarness({ paired: false, accepted: true, initialOnline: bridge.online });
  bridge.attachSession(h.session);

  await h.session.start({ method: "pairing", phone: "+20 101 234 5678" });
  equal("pairing start while offline waits paused", h.session.state, S.PAUSED);
  equal("no socket while offline", h.sockets.length, 0);

  await bridge.handleLine("network online");
  equal("socket created after online", h.sockets.length, 1);
  equal("pairingCode option preserved", h.socketOptions[0]?.pairingCode, true);
  await h.session.stop();
}

section("retry behaviour preserved across offline pause and restore");
{
  const bridge = createHostNetworkBridge({ initialOnline: true });
  const h = makeHarness({ paired: true, initialOnline: bridge.online, retryDelaysMs: [30, 60] });
  bridge.attachSession(h.session);

  await h.session.start({ reason: "resume-paired" });
  await h.push({ connection: "open" });
  await h.push({
    connection: "close",
    lastDisconnect: { error: { message: "drop", output: { statusCode: DisconnectReason.connectionLost } } },
  });
  equal("scheduled retry 1", h.session.state, S.RECONNECTING);
  equal("attempt count is 1", h.session.getState().attempt, 1);

  // Going offline cancels the pending retry timer without burning retries.
  await bridge.handleLine("network offline");
  equal("paused on offline", h.session.state, S.PAUSED);
  const socketsWhileOffline = h.sockets.length;
  await sleep(60);
  equal("no retry fired while offline", h.sockets.length, socketsWhileOffline);

  // Validated network resets attempt counter and reconnects immediately.
  await bridge.handleLine("network online");
  equal("attempt counter reset on restore", h.session.getState().attempt, 0);
  equal("reconnected immediately", h.sockets.length, socketsWhileOffline + 1);
  await h.session.stop();
}

section("Android Kotlin host and boot entrypoint contract checks");
{
  const nodeRuntime = readFileSync(
    join(ROOT, "android/app/src/main/java/net/leviro/levix/NodeRuntime.kt"),
    "utf8",
  );
  const hostNetwork = readFileSync(
    join(ROOT, "android/app/src/main/java/net/leviro/levix/HostNetwork.kt"),
    "utf8",
  );
  const hostService = readFileSync(
    join(ROOT, "android/app/src/main/java/net/leviro/levix/LevixHostService.kt"),
    "utf8",
  );
  const hostBoot = readFileSync(join(ROOT, "android/host-boot.mjs"), "utf8");

  ok("NodeRuntime does not block on awaitValidated", !nodeRuntime.includes("awaitValidated"));
  ok(
    "NodeRuntime passes --levix-network-offline when not validated",
    nodeRuntime.includes('"--levix-network-offline"'),
  );
  ok(
    "NodeRuntime checks HostNetwork.isValidated",
    nodeRuntime.includes("HostNetwork.isValidated(app)"),
  );
  ok(
    "HostNetwork checks both INTERNET and VALIDATED capabilities",
    hostNetwork.includes("NET_CAPABILITY_INTERNET") &&
      hostNetwork.includes("NET_CAPABILITY_VALIDATED"),
  );
  ok(
    "LevixHostService uses HostNetwork.isValidated for network callbacks",
    hostService.includes("HostNetwork.isValidated(caps)") &&
      hostService.includes("HostNetwork.isValidated(networkCapabilities)"),
  );
  ok(
    "LevixHostService does not send network online blindly in onAvailable",
    !/override fun onAvailable[\s\S]{0,200}NodeRuntime\.setNetworkOnline\(true\)/.test(hostService),
  );
  ok(
    "host-boot.mjs uses createHostNetworkBridge and initialOnlineFromArgv",
    hostBoot.includes("createHostNetworkBridge") && hostBoot.includes("initialOnlineFromArgv"),
  );
}

finish();
