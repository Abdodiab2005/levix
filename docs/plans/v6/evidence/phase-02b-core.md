# Phase 02b evidence — core presentation contract, pairing fences, and reaction readiness gate

- **Base SHA / head SHA:** `9ce2e7c` (`9ce2e7c69cfcfcbefbdcbb3f00c69de5a8982a19`) / uncommitted working tree on `feat/v51-phase02b-core` (the orchestrator reviews and commits).
- **Date / platforms / device and WA versions (redacted):** 2026-12-10 / Linux workstation. No device, no WhatsApp account, no network, no commands executed by implementer.
- **Scope and exclusions:** Backend portion of `PHASE-02B-CONTRACT.md` (§2, §3, §7), stale pairing-code and QR/intent race closures in `src/core/session.js`, fallback snapshot parity in `src/routes/dashboard.api.esm.js`, and per-socket readiness gating for reaction-triggered commands in `src/automation/engine.js`. Excludes `frontend/`, `android/`, `i18n/`, migrations, settings, environment variables, and `PHASE-02B-CONTRACT.md`.
- **Confirmed root cause vs hypotheses:** Confirmed from the tree at `9ce2e7c`.
  1. `getState()` published `pairingMethod`, `hasQr`, `hasPairingCode`, `transportConnected`, and `runtimeReady`, but derived no unified `stage` or `attemptId`, omitted `receivedPendingNotifications`, and `legacyStatus()` ignored `pairingMethod`/`hasPairingCode`.
  2. `#requestPairingCode()` checked only `#pairing` and `#shuttingDown`, with an unkeyed `#pairingCodeRequest` singleton, allowing a cancelled attempt's delay or RPC to block a new attempt, overwrite `#pairingCode`, or force the new attempt into `S.ERROR` (`pairing_failed`).
  3. `#clearQr()` was missing on `setInternetOnline(false)`, `#onClose()`'s offline branch, and `#scheduleRetry()`'s ordinary retry and offline branches, and ran at the end of `#runLogout()` after up to 10s of socket teardown timeouts.
  4. `#pairingIntent` was never reset when an attempt ended (`stop()`, `#runLogout()`, `#handleLoggedOut()`, `#failUnlink()`, `shutdown()`, `#onOpen()`, terminal/cancelled `#onClose()`, exhausted retries, start/pairing errors), leaking the previous `pairingPhone` into non-pairing snapshots.
  5. `src/automation/engine.js` dispatched reaction-triggered commands without checking `sock[Symbol.for("levix.runtimeReady")]`, allowing reaction rules to run commands against unprimed permission rosters during the `initializing` barrier window.
- **Files changed and why:**
  - `src/core/session.js` — `#deriveStage()`, `attemptId`, `receivedPendingNotifications`, `legacyStatus()` pairing-code branches, `#requestPairingCode()` generation/socket/phone fence and generation+phone request key, in-place phone switch on an active pairing-code `waiting_for_qr` generation, `#clearQr()` additions and early unlink placement, `#resetPairingIntent()` across all attempt-ending paths.
  - `src/routes/dashboard.api.esm.js` — `stage: "idle"`, `attemptId: "0"`, and `receivedPendingNotifications: false` added to `sessionState()`'s no-session fallback object.
  - `src/automation/engine.js` — `sock?.[Symbol.for("levix.runtimeReady")] === false` gate holding reaction command execution until the session barrier completes, recording `REACTION_CANCELLED` via `status.cjs`.
  - `tests/session.test.mjs` — deterministic `stage:`, `pairing:`, and reaction `readiness:` test sections appended without weakening or altering existing assertions.
  - `docs/plans/v6/evidence/phase-02b-core.md` — this implementation report.
