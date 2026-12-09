# Architecture decisions — v5.1.0 (`docs/plans/v6/`)

This log records decisions taken or proposed in the v5.1.0 execution pack
(`docs/plans/v6/`), harvested from `ARCHITECTURE.md`, `ROADMAP.md`,
`PHASE-00-PLAN.md`, `QUALITY-GATES.md`, the four Phase 00 evidence streams,
`evidence/phase-00-REVIEW-codex.md`, and the Phase 01 baseline and migration
reports. Numbers `ADR-01` through `ADR-06` match `ARCHITECTURE.md`. Decisions
carried forward from v5.0.0 cross-reference `docs/plans/v5/DECISIONS.md`.

Status values:

- `accepted`: explicit owner agreement is recorded in repository rules or
  evidence.
- `proposed`: recommended by the v5.1.0 pack or Phase 00 audit; requires owner
  approval before shipping or starting the implementing phase.

| ID | Title | Status | Source |
|---|---|---|---|
| ADR-01 | Pin upstream Baileys 7.2.0 with no local patch or fork | proposed | `ARCHITECTURE.md:17`, `PHASE-00-PLAN.md §8` |
| ADR-02 | One additive session snapshot and fenced readiness | proposed | `ARCHITECTURE.md:21`, `PHASE-00-PLAN.md §2.3, §6` |
| ADR-03 | Fail-closed reaction ingress repaired in place | proposed | `ARCHITECTURE.md:58`, `phase-00-C §1` |
| ADR-04 | Semantic progress reactions with outbound-ID suppression | proposed | `ARCHITECTURE.md:62`, `phase-00-C §1.4, §2` |
| ADR-05 | Reliability-first, measured Android power optimization | proposed | `ARCHITECTURE.md:76`, `phase-00-D §1` |
| ADR-06 | UI as an acceptance criterion on existing design tokens | proposed | `ARCHITECTURE.md:80`, `phase-00-D §2` |
| ADR-07 | Keep `libsignal` unforked on MIT 7.0.1; redact in Levix | proposed | `phase-01-baileys-trials.md`, `phase-01-migration-report.md` |
| ADR-08 | Node.js 24 only for every official build | accepted | `AGENTS.md`, v5 ADR-001 |
| ADR-09 | Close code 405 stays terminal and preserves credentials | accepted | `AGENTS.md`, `src/core/connection.js:82-94` |
| ADR-10 | `WhatsAppSession` stays the sole reconnect owner | accepted | `AGENTS.md`, `phase-01-migration-report.md:100-102` |
| ADR-11 | Reply Router keeps chat content in its source chat | accepted | `AGENTS.md`, v5 ADR-007 |
| ADR-12 | Public MIT core, private Plus, no required Cloud | accepted | `README.md:29-31`, v5 ADR-002, ADR-003 |
| ADR-13 | Read-only, app-scoped access on the owner's phone | accepted | `PHASE-00-PLAN.md §4, §10.3` |
| ADR-14 | Verified pre-migration backup under instance lock | accepted | `AGENTS.md`, v5 ADR-016, `src/db/db.cjs:820-888` |

## ADR-01: Pin exact upstream Baileys 7.2.0 with no local patch or fork

- **Status:** `proposed` (no-patch policy is already `accepted` and shipped in
  5.0.4 at commit `79e77df`; the `7.2.0` pin and lockfile remediation landed on
  branch `claude/hopeful-pascal-d0659b` at `04dac39` and await CI packaging
  gates and owner release approval).
