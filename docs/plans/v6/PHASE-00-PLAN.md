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

The pack is three days old and three of its load-bearing facts have moved.
Registry facts below were observed at 2026-12-09 12:16Z with npm `11.21.3`.

| Pack statement | Reality at 12:16Z on 2026-12-09 | Source |
|---|---|---|
| npm latest is `7.1.0`, observed 2026-12-06 | latest is **`7.2.0`**, published `2026-12-09T01:36:55Z`, 10 h 40 min earlier | `npm view @whiskeysockets/baileys dist-tags` |
| `7.1.0` is the upgrade candidate | `7.1.0` (12-05), `7.1.1` (12-07) and `7.2.0` (12-09) all exist | `npm view … time` |
| sync completion may not be observable | Baileys 7.0.2 emits `receivedPendingNotifications`, though it reports offline notifications and not sync completion (§2.4) | `node_modules/@whiskeysockets/baileys/lib/Socket/socket.js:857,876` |

Six 7.x releases shipped in nine days: `7.0.0` 12-01, `7.0.1` 12-03, `7.0.2`
12-04, `7.1.0` 12-05, `7.1.1` 12-07, `7.2.0` 12-09. That is one release every
1.6 days on average, and the gaps run from 1 to 2 days. Phase 01 must re-check
`dist-tags` at the moment it pins, not reuse this number.

## 2. Confirmed findings

### 2.1 The patch is already gone (CONFIRMED)

`scripts/patch-baileys-version.mjs` does not exist. `package.json` declares no
`postinstall`, `preinstall` or `prepare`. No `patch-package`, no
`patchedDependencies`, no `.patch` or `.diff`, no vendored or forked Baileys, no
`.gitmodules`. `package.json:64-70` lists `@whiskeysockets/baileys` under
`allowScripts`, which permits the dependency's **own** install script; it is not
Levix patching anything.

**Correction, 2026-12-09.** An earlier draft of this section called
`CHANGELOG.md:10-11` stale and proposed editing it. That was wrong. Those two
lines sit under the `## 5.0.3` heading at `CHANGELOG.md:8` and describe what
5.0.3 did; `CHANGELOG.md:6`, under `## 5.0.4` at `CHANGELOG.md:3`, already
states that installation no longer patches Baileys. The changelog is a history
and is correct. **Leave it alone.** Found by the codex review, §11.

One residue remains, and it is sample data rather than a defect:
`frontend/src/views/plus/plusUiLogic.ts:393,401` carries a placeholder
`baileysVersion: "7.0.0"`. It is never read from the installed package. Decide
in Phase 06 whether a sample is worth refreshing; it is not Phase 01 work.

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

**The fix is not a one-line reorder. BLOCKER, found by the codex review (§11).**

Moving the transition below the await opens a stale-open race. The generation
check runs once, before the handler body (`session.js:1041`); the listeners
themselves are asynchronous, and a close increments the generation
(`session.js:1161`, `src/core/events.js:79`). A stop, unlink or close that lands
while `onOpen` is in flight would therefore let the continuation publish
`connected` for a socket that is already dead.

The transition is also not inert: it publishes a snapshot synchronously and
changes busy and connected behaviour (`session.js:1541`, `session.js:397`).

And ordinary `onOpen` failures are swallowed and logged (`session.js:1149`), so
a reorder on its own would still report ready after initialization failed.

Phase 02a therefore owes three things, not one statement move:

1. a generation and socket fence re-checked after every await inside `onOpen`,
   so only the current socket may publish readiness
2. a stated behaviour for an `onOpen` failure, in place of the current swallow
3. tests that close, stop and unlink during each await

That is still worth doing early, and still independent of the state enum. It is
no longer "the cheapest fix in the release".

### 2.4 A readiness signal already exists and Levix throws it away (CONFIRMED)

Baileys 7.0.2 declares `receivedPendingNotifications?: boolean` on
`ConnectionState` (`lib/Types/State.d.ts:27`) and emits
`connection.update` with it set true at `lib/Socket/socket.js:876`. It also runs
a four-stage `SyncState` enum (`lib/Types/State.d.ts:3-12`):
`Connecting` → `AwaitingInitialSync` → `Syncing` → `Online`.

`src/core/session.js:1045` destructures `{ connection, lastDisconnect, qr, isNewLogin }`
and nothing else. `grep -rn receivedPendingNotifications src/ frontend/src android/ tests/`
returns nothing. The signal is there and unused.