- **Compatibility / privacy / permissions / migration impact:** No new `SESSION_STATES` value (stays 12), no schema migration, no setting, no environment variable. All existing `getState()` fields keep their names, types, and meanings (`connected` remains `this.#state === S.CONNECTED`). `attemptId` and `receivedPendingNotifications` carry no secrets, QR payloads, codes, or phone numbers. Resetting `#pairingIntent` removes stale phone numbers from ended-attempt snapshots. Permissions do not widen: reaction commands arriving before `runtimeReady` fail closed (`REACTION_CANCELLED`).
- **Rollback procedure and proof:** `git revert` of the Phase 02b core commit restores the Phase 02a snapshot shape, pairing flow, and reaction engine. No persistent data format changes. Proof: `NOT RUN`.

## Stage derivation helper and table

Helper: `#deriveStage(pairingMethod, hasQr, hasPairingCode)` at `src/core/session.js:433-443`, called exclusively by `getState()` at `src/core/session.js:455`. `legacyStatus(state, pairingMethod, hasQr, hasPairingCode)` is at `src/core/session.js:243-256` and called exclusively at `src/core/session.js:456`.

| Order | Condition | `stage` | `legacyStatus()` |
|---|---|---|---|
| 1 | `state === "connected"` | `ready` | `"Connected"` |
| 2 | `transportConnected && !runtimeReady` (first pair or reconnect alike) | `initializing` | underlying holding state (`"Connecting"`, `"Linking"`, or `"Reconnecting"`) |
| 3a | `state === "waiting_for_qr" && pairingMethod === "pairing" && hasPairingCode` | `awaiting_code` | `"Pairing Code Received"` |
| 3b | `state === "waiting_for_qr" && pairingMethod === "pairing" && !hasPairingCode` | `requesting_code` | `"Requesting Pairing Code"` |
| 4a | `state === "waiting_for_qr" && pairingMethod === "qr" && hasQr` | `awaiting_qr` | `"QR Code Received"` |
| 4b | `state === "waiting_for_qr" && pairingMethod === "qr" && !hasQr` | `starting` | `"Connecting"` |
| 5 | `state === "idle"` | `idle` | `"Disconnected"` |
| 5 | `state === "starting"` | `starting` | `"Connecting"` |
| 5 | `state === "linking"` | `linking` | `"Linking"` |
| 5 | `state === "reconnecting"` | `reconnecting` | `"Reconnecting"` |
| 5 | `state === "paused"` | `paused` | `"Paused (Offline)"` |
| 5 | `state === "disconnected"` | `disconnected` | `"Disconnected"` |
| 5 | `state === "retry_exhausted"` | `retry_exhausted` | `"Disconnected"` |
| 5 | `state === "logged_out"` | `logged_out` | `"Disconnected"` |
| 5 | `state === "error"` | `error` | `"Disconnected"` |
| 5 | `state === "consent_required"` | `consent_required` | `"Disconnected"` |

Fallback snapshot in `src/routes/dashboard.api.esm.js:159-161`: `stage: "idle"`, `attemptId: "0"`, `receivedPendingNotifications: false`.

## `receivedPendingNotifications` lifecycle

- **Field initialization:** `#receivedPendingNotifications = false` at `src/core/session.js:315`.
- **Published in snapshot:** `getState()` at `src/core/session.js:487`.
- **Read site:** `#onConnectionUpdate(generation, update)` at `src/core/session.js:1191-1196` — sets `#receivedPendingNotifications = true` only when `receivedPendingNotifications === true && this.#isCurrentWork(generation, this.#socket)`. Absence or `false` leaves the current generation's boolean unchanged; repeated `true` stanzas are idempotent and emit no transition.
- **Reset site:** `#markNotReady(sock = null)` at `src/core/session.js:1052-1057` sets `this.#receivedPendingNotifications = false` on every socket adoption and teardown:
  - `setInternetOnline(false)` (`src/core/session.js:547`)
  - `stop()` (`src/core/session.js:662`)
  - `#runLogout()` (`src/core/session.js:761` and `:811`)
  - `shutdown()` (`src/core/session.js:844`)
  - `#open()` on new socket adoption (`src/core/session.js:972`)
  - `#destroySocket()` (`src/core/session.js:1133` and `:1140`)
  - `#onClose()` (`src/core/session.js:1416`)