- **Date:** 2026-12-09.
- **Context:** Main `009bbd9` pinned `@whiskeysockets/baileys` `7.0.2` with
  `libsignal@6.0.1` (GPL-3.0) and carried 2 high advisories (`GHSA-37g9-w4hg-h9qr`
  on hoisted `ws@8.21.3` blocked by `socket.io-adapter@2.5.8`'s `~8.21.0`).
  Phase 00 confirmed `scripts/patch-baileys-version.mjs`, repo `postinstall`
  hooks, and any fork are absent (`evidence/phase-00-A-baseline-deps.md §2`).
  Measured lockfile trials (`PHASE-00-PLAN.md §8.2`) showed `7.1.0`, `7.1.1`,
  and `7.2.0` all move `libsignal` to `7.0.1` (MIT) and all install
  `baileys-core@0.6.1`, while `7.2.0` drops the scoped wrapper and installs the
  smallest tree (332 locked packages vs 336/333).
- **Decision:** Pin exact `@whiskeysockets/baileys` `7.2.0` from npm with a
  committed `package-lock.json` written by npm 11.x, never mutate installed
  Baileys files during install/build/start, and clear `GHSA-37g9-w4hg-h9qr` in
  the same upgrade by moving `socket.io-adapter` to `2.5.9` and hoisted `ws` to
  `8.23.1`. Extend `src/auth/use-database-auth-state.js` (`clear`, `list`,
  `listIds`, `message-secret`) and enforce `fromMe` matching in `getMessage`
  (`src/config/baileys.config.js`).
- **Consequences:** Removes the GPL-3.0 `libsignal` dependency from shipped
  artifacts and clears the `ws` advisory (`npm audit` 0 vulnerabilities;
  `evidence/phase-01-migration-report.md:26`). `protococktail` uses a caret
  over a WhatsApp Web build revision (`^3.1057788672.0`), so reproducible builds
  rely on the committed lockfile integrity hash. Two new stream-error paths
  (`<conflict>` other than `replaced`, and `code="516"`) now map to 401 and
  clear credentials; `tests/session.test.mjs` pins Baileys' mapper.
- **Alternatives rejected:**
  - Stay on `7.0.2`: leaves GPL-3.0 `libsignal@6.0.1` bundled inside MIT SEA,
    Docker, and Android artifacts (`PHASE-00-PLAN.md §8.6`).
  - Pin `7.1.1` over `7.2.0`: withdrawn after lockfile measurement showed
    `7.1.1` still installs `baileys-core@0.6.1` plus a wrapper package and
    takes the same `libsignal@7.0.1` major (`PHASE-00-PLAN.md §8.2`).
  - Fork Baileys or reintroduce a `postinstall` version patch: forbidden by
    `ARCHITECTURE.md:19` and incompatible with Android `--ignore-scripts`
    staging (`evidence/phase-00-A-baseline-deps.md §2`).

## ADR-02: One authoritative session snapshot, additive over legacy `state`, with fenced readiness

- **Status:** `proposed`.
- **Date:** 2026-12-09.
- **Context:** Both QR and phone-code pairing transition to `S.WAITING_FOR_QR`
  (`src/core/session.js:872,1109`). `getState()` already publishes
  `pairingMethod` and `hasPairingCode`, but six consumers ignore them, so
  pairing-code users see "Waiting for you to scan the QR code" above their
  8-digit code (`PHASE-00-PLAN.md §2.2`, `evidence/phase-00-B-session-state.md
  §3.1`). Separately, `session.js:1138` emits `S.CONNECTED` before awaiting
  `handleConnectionOpen()` at `:1141`, reporting ready before permissions,
  owner metadata, backup activation, and schedules complete (`PHASE-00-PLAN.md
  §2.3`). Reordering without a post-await generation check opens a stale-open
  race (`evidence/phase-00-REVIEW-codex.md:25`). Baileys'
  `receivedPendingNotifications` marks an `offline` stanza, not general sync
  completion (`PHASE-00-PLAN.md §2.4`).
- **Decision:** Split Phase 02 into 02a (hold `S.CONNECTED` until post-open
  barriers succeed, re-check `#generation` and `#socket` after every await, and
  define explicit `onOpen` failure behavior) and 02b (keep all 12 `SESSION_STATES`
  values intact while deriving additive snapshot fields in `src/core/session.js`:
  `stage`, `transportConnected`, `runtimeReady`, `attemptId`, plus an optional
  per-generation offline-notification milestone). React and Android Kotlin
  render those backend fields rather than maintaining separate state machines.
  Guard `#requestPairingCode()` with generation/socket checks, clear QR/code on
  pause/retry/early unlink, and reset `#pairingIntent` on stop/logout.
- **Consequences:** Existing consumers of the 12 raw `state` strings keep
  working without a breaking migration (`evidence/phase-00-B-session-state.md
  §2.2, §7.3`). `android/host-boot.mjs` extends its pipe-delimited line with
  optional trailing non-secret fields. UI shows `"Initializing"` rather than
  invented sync percentages.
- **Alternatives rejected:**
  - Replace the 12 `SESSION_STATES` values with a brand-new 11-value `state`
    enum: high blast radius across 23 `#transition()` sites and 20+ consumers
    (`evidence/phase-00-B-session-state.md §2.2, §7.1`).
  - Minimal five-field consumer patch without backend `stage`/`runtimeReady`:
    rejected after codex review showed it cannot distinguish requesting vs
    awaiting a code or open transport vs operational runtime
    (`PHASE-00-PLAN.md §6`).
  - One-line move of `S.CONNECTED` below `await this.onOpen(...)`: rejected as
    a BLOCKER because it allows a dead socket to publish `connected` and leaves
    ordinary `onOpen` errors swallowed (`PHASE-00-PLAN.md §2.3`).
  - Treat `receivedPendingNotifications` as sync completion: rejected because
    it has no once-only or credential guard and Levix disables full history
    sync (`PHASE-00-PLAN.md §2.4`).

## ADR-03: Fail-closed reaction ingress repaired in place

- **Status:** `proposed` (base hardened pipeline is `accepted` under v5
  ADR-008; Phase 03 targeted repairs are `proposed`).
- **Date:** 2026-12-09.
- **Context:** Phase 00-C confirmed that existing reaction ingress enforces
  transport-key actor verification, live permission re-checks, bounded PN/LID
  alias expansion (max 4), 30 min TTL / 500 items / 8 MiB / 64 KiB-per-entry
  RAM lookup, durable dedupe claims, and account-epoch fencing
  (`evidence/phase-00-C-reaction-status.md §1.2`). Audit found two confirmed
  gaps: `#generation` is not re-checked on intake or before effects
  (`src/core/events.js:42-50`, `src/automation/engine.js:658-718`), and
  `observeReactions` does not classify a non-linked history reaction against a
  cached original (`src/automation/reactions.js:545-551`).
- **Decision:** Keep the existing reaction pipeline and repair confirmed gaps
  at the narrowest seam: enforce session-generation fencing before side
  effects, close the non-linked history-reaction gap, expose bounded non-PII
  diagnostic reason codes, and keep all fail-closed bounds intact.
- **Consequences:** Preserves at-most-once execution, zero message archiving,
  and all existing security regression tests while closing the two Phase 00-C
  gaps.
- **Alternatives rejected:**
  - Rewrite the reaction pipeline wholesale: violates `ROADMAP.md:5` and
    `prompts/03-reaction.md:3`.
  - Accept `append`/history events globally, enlarge TTL/caches globally, or
    archive all messages to recover missed originals: violates
    `ARCHITECTURE.md:60` and privacy boundaries.

## ADR-04: Shared semantic-phase progress reactions with pre-relay outbound-ID suppression

- **Status:** `proposed`.
- **Date:** 2026-12-09.
- **Context:** `src/utils/statusMessage.cjs` currently sends and edits live
  text progress messages across 17 production `createStatus` sites and 4 AI
  `update` sites (`evidence/phase-00-C-reaction-status.md §2.1`). Moving
  transient progress to WhatsApp reactions creates a command-loop risk if a
  bot-sent reaction echoes back as `fromMe: true` `notify` without being
  registered in `outboundIds`, because `src/automation/engine.js:210-223`
  treats an unregistered linked notify reaction as the owner
  (`PHASE-00-PLAN.md §2.5`). Two system sites (`!restart`, `!stopbot`) have no
  separate final text and are themselves the result; reaction-triggered
  commands carry a synthetic stanza key (`engine.js:418,429`).
- **Decision:** Retain `createStatus` / `update` / `finish` / `fail` / `remove`
  and pass explicit semantic phase IDs at the 19 progress call sites
  (`evidence/phase-00-C-reaction-status.md §2.4`). Send every progress reaction
  through `withOutboundSavers` (or call `rememberOutboundId` with the exact
  echo ID before relay), serialize/coalesce per target with operation
  ownership, clear the owned reaction on `finish`/`fail`/`remove`/timeout, and
  keep final text/media/error messages intact. Keep `!restart` and `!stopbot`
  as text, keep `fail` cards as text, keep parameterized AI tool `describe`
  lines behind an explicit setting, and omit progress (with no text fallback)
  when no valid same-chat trigger message exists or `outboundIds` is saturated.
- **Consequences:** Eliminates transient progress message spam without breaking
  owner phone reactions, `reply_hide_progress`, Plus `hideProgress`, or
  localized error cards. Phase 04 must explicitly test outbound-ID saturation,
  synthetic reaction-command keys, and interaction with the shared
  `reaction_state` actor/target ledger (`PHASE-00-PLAN.md §2.5`).
- **Alternatives rejected:**
  - Drop all `fromMe: true` reactions at `src/automation/reactions.js:149`:
    breaks genuine owner reactions from the linked phone
    (`tests/reaction-commands.test.mjs:484-500`).
  - Parse localized status strings back into emojis: brittle across four
    locales and forbidden by `ARCHITECTURE.md:64`.
  - Fall back to text progress messages when a reaction fails: reintroduces
    progress spam (`ARCHITECTURE.md:74`).

## ADR-05: Reliability-first, measured Android power optimization

- **Status:** `proposed`.
- **Date:** 2026-12-09.
- **Context:** Audit D confirmed one lifetime `PARTIAL_WAKE_LOCK`
  (`net.leviro.levix:host`, no timeout, released on `teardown()`), a 30 s host
  heartbeat that reposts the foreground notification on every beat, 5 idle
  repeaters with no socket (7 with a socket), overlapping 2 s / 1.5 s panel
  polls, and uncapped `host.log` and `combined.log`
  (`evidence/phase-00-D-power-ui.md §1.1-1.5`). The real-device baseline on 5.0.4
  17 h 24 m (`0.16%` of one core), `3.1 MB/day` mobile data, `29 MB` USS, and
  `833` notification posts (`49/h`, `57.8 s` wake time) with zero app-owned
  wake-lock attribution (`evidence/phase-01-device-baseline.md`). Controlled
  8 h / 24 h idle energy runs remain `BLOCKED` without a dedicated QA phone.
- **Decision:** Downgrade Phase 05 to inventory, low-risk idle-work fixes
  (deduplicating unchanged heartbeat notifications, stopping overlapping/hidden
  panel polls, capping `host.log`, reducing unnecessary 5 s public-core polls),
  and the measurement protocol in `RESOURCE-GATES.md`. Do not remove or weaken
  `PARTIAL_WAKE_LOCK` or claim idle battery percentage reductions until
  controlled dedicated-device measurements exist.
- **Consequences:** Protects screen-off message delivery, scheduled jobs, and
  reconnect reliability while reducing avoidable notification wake-ups and disk
  growth. No speculative three-mode power UI is added.
- **Alternatives rejected:**
  - Remove `PARTIAL_WAKE_LOCK` based on static code reading alone: forbidden by
    `ARCHITECTURE.md:78` and risks Doze freeze stalling the 5 s reconnect timer.
  - Disable Doze globally or add Redis/Mongo/WorkManager rewrites: violates
    `ARCHITECTURE.md:78`.

## ADR-06: UI as an acceptance criterion on existing design tokens

- **Status:** `proposed`.
- **Date:** 2026-12-09.
- **Context:** Audit D found four ADR-06 deviations on the Connection screen
  (Unlink hidden in overflow, QR wording during pairing-code flow, no
  synchronizing/initializing state, refresh/reconnect missing outside
  `connected`), one hardcoded English alt string (`ConnectionView.tsx:529`),
  one hand-rolled status box (`ConnectionView.tsx:313-320`), and three Android
  surfaces displaying raw `whatsAppReason` / `e.message` / unknown state tokens
  (`evidence/phase-00-D-power-ui.md §2.1, §2.3, §2.4`). Catalog parity across
  `en`, `ar`, `pt-BR`, and `es-419` is complete (0 missing keys).
- **Decision:** Repair those observed defects using existing Levix design
  tokens and shared primitives (`frontend/src/components/ui`, `@color/levix_*`),
  expose labeled Unlink outside the overflow menu with its destructive
  confirmation dialog intact, place contextual refresh/reconnect in the
  existing control cluster, replace raw Android error strings with localized
  resources, and require redacted before/after screenshots across locales,
  themes, and viewports (`320`, `360`, `412`, `1100x900`).
- **Consequences:** Avoids cosmetic redesign churn while ensuring visual proof
  across LTR/RTL and narrow screens. Native device screenshots stay `BLOCKED`
  until a QA device or emulator pass runs.
- **Alternatives rejected:**
  - Full visual redesign or new UI component library: violates
    `ARCHITECTURE.md:82` and `prompts/06-uiux.md:3`.
  - Code-diff-only UI sign-off without screenshots: forbidden by
    `ARCHITECTURE.md:82`.

## ADR-07: Keep `libsignal` unforked on upstream MIT 7.0.1 and enforce log redaction in Levix

- **Status:** `proposed` (implemented on branch `claude/hopeful-pascal-d0659b`
  at `04dac39` and `d50c0ab`; awaits owner release sign-off).
- **Date:** 2026-12-09.
- **Context:** Every Baileys `7.1.x` and `7.2.0` candidate bumps `libsignal`
  from `6.0.1` (GPL-3.0) to `7.0.1` (MIT), removing `SessionRecord` and its
  `nodejs.util.inspect.custom` hook (`evidence/phase-01-baileys-trials.md`).
  Upstream libsignal 7.x does not log operations to the console, whereas 6.x
  did; however, plain session rows in 7.x contain `Uint8Array` and byte arrays
  that Levix's `debugLog.cjs` sanitizer previously did not redact (`Buffer`-only
  check, and `SECRET_KEY_PATTERN` missed `privkey`, `rootkey`, `chainkey`, and
  `ratchet`).