**Correction, 2026-12-09, from the codex review (§11): it is not a general sync
completion signal.** The flag starts false on every new socket and is set true
on each received `offline` stanza, with no once-only guard and no credential
guard (`node_modules/@whiskeysockets/baileys/lib/Socket/socket.js:857`).
Baileys begins its own initial-sync decision after it
(`lib/Socket/chats.js:1067`), and Levix disables history sync outright
(`src/config/baileys.config.js:71`). Nothing in the source guarantees the stanza
on every reconnect, or on an unpaired socket.

So ADR-02 is half right. Sync completion is not what this flag reports; an
offline-notification milestone is. Phase 02b must treat it as a per-generation
milestone, reset it when the socket is replaced, tolerate both absence and
repetition, and establish runtime readiness by some other means. It is one
input to readiness, never the definition of it.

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

Two further risks, both raised by the codex review (§11), both **HYPOTHESIS**:

- A reaction-triggered command runs against a synthetic message whose key id is
  the **reaction stanza** id, not the id of any message
  (`src/automation/engine.js:418,429`, confirmed by reading). A progress
  reaction aimed at that key may fail or land somewhere unintended. Phase 04
  must omit progress where there is no valid trigger message rather than assume
  one exists.
- Outbound suppression happens before the slot claim, and claims share one
  actor and target slot whose later changes are classified against the last
  emoji the ledger saw (`src/automation/reactions.js:130,504`,
  `src/db/store.cjs:414,430`). A bot change hidden from the ledger could make a
  following genuine owner reaction look like the wrong add, change or remove.
  Phase 04 must test progress replacement and clearing on top of an existing
  owner reaction.

### 2.6 Status call sites

17 production `createStatus` call sites. Full classification with phase, trigger
key, final deliverable, error path, `reply_hide_progress` and Plus behaviour is
in `evidence/phase-00-C-reaction-status.md` §2.1, and the sites an emoji cannot
represent are in §2.2.

## 3. Test baseline

**PASS.** `npm test` (`node tests/run.mjs`) at commit `ca12c2d`, node
`v24.19.0`, Baileys `7.0.2`, 2026-12-09 10:16:02Z to 10:24:51Z.

| Metric | Value |
|---|---|
| test files | 182 |
| checks | 72072 |
| failed | 0 |
| files crashed | 0 |
| wall time | 529.2 s |
| exit code | 0 |

Slowest five files: `ai-thought-signature` 42.0 s, `headless` 27.9 s,
`backup-restore` 22.3 s, `connection` 18.2 s, `start-order` 16.2 s.

`npm run lint` at the same commit: 0 errors, 250 warnings, 126 infos, 613 files.
The warnings pre-date this work and are not a gate.

This is the number every Phase 01 candidate is compared against. An earlier run
was terminated by the power cut with no count; the figures above are from a
complete run. The pre-install run recorded in
`evidence/phase-00-A-baseline-deps.md` §6 failed at `Cannot find module 'pino'`,
which the install resolved.

`npm install` completed clean at the 7.0.2 pin: 280 packages, 281 audited, 17s,
exit 0, **2 high severity advisories** (`npm audit` detail owed in Phase 01).
Installed Baileys version verified as `7.0.2`.

### 3.1 The two high advisories are one root cause (CONFIRMED), and the fix is not applied

Audited on 2026-12-09 with npm `11.21.3`, `--package-lock-only`, lockfile
untouched.

Both high findings are the same advisory: **GHSA-37g9-w4hg-h9qr**, `ws`
memory exhaustion denial of service via unbounded automatic pong responses,
affecting `ws` `8.0.0` through `8.22.2`, fixed in `8.23.0`.

The tree reaches it once, through the hoisted copy:

| Path | Version | State |
|---|---|---|
| `node_modules/ws` | `8.21.3` | vulnerable |
| `node_modules/engine.io/node_modules/ws` | `8.23.1` | already fixed |
| `node_modules/socket.io-adapter` | `2.5.8` | declares `ws: ~8.21.0` |
| `node_modules/socket.io` | `4.8.4` | declares `socket.io-adapter: ~2.5.2` |

Three packages share that one hoisted copy, not two:

| Consumer | Declared range | Reaches `8.23.x`? |
|---|---|---|
| `@whiskeysockets/baileys@7.0.2` | `^8.21.0` | yes |
| `@google/genai@3.6.1` | `^8.21.0` | yes |
| `socket.io-adapter@2.5.8` | `~8.21.0` | **no** |

`@google/genai` was missing from an earlier draft of this table; the codex
review (§11) found it. That tilde range on the adapter is the blocker: it cannot
reach `8.23.0`, so npm keeps the whole hoisted copy at `8.21.3` and the other
two consumers inherit the vulnerable version.

