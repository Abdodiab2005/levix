# Per-phase implementation plans — v5.1.0 (`docs/plans/v6/`)

This document supplies the per-phase affected files, threat model, privacy
impact, tests, migrations, rollback, and done-when criteria owed by
`prompts/00-planning.md:14` and `PHASE-00-PLAN.md §11.2`. Phase order follows
`ROADMAP.md` as amended in `PHASE-00-PLAN.md §5` (Phase 02 split into 02a and
02b; Phase 05 downgraded until a dedicated QA device exists). One phase runs at
a time; each phase stops for explicit owner approval before the next begins. On
2026-12-10, the owner authorized Phase 02a and Phase 02b in one session with no
approval stop between them, and confirmed that Phases 03 to 07 are not
authorized implementation scope for 5.1.0.

Cloud readiness boundaries (design boundary only; zero Cloud implementation in
v5.1.0, per `ROADMAP.md:32-34` and `ARCHITECTURE.md:86`): keep Core headless
on Linux, keep session ownership and reconnect deterministic inside
`src/core/session.js`, avoid Android-only assumptions in `src/`, keep
per-instance data isolated under `LEVIX_DATA_DIR`, and never introduce a public
WhatsApp API, webhooks, or campaigns.

## Phase 00 — Audit and planning

### Affected files

- `docs/plans/v6/PHASE-00-PLAN.md`, `docs/plans/v6/DECISIONS.md`,
  `docs/plans/v6/PHASE-PLANS.md`, `docs/plans/v6/RESOURCE-GATES.md`,
  `docs/plans/v6/QUALITY-GATES.md`
- `docs/plans/v6/evidence/phase-00.md` and the per-stream reports
  `phase-00-A-baseline-deps.md`, `phase-00-B-session-state.md`,
  `phase-00-C-reaction-status.md`, `phase-00-D-power-ui.md`,
  `phase-00-REVIEW-codex.md`
- Zero edits to `src/`, `tests/`, `frontend/`, `android/`, `scripts/`,
  `package.json`, or `package-lock.json`.

### Threat model

- **Personal-phone data leakage:** running broad `logcat`, reading
  `com.whatsapp`, or changing battery policy on the owner's everyday OPPO
  `RMX3636` would expose personal WhatsApp data or disrupt daily use
  (`PHASE-00-PLAN.md §4`). Mitigated by strict read-only, package-scoped adb
  rules (ADR-13).
- **Silent lockfile corruption:** running `npm install` with host npm `9.2.0`
  strips 60 `libc` entries from `package-lock.json` (`PHASE-00-PLAN.md §10.1`).
  Mitigated by staging npm `11.21.3` and forbidding npm 9 lockfile writes.
- **Unverified plan errors propagating into code:** stale gate text
  (`QUALITY-GATES.md:13` calling 405 retryable) or an unfenced Phase 02a
  reorder would introduce regressions. Mitigated by adversarial codex review
  (`evidence/phase-00-REVIEW-codex.md`).

### Privacy impact

Zero new runtime data collected or retained. Audit documents contain only
redacted repository, toolchain, and aggregate diagnostic metadata; no JIDs,
phone numbers, QR strings, pairing codes, or message bodies are recorded.

### Tests

- Offline checks at `009bbd9` / `ca12c2d`: `node tests/package.test.mjs` (62),
  `node tests/public-artifact-scan.test.mjs` (45), `node tests/zip-tree.test.mjs`
  (139), `node scripts/i18n.mjs check`, `node scripts/build-ai-docs.mjs check`,
  `node scripts/scan-public-artifacts.mjs public`.
- Post-install `7.0.2` baseline at `ca12c2d`: `npm test` (182 files, 72072
  checks, 0 failed), `npm run lint` (0 errors), `npm audit --package-lock-only`
  (2 high advisories recorded as open blocker).

### Migrations

None.

### Rollback

Delete added files under `docs/plans/v6/` and revert `QUALITY-GATES.md`. Zero
runtime or database effect.

### Done-when

All five items in `PHASE-00-PLAN.md §11.2` exist and trace to repository
evidence, codex review findings are incorporated, and explicit owner approval
is recorded before starting Phase 01 (prerequisite 9 in `PHASE-00-PLAN.md §7`).

## Phase 01 — Baileys upstream

### Affected files