- **Decision:** Consume upstream unforked `libsignal@7.0.1` (MIT) via Baileys
  `7.2.0`, keep `SignalOptions.sessionFormat` at `"legacy"` for bidirectional
  `6.x <-> 7.x` session readability, harden `src/diagnostics/debugLog.cjs` to
  redact all typed-array views, >=16-byte numeric arrays, and Signal key names,
  replace the 6.x `SessionRecord` test with
  `tests/signal-session-privacy.test.mjs`, and add
  `tests/dependency-licences.test.mjs` to enforce the MIT/copyleft boundary.
- **Consequences:** Removes the only linked GPL-3.0 library from MIT Levix
  artifacts without carrying a custom crypto fork, preserves existing pairings
  across upgrade and rollback, and keeps secret-redaction coverage enforced in
  CI (`evidence/phase-01-migration-report.md:28,31,74-95`).
- **Alternatives rejected:**
  - Fork `libsignal` to re-add `SessionRecord.util.inspect`: creates an
    unvetted crypto maintenance burden (`ARCHITECTURE.md:19`).
  - Delete `tests/signal-session-inspect.test.mjs` without replacing the
    privacy guarantee: weakens security regression coverage
    (`QUALITY-GATES.md:7`).
  - Remain on `libsignal@6.0.1`: keeps GPL-3.0 code inside MIT-distributed
    artifacts (`PHASE-00-PLAN.md §8.6`).