`socket.io-adapter@2.5.9` moves to `ws: ^8.23.0`, and `socket.io@4.8.4` already
allows it, because `~2.5.2` means `>=2.5.2 <2.6.0`.

`npm audit fix --package-lock-only` was run against an isolated copy of
`package.json` and `package-lock.json` in the scratchpad. Result: three lines of
lockfile change, `package.json` byte-identical, `found 0 vulnerabilities`.

- `socket.io-adapter` `2.5.8` to `2.5.9`
- hoisted `ws` `8.21.3` to `8.23.1`
- the nested `engine.io/node_modules/ws` duplicate is deduplicated away

No major bump, no direct dependency change, no `socket.io` move.

**Status: NOT APPLIED.** The tree in this branch still carries
`socket.io-adapter@2.5.8` and `ws@8.21.3` (`package-lock.json`). What is proven
is that a fix exists and what it costs, in an isolated copy. The release blocker
stays open until the shipped lockfile carries it and `npm audit` reports zero on
the tree Phase 01 actually ships. Apply it in the same commit that re-pins
Baileys, then re-audit; a fix verified against the `7.0.2` tree says nothing
about the tree a Baileys upgrade produces.

On how much the advisory matters, the honest answer is narrower than an earlier
draft of this section claimed. The attack needs WebSocket **ping control
frames**: `ws` answers them automatically because Baileys leaves `autoPong` at
the library default of true
(`node_modules/@whiskeysockets/baileys/lib/Socket/Client/websocket.js:25`,
`node_modules/ws/lib/websocket.js:670,1248`). Only the WebSocket peer, or an
actor who can inject control frames into that connection, can send them.
Ordinary WhatsApp messages arrive as application data and are not evidence of
that capability. Levix declares no direct dependency on `ws`
(`package.json:44`) and the only source reference is the Baileys socket
(`src/core/socket.js:214`). The panel side is independently gated: a password,
`127.0.0.1` once `levix domain` runs, and a one-way hub
(`src/bootstrap/events.cjs`).

So: clear it because it is a high advisory in a shipped tree and the fix is
three lines, not because a path from a WhatsApp message to it has been
demonstrated. None has.

### 3.2 Audit D, Android power and UI inventory (CONFIRMED)

`evidence/phase-00-D-power-ui.md`, written on the grok rerun after the power
cut. Every power measurement is BLOCKED; nothing was invented.

- One wake lock in the whole tree: `PARTIAL_WAKE_LOCK`, tag
  `net.leviro.levix:host`, `setReferenceCounted(false)`, **no timeout**, held
  for the host service lifetime and released only by `teardown()`
  (`LevixHostService.kt:226-229,233-236`). The pack's claim at
  `ARCHITECTURE.md:13` is confirmed, with the bound that it is not a display
  lock and it is released on stop.
- Five repo-owned repeating timers fire with no WhatsApp socket at all, and two
  more once a socket exists. `app.cjs` and `scheduler.cjs` hold no
  `setInterval`.
- The service's own comment says Doze ignores this lock without a
  battery-optimization exemption, freezing the process and delaying the 5 s
  reconnect. That stays **HYPOTHESIS**: ADR-05 forbids removing the lock on a
  code reading alone, and no device run exists.
- Localization is complete. 87 panel keys and 107 Android names checked against
  `en`, `ar`, `pt-BR` and `es-419`, in both the catalogs and
  `res/values*/strings.xml`. **Missing keys: 0.**
  `node scripts/i18n.mjs check` PASS, exit 0.
- One hardcoded user-visible string: the QR image alt text
  `WhatsApp QR Code` at `frontend/src/views/ConnectionView.tsx:529`, outside
  `t()`. Phase 06.
- Four ADR-06 deviations on the Connection screen, listed in that report's §2.1.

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
| 02 Session | **split**: 02a the readiness ordering fix with its generation fence, 02b the presentation contract | 02a is `session.js:1138` vs `:1141` plus a stale-open fence, independently shippable |
| 03 Reaction | unchanged | |
| 04 Progress | unchanged, with the outbound-registration requirement from §2.5 as a gate | |
| 05 Power | **downgraded to inventory plus protocol** | no QA device; energy gate BLOCKED |
| 06 UI | unchanged | |
| 07 QA | unchanged | |

02a is worth pulling forward. It removes a false ready signal on three surfaces
and does not touch the state enum that 02b will extend. It is not a one-line
change: see the three obligations in §2.3.