- `package.json`, `package-lock.json` (pin `@whiskeysockets/baileys` `7.2.0`,
  `socket.io-adapter` `2.5.9`, hoisted `ws` `8.23.1`)
- `src/auth/use-database-auth-state.js`, `src/auth/auth-storage.cjs`,
  `src/db/store.cjs` (`clear`, `list`, `listIds`, `message-secret`, paged
  prefix listing)
- `src/config/baileys.config.js`, `src/utils/recentMessageCache.esm.js`
  (`fromMe` check in `getMessage`)
- `src/core/connection.js`, `src/core/session.js` (verify 405 terminal + auth
  preservation and stream-error mapping; keep `WhatsAppSession` sole reconnect
  owner)
- `src/diagnostics/debugLog.cjs`, `src/diagnostics/baileysLog.cjs` (redact
  typed-array views, >=16-byte arrays, `privkey`/`rootkey`/`chainkey`/`ratchet`)
- `src/stickers/ffmpeg.cjs`, `Dockerfile`, `scripts/build-sea.mjs` (system
  `ffmpeg` preference, WASM asset bundling for `baileys-core`)
- `tests/auth-keystore-contract.test.mjs`,
  `tests/signal-session-privacy.test.mjs`, `tests/session.test.mjs`,
  `tests/retry-message-cache.test.mjs`, `tests/dependency-licences.test.mjs`,
  `AGENTS.md`

### Threat model

- **Malicious group member's media:** crafted video/image/sticker sent by any
  group member reaches `ffmpeg` or `sharp`/`libvips`. Shipping stale 2024
  `ffmpeg-static` 7.0.2 on Linux containers exposes known decoder CVEs; Docker
  uses Debian trixie's patched 7.1 branch, Android compiles LGPL 8.1.3 without
  `mpeg1video`/`mpeg2video` (CVE-2026-145314 compiled out), and npm prefers
  system `ffmpeg` (`evidence/phase-01-migration-report.md:137-155`).
- **Hostile `<stream:error>` frames:** Baileys `7.2.0` remaps non-`replaced`
  `<conflict>` and `code="516"` to 401 (credential wipe) and codeless errors
  from 500 to 408. A regression in `classifyDisconnect()` could wipe
  credentials on 405 or spin forever on terminal errors.
- **Credential loss or Signal key leakage:** `libsignal@7.0.1` drops
  `SessionRecord`'s `util.inspect` hook; unredacted `Uint8Array` or byte arrays
  holding `privKey`/`rootKey`/`chainKey` could leak into debug logs if
  `debugLog.cjs` checks only `Buffer.isBuffer`.