## ADR-08: Node.js 24 only for every official build

- **Status:** `accepted` (owner locked decision 2026-10-30, carried forward
  from `docs/plans/v5/DECISIONS.md` ADR-001 and `AGENTS.md`).
- **Date:** 2026-10-30 (reaffirmed for v5.1.0 on 2026-12-09).
- **Context:** `.node-version` pins `24.22.2` for CI, release jobs, SEA
  binaries, and Docker; Android `libnode.so` is pinned at `24.22.1` in
  `android/scripts/termux-packages.lock` (`evidence/phase-00-A-baseline-deps.md
  §5.10`). Baileys `7.2.0` declares `node >=20.0.0`, which satisfies Node 24
  (`PHASE-00-PLAN.md §8.1`).
- **Decision:** Every official v5.1.0 build, CI job, SEA binary, Docker image,
  and Android runtime stays on Node.js 24 (`package.json` `engines` `>=24 <25`).
  Self-hosted operators on Node 25+ receive an unsupported-version warning and
  may proceed; below Node 24 the CLI refuses to start. Lockfile edits must use
  npm 11.x (bundled with Node 24), never npm 9.2.0 (`PHASE-00-PLAN.md §10.1`).
- **Consequences:** `tests/node-version-policy.test.mjs` and Gradle runtime
  checks block silent drift to Node 26. Workstation runs on Node `v24.19.0`
  and npm `9.2.0` must stage npm 11.x or defer final artifact builds to CI.
