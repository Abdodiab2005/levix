import { readFileSync } from "node:fs";
import { join } from "node:path";
import { connectionControls } from "../frontend/src/utils/connectionControls.ts";
import { equal, finish, ok, ROOT, section } from "./harness.mjs";

const STATE_TABLE = [
  {
    state: "idle",
    stage: "idle",
    running: false,
    reconnect: false,
    consent: false,
    loggedOut: false,
  },
  {
    state: "starting",
    stage: "starting",
    running: true,
    reconnect: false,
    consent: false,
    loggedOut: false,
  },
  {
    state: "waiting_for_qr",
    stage: "awaiting_qr",
    running: true,
    reconnect: false,
    consent: false,
    loggedOut: false,
  },
  {
    state: "linking",
    stage: "linking",
    running: true,
    reconnect: false,
    consent: false,
    loggedOut: false,
  },
  {
    state: "connected",
    stage: "ready",
    running: true,
    reconnect: true,
    consent: false,
    loggedOut: false,
  },
  {
    state: "reconnecting",
    stage: "reconnecting",
    running: true,
    reconnect: true,
    consent: false,
    loggedOut: false,
  },
  {
    state: "disconnected",
    stage: "disconnected",
    running: false,
    reconnect: false,
    consent: false,
    loggedOut: false,
  },
  {
    state: "retry_exhausted",
    stage: "retry_exhausted",
    running: false,
    reconnect: false,
    consent: false,
    loggedOut: false,
  },
  {
    state: "logged_out",
    stage: "logged_out",
    running: false,
    reconnect: false,
    consent: false,
    loggedOut: true,
  },
  {
    state: "error",
    stage: "error",
    running: false,
    reconnect: false,
    consent: false,
    loggedOut: false,
  },
  {
    state: "consent_required",
    stage: "consent_required",
    running: false,
    reconnect: false,
    consent: true,
    loggedOut: false,
  },
  {
    state: "paused",
    stage: "paused",
    running: false,
    reconnect: false,
    consent: false,
    loggedOut: false,
  },
];

section("12-state matrix matches SESSION_STATES in src/core/session.js");
{
  const sessionSrc = readFileSync(join(ROOT, "src", "core", "session.js"), "utf8");
  const blockMatch = /export const SESSION_STATES = Object\.freeze\(\{([\s\S]*?)\}\);/.exec(
    sessionSrc,
  );
  ok("SESSION_STATES found in src/core/session.js", Boolean(blockMatch));
  const rawBlock = blockMatch?.[1] ?? "";
  const declaredStates = [...rawBlock.matchAll(/:\s*"([a-z_]+)"/g)].map((m) => m[1]);
  equal("12 states declared in session.js", declaredStates.length, 12);
  equal("12 rows in STATE_TABLE", STATE_TABLE.length, 12);
  equal(
    "STATE_TABLE covers every state in session.js",
    [...STATE_TABLE.map((r) => r.state)].sort().join(","),
    [...declaredStates].sort().join(","),
  );
}

section("connectionControls 12-state table: with/without stage, Android/desktop, linked/unlinked");
{
  for (const row of STATE_TABLE) {
    for (const stage of [undefined, row.stage]) {
      for (const isAndroid of [false, true]) {
        for (const linked of [false, true]) {
          for (const canUnlink of [false, true]) {
            const consentRequired = row.consent;
            const actual = connectionControls({
              state: row.state,
              stage,
              linked,
              canUnlink,
              isAndroid,
              consentRequired,
            });
            const effectiveLinked = linked && !row.loggedOut;
            const expected = {
              resume: !row.running && !row.consent && effectiveLinked,
              reconnect: row.reconnect,
              stop: row.running,
              restart: !isAndroid,
              unlink: canUnlink && effectiveLinked,
              pairing: !row.running && !row.consent && !effectiveLinked,
            };
            const tag =
              `${row.state} stage=${stage ?? "none"} ` +
              `android=${isAndroid} linked=${linked} canUnlink=${canUnlink}`;

            equal(`${tag} -> resume`, actual.resume, expected.resume);
            equal(`${tag} -> reconnect`, actual.reconnect, expected.reconnect);
            equal(`${tag} -> stop`, actual.stop, expected.stop);
            equal(`${tag} -> restart`, actual.restart, expected.restart);
            equal(`${tag} -> unlink`, actual.unlink, expected.unlink);
            equal(`${tag} -> pairing`, actual.pairing, expected.pairing);
          }
        }
      }
    }
  }
}