## Pairing-code fence and generation key

- **Entry guard (`src/core/session.js:1244-1254`):** `#requestPairingCode(generation = this.#generation, sock = this.#socket)` verifies `this.#isCurrentWork(generation, sock) && this.#pairing`, reads `phone` from `#pairingIntent`, returns if `this.#pairingCode` is already populated, and deduplicates only when `this.#pairingCodeRequest?.generation === generation && this.#pairingCodeRequest?.phone === phone`.
- **In-flight key (`src/core/session.js:1272,1312-1318`):** `#pairingCodeRequest` holds `entry = { generation, phone, promise }`. An abandoned generation (or an abandoned phone within the same generation) never blocks a new request, and `finally` clears `#pairingCodeRequest` only when `this.#pairingCodeRequest === entry`.
- **Continuation fence (`src/core/session.js:1266-1270`):**
  `isCurrentPairingRequest()` requires `this.#isCurrentWork(generation, sock) && this.#pairing && this.#pairingIntent.method === "pairing" && this.#pairingIntent.phone === phone`.
  - Checked at `src/core/session.js:1278` after `pairingCodeDelayMs` sleep.
  - Checked at `src/core/session.js:1283` after `await sock.requestPairingCode(phone)`, before writing `#pairingCode`, transitioning, or emitting `pairing_code`.
  - Checked at `src/core/session.js:1297` in `catch`, before logging an error or transitioning to `S.ERROR`. Fenced-out resolves and rejects log at `debug` without phone numbers or codes and make no state change.
- **Same-generation phone switch (`src/core/session.js:599-616`):** Calling `start({ method: "pairing", phone })` with a different valid phone while already in an unpaired pairing-code `S.WAITING_FOR_QR` attempt updates `#pairingIntent`, calls `#clearQr()`, and transitions `S.WAITING_FOR_QR` in place without creating a second socket.

## `#clearQr()` and `#pairingIntent` reset sites added

### `#clearQr()` sites added / moved

- `src/core/session.js:537` — `setInternetOnline(false)` pause branch, before `await this.#destroySocket()` and `S.PAUSED` transition.
- `src/core/session.js:610` — `start()` in-place phone switch within an active pairing-code `waiting_for_qr` generation.
- `src/core/session.js:768` — `#runLogout()` at the start of teardown (after `store.markUnlinkPending()` succeeds and `#generation` increments, before `sock.logout()` and `sock.end()` timeouts). **Late `#clearQr()` at the end of `#runLogout()` was removed:** once `#loggingOut` is set, `#starting` has settled (`:751`), `#cancelRetry()` has run (`:766`), and `#generation` has been bumped (`:765`) with `#requestPairingCode()` fenced, no code path can write `#qr`, `#pairingCode`, or the `qr_codes` table during teardown, so the late call only issued a duplicate SQLite delete.
- `src/core/session.js:1454` — `#onClose()` offline (`!this.#isOnline`) branch, before `S.PAUSED` transition.
- `src/core/session.js:1510` — `#handleLoggedOut()` moved ahead of `await this.#wipeCredentials(clearAll)` so codes do not survive a slow wipe.
- `src/core/session.js:1702` — `#scheduleRetry()` offline (`!this.#isOnline`) branch.
- `src/core/session.js:1712` — `#scheduleRetry()` before both `RETRY_EXHAUSTED` and ordinary `RECONNECTING` transitions (replaces the exhaustion-only call).

### `#pairingIntent` reset sites added (`#resetPairingIntent()` at `src/core/session.js:1781-1783`)