- **Alternatives rejected:**
  - Upgrade official artifacts to Node 26: forbidden by v5 ADR-001 and
    `AGENTS.md`.
  - Allow npm `9.2.0` to rewrite `package-lock.json`: strips 60 `libc` fields
    from the lockfile (`PHASE-00-PLAN.md §10.1`).

## ADR-09: Close code 405 stays terminal while preserving credentials

- **Status:** `accepted` (shipped repository policy in `AGENTS.md` and
  `src/core/connection.js:82-94`; erroneous gate text in `QUALITY-GATES.md:13`
  corrected on 2026-12-09 per `PHASE-00-PLAN.md §11.1`).
- **Date:** 2026-12-09.
- **Context:** `classifyDisconnect(405)` returns `{ terminal: true, loggedOut:
  false, restartRequired: false, reason: "connection_failure" }`, leaving
  `baileys_auth` untouched while transitioning to `S.DISCONNECTED` with manual
  Start and Unlink available (`evidence/phase-00-A-baseline-deps.md §4.1`).
  An earlier draft of `QUALITY-GATES.md:13` misdescribed 405 as "retryable".
- **Decision:** Keep 405 terminal with credentials preserved and no automatic
  retry hammering. Correct `QUALITY-GATES.md:13` rather than altering code
  policy, and verify that Baileys `7.2.0`'s stream-error remapping preserves
  this behavior (`tests/session.test.mjs`).