## 6. Phase 02b recommendation: keep legacy `state`, implement ADR-02's contract

ADR-02 proposes a new `LinkStage` enum with eleven values. The audit found 23
`#transition()` call sites and a wide consumer set across the panel, the
dashboard API, Android Kotlin and the host bridge
(`evidence/phase-00-B-session-state.md` §2.2).

Recommended: keep `state` exactly as it is, because `pairingMethod` and
`hasPairingCode` are already published and every bug in §2.2 is a consumer
ignoring a field that exists. Do not replace the nine states with eleven new
ones.

**Revised, 2026-12-09, after the codex review (§11).** An earlier draft stopped
at a five-field patch list. That list is too thin, and the review is right about
why: it cannot distinguish requesting a pairing code from waiting for one
(`session.js:1086` versus `session.js:1109`), and it cannot distinguish an open
transport that is still initializing from a runtime that actually works
(`session.js:1138`). Those are exactly the two bugs Phase 02 exists to fix.
ADR-02 (`docs/plans/v6/ARCHITECTURE.md:23,40`) already keeps legacy `state`, so
its contract and this recommendation were never in conflict; the 23 transition
sites argue against rewriting them, not against publishing more.

So: implement ADR-02's presentation contract as added snapshot fields, derived
in `session.js` and nowhere else, so React and Kotlin stay renderers rather than
two state machines that drift.

Fields, derived backend-side:

- a controller-owned stage, one value, covering request-code versus await-code
- transport status, separate from runtime readiness
- linked-credential status, from `src/utils/linkedCreds.cjs`
- runtime readiness, set only after `onOpen` completes under its fence (§2.3)
- the generation number, so a consumer can discard a stale snapshot
- the offline-notification milestone from §2.4, per generation, absence tolerated

Consumer work, unchanged from the earlier draft:

- declare `pairingMethod` and `pairingPhone` on `frontend/src/types/index.ts`
- branch `accountCardState.ts:143-151` on `pairingMethod`
- stop dropping the four fields at `android/host-boot.mjs:81`
- add pairing-code status keys to all four locales

The cost is derivation plus tests in one file. The alternative cost is two
inconsistent state machines in two languages.

## 7. Blocking prerequisites

| # | Prerequisite | Blocks | State |
|---|---|---|---|
| 1 | dedicated Android QA device | Phase 05 energy gates, Phase 06 device screenshots | **MISSING** |
| 2 | authorized dedicated WhatsApp test account | Phase 01 pairing/reconnect/logout gates, Phase 03 live reaction gates | **MISSING** |
| 3 | the `ws` advisory cleared in the shipped lockfile | Phase 07 release decision | **OPEN**, fix identified and tested in isolation only, §3.1 |
| 4 | owner decision on the Baileys target version | Phase 01 | see §8; no candidate passes today, §8.5 |
| 5 | Android SDK 36, NDK, Java 17, Gradle 8.11.1, staged `libnode.so` | Phase 01 Android build gate | unverified |
| 6 | Docker daemon | `validate:docker` | unverified |
| 7 | npm 11.x for any lockfile write | Phase 01 | **met**, npm `11.21.3` staged in the scratchpad, §10.1 |
| 8 | owner permission for the downloads Phase 01 needs | Phase 01 | granted for npm in this worktree only; no Android or Docker artifact download is covered |
| 9 | owner approval to leave Phase 00 | Phase 01 | **not given** |
| 10 | owner decision on the GPL-3.0 to MIT `libsignal` licence change in shipped artifacts | Phase 01 | **OPEN**, §8.6 |
| 11 | auth store extended with `clear`, `list`, `listIds` and `message-secret` | Phase 01 | **OPEN**, §8.6 item 1 |
| 12 | decision on which code owns reconnection, Levix or Baileys | Phase 01, Phase 02 | **OPEN**, §8.6 item 6 |

## 8. Phase 01 version decision, for the owner

Re-checked live on 2026-12-09 12:16Z with npm `11.21.3`. `dist-tags.latest` is
still `7.2.0`; `dist-tags.legacy` is `6.7.24`. No release landed during the
interruption.

The 7.x line shipped six releases in nine days: `7.0.0` Dec 1, `7.0.1` Dec 3,
`7.0.2` Dec 4, `7.1.0` Dec 5, `7.1.1` Dec 7, `7.2.0` Dec 9 01:36Z. A pin chosen
today is a pin against a line that moves every two days.

### 8.1 Measured transitive churn (CONFIRMED)