- `src/core/session.js:665` — `stop()` (manual stop, `reconnect()` teardown, and `#onOpen` barrier failure stops).
- `src/core/session.js:760` and `:810` — `#runLogout()` (manual unlink teardown start and completion).
- `src/core/session.js:846` — `shutdown()`.
- `src/core/session.js:906` — `#open()` on `proxy_invalid` (`S.ERROR`).
- `src/core/session.js:949` — `#open()` on `socket_failed` (`S.ERROR`).
- `src/core/session.js:1258` — `#requestPairingCode()` on `pairing_unsupported` (`S.ERROR`).
- `src/core/session.js:1306` — `#requestPairingCode()` on `pairing_failed` (`S.ERROR`).
- `src/core/session.js:1333` — `#onOpen()` once transport opens for the generation (pairing is complete).
- `src/core/session.js:1465` — `#onClose()` on `verdict.terminal` (405 / 403 -> `S.DISCONNECTED`).
- `src/core/session.js:1479` — `#onClose()` on `pairing_cancelled` (`S.DISCONNECTED`).
- `src/core/session.js:1509` — `#handleLoggedOut()` on remote 401 (`DisconnectReason.loggedOut`).
- `src/core/session.js:1550` — `#failUnlink()` on `unlink_incomplete` (`S.ERROR`).
- `src/core/session.js:1719` — `#scheduleRetry()` on `retry_exhausted` (`S.RETRY_EXHAUSTED`).