- **Consequences:** Operators do not lose WhatsApp pairings when WhatsApp
  rejects a stale protocol version with 405, and Levix does not hammer the
  server in a reconnect loop.
- **Alternatives rejected:**
  - Make 405 auto-retry on the 5-attempt ladder: contradicts
    `src/core/connection.js:50-57` and hammers a server-side refusal.
  - Treat 405 as `loggedOut` and wipe credentials: forces unnecessary re-pairing
    (`evidence/phase-00-A-baseline-deps.md §4.1`).

## ADR-10: `WhatsAppSession` remains the sole reconnect owner

- **Status:** `accepted` (authoritative repository rule in `AGENTS.md`;
  verified preserved under Baileys `7.2.0` in
  `evidence/phase-01-migration-report.md:100-102`).
- **Date:** 2026-12-09.
- **Context:** Baileys `7.1.0` introduced an opt-in connection lifecycle behind
  `autoConnect: false` with its own automatic reconnection
  (`evidence/phase-01-baileys-trials.md §7`). `AGENTS.md` designates
  to create or destroy a Baileys socket, enforcing the Terms consent gate at
  `#open()`, generation numbers, and the staged 5/10/15/20/25 s linear backoff
  ladder. Six weeks of real-device logs confirmed 791 reconnects and 755
  recoveries on that ladder (`evidence/phase-01-device-baseline.md:96-123`).