Each candidate's `dependencies` was read from the registry and diffed against
the installed `7.0.2` manifest
(`node_modules/@whiskeysockets/baileys/package.json:54`). `7.0.2` declares 11
dependencies.

| Version | Deps | Added | Removed | Changed |
|---|---|---|---|---|
| `7.1.0` | 13 | `long@^5.2.3`, `protococktail@^1.1029496320.1`, `@whiskeysockets/baileys-core@^0.6.0` | `whatsapp-rust-bridge` | `libsignal` `^6.0.1` to `^7.0.0` |
| `7.1.1` | 11 | `long@^5.2.3`, `protococktail@^2.1029496320.0`, `@whiskeysockets/baileys-core@^0.6.0` | `whatsapp-rust-bridge`, `p-queue`, `protobufjs` | `libsignal` `^6.0.1` to `^7.0.0` |
| `7.2.0` | 11 | `long@^5.2.3`, `protococktail@^3.1057788672.0`, `baileys-core@^0.6.1` | `whatsapp-rust-bridge`, `p-queue`, `protobufjs` | `libsignal` `^6.0.1` to `^7.0.1` |

Every candidate drops `whatsapp-rust-bridge` and bumps `libsignal` across a
major. That is the module that holds the Signal session state behind the pairing
credentials, so no candidate avoids that review.

`7.2.0` engines are `node >=20.0.0`, which satisfies the `>=24 <25` policy in
ADR-001.

### 8.2 Measured lockfile blast radius (CONFIRMED)

Each candidate was installed with `npm install --package-lock-only --save-exact`
against an isolated copy of this branch's `package.json` and
`package-lock.json`, with npm `11.21.3`. The worktree was never touched. The
base tree holds 335 locked packages.

| Version | Packages | Added | Removed | Changed |
|---|---|---|---|---|
| `7.1.0` | 336 | `@whiskeysockets/baileys-core@0.6.1`, `baileys-core@0.6.1`, `protococktail@1.1029496320.1` | `curve25519-js@0.0.4`, `whatsapp-rust-bridge@0.5.4` | baileys, `libsignal` `6.0.1` to `7.0.1` |
| `7.1.1` | 333 | `@whiskeysockets/baileys-core@0.6.1`, `baileys-core@0.6.1`, `protococktail@2.1029496320.0` | the two above plus `p-queue@9.0.0`, `p-timeout@7.0.1`, `eventemitter3@5.0.1` | baileys, `libsignal` `6.0.1` to `7.0.1` |
| `7.2.0` | 332 | `baileys-core@0.6.1`, `protococktail@3.1058029178.0` | the five above | baileys, `libsignal` `6.0.1` to `7.0.1` |

Four facts follow, and three of them contradict an earlier draft of this
section.

**Re-pinning does not reopen the tree.** Only 4 to 7 of 335 locked packages
move. `npm install` reconciles the edited manifest and keeps every compatible
locked entry; `npm ci` would refuse a manifest that disagrees with the lock and
never rewrites it. An earlier draft said Phase 01 regenerates the lockfile "by
definition". It does not, and the codex review (§11) said so before these
numbers confirmed it. Review the diff; expect it to be this small.

**`libsignal` lands on `7.0.1` for all three.** Both `^7.0.0` and `^7.0.1`
resolve to the newest 7.x. The major bump across the module that holds the
Signal session state is unavoidable at every candidate, and no candidate is
"one patch behind" another. An earlier draft claimed otherwise.

**`7.1.1` does not avoid the unscoped core package.** It installs
`@whiskeysockets/baileys-core@0.6.1` **and** `baileys-core@0.6.1`, because the
scoped package depends on the unscoped one. `7.2.0` depends on the unscoped
package directly and installs one package fewer. So the maintainer-count
argument against `7.2.0` collapses: every candidate ships
`baileys-core@0.6.1`, and `7.2.0` ships it without the extra wrapper. An
earlier draft of §8.3 preferred `7.1.1` on exactly that ground. **Withdrawn.**

**`protococktail` floats, at every candidate.** `7.2.0` declares
`^3.1057788672.0` and resolution picked `3.1058029178.0`, published
2026-12-09T01:48:56Z, twelve minutes after `7.2.0` itself. The minor component
is a WhatsApp Web build number, so a caret over it means two resolutions a day
apart can differ. `7.1.0` and `7.1.1` carry caret ranges too, so this is not a
`7.2.0` property. The committed lockfile pins the chosen version and its
integrity hash, which is what keeps Levix's builds reproducible; it says nothing
about future versions or about consumers who resolve without this lock.

### 8.3 Provenance of the new packages (CONFIRMED, metadata only)