section("control invariants across transitional stages, consent, and unlink_incomplete");
{
  const nonReconnectActiveStages = [
    { state: "starting", stage: "starting" },
    { state: "starting", stage: "initializing" },
    { state: "waiting_for_qr", stage: "starting" },
    { state: "waiting_for_qr", stage: "awaiting_qr" },
    { state: "waiting_for_qr", stage: "requesting_code" },
    { state: "waiting_for_qr", stage: "awaiting_code" },
    { state: "linking", stage: "linking" },
    { state: "linking", stage: "initializing" },
    { state: "reconnecting", stage: "initializing" },
    { state: "connected", stage: "initializing" },
  ];

  for (const item of nonReconnectActiveStages) {
    const res = connectionControls({
      state: item.state,
      stage: item.stage,
      linked: true,
      canUnlink: true,
      isAndroid: false,
      consentRequired: false,
    });
    equal(`${item.state}/${item.stage} offers stop (Cancel)`, res.stop, true);
    equal(`${item.state}/${item.stage} never offers reconnect`, res.reconnect, false);
    equal(`${item.state}/${item.stage} never offers resume`, res.resume, false);
    equal(`${item.state}/${item.stage} never offers pairing`, res.pairing, false);
  }

  // Explicit invariants across cartesian combinations
  const allStages = [
    undefined,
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
  const runningStages = new Set([
    "starting",
    "awaiting_qr",
    "requesting_code",
    "awaiting_code",
    "linking",
    "initializing",
    "ready",
    "reconnecting",
  ]);
  const runningStates = new Set([
    "starting",
    "waiting_for_qr",
    "linking",
    "connected",
    "reconnecting",
  ]);

  for (const row of STATE_TABLE) {
    for (const stage of allStages) {
      // Only test valid stage pairings or omitted stage
      if (stage !== undefined && stage !== row.stage && !runningStages.has(stage)) continue;
      for (const linked of [false, true]) {
        for (const canUnlink of [false, true]) {
          for (const consentRequired of [false, true]) {
            const res = connectionControls({
              state: row.state,
              stage,
              linked,
              canUnlink,
              isAndroid: false,
              consentRequired,
            });
            const isRunning = stage ? runningStages.has(stage) : runningStates.has(row.state);
            const isConsent =
              consentRequired || row.state === "consent_required" || stage === "consent_required";
            const isUnlinked = !linked || row.state === "logged_out" || stage === "logged_out";
            const isReconnectTarget = stage
              ? stage === "ready" || stage === "reconnecting"
              : row.state === "connected" || row.state === "reconnecting";

            if (!canUnlink) {
              equal("unlink is never offered without canUnlink", res.unlink, false);
            }
            if (isUnlinked) {
              equal("unlink is hidden when no device is linked", res.unlink, false);
            }
            equal(
              "unlink offered only when canUnlink and a device is linked",
              res.unlink,
              canUnlink && !isUnlinked,
            );
            equal(
              "reconnect offered only for connected and reconnecting",
              res.reconnect,
              isReconnectTarget,
            );
            equal("stop offered only while an attempt or socket runs", res.stop, isRunning);
            equal(
              "pairing offered only when unlinked, not consent-required, and not running",
              res.pairing,
              isUnlinked && !isConsent && !isRunning,
            );
          }
        }
      }
    }
  }

  const incompleteUnlink = connectionControls({
    state: "error",
    stage: "error",
    linked: false,
    canUnlink: true,
    isAndroid: true,
    consentRequired: false,
    reason: "unlink_incomplete",
  });
  equal("unlink_incomplete hides pairing", incompleteUnlink.pairing, false);
  equal("unlink_incomplete hides resume", incompleteUnlink.resume, false);
  equal("unlink_incomplete keeps unlink when canUnlink", incompleteUnlink.unlink, true);
  equal("Android hides restart", incompleteUnlink.restart, false);

  const incompleteWithoutCanUnlink = connectionControls({
    state: "error",
    stage: "error",
    linked: false,
    canUnlink: false,
    isAndroid: true,
    consentRequired: false,
    reason: "unlink_incomplete",
  });
  equal(
    "unlink_incomplete without canUnlink hides unlink",
    incompleteWithoutCanUnlink.unlink,
    false,
  );

  const freshUnlinked = connectionControls({
    state: "idle",
    stage: "idle",
    linked: false,
    canUnlink: true,
    isAndroid: true,
    consentRequired: false,
  });
  equal("unlinked idle hides unlink even when canUnlink is true", freshUnlinked.unlink, false);
  equal("unlinked idle shows pairing", freshUnlinked.pairing, true);

  const loggedOutLinkedFlag = connectionControls({
    state: "logged_out",
    stage: "logged_out",
    linked: true,
    canUnlink: true,
    isAndroid: false,
    consentRequired: false,
  });
  equal(
    "logged_out hides unlink even if linked/canUnlink are true",
    loggedOutLinkedFlag.unlink,
    false,
  );
}

section("ConnectionView.tsx source checks");
{
  const viewSrc = readFileSync(
    join(ROOT, "frontend", "src", "views", "ConnectionView.tsx"),
    "utf8",
  );
  ok(
    'ConnectionView.tsx has no hardcoded alt="WhatsApp QR Code"',
    !viewSrc.includes('alt="WhatsApp QR Code"'),
  );
  ok(
    "ConnectionView.tsx has no hand-rolled border-warn/30 retry box",
    !viewSrc.includes("border-warn/30"),
  );
  ok(
    "ConnectionView.tsx imports Callout from ../components/ui",
    /import\s*\{[\s\S]*?\bCallout\b[\s\S]*?\}\s*from\s*"\.\.\/components\/ui"/.test(viewSrc),
  );
  ok('ConnectionView.tsx uses t("connectionQrAlt")', viewSrc.includes('t("connectionQrAlt")'));
  ok(
    "ConnectionView.tsx delegates control visibility to connectionControls",
    viewSrc.includes("connectionControls("),
  );
}

finish();