- **Decision:** Keep `src/core/session.js` as the sole reconnect owner. Do not
  enable Baileys' `autoConnect: false` reconnect loop in parallel; if a future
  Baileys release flips `autoConnect` default, pass `reconnect: false`
  explicitly so two reconnect owners are never live simultaneously.
- **Consequences:** Preserves consent enforcement on every `#open()`, linear
  backoff, single-socket generation fencing, and deterministic retry exhaustion.
- **Alternatives rejected:**
  - Run Baileys' reconnect loop alongside `WhatsAppSession`: creates competing
    timers, duplicate sockets, and consent-gate bypass risk (`PHASE-00-PLAN.md
    §8.6 item 6`).
  - Hand reconnect ownership to Baileys in Phase 01: would bypass the Terms
    gate in `#open()` (v5 ADR-006) and rewrite `session.js` mid-upgrade.

## ADR-11: Reply Router keeps chat content in its source chat by default

- **Status:** `accepted` (owner locked decision 2026-10-30, carried forward
  from `docs/plans/v5/DECISIONS.md` ADR-007 and `AGENTS.md`).
- **Date:** 2026-10-30 (reaffirmed for v5.1.0 on 2026-12-09).
- **Context:** Reaction automation (Phase 03) and progress reactions (Phase 04)
  act on messages inside group and private chats. A misrouted reply or
  progress reaction on a quoted third-party message could expose group content
  outside its audience.
- **Decision:** Every v5.1.0 reply and progress reaction stays in the source
  chat by default. Sending a group's or private chat's content to another chat
  requires backend verification that the destination is authorized for the real
  sender (`src/messaging/router.cjs`). If authorization fails, fail closed and
  never fall back to a group. Progress reactions target only the invoking
  command message key in the same chat, never a quoted third-party message
  (`ARCHITECTURE.md:64`).
- **Consequences:** Reaction commands and progress reactions keep existing
  routing tests (`tests/reaction-routing.test.mjs`) as non-negotiable gates.
- **Alternatives rejected:**
  - Fall back to the source group when a private destination fails: leaks
    private replies to the group (`AGENTS.md`).
  - React to a quoted audio/image message from another sender when invoking
    `!stt` or `!sticker`: breaks same-trigger attribution
    (`prompts/04-progress.md:5`).

## ADR-12: Public MIT core, private optional Plus, no required Cloud, and fixed scope exclusions

- **Status:** `accepted` (owner constraints in `README.md:29-31`, `ROADMAP.md:15`,
  `PHASE-00-PLAN.md §9`, and `docs/plans/v5/DECISIONS.md` ADR-002 and ADR-003).
- **Date:** 2026-12-09.
- **Context:** Levix ships public MIT Core across npm, SEA, Docker, and Android
  while `levix-plus` remains private and optional. Future roadmap items (5.2
  media/Relay, 5.3 extensions/history, 6.0 managed AI, Cloud) are documented in
  `ROADMAP.md` but excluded from 5.1.0.
- **Decision:** Keep Core MIT, self-hosted, offline-capable, and buildable and
  testable with zero private code or credentials. Exclude campaigns, public
  WhatsApp APIs, webhooks, WhatsApp-Telegram bridges, downloaded executable
  code, new environment variables, and message archiving beyond the existing
  opt-in auto-delete copy. Enforce public-artifact boundaries with
  `npm run scan:public` on every shipping target.