| Package | Version | Maintainers | Repository |
|---|---|---|---|
| `@whiskeysockets/baileys` | `7.2.0` | `purpshell`, `auties00`, `shelltear` | `WhiskeySockets/Baileys` |
| `@whiskeysockets/baileys-core` | `0.6.1` | `purpshell`, `auties00`, `shelltear` | `WhiskeySockets/Baileys` |
| `baileys-core` | `0.6.1` | `purpshell` | `WhiskeySockets/Baileys` |
| `protococktail` | `3.1058029178.0` | `purpshell` | `WhiskeySockets/Baileys` |
| `libsignal` | `7.0.1` | `mayfield`, `purpshell`, `auties00`, `shelltear` | `WhiskeySockets/Baileys` |

All five name the same upstream repository and share the Baileys lead
maintainer, so none is a typosquat. Two of them have a single maintainer, which
changes account-recovery and account-control risk and nothing else: it is not
evidence of a compromised publisher, and the review (§11) was right to say so.
Record it; do not price it as a defect.

**Still owed, and not done here.** `docs/plans/v6/prompts/00-planning.md:8` asks
for the upstream tag, the upstream changelog, release provenance and a
breaking-change review for the chosen version. This section reports registry
dependency metadata only. Phase 01 must read the upstream release notes and
diff for the version it pins, or mark each item BLOCKED with the missing
prerequisite named.

### 8.4 Recommendation

Test `7.1.0`, then `7.1.1`, then `7.2.0`, each against the §3 baseline of 182
files and 72072 checks. **Pin the newest that passes.** On the evidence
measured here that is `7.2.0`: it has the smallest tree, it carries no
dependency the other two avoid, and every candidate takes the same `libsignal`
major.

Ascending order is for diagnosis, not preference. If `7.2.0` fails, the earlier
runs say whether `7.1.x` introduced the failure or `7.2.0` did, and a documented
failure is then the reason to pin lower. Absent such a failure there is no
ground to prefer an older release.

ADR-01 says the latest is a candidate and not proof of compatibility. The suite
is the proof. The two single-maintainer packages and the floating
`protococktail` minor are for the owner to accept or refuse, with the resolved
versions and integrity hashes recorded in the commit.

### 8.5 The trials ran. All three candidates fail (CONFIRMED)

Full result: `evidence/phase-01-baileys-trials.md`, 2026-12-09 12:33Z to 13:16Z.

| Version | Exit | Checks | Failed | Crashed |
|---|---|---|---|---|
| `7.0.2` committed | 0 | 72077 | 0 | 0 |
| `7.1.0` | 1 | 72063 | 0 | 1 |
| `7.1.1` | 1 | 72063 | 0 | 1 |
| `7.2.0` | 1 | 72063 | 0 | 1 |

Zero assertion failures anywhere. One file crashes at load in all three:
`tests/signal-session-inspect.test.mjs:22` reads `SessionRecord.createEntry()`,
and `libsignal@7.0.1` no longer exports `SessionRecord`.

It is not a test to update. `libsignal@6.0.1` carries a
`nodejs.util.inspect.custom` hook (`node_modules/libsignal/src/session_record.js:32-33`)
that reduces a session entry to `<SessionEntry [baseKey=undefined]>`.
`libsignal@7.0.1` has no inspect hook in any `dist/cjs/*.js` file, so
`util.inspect` prints the ratchet private key and the root key in full, and
`SECRET_KEY_PATTERN` in `src/diagnostics/debugLog.cjs:45-46` matches none of
`privKey`, `rootKey`, `currentRatchet`, `ephemeralKeyPair` or `baseKey`.

So §8.4's "pin the newest that passes" has no answer today, and the ground to
pin lower that §8.4 asked for does not exist either: all three fail identically,
for a reason that is not a compatibility bug. **Pin nothing.** The tree stays at
`7.0.2`.

`npm audit` still reports the same 2 high findings at every candidate, so the
§3.1 fix is independent of the Baileys version.

### 8.6 Upstream review, and why the regression framing was wrong

Full record in `evidence/phase-01-baileys-trials.md`, from
`docs/migration/v7-1-0.mdx` and `docs/migration/v7-2-0.mdx` read through the
GitHub API (`baileys.wiki` is unreachable from this workstation).

**The `SessionRecord` removal is documented.** The libsignal README has a
"Removed" section naming it with the other 6.x classes, above a migration
table.