(`#consentAllows()` intentionally preserves `#pairingIntent` so `recheckConsent()` resumes with the operator's chosen method and phone after Terms acceptance.)

## Reaction-command readiness gate

- `src/automation/engine.js:29-30` defines `RUNTIME_READY = Symbol.for("levix.runtimeReady")` and `holdsCommands = (sock) => sock?.[RUNTIME_READY] === false` without importing `session.js` or introducing a singleton. Only an explicit `false` blocks execution, so unmarked test doubles continue to execute.
- Checked at `src/automation/engine.js:748-752` (`submit()` after candidate matching, before spending rate-limit budgets), `src/automation/engine.js:171-174` (`available()`, guarding refreshes, authorization, delivery, and destructive claims if a socket stops being ready mid-job), and `src/automation/engine.js:689-697` (`execute()` around `await commands()` before `loadCommand()`).
- When held, logs `"[Reactions] command dispatch skipped: the session is not ready yet"` at `debug`, sends no user-visible reply, and records `"REACTION_CANCELLED"` through `outcome()` into `src/automation/status.cjs` (a valid non-failure code in both `status.cjs` and `overviewData.ts`).

## Tests added (`tests/session.test.mjs`)

Existing assertions modified: **none**. Phase 02a `readiness:` sections were left untouched.

1. **`stage: all 15 presentation values are derived from driven transitions` (`tests/session.test.mjs:3138`)** — Without it, a missing or misordered branch in `#deriveStage()` can mislabel `initializing` as `ready`, collapse `waiting_for_qr` sub-states, or omit one of the 15 contract stages.
2. **`stage: attemptId tracks the socket generation` (`tests/session.test.mjs:3298`)** — Without it, `attemptId` could drift within one socket's lifecycle or stay constant across socket replacements so consumers cannot drop stale snapshots.
3. **`stage: receivedPendingNotifications is per generation and diagnostic only` (`tests/session.test.mjs:3334`, includes `dashboard.api.esm.js` fallback check)** — Without it, the flag could leak across reconnects, trigger extra transitions on repeated `offline` stanzas, or be missing from the no-session fallback snapshot.
4. **`stage: legacyStatus distinguishes pairing-code states and leaves QR unchanged` (`tests/session.test.mjs:3425`)** — Without it, `status` keeps reporting `"Connecting"` during pairing-code entry or regresses QR status strings.
5. **`pairing: stop and a new attempt during the pairing-code delay or RPC cannot cross attempts` (`tests/session.test.mjs:3470`)** — Without it, an abandoned attempt's delay or RPC blocks the next attempt, overwrites `#pairingCode` over a live QR/code attempt, or pushes the new attempt into `S.ERROR`.
6. **`pairing: a phone switch inside one generation drops the previous number's code and error` (`tests/session.test.mjs:3579`)** — The stale reject is now driven while the previous phone's request is genuinely in flight and `#pairingCode` is null, so production awaits that promise. Asserts the rejection is swallowed, the state stays `S.WAITING_FOR_QR`, the stage stays `requesting_code`, no code is stored, and no `pairing_failed` reason is published. Without it, a late response or rejection from the previous phone number overwrites or fails the current phone's pairing request in the same generation.
7. **`pairing: pause, offline close and ordinary retry each clear QR and pairing code` (`tests/session.test.mjs:3640`)** — Without it, `GET /bot/session` and `GET /qr` continue serving a dead QR or pairing code throughout an offline pause or 5–25s retry backoff.
8. **`pairing: unlink clears QR and pairing code before socket teardown awaits` (`tests/session.test.mjs:3750`)** — Without it, a dead QR or pairing code remains readable for up to 10s while `sock.logout()` and `sock.end()` await timeouts.
9. **`pairing: stop, unlink and every attempt-ending path reset pairingMethod and pairingPhone` (`tests/session.test.mjs:3841`)** — Without it, `getState()` continues exposing `pairingMethod: "pairing"` and `pairingPhone` in `idle`, `logged_out`, `disconnected`, `error`, or `connected` snapshots after the attempt ended.
10. **Phase 02a `readiness:` suite (`tests/session.test.mjs:2517-3072`, untouched)** — Without it, regressions in the readiness barrier, generation fence, `ACTIVATION_UNSAFE` / `init_failed` handling, warm-up isolation, or `processMessage` command gating go undetected.
11. **`readiness: reaction-triggered commands wait for it` (`tests/session.test.mjs:3918`)** — Without it, reaction rules firing after `connection: "open"` but before `runConnectionBarrier` finishes still execute commands against empty owner/admin rosters.

## Gates

| Gate | Command or manual scenario | Result (PASS/FAIL/NOT RUN/BLOCKED) | Evidence / counts / artifact |
|---|---|---|---|
| Session unit suite (includes `readiness:`, `stage:`, `pairing:`) | `node tests/session.test.mjs` | NOT RUN | Implementer brief forbids running tests, lint, builds, or installs |
| Consent unit suite (`#pairingIntent` across Terms gate) | `node tests/session-consent.test.mjs` | NOT RUN | Orchestrator gate |
| Reaction command suite (unmarked socket double compatibility) | `node tests/reaction-commands.test.mjs` | NOT RUN | Orchestrator gate |
| Full test suite | `npm test` | NOT RUN | Orchestrator gate |
| Biome lint | `npm run lint` | NOT RUN | Orchestrator gate |

## Metrics (if applicable)

N/A — state-machine contract and race-fix slice; no runtime benchmarks run.

## Visual evidence (if applicable)

N/A — backend-only branch (`frontend/`, `android/`, and `i18n/` belong to sibling Phase 02b branches).

## Remaining risks / blockers

- **Sibling surface branches required for UI rendering:** Backend now publishes `stage`, `attemptId`, `receivedPendingNotifications`, and updated `legacyStatus()`, and clears stale codes/phones, but panel (`frontend/`) and Android (`android/`) branches must merge alongside this branch for user-facing labels to switch onto `stage`.
- **In-place phone switch initiation:** Calling `start({ method: "pairing", phone })` with a new phone during an active pairing-code `waiting_for_qr` generation updates `#pairingIntent`, clears the old code, and awaits the next Baileys `qr` stanza on that socket rather than starting a timer inside `start()`. Today's panel always calls `stop()` before starting a new phone attempt (`ConnectionView.tsx:184`), which rotates the generation immediately.

## Next phase recommendation (do not start without owner approval)

Run the orchestrator test and lint gates on `feat/v51-phase02b-core`, integrate with the Phase 02b panel, Android, and i18n branches, and verify `npm test`, `npm run i18n:check`, and `npm run build:frontend`.