- **Consequences:** No v5.1.0 progress, session, or reaction fix may introduce
  a Plus paywall or require Levix Cloud (`ARCHITECTURE.md:74`).
- **Alternatives rejected:**
  - Gate progress reactions or stability fixes behind Plus: forbidden by
    `ARCHITECTURE.md:74`.
  - Pull Cloud provisioning or P1/P2 features into 5.1.0: violates
    `ROADMAP.md:15`.

## ADR-13: Read-only, app-scoped access on the owner's personal phone

- **Status:** `accepted` (confirmed by owner 2026-12-09, `PHASE-00-PLAN.md §4,
  §10.3`, `evidence/phase-01-device-baseline.md:3-5`).
- **Date:** 2026-12-09.
- **Context:** The OPPO `RMX3636` connected to the workstation is the owner's
  everyday phone with a live WhatsApp pairing, not a dedicated QA handset.
  `AGENTS.md` and `QUALITY-GATES.md:26` forbid altering battery policy or using
  production accounts for live tests.
- **Decision:** Permit only read-only, package-scoped adb commands targeting
  `net.leviro.levix` (`dumpsys batterystats --charged net.leviro.levix`,
  `dumpsys power` filtered to `net.leviro.levix`, `dumpsys meminfo`, `ps`, and
  Levix's own `host.log`). Forbid reading `com.whatsapp`, secrets, message
  content, broad `logcat`, `batterystats --reset`, `deviceidle force-idle`,
  battery-optimization changes, or unapproved APK downgrades. Keep 8 h and 24 h
  controlled idle energy gates `BLOCKED` until a dedicated QA device exists.
- **Consequences:** Enabled capturing the real-device 5.0.4 resource baseline
  (`evidence/phase-01-device-baseline.md`) without risking the owner's phone or
  WhatsApp pairing, while honestly gating controlled energy comparisons.
- **Alternatives rejected:**
  - Run `batterystats --reset` and `deviceidle force-idle` on the personal
    phone: violates `QUALITY-GATES.md:26` and alters daily-driver policy.
  - Fabricate or extrapolate energy numbers without device data: violates
    `AGENTS.md` evidence rules.

## ADR-14: Verified pre-migration backup under single-instance lock

- **Status:** `accepted` (owner decisions 2026-10-30/31, carried forward from
  `docs/plans/v5/DECISIONS.md` ADR-016, `AGENTS.md`, and `src/db/db.cjs:820-888`).
- **Date:** 2026-10-31 (reaffirmed for v5.1.0 on 2026-12-09).
- **Context:** v5.1.0 must upgrade v4.9.x and v5.0.x installs in place without
  losing pairing credentials, settings, reactions, or schedules
  (`QUALITY-GATES.md:20,30`).
- **Decision:** No SQLite schema migration may run until Levix holds the
  single-instance lock (`levix.lock.db`) and `makePreMigrationCopy()` has
  written a secret-free `.part` copy under `<data>/backups/pre-migration/`,
  verified it (`PRAGMA integrity_check`, `user_version`, row counts, no secret
  rows), fsynced, and atomically renamed it (`src/db/db.cjs:820-888`). All
  pending schema steps execute inside one `BEGIN IMMEDIATE` transaction.
  Release candidates require a recorded rollback artifact and verified restore
  procedure per shipping target (`QUALITY-GATES.md`).
- **Consequences:** A failed migration rolls back atomically with the database
  at its prior `user_version`, and a post-migration rollback always has a
  verified secret-free database snapshot plus prior-version binaries.
- **Alternatives rejected:**
  - Run schema migrations before backup or without the instance lock: risks
    concurrent corruption and unrecoverable upgrades (`AGENTS.md`).
  - Include secret tables (`baileys_auth`, `qr_codes`, panel password hash,
    recovery email, API keys) in unencrypted pre-migration copies: forbidden by
    v5 ADR-016 (`src/db/copy.cjs:6`).