**§8.5's "privacy regression" is withdrawn.** Upstream describes libsignal
7.0.0 as a rewrite that "properly handles logging", and its README's behaviour
list ends "Operations do not log to the console", which 6.x did. The inspect
hook existed because 6.x printed session objects. 7.x does not print them. The
test asserted a 6.x implementation detail; rewrite it against 7.x rather than
delete it.

**The real reason to upgrade is the licence, and it was not in this plan.**
`libsignal@6.0.1` is **GPL-3.0** and `libsignal@7.0.1` is **MIT**. The 7.1.0
notes say the GPL was one of the roadblocks that caused the rewrite, "despite
Baileys being MIT". `AGENTS.md` requires this repository to stay MIT, and
Levix ships that GPL-3.0 dependency inside the SEA executable, the Docker image
and the Android APK and AAB today.

**Sessions move both ways**, `6.x` to `7.x` and back, with upstream regression
tests from `6.7.24` onward, so no re-pair and a clean rollback.

**Phase 01 is larger than a version bump.** Six Levix-side items the plan never
counted, all confirmed:

1. `SignalKeyStore` gained `clear()`, `list()`, `listIds()` in 7.1.0, and
   7.2.0 adds a `message-secret` key type that needs `listIds(type)`.
   `src/auth/use-database-auth-state.js:96-118` implements `get` and `set`
   only. This is the bulk of the work and it is testable offline.
2. `getMessage` must now match `fromMe` and keep answering `fromMe: false`
   keys. `src/config/baileys.config.js:64-70` checks neither.
3. Stream errors are remapped: a codeless stream error is `408` where it was
   `500`, and `code="516"` or a non-`replaced` conflict is `401`. That touches
   `classifyDisconnect()` (`src/core/connection.js:57,82-92`) and makes the
   `AGENTS.md` note about codeless errors arriving as 500 stale. The
   405-terminal-credentials-preserved policy must survive it.
4. `uploadPreKeys()` default rose from 5 to **812**, against the stated
   low-data design goal, with no Levix code change involved.
5. `requestPairingCode` now throws when WhatsApp refuses, so the pairing-code
   path must catch it rather than show an unusable code. Relevant to §2.2.
6. Baileys 7.1.0 rewrote the connection lifecycle behind `autoConnect: false`
   (`sock.connect/disconnect/destroy`, automatic reconnect, `reconnect: false`)
   and says it becomes the default later. `AGENTS.md` gives that job to
   `src/core/session.js` and its 5/10/15/20/25 s ladder. **Two reconnect owners
   must not both be live**, and Phase 02 should be designed against the
   lifecycle that is arriving, not the one being retired.

`protococktail`'s float is confirmed as deliberate upstream design
(`<major>.<client_revision>.<patch>`, daily automated updates, Baileys pinning
the major only). A committed lockfile is the right answer for a distributed
artifact. npm releases carry GitHub provenance, and upstream now advises
against installing Baileys from GitHub.

Upstream promises a release every day in December under a "No breaking changes"
banner, while `v7-2-0.mdx` lists nine items to act on. Read each day's
migration page; do not trust the banner.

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

### 10.1 Toolchain blocker found on the way out

`npm install` with the workstation's npm `9.2.0` rewrote `package-lock.json`,
deleting 60 lines of `libc` fields that a newer npm had written. The change was
reverted; the lockfile is untouched in this commit.

Phase 01 must not regenerate the lockfile with npm `9.2.0`. Use the npm bundled
with the pinned Node `24.22.2` (npm 11.x). This is prerequisite 7 in §7.

Resolved on 2026-12-09: the workstation has no npm 24 bundle (`/usr/bin/npm` is
`9.2.0` from node `v22.22.1`, and the local node `v24.19.0` is a bare binary
with no bundled npm), so npm `11.21.3` was installed into the session scratchpad
and every npm command in §3.1 and §8 was run with it. The repository toolchain
is unchanged.

### 10.2 Resumed, 2026-12-09 12:15Z

Mains power returned and the planned resume order ran in full.

| Item | Result |
|---|---|
| audit D rerun | **done**, `evidence/phase-00-D-power-ui.md`, grok, exit 0 |
| `npm test` at the 7.0.2 pin | **PASS**, 182 files, 72072 checks, 0 failed, §3 |
| the two high advisories | **one root cause**, fix tested in isolation, NOT APPLIED, §3.1 |
| `dist-tags` re-check | **`7.2.0` still latest**, §1, §8 |
| candidate pin trials | `7.1.0`, `7.1.1`, `7.2.0` measured in isolation, §8.2 |
| codex review of this plan | **done**, verdict "not safe as written", §11 |
| Phase 01 | **not started.** `package.json` and the lockfile are untouched |

