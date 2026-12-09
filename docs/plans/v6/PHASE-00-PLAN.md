# Phase 00 — baseline audit and approved implementation plan

Release line: **5.1.0** (the pack's own name). Directory: `docs/plans/v6/`, as the
owner created it. Every pack reference to `docs/plans/v5.1/` means this directory.

- Base SHA: `009bbd9c508505b73da689b304944e62f15862b5` (main, 2026-12-06)
- Working branch: `claude/hopeful-pascal-d0659b`
- Date: 2026-12-09
- Platform: Linux workstation, Node `v24.19.0`, npm `9.2.0`; `.node-version` pins `24.22.2`
- Status: audit complete for items 1 to 5 and 7; item 6 partial, device measurement BLOCKED

Evidence files, each produced by a separate delegated auditor and verified by the
orchestrator against the tree:

| Report | Covers | Implementer | Status |
|---|---|---|---|
| `evidence/phase-00-A-baseline-deps.md` | items 1, 2 | opencode `seaglass-alpha-free` | complete, 1182 lines |
| `evidence/phase-00-B-session-state.md` | item 3 | agy, effort high | complete |
| `evidence/phase-00-C-reaction-status.md` | items 4, 5 | grok | complete |
| `evidence/phase-00-D-power-ui.md` | items 6, 7 | grok | see file |

## 1. What changed since the pack was written

The pack is three days old and two of its load-bearing facts have moved.

| Pack statement | Reality on 2026-12-09 | Source |
|---|---|---|
| npm latest is `7.1.0`, observed 2026-12-06 | latest is **`7.2.0`**, published `2026-12-09T01:36:55Z`, about two hours before this audit | `npm view @whiskeysockets/baileys dist-tags` |
| `7.1.0` is the upgrade candidate | `7.1.0` (12-05), `7.1.1` (12-07) and `7.2.0` (12-09) all exist | `npm view … time` |
| sync completion may not be observable | Baileys 7.0.2 already emits `receivedPendingNotifications` | `node_modules/@whiskeysockets/baileys/lib/Socket/socket.js:876` |

The release cadence is roughly one Baileys release every 36 hours. Phase 01 must
re-check `dist-tags` at the moment it pins, not reuse this number.

## 2. Confirmed findings

### 2.1 The patch is already gone (CONFIRMED)

`scripts/patch-baileys-version.mjs` does not exist. `package.json` declares no
`postinstall`, `preinstall` or `prepare`. No `patch-package`, no
`patchedDependencies`, no `.patch` or `.diff`, no vendored or forked Baileys, no
`.gitmodules`. `package.json:64-70` lists `@whiskeysockets/baileys` under
`allowScripts`, which permits the dependency's **own** install script; it is not
Levix patching anything.

Residue to clean in Phase 01, documentation only:

- `CHANGELOG.md:11` still describes the patch script as current behaviour. Stale.
- `CHANGELOG.md:10` is 5.0.3 wording contradicted by `CHANGELOG.md:6`.
- `frontend/src/views/plus/plusUiLogic.ts:401` carries a placeholder
  `baileysVersion: "7.0.0"` that no longer matches the pin.

Levix supplies no WhatsApp Web version to the socket. `getBaileysConfig()`
returns no `version` field (`src/config/baileys.config.js:43-72`) and
`makeWASocket({ auth: state, ...config })` passes none (`src/core/socket.js:212-230`).
The bundled Baileys constant is what is used. `src/commands/status.cjs:166-172`
reads the Baileys **library** version, not the WhatsApp Web version.

### 2.2 The pairing label bug has five causes, not one (CONFIRMED)

Both link methods land in the same state. `src/core/session.js:872` (QR) and
`src/core/session.js:1109` (pairing code) both transition to
`S.WAITING_FOR_QR`. The snapshot already carries the answer:
`session.js:423` publishes `pairingMethod` and `session.js:422` publishes
`hasPairingCode`. Every consumer ignores both.

| # | Layer | File:line | Defect |
|---|---|---|---|
| 1 | backend | `src/core/session.js:219-227` | `legacyStatus()` checks only `hasQr`, so a code session reports `"Connecting"` after the code is issued |
| 2 | frontend state | `frontend/src/utils/accountCardState.ts:143-151` | `case "waiting_for_qr"` returns `accountCardWaitingQr` unconditionally |
| 3 | frontend types | `frontend/src/types/index.ts:27-51` | `SessionStatus` never declares `pairingMethod`, so no component can read it |
| 4 | frontend socket | `frontend/src/hooks/useSocket.ts:78-82` | `handlePairingCode` hardcodes `state: "waiting_for_qr"` and sets no method |
| 5 | frontend view | `frontend/src/views/ConnectionView.tsx:295-303` | falls through to `t("sessionOffline")` while pairing is active |
| 6 | Android bridge | `android/host-boot.mjs:81` | drops `pairingMethod`, `hasPairingCode`, `hasQr` and `reason` before Kotlin sees them |

The user reads "Waiting for you to scan the QR code" directly above their
8-digit pairing code. All four locales carry that QR-specific string
(`i18n/*/dashboard.json:1847`). Android does not print QR wording, but
`HomePresentation.kt:37` collapses every pairing substate into one generic
"Pairing Needed".

### 2.3 "Connected" is emitted before the account works (CONFIRMED)

`src/core/session.js:1138` transitions to `S.CONNECTED`. The await of
`this.onOpen(...)` is on the **next line**, `session.js:1141`. Everything that
`handleConnectionOpen()` does (`src/core/connection.js:176-217`) therefore runs
after the panel, the Android home screen and the notification all say ready:
backup activation, owner metadata, the owner and admin permission rosters,
`primePermissions()`, arming scheduled jobs, and `groupFetchAllParticipating()`.

Two consequences. Commands arriving in that window run against unprimed
permission helpers, which return `false` (`src/utils/permissions.cjs:10-12,35`).
And if `activatePendingIfMatching` throws `ACTIVATION_UNSAFE`
(`session.js:1143-1147`), the UI already flashed `connected` before reverting
to `error`.

This is a one-line ordering defect with a real user-visible effect. It is the
cheapest fix in the whole release.

### 2.4 A readiness signal already exists and Levix throws it away (CONFIRMED)

Baileys 7.0.2 declares `receivedPendingNotifications?: boolean` on
`ConnectionState` (`lib/Types/State.d.ts:27`) and emits
`connection.update` with it set true at `lib/Socket/socket.js:876`. It also runs
a four-stage `SyncState` enum (`lib/Types/State.d.ts:3-12`):
`Connecting` → `AwaitingInitialSync` → `Syncing` → `Online`.

`src/core/session.js:1045` destructures `{ connection, lastDisconnect, qr, isNewLogin }`
and nothing else. `grep -rn receivedPendingNotifications src/ frontend/src android/ tests/`
returns nothing. ADR-02's worry that sync completion is unobservable is wrong
for this version: the signal is there and unused.

### 2.5 A bot-sent progress reaction will not loop, if it is registered (CONFIRMED)

`src/core/socket.js:160-164` assigns `messageId` and calls `rememberOutboundId`
before awaiting the relay. `src/automation/reactions.js:130` returns null when
`isOutboundId(key.id)`, and that check runs on the reaction stanza key
(`reactions.js:464`). Baileys honors the supplied id:
`lib/Utils/messages.js:608` sets `key.id = options?.messageId || generateMessageIDV2()`,
on the same `generateWAMessage` path a reaction takes.

The failure mode is precise. A `fromMe: true` reaction whose stanza was noted
`notify` and whose id is **not** in `outboundIds` is accepted
(`tests/reaction-provenance.test.mjs:319-337`), and `src/automation/engine.js:210-223`
then treats the actor as the owner. A rule matching the progress emoji would run
against the user's own command message.

`fromMe` is the wrong filter and must not be added at
`src/automation/reactions.js:149`: the linked phone and the bot share one
identity, so a blanket drop would reject genuine owner reactions
(`tests/reaction-commands.test.mjs:484-500`).

Phase 04's hard requirement: send every progress reaction through
`withOutboundSavers`, or call `rememberOutboundId` with the exact id the echo
will carry, **before** relay.

One residual risk. `src/utils/recentMessageCache.esm.js:139-141` refuses a new id
when the store is full and sets `saturatedUntil` for one outbound TTL (1 hour,
`recentMessageCache.esm.js:26,50`). Reaction freshness is 30 minutes
(`reactions.js:17`). Under saturation `messageKey` returns null and the send
still proceeds (`socket.js:158-159`), so progress reactions degrade closed.
Phase 04 must test the saturated path explicitly.

### 2.6 Status call sites

17 production `createStatus` call sites. Full classification with phase, trigger
key, final deliverable, error path, `reply_hide_progress` and Plus behaviour is
in `evidence/phase-00-C-reaction-status.md` §2.1, and the sites an emoji cannot
represent are in §2.2.

## 3. Test baseline

**NOT RUN — interrupted.** `npm test` (`node tests/run.mjs`, 182 test files) ran
against the 7.0.2 pin and was terminated by the session ending on a power cut
(SIGTERM, exit 143). No pass or fail count was captured. The pre-install run in
`evidence/phase-00-A-baseline-deps.md` §6 failed at `Cannot find module 'pino'`,
which the install has since resolved. Re-run this first on resume; it needs more
than 4 minutes.

`npm install` completed clean at the 7.0.2 pin: 280 packages, 281 audited, 17s,
exit 0, **2 high severity advisories** (`npm audit` detail owed in Phase 01).
Installed Baileys version verified as `7.0.2`.

## 4. The device constraint

The Android device attached to this workstation is the owner's everyday phone,
not a dedicated QA device. Confirmed by the owner on 2026-12-09.

This is binding on Phase 00 item 6 and on Phase 05.

- Permitted over adb: battery statistics scoped to Levix's own package, Levix's
  own wake-lock tag, app-scoped `meminfo` and `cpuinfo`.
- Forbidden: any read of `com.whatsapp` data, any secret, any message content,
  broad `logcat`, and every command that changes device policy
  (`batterystats --reset`, `deviceidle force-idle`, battery-optimization
  allowlisting).
- Consequence: the 8h and 24h idle energy gates in `QUALITY-GATES.md` are
  **BLOCKED** until a dedicated device exists. No adb command has been run.

`AGENTS.md` and `QUALITY-GATES.md` already forbid altering battery policy on an
everyday phone. The device being personal makes read-only, app-scoped access the
only safe mode, and makes the headline energy comparison undeliverable for now.

## 5. Revised phase order

The audit changes the dependency graph the roadmap proposed.

| Phase | Change from the roadmap | Reason |
|---|---|---|
| 01 Baileys | unchanged, but re-pin against live `dist-tags` | three releases landed since the pack |
| 02 Session | **split**: 02a the one-line ordering fix, 02b the presentation contract | 02a is `session.js:1138` vs `:1141`, independently shippable |
| 03 Reaction | unchanged | |
| 04 Progress | unchanged, with the outbound-registration requirement from §2.5 as a gate | |
| 05 Power | **downgraded to inventory plus protocol** | no QA device; energy gate BLOCKED |
| 06 UI | unchanged | |
| 07 QA | unchanged | |

02a is worth pulling forward. It is one statement reorder, it removes a false
ready signal on three surfaces, and it does not touch the state enum that 02b
will extend.

## 6. Phase 02 recommendation: extend, do not replace

ADR-02 proposes a new `LinkStage` enum with eleven values. The audit found 23
`#transition()` call sites and a wide consumer set across the panel, the
dashboard API, Android Kotlin and the host bridge
(`evidence/phase-00-B-session-state.md` §2.2).

Recommended instead: keep `state` exactly as it is, and extend the published
snapshot additively, because `pairingMethod` and `hasPairingCode` are already
in it and every bug in §2.2 is a consumer ignoring fields that exist. The
migration is then a frontend and bridge change, not a state-machine rewrite.

Minimum additive set:

- surface `receivedPendingNotifications` from `session.js:1045` into the snapshot
- declare `pairingMethod` and `pairingPhone` on `frontend/src/types/index.ts`
- branch `accountCardState.ts:143-151` on `pairingMethod`
- stop dropping the four fields at `android/host-boot.mjs:81`
- add pairing-code status keys to all four locales

## 7. Blocking prerequisites

| # | Prerequisite | Blocks | State |
|---|---|---|---|
| 1 | dedicated Android QA device | Phase 05 energy gates, Phase 06 device screenshots | **MISSING** |
| 2 | authorized dedicated WhatsApp test account | Phase 01 pairing/reconnect/logout gates, Phase 03 live reaction gates | **MISSING** |
| 3 | `npm audit` resolution for the 2 high advisories | Phase 07 release decision | open |
| 4 | owner decision on the Baileys target version | Phase 01 | see §8 |
| 5 | Android SDK 36, NDK, Java 17, Gradle 8.11.1, staged `libnode.so` | Phase 01 Android build gate | unverified |
| 6 | Docker daemon | `validate:docker` | unverified |

## 8. Phase 01 version decision, for the owner

Three candidates. The release cadence is fast enough that this choice is a real
risk tradeoff, not a formality.

| Version | Published | Age at audit | Transitive churn |
|---|---|---|---|
| `7.1.0` | 2026-12-05 22:22Z | 3 days | to be measured |
| `7.1.1` | 2026-12-07 00:57Z | 2 days | to be measured |
| `7.2.0` | 2026-12-09 01:36Z | **2 hours** | `libsignal` ^6 to ^7.0.1, adds `baileys-core`, `protococktail` |

`7.2.0` replaces the Signal implementation and introduces two new transitive
dependencies. That is the largest review surface of the three, on the youngest
artifact, in the part of the stack that holds the pairing credentials.

ADR-01 says the latest is a candidate and not proof of compatibility. The audit
recommendation is to pin the newest release that passes the full suite, tested
in ascending order, and to treat `7.2.0` as deferred unless it passes cleanly
and the owner accepts a two-day-old `libsignal` major bump.

## 9. Out of scope, recorded

No Cloud work. No campaigns, public WhatsApp API, webhooks or Telegram. No
version bump, tag, merge, publish or Play upload. No new environment variable.
No message archiving beyond the existing opt-in auto-delete copy.

## 10. Session interruption, 2026-12-09

Work stopped on a mains power cut. State at that moment:

- Phase 00 items 1 to 5 and the session trace: complete, in the three evidence files.
- Item 6 and 7 (`evidence/phase-00-D-power-ui.md`): the first delegate run failed
  (opencode `tidepool-alpha-free`, exit 1, no output). The grok rerun was killed
  mid-run. **No D report exists.** Rerun it first on resume.
- `npm install` succeeded at the 7.0.2 pin and `node_modules/` (405 MB) is present
  and gitignored. No dependency was changed.
- `npm test` was terminated with no count. No gate result may be claimed.
- Phase 01: **not started.** No `package.json` or lockfile edit was made.
- No adb command was ever run against the owner's phone.

Resume order: rerun audit D, run `npm test` for the 7.0.2 baseline, run
`npm audit` for the two high advisories, then re-check `npm view
@whiskeysockets/baileys dist-tags` before pinning anything in Phase 01.

### 10.1 Toolchain blocker found on the way out

`npm install` with the workstation's npm `9.2.0` rewrote `package-lock.json`,
deleting 60 lines of `libc` fields that a newer npm had written. The change was
reverted; the lockfile is untouched in this commit.

Phase 01 must not regenerate the lockfile with npm `9.2.0`. Use the npm bundled
with the pinned Node `24.22.2` (npm 11.x). Add this to prerequisite 5 in §7.