- **Cross-message disclosure via `getMessage`:** Baileys `7.2.0` calls
  `getMessage` with `fromMe: false` keys (such as another member's poll);
  omitting a `fromMe` check would answer with an unrelated cached send.
- **Dependency DoS and copyleft leakage:** hoisted `ws@8.21.3`
  (`GHSA-37g9-w4hg-h9qr`) allows unbounded automatic pong memory exhaustion by
  a WebSocket peer; `libsignal@6.0.1` carried GPL-3.0 inside MIT artifacts;
  floating `protococktail` minors require committed lockfile integrity hashes.
- **Dual reconnect owners:** enabling Baileys' `autoConnect: false` reconnect
  loop alongside `WhatsAppSession` would bypass consent checks in `#open()` and
  create competing sockets.

### Privacy impact

Baileys `7.2.0` stores `message-secret` rows (~100 bytes per message carrying a
secret) inside SQLite table `baileys_auth` in `<data>/levix.db`, sealed at rest
by `src/config/vault.cjs` (`levix.key`). Rows are retained until chat deletion
or clear (removed via `listIds("message-secret")`) or account unlink
(`authClearAll`, `DELETE FROM baileys_auth`). `baileys_auth` is excluded from
exported backups and pre-migration copies (`src/db/copy.cjs:6`). No remote
telemetry or external endpoint is added.

### Tests

- Full suite `npm test` (must pass >=72072 checks with 0 failed, 0 crashed),
  specifically `auth-keystore-contract.test.mjs`,
  `signal-session-privacy.test.mjs`, `session.test.mjs` (including
  `getErrorCodeFromStreamError` 8-node vectors), `retry-message-cache.test.mjs`,
  `low-data.test.mjs`, `photo-proxy.test.mjs`, `persistence.test.mjs`.
- `npm run lint`, `npm audit --package-lock-only` (0 high/critical).
- CI packaging gates on Node `24.22.2`: `validate:tarball`, `validate:sea`,
  `validate:docker`, Android `:app:testDebugUnitTest` / `:app:assembleRelease`
  / `:app:bundleRelease`, and `scan:public` on every built artifact.
- Live pairing/reconnect/405/logout on an authorized dedicated test account
  (marked `BLOCKED` while prerequisite 2 is missing).

### Migrations

No SQLite schema version bump (`PRAGMA user_version` stays unchanged).
`SignalOptions.sessionFormat` remains `"legacy"`, writing 6.x-compatible JSON
rows verified readable by both `7.0.2` and `7.2.0`
(`evidence/phase-01-migration-report.md:91-95`).

### Rollback

Revert Phase 01 commits or reinstall the prior `5.0.4` artifact per the
`QUALITY-GATES.md` rollback table. Because `sessionFormat` stays `"legacy"`,
existing pairings in `baileys_auth` survive rollback to `7.0.2` without
re-pairing; any leftover `message-secret-*` keys are ignored by `7.0.2` and
removed on next unlink.

### Done-when

Full suite PASS, `npm audit` 0 high/critical, licence gate PASS, all four CI
packaging jobs and `scan:public` PASS, `evidence/phase-01-migration-report.md`
(and any live-account blockers) reviewed, and owner approves Phase 02.

## Phase 02 — Connection state (02a readiness barrier, 02b presentation contract)

### Affected files

- **02a (readiness barrier):** `src/core/session.js`, `src/core/connection.js`,
  `src/handlers/message.handler.js`, `src/routes/dashboard.api.esm.js`,
  `tests/session.test.mjs`. `src/core/events.js` was listed here while planning
  and needed no change: the barrier reads the open event it already forwards.
- **02b (presentation contract):** `src/core/session.js`,
  `src/automation/engine.js`, `src/routes/dashboard.api.esm.js`,
  `frontend/src/types/index.ts`,
  `frontend/src/hooks/useSocket.ts`, `frontend/src/App.tsx`,
  `frontend/src/utils/accountCardState.ts`,
  `frontend/src/views/ConnectionView.tsx`, `android/host-boot.mjs`, and under
  `android/app/src/main/java/net/leviro/levix/`: `NodeRuntime.kt`,
  `HostState.kt`, `HomePresentation.kt`, `LevixHostService.kt`,
  `WhatsAppStatusSheet.kt`, plus
  `i18n/{en,ar,pt-BR,es-419}/{dashboard,android}.json` (+ generated outputs via
  `npm run i18n:build`), `tests/account-card-state.test.mjs`,
  `tests/android-home-status.test.mjs`,
  `android/app/src/test/java/net/leviro/levix/HomePresentationTest.kt`

### Threat model

- **Stale-open race (02a):** moving `S.CONNECTED` below `await this.onOpen(...)`
  without re-checking `#generation` and `#socket` after every await allows a
  close, stop, or unlink during initialization to finish and publish
  `connected` for a dead socket (`PHASE-00-PLAN.md §2.3`).
- **Silent initialization failure (02a):** swallowing `onOpen` errors would
  report `ready` with unprimed permissions or unarmed schedules, or flash
  `connected` before `ACTIVATION_UNSAFE` aborts a mismatched restore.
- **Stale pairing-code injection (02b):** `#requestPairingCode()` currently
  checks only `#pairing && !#shuttingDown` (`session.js:1105-1120`); a fast
  cancel and method/phone switch can overwrite the new attempt with a dead
  socket's code or force it to `S.ERROR` (`phase-00-B-session-state.md §6.3`).
- **Stale QR/code exposure:** `setInternetOnline(false)`, `#scheduleRetry()`,
  and the up-to-10 s `#runLogout()` teardown window leave `#qr` and
  `#pairingCode` readable via `GET /bot/session`, and a dropped `*_cleared`
  socket event pins them in `App.tsx` (`phase-00-B-session-state.md §6.3`).
- **Secret leakage across IPC:** extending `android/host-boot.mjs` stdout lines
  must never emit raw QR payloads, 8-digit pairing codes, or phone numbers.
- **Consent/405 bypass:** session refactoring must keep the Terms gate at the
  top of `#open()` and 405 terminal with credentials untouched.

### Privacy impact

Zero new persistent storage. Adds four non-secret in-memory snapshot fields
(`stage`, `transportConnected`, `runtimeReady`, `attemptId` derived from
`#generation`) plus an optional per-generation `receivedPendingNotifications`
boolean, held in RAM for the process lifetime only. Fixes an existing leak
where `#pairingIntent.pairingPhone` stayed in `getState()` after `stop()` and
`logout()` (`phase-00-B-session-state.md §6.3`).

### Tests

- `tests/session.test.mjs`: close/stop/unlink during every await in `onOpen`,
  explicit `onOpen` error handling, `ACTIVATION_UNSAFE` with zero `CONNECTED`
  flash, method switch during `pairingCodeDelayMs` and in-flight
  `requestPairingCode`, `#clearQr()` on offline pause/retry/early logout,
  `#pairingIntent` reset, `receivedPendingNotifications` absent/repeated/reset
  per generation, consent/405/unlink regressions.
- `tests/account-card-state.test.mjs`, `tests/android-home-status.test.mjs`,
  `HomePresentationTest.kt`, `AlertPolicyTest.kt`, `npm run i18n:check`,
  `npm run build:frontend`.

### Migrations

None. All 12 `SESSION_STATES` values stay intact; new snapshot fields and
trailing `host-boot.mjs` pipe tokens are additive and optional.

### Rollback

Revert Phase 02b and/or Phase 02a PRs independently. Because legacy `state` and
3-token Android parsing stay backward-compatible, rollback touches no database
tables or stored credentials.

### Done-when

02a fence and failure policy pass tests; 02b renders accurate QR vs pairing-code
and initializing vs ready labels across backend, web, Android, and all 4
locales with zero leaked secrets; `evidence/phase-02.md` is complete; v5.1.0 is
released. Phase 03 is deferred (2026-12-10, owner), so no Phase 03 approval
gates this phase.

## Phase 03 — Reaction pipeline

### Affected files

- `src/core/events.js`, `src/core/session.js` (wire `#generation` predicate
  into reaction intake and execution)
- `src/automation/reactions.js`, `src/automation/engine.js`,
  `src/automation/status.cjs`, `src/db/store.cjs`
- `tests/reaction-intake.test.mjs`, `tests/reaction-provenance.test.mjs`,
  `tests/reaction-engine.test.mjs`, `tests/reaction-commands.test.mjs`,
  `tests/reaction-status.test.mjs`, `tests/reaction-limits.test.mjs`,
  `tests/reaction-routing.test.mjs`

### Threat model

- **Reaction storm and resource exhaustion:** rapid bursts of reactions or
  upserts trying to exceed memory or SQLite bounds. Mitigated by existing
  hard caps (500 RAM originals, 8 MiB total, 64 KiB/entry, 30 min TTL, 100-item
  upsert batch cap, 10,000-row ledger caps, 500-row invalidation cap collapsing
  to `*`, 2 global execution slots, 60 s budgets of 3/reactor, 10/chat, 5/rule).
- **Unauthorized sender and identity spoofing:** a non-owner sending
  `fromMe: false` with the linked JID, unverified PN/LID aliases (>4 aliases or
  unproven pair), or a demoted group admin reacting before a roster refresh.
  Mitigated by transport-key actor verification, fresh group metadata checks,
  and synchronous `deliveryGuard.assert` immediately before send.
- **History replay on non-linked reactions:** `observeReactions` currently
  skips the `notify` provenance check for non-linked actors
  (`phase-00-C-reaction-status.md §1.2-1.3`); a history reaction against a
  cached fresh original must not execute.
- **Stale session-generation effect:** `execute` and `deliveryGuard` currently
  check `accountEpoch` but not `#generation` (`phase-00-C-reaction-status.md
  §1.2`); a job must abort before side effects if the socket generation changed.
- **Cross-chat content leakage:** reaction-triggered outputs must pass through
  `src/messaging/router.cjs` and fail closed rather than leaking group content
  to unauthorized chats or falling back to a group (ADR-11).
- **Outbound-ID saturation / owner suppression:** a full 100,000-entry
  `outboundIds` cache sets `saturatedUntil` for 1 h and fails closed for linked
  reactions; blanket `fromMe` filtering is forbidden because it blocks owner
  phone reactions.

### Privacy impact

Zero new persistent message storage (no original-message archive, no history
sync). Eligible originals remain RAM-only for enabled-rule chats (30 min TTL,
cleared on disconnect/rule change). Persistent `reaction_*` tables hold only
hashed keys, emoji tokens, timestamps, and bounded expiry
(`src/db/db.cjs:715-763`). Expanded diagnostic reason codes remain RAM-only in
(1000-entry cap, cleared on account epoch advance/unlink) and must contain zero
message text, media keys, JIDs, phone numbers, or credentials.

### Tests

All 14 reaction test files listed in `evidence/phase-00-C-reaction-status.md
§1.3`, plus new regression tests for: session-generation fencing before
effects, non-linked history reaction rejection, outbound reaction ID
registration before send resolves, diagnostic reason-code PII exclusion, and
storm/saturation bounds. Live server-echo verification stays `BLOCKED` until an
authorized test account exists.

### Migrations

None expected (schema v12 already provides all six `reaction_*` tables). Any
unplanned schema change requires a verified pre-migration copy under
`prepareDatabase()` (ADR-14).

### Rollback

Revert Phase 03 PR. Schema v12 tables remain backward-compatible, and
`reaction:enabled` acts as an immediate global runtime kill switch.

### Done-when

Confirmed Phase 00-C gaps are fixed with repro tests, all reaction suites PASS,
diagnostics emit zero PII, `evidence/phase-03.md` delivers the before/after
behavior matrix and diagnostic contract, and owner approves Phase 04.

## Phase 04 — Progress reactions

### Affected files

- `src/utils/statusMessage.cjs` (shared semantic-phase reaction lifecycle,
  per-target serialization, coalescing, rate limit, ownership/generation)
- `src/core/socket.js` (verify `withOutboundSavers` pre-relay ID registration
  for `{ react }` sends)
- `src/automation/reactions.js` (verify suppressed bot reactions do not corrupt
  subsequent owner reactions in `reaction_state`)
- 15 progress command callers under `src/commands/` (`gemini`, `weather`,
  `shortlink`, `stt`, `tts`, `translate`, `prayer`, `sticker`, `toimage`,
  `pack`, `send`) and `src/commands/group/` (`members`, `add`, `setpp`), plus
  4 AI update sites (`src/services/aiAgent.cjs`, `src/services/aiProviders.cjs`,
  and phase tags in `src/services/aiTools.cjs`)
- Explicitly unchanged as text: `src/commands/restart.cjs`,
  `src/commands/stopbot.cjs`
- `tests/extensions-progress.test.mjs`, `tests/reaction-provenance.test.mjs`,
  `tests/reaction-commands.test.mjs`, new `tests/progress-reactions.test.mjs`

### Threat model

- **Self-triggering command loop:** a bot-sent progress reaction whose ID is
  not recorded in `outboundIds` before relay arrives as `fromMe: true` `notify`,
  is attributed to the owner (`engine.js:210-223`), matches a user reaction
  rule bound to the same emoji, and re-runs the command recursively
  (`PHASE-00-PLAN.md §2.5`, `phase-00-C §1.4`). Mitigated by mandatory
  pre-relay `rememberOutboundId` through `withOutboundSavers`, never by a
  blanket `fromMe` drop.
- **Outbound-ID cache saturation:** when `recentMessageCache` is saturated
  (`socket.js:158-159`), sends still proceed while linked intake fails closed;
  Phase 04 must test saturated behavior and omit/fail-closed progress rather
  than risk an untracked echo.
- **Synthetic trigger-key mis-targeting:** reaction-triggered commands carry a
  synthetic key whose ID is the reaction stanza ID (`engine.js:418,429`), not a
  user message; reacting to it or to a quoted third-party message could react
  to the wrong target or fail. Omit progress whenever no valid same-chat
  trigger message key exists.
- **Shared actor/target ledger skew:** outbound suppression precedes slot claim
  (`reactions.js:130,504`), so a hidden bot progress reaction on a message
  where the owner already reacted could make a later owner reaction classify
  wrongly (`evidence/phase-00-REVIEW-codex.md:27`).
- **Concurrent operation clobbering:** overlapping jobs on one target clearing
  a newer operation's reaction or leaving a stuck emoji after cancel/timeout/
  disconnect.
- **Policy bypass:** skipping `reply_hide_progress`, Plus `hideProgress`,
  sensitivity rules, or falling back to text progress spam on reaction error.

### Privacy impact

Zero new persistent storage. An in-memory map tracks active operation ownership
(target key ID, operation generation, current semantic phase) solely for the
duration of each running command and deletes the entry on `finish`, `fail`,
`remove`, timeout, or disconnect. Parameterized AI tool progress text kept
behind an explicit setting introduces no new storage or logging beyond existing
command output.

### Tests

New `tests/progress-reactions.test.mjs` plus existing progress and reaction
suites covering: semantic phase mapping (no localized-string parsing),
identical-phase no-op, rate limit/coalescing, echo-before-send-resolves,
progress emoji mapped as a reaction rule (zero self-trigger), owner `fromMe`
reaction still accepted, outbound-ID saturation, synthetic reaction-command
keys omitting progress, owner reaction + bot progress clear/replace ledger
behavior, `reply_hide_progress` and Plus rules, `!restart`/`!stopbot` staying
text, `finish`/`fail`/`remove` keeping final text/media/error and clearing the
owned reaction, timeout/cancel/disconnect cleanup, and same-target concurrency.

### Migrations

None (no SQLite schema migration; any optional setting for parameterized tool
updates uses an additive default in `src/config/settings.cjs`).

### Rollback

Revert Phase 04 PR. `createStatus()` returns to text-message progress with zero
database or credential impact.

### Done-when

All 19 progress call sites migrated to semantic phase IDs, `!restart`/`!stopbot`
and `finish`/`fail` text contracts preserved, loop/saturation/synthetic-key/
ledger tests PASS, caller migration matrix and `evidence/phase-04.md` delivered,
and owner approves Phase 05.

## Phase 05 — Performance and power

### Affected files

- Under `android/app/src/main/java/net/leviro/levix/`: `LevixHostService.kt`,
  `HostLog.kt`, `NodeRuntime.kt`, `PanelActivity.kt` (deduplicate unchanged
  30 s heartbeat notifications, cap `host.log`, pause hidden WebView timers if
  measured)
- `frontend/src/App.tsx`, `frontend/src/views/ConnectionView.tsx` (eliminate
  2 s / 1.5 s poll overlap and hidden-tab polling)
- `src/extensions/host.cjs` (avoid 5 s `existsSync` polling when no Plus module
  exists), `src/utils/logger.cjs` (bound `combined.log` growth if in scope),
  `scheduler.cjs`
- Unit tests under `tests/` and `android/app/src/test/`
- No `PARTIAL_WAKE_LOCK` removal without dedicated-device Doze proof (ADR-05).

### Threat model

- **Reliability loss traded for battery numbers:** removing or shortening
  `PARTIAL_WAKE_LOCK` (`net.leviro.levix:host`) without dedicated-device Doze
  evidence risks freezing Node, dropping incoming commands, and stalling the
  5/10/15/20/25 s reconnect ladder (`phase-00-D-power-ui.md §1.1`).
- **Storage exhaustion from uncapped logs:** `host.log` (two copies) and
  `combined.log` have no size cap (`phase-00-D-power-ui.md §1.5`), risking
  `SQLITE_FULL`, failed unlinks, and failed pre-migration backups over months
  of uptime.
- **Notification wake amplification:** posting the foreground notification on
  every 30 s tick caused 833 posts (49/h, 57.8 s wake time) in 17 h 24 m
  (`evidence/phase-01-device-baseline.md:49,83-85`).
- **Hidden polling under wake lock:** `PanelActivity` destroying WebView only
  in `onDestroy` can keep 15 s HTTP polls running while the screen is off
  (`phase-00-D-power-ui.md §1.2`).
- **Personal-device policy breach:** mutating battery settings or resetting
  batterystats on the owner's everyday phone is forbidden (ADR-13).

### Privacy impact

Zero new user or message data stored. Power/resource counters record only
aggregate counts (CPU seconds, memory KB, bytes, radio seconds, notification
posts, reconnect counts) with zero JIDs, phone numbers, or message text.
Adding a rotation cap to `host.log` reduces diagnostic data retained on disk.

### Tests

- Unit tests for notification deduplication (post only on state/text change),
  `host.log` size cap, non-overlapping panel polls, idle timer counts, and
  scheduled-job single delivery.
- Read-only, package-scoped adb comparison against `RESOURCE-GATES.md`
  thresholds (CPU, USS, resident PSS, ZRAM, mobile data, radio active,
  notification posts, reconnect frequency).
- Controlled 8 h / 24 h idle energy, Doze (P3), airplane mode (P4), and
  Wi-Fi/mobile switch (P5) runs (`phase-00-D-power-ui.md §1.7`) on a dedicated
  QA handset; remains `BLOCKED` until a dedicated device is available.

### Migrations

None.

### Rollback

Revert Phase 05 PRs. Separate reliability/hygiene fixes (log cap, poll overlap,
notification dedupe) from any wake-lock tuning so a power regression rolls back
independently without reintroducing disk or poll defects.

### Done-when

Low-risk idle-work fixes pass unit tests and meet `RESOURCE-GATES.md`
regression ceilings; any unmeasured 8 h / 24 h energy or Doze gate stays
explicitly `BLOCKED` with zero fabricated battery claims; `evidence/phase-05.md`
is delivered; owner approves Phase 06.

## Phase 06 — UI and UX

### Affected files

- `frontend/src/views/ConnectionView.tsx`,
  `frontend/src/views/ConnectedAccountCard.tsx`,
  `frontend/src/utils/accountCardState.ts`,
  `frontend/src/views/plus/plusUiLogic.ts` (decide whether to refresh sample
  `"7.0.0"`)
- Under `android/app/src/main/java/net/leviro/levix/`: `MainActivity.kt`,
  `HomePresentation.kt`, `WhatsAppStatusSheet.kt`, `LevixHostService.kt`,
  `HostLog.kt`, and `android/app/src/main/res/layout/` (`activity_main.xml`,
  `sheet_whatsapp_status.xml`)
- `i18n/{en,ar,pt-BR,es-419}/{dashboard,android}.json` and generated outputs
  (`npm run i18n:build`)
- `tests/account-card-state.test.mjs`, `tests/android-home-status.test.mjs`,
  `android/app/src/test/java/net/leviro/levix/HomePresentationTest.kt`

### Threat model

- **Accidental destructive unlink:** surfacing Unlink out of the overflow menu
  without clear separation from Stop/Reconnect and without preserving the
  confirmation `Dialog` (`ConnectionView.tsx:559-581`) could cause accidental
  credential and account-data wipes.
- **Raw internal error disclosure:** `WhatsAppStatusSheet.kt:137-152`,
  `LevixHostService.kt:438-444`, and `HostLog.kt:138-142` expose raw
  `whatsAppReason` (`error.message`), unknown state strings, and `e.message`
  (`phase-00-D-power-ui.md §2.4`).
- **RTL and narrow-screen truncation:** broken `ar` RTL layout or 320 px
  clipping hiding confirmation actions, Terms review, or pairing-code copy
  controls.
- **Design-system and accessibility drift:** hardcoded English alt text
  (`ConnectionView.tsx:529`) and hand-rolled warning box
  (`ConnectionView.tsx:313-320`) bypass `t()` and `Callout`.

### Privacy impact

Zero new data stored. Replacing raw `error.message` / `e.message` in Android
sheets, alerts, and shared-log fallbacks with localized string resources
reduces accidental exposure of file paths or transport errors. All before/after
screenshots attached to `evidence/phase-06.md` must redact personal names,
phone numbers, QR codes, and pairing codes (`evidence/TEMPLATE.md:23`).

### Tests

- `npm run build:frontend`, `npm run i18n:check`, `npm run lint`, `npm test`,
  and Android `:app:testDebugUnitTest`.
- Before/after screenshot audit against `phase-00-D-power-ui.md §2.5` (or an
  owner-approved subset) across `en`, `ar` (RTL), `pt-BR`, `es-419`, light/dark
  themes, `320`/`360`/`412`/`1100x900` viewports, 1.3x large text, and open
  Unlink confirmation dialog. Native device screenshots remain `BLOCKED` until
  a QA device or emulator runs.

### Migrations

None (i18n build regeneration only).

### Rollback

Revert Phase 06 PR and rebuild `public/dashboard/` and i18n artifacts. Zero
database or session impact.

### Done-when

All four ADR-06 deviations (`phase-00-D-power-ui.md §2.1`), the hardcoded QR
alt text, and the four §2.4 design-system/raw-error issues are fixed;
`i18n:check` PASS; redacted before/after screenshots are stored in
`evidence/phase-06.md` with any missing native shots marked `BLOCKED`; owner
approves Phase 07.

## Phase 07 — Integrated QA and release candidate

### Affected files

- Release metadata (only after owner approves candidate version/build code):
  `package.json`, `package-lock.json`, `android/app/build.gradle.kts`
  (`versionName`, `versionCode`)
- Public release docs: `CHANGELOG.md`, `README.md`, `SETUP.md`, `ANDROID.md`,
  `PRIVACY.md`
- Release evidence and gates: `docs/plans/v6/PHASE-07-RELEASE-READINESS.md`,
  `docs/plans/v6/evidence/phase-07.md`, `docs/plans/v6/QUALITY-GATES.md`
  (staged approvals table)

### Threat model

- **Private Plus leakage into public artifacts:** any `levix-plus` code, key,
  or build log reaching npm, SEA, Docker, or public Android APKs. Mitigated by
  `npm run scan:public` on every built artifact (ADR-12).
- **Unverified upgrade or broken rollback:** shipping a candidate without
  proving v5.0.4 -> 5.1.0 in-place upgrade and rollback/restore on an isolated
  copy risks pairing loss or corrupted installs (ADR-14).
- **Consent-version gate regression:** bumping `versionName` or Android
  `versionCode` (`android/app/build.gradle.kts:288-293`) must re-prompt Terms
  consent on the next `#open()` while leaving an already-connected socket up
  (v5 ADR-006, ADR-020).
- **Signing or runtime policy violation:** shipping a debug-signed APK,
  unverified checksum, or non-Node-24 binary (`.github/workflows/release.yml`,
  ADR-08).
- **Unapproved release action:** pushing to `main`, tagging, publishing to
  npm/GHCR/GitHub Releases, or uploading to Google Play without separate
  explicit per-stage owner approval.

### Privacy impact

Zero new runtime data beyond Phases 01-06. Upgrade and rollback QA runs on
isolated copies of v5 data directories with fake or dedicated authorized test
accounts only — never production credentials or real user messages (`AGENTS.md`).
Release notes and readiness reports carry zero personal data.

### Tests

- Full `QUALITY-GATES.md` matrix on Node `24.22.2`: `npm test`, `npm run lint`,
  `npm run i18n:check`, `npm run docs:check`, `npm audit --package-lock-only`,
  `npm run validate:tarball`, `npm run validate:sea`, `npm run validate:docker`,
  Android `:app:testDebugUnitTest` / `:app:assembleRelease` /
  `:app:bundleRelease`, and `npm run scan:public` on every artifact.
- Isolated v5.0.4 -> 5.1.0 upgrade and rollback/restore drill verifying
  settings, reactions, schedules, credentials, and version-bump consent.
- Post-upgrade `RESOURCE-GATES.md` adb comparison and live device checks on an
  authorized dedicated account (or explicitly recorded as `BLOCKED` in the
  GO/NO-GO decision).

### Migrations

Verify any schema migration added in Phases 01-06 (currently none planned) runs
under the instance lock after a verified `.part` pre-migration copy
(`src/db/db.cjs:820-888`), and verify bidirectional `7.0.2 <-> 7.2.0`
`baileys_auth` compatibility on an isolated backup copy.

### Rollback

Execute the per-target rollback artifact and restore steps documented in
`QUALITY-GATES.md` (`levix-bot@5.0.4` on npm, `v5.0.4` GitHub Release SEA
binaries + `SHA256SUMS.txt`, `ghcr.io/abdodiab2005/levix:v5.0.4` on GHCR,
Android Play track halt plus encrypted backup restore or `versionCode + 1`
forward-revert build).

### Done-when

`PHASE-07-RELEASE-READINESS.md` and `evidence/phase-07.md` report complete
build/test/resource/rollback results, every remaining blocker, and an explicit
GO/NO-GO recommendation; staged approvals table in `QUALITY-GATES.md` is ready
for owner sign-off; no tag, publish, or upload is performed without approval.