One unplanned P0 arrived during the resume and was fixed: an Android install
filed 130 crash reports for a single closed stdout pipe. Commit `8f4ec21`.
It is not Phase 00 or Phase 01 work and is recorded here only because it shares
this branch.

### 10.3 The device, as of 12:30Z

The owner's phone is now physically attached: an OPPO `RMX3636` on USB bus 003
device 006 (`lsusb`). `adb devices -l` still lists no device, so USB debugging
is off or the host is unauthorized on the phone.

Nothing has been read from it. The §4 constraint stands in full, and audit D
correctly recorded every power measurement as BLOCKED. What is needed to lift
that, and nothing more: USB debugging enabled and this workstation authorized on
the phone. Then the permitted reads are `dumpsys batterystats --charged
net.leviro.levix`, the `net.leviro.levix:host` wake-lock row from
`dumpsys power`, and `dumpsys meminfo net.leviro.levix`. The 8 h and 24 h idle
energy gates stay BLOCKED regardless, because they need a dedicated device and
a controlled comparison, which an everyday phone cannot give.

## 11. Review of this plan, 2026-12-09

Codex reviewed this document and the three evidence files adversarially; the
report is `evidence/phase-00-REVIEW-codex.md`. Its verdict was **not safe to
execute as written**. Every finding below was re-verified against the code
before being accepted.

| Finding | Severity | Accepted | Where it landed |
|---|---|---|---|
| the 02a reorder opens a stale-open race and `onOpen` errors are swallowed | BLOCKER | yes, confirmed | §2.3, §5 |
| `receivedPendingNotifications` reports offline notifications, not sync completion | MAJOR | yes, confirmed | §2.4 |
| `@google/genai` also consumes the vulnerable hoisted `ws` | MAJOR | yes, confirmed | §3.1 |
| the advisory fix is NOT APPLIED; an isolated experiment is not the shipped tree | MAJOR | yes | §3.1, §7 |
| the `ws` reachability argument from WhatsApp traffic is unproven | MAJOR | yes, confirmed | §3.1 |
| re-pinning does not regenerate the whole lockfile | MAJOR | yes, and measured | §8.2 |
| a reaction-triggered command's key is the reaction stanza id | MAJOR, HYPOTHESIS | yes | §2.5 |
| the five-field snapshot cannot express the two states Phase 02 must fix | disagreement | yes | §6 |
| preferring `7.1.1` over a passing `7.2.0` is unjustified, and §8.3 contradicted itself | disagreement | yes, and the measurement killed the argument outright | §8.2, §8.4 |
| `CHANGELOG.md:10-11` is history under the 5.0.3 heading, not stale text | MINOR | yes, confirmed | §2.1 |
| §1 said two hours where §8 implied ten; cadence stated two ways | MINOR | yes | §1 |
| prerequisites numbered 1,2,3,4,5,7,6; §6 did not say which half of Phase 02 | MINOR | yes | §6, §7 |

Rejected: nothing. One claim was narrowed rather than accepted whole: the review
called the absence of a patch script unprovable outside the searched tree, which
is true and not actionable.

### 11.1 Gate text that contradicts the repository

`docs/plans/v6/QUALITY-GATES.md:13` requires that a "retryable 405 preserves
auth". In this repository 405 is **terminal** and preserves credentials
(`src/core/connection.js:82-92`, `AGENTS.md`). The gate text is wrong, not the
code. Correct the gate before Phase 01 runs it; do not change 405 policy to
match a sentence.

### 11.2 Phase 00 deliverables still missing

The review found five, all confirmed against
`docs/plans/v6/prompts/00-planning.md`:

- no per-phase plan with affected files, threat model, privacy impact, tests,
  migrations and rollback (`prompts/00-planning.md:14`). §5 is a phase table and
  is not that plan.
- no `DECISIONS.md` and no consolidated `evidence/phase-00.md`
  (`prompts/00-planning.md:16`).
- no owner-agreed numeric reliability and latency thresholds for the power
  protocol (`QUALITY-GATES.md:28`). The device is blocked, so these must be
  agreed rather than measured.
- no release gate for the mandatory rollback artifact and verified restore, and
  no record of the separate staged approvals (`QUALITY-GATES.md:30`). Calling
  Phase 05 an inventory does not waive them.
- no explicit stop for owner approval before Phase 01
  (`prompts/00-planning.md:16`). Added as prerequisite 9 in §7.

Phase 00 is therefore **not complete**. The audit work is done and recorded; the
planning deliverables above are not.
