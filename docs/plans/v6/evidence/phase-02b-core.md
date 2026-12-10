# Phase 02b evidence — core presentation contract, pairing fences, and reaction readiness gate

- **Base SHA / head SHA:** `9ce2e7c` (`9ce2e7c69cfcfcbefbdcbb3f00c69de5a8982a19`) / uncommitted working tree on `feat/v51-phase02b-core` (the orchestrator reviews and commits).
- **Date / platforms / device and WA versions (redacted):** 2026-12-10 / Linux workstation. No device, no WhatsApp account, no network, no commands executed by implementer.
- **Scope and exclusions:** Backend portion of `PHASE-02B-CONTRACT.md` (§2, §3, §7), stale pairing-code and QR/intent race closures in `src/core/session.js`, fallback snapshot parity in `src/routes/dashboard.api.esm.js`, and per-socket readiness gating for reaction-triggered commands in `src/automation/engine.js`. Excludes `frontend/`, `android/`, `i18n/`, migrations, settings, environment variables, and `PHASE-02B-CONTRACT.md`.
- **Confirmed root cause vs hypotheses:** Confirmed from the tree at `9ce2e7c`.
  1. `getState()` published `pairingMethod`, `hasQr`, `hasPairingCode`, `transportConnected`, and `runtimeReady`, but derived no unified `stage` or `attemptId`, omitted `receivedPendingNotifications`, and `legacyStatus()` ignored `pairingMethod`/`hasPairingCode`.
  2. `#requestPairingCode()` checked `#isCurrentWork()` (shutdown, generation and socket) and `#pairing`, deduplicated on generation + phone, and fenced continuations on phone equality. A cancelled attempt's delay or RPC could therefore block a new attempt, overwrite `#pairingCode`, or force the new attempt into `S.ERROR` (`pairing_failed`). Inside one generation, a phone switch issued a second concurrent `sock.requestPairingCode` RPC (Baileys cannot cancel the first), and returning to an earlier number made the abandoned request current again, so its late code or error could be published.
  3. `#clearQr()` was missing on `setInternetOnline(false)`, `#onClose()`'s offline branch, and `#scheduleRetry()`'s ordinary retry and offline branches, and ran at the end of `#runLogout()` after up to 10s of socket teardown timeouts.
  4. `#pairingIntent` was never reset when an attempt ended (`stop()`, `#runLogout()`, `#handleLoggedOut()`, `#failUnlink()`, `shutdown()`, `#onOpen()`, terminal/cancelled `#onClose()`, exhausted retries, start/pairing errors), leaking the previous `pairingPhone` into non-pairing snapshots.
  5. `src/automation/engine.js` dispatched reaction-triggered commands without checking `sock[Symbol.for("levix.runtimeReady")]`, allowing reaction rules to run commands against unprimed permission rosters during the `initializing` barrier window.
  6. `sock.requestPairingCode()` had no deadline and Baileys gives it none: `sendCompanionHello()` calls `query({...})` with no timeout (`@whiskeysockets/baileys@7.2.0` `lib/Socket/socket.js:1087`), `query()` forwards `undefined` (`socket.js:179`), and `promiseTimeout()` returns a bare promise when `ms` is falsy (`lib/Utils/generics.js:113`). An `iq` reply that never arrives held `#pairingCodeRequest` forever, which then dropped every later QR stanza in the generation and left `stage: "requesting_code"` with no code and no error.
- **Files changed and why:**
  - `src/core/session.js` — `#deriveStage()`, `attemptId`, `receivedPendingNotifications`, `legacyStatus()` pairing-code branches, `#requestPairingCode()` generation/socket fence with a monotonic request epoch (one RPC per generation, superseded results dropped, follow-up ask after a superseded request settles), a bounded `sock.requestPairingCode()` RPC through `beforePairingCodeDeadline()` (current expiry takes the existing `pairing_failed` path with a timeout detail; superseded expiry retires the socket and preserves credentials), a message-free `pairingErrorShape()` for failure logs (status read from `statusCode` or Boom's `output.statusCode`), in-place phone switch on an active pairing-code `waiting_for_qr` generation, `#clearQr()` additions and early unlink placement, `#resetPairingIntent()` across all attempt-ending paths.
  - `src/config/constants.js` — `PAIRING_CODE_REQUEST_TIMEOUT_MS = 60000`, with the three Baileys line references that explain why the deadline must exist.
  - `src/routes/dashboard.api.esm.js` — `stage: "idle"`, `attemptId: "0"`, and `receivedPendingNotifications: false` added to `sessionState()`'s no-session fallback object.
  - `src/automation/engine.js` — `sock?.[Symbol.for("levix.runtimeReady")] === false` gate holding reaction command execution until the session barrier completes, recording `REACTION_CANCELLED` via `status.cjs`.
  - `tests/session.test.mjs` — deterministic `stage:` and `pairing:` sections added (including four pairing-code deadline cases and a Boom-shaped log check), one existing `pairing:` section extended with new assertions, and reaction `readiness:` coverage appended; no existing assertion weakened or removed.
  - `docs/plans/v6/evidence/phase-02b-core.md` — this implementation report.
- **Compatibility / privacy / permissions / migration impact:** No new `SESSION_STATES` value (stays 12), no schema migration, no setting, no environment variable. The pairing-code deadline is a build-time constant (`src/config/constants.js`), not an operator setting. All existing `getState()` fields keep their names, types, and meanings (`connected` remains `this.#state === S.CONNECTED`). `attemptId` and `receivedPendingNotifications` carry no secrets, QR payloads, codes, or phone numbers. Resetting `#pairingIntent` removes stale phone numbers from ended-attempt snapshots. Permissions do not widen: reaction commands arriving before `runtimeReady` fail closed (`REACTION_CANCELLED`).
- **Rollback procedure and proof:** `git revert` of the Phase 02b core commit restores the Phase 02a snapshot shape, pairing flow, and reaction engine. No persistent data format changes. Proof: `NOT RUN`.

## Stage derivation helper and table

Helper: `#deriveStage(pairingMethod, hasQr, hasPairingCode)` at `src/core/session.js:484-494`, called exclusively by `getState()` at `src/core/session.js:506`. `legacyStatus(state, pairingMethod, hasQr, hasPairingCode)` is at `src/core/session.js:289-302` and called exclusively at `src/core/session.js:507`.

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

- **Field initialization:** `#receivedPendingNotifications = false` at `src/core/session.js:361`.
- **Published in snapshot:** `getState()` at `src/core/session.js:538`.
- **Read site:** `#onConnectionUpdate(generation, update)` at `src/core/session.js:1245-1247` — sets `#receivedPendingNotifications = true` only when `receivedPendingNotifications === true && this.#isCurrentWork(generation, this.#socket)`. Absence or `false` leaves the current generation's boolean unchanged; repeated `true` stanzas are idempotent and emit no transition.
- **Reset site:** `#markNotReady(sock = null)` at `src/core/session.js:1103-1108` sets `this.#receivedPendingNotifications = false` on every socket adoption and teardown:
  - `setInternetOnline(false)` (`src/core/session.js:598`)
  - `stop()` (`src/core/session.js:713`)
  - `#runLogout()` (`src/core/session.js:812` and `:862`)
  - `shutdown()` (`src/core/session.js:895`)
  - `#open()` on new socket adoption (`src/core/session.js:1023`)
  - `#destroySocket()` (`src/core/session.js:1184` and `:1191`)
  - `#onClose()` (`src/core/session.js:1508`)

## Pairing-code fence and request identity

- **Entry guard (`src/core/session.js:1263-1272`):** `#requestPairingCode(generation = this.#generation, sock = this.#socket)` verifies `this.#isCurrentWork(generation, sock) && this.#pairing`, reads `phone` from `#pairingIntent`, returns if `this.#pairingCode` is already populated, and returns if *any* request is still pending for this generation (`this.#pairingCodeRequest?.generation === generation`). At most one `sock.requestPairingCode` RPC runs per generation, whatever the phone intent does.
- **Request identity (`src/core/session.js:344-349,1284-1289`):** every request captures `epoch: this.#pairingRequestEpoch`. `#pairingRequestEpoch` is bumped only by `#setPairingIntent()` (`src/core/session.js:1829-1832`), which every intent change goes through (`start()` in-place switch at `:628`, `start()` initial choice at `:644`, and `#resetPairingIntent()` at `:1834-1836`). A phone switch therefore makes the in-flight request stale even if the phone later returns to the same number; phone equality is no longer the fence.
- **In-flight key (`src/core/session.js:1284-1289,1343-1347`):** `#pairingCodeRequest` holds `entry = { generation, phone, epoch, promise }`, published at `:1299` before the worker starts so its first synchronous fence sees itself as current. `finally` clears `#pairingCodeRequest` only when `this.#pairingCodeRequest === entry`, so a superseded request cannot clear a newer entry.
- **Continuation fence (`src/core/session.js:1290-1295`):**
  `isCurrentPairingRequest()` requires `this.#pairingCodeRequest === entry && entry.epoch === this.#pairingRequestEpoch && this.#isCurrentWork(generation, sock) && this.#pairing && this.#pairingIntent.method === "pairing"`.
  - Checked at `src/core/session.js:1305` after `pairingCodeDelayMs` sleep.
  - Checked at `src/core/session.js:1310` after `await sock.requestPairingCode(phone)`, before writing `#pairingCode`, transitioning, or emitting `pairing_code`.
  - Checked at `src/core/session.js:1326` in `catch`, before logging an error or transitioning to `S.ERROR`.
  - A superseded resolve or reject writes nothing, transitions nothing, emits nothing, and logs one fixed `debug` line. The current failure logs a fixed `error` line.
- **Failure logging (`src/core/session.js:170-182,1328,1334`):** `pairingErrorShape(error)` copies only `name` and a finite `statusCode`; `error.code` is deliberately excluded because a provider code is free-form. Neither log call passes `error.message` or the phone number, because a provider may echo the pairing code in a message the debug sanitizer does not strip. The operator-facing `detail` is unchanged.
- **Follow-up ask (`src/core/session.js:1352-1367`):** after `await entry.promise`, if the entry is still the live generation and its epoch moved (the operator changed phone) and no newer request exists, `#requestPairingCode()` is called again for the current phone, not awaited (the superseded stanza must not wait), with an explained `.catch()` because no caller owns that promise. A new generation is never blocked by an abandoned generation's request.
- **Same-generation phone switch (`src/core/session.js:618-635`):** Calling `start({ method: "pairing", phone })` with a different valid phone while already in an unpaired pairing-code `S.WAITING_FOR_QR` attempt updates `#pairingIntent` through `#setPairingIntent()` (bumping the epoch), calls `#clearQr()`, and transitions `S.WAITING_FOR_QR` in place without creating a second socket. If the outstanding RPC settles, its result is dropped and the follow-up asks for the new phone. If the deadline wins, Levix retires the socket and requires manual Start.

## `#clearQr()` and `#pairingIntent` reset sites added

### `#clearQr()` sites added / moved

- `src/core/session.js:556` — `setInternetOnline(false)` pause branch, before `await this.#destroySocket()` and `S.PAUSED` transition.
- `src/core/session.js:629` — `start()` in-place phone switch within an active pairing-code `waiting_for_qr` generation.
- `src/core/session.js:787` — `#runLogout()` at the start of teardown (after `store.markUnlinkPending()` succeeds and `#generation` increments, before `sock.logout()` and `sock.end()` timeouts). **Late `#clearQr()` at the end of `#runLogout()` was removed:** once `#loggingOut` is set, `#starting` has settled, `#cancelRetry()` has run, and `#generation` has been bumped with `#requestPairingCode()` fenced, no code path can write `#qr`, `#pairingCode`, or the `qr_codes` table during teardown, so the late call only issued a duplicate SQLite delete.
- `src/core/session.js:1502` — `#onClose()` offline (`!this.#isOnline`) branch, before `S.PAUSED` transition.
- `src/core/session.js:1558` — `#handleLoggedOut()` moved ahead of `await this.#wipeCredentials(clearAll)` so codes do not survive a slow wipe.
- `src/core/session.js:1750` — `#scheduleRetry()` offline (`!this.#isOnline`) branch.
- `src/core/session.js:1760` — `#scheduleRetry()` before both `RETRY_EXHAUSTED` and ordinary `RECONNECTING` transitions (replaces the exhaustion-only call).

### `#pairingIntent` reset sites added (`#resetPairingIntent()` at `src/core/session.js:1834-1836`)

- `src/core/session.js:684` — `stop()` (manual stop, `reconnect()` teardown, and `#onOpen` barrier failure stops).
- `src/core/session.js:779` and `:829` — `#runLogout()` (manual unlink teardown start and completion).
- `src/core/session.js:865` — `shutdown()`.
- `src/core/session.js:925` — `#open()` on `proxy_invalid` (`S.ERROR`).
- `src/core/session.js:968` — `#open()` on `socket_failed` (`S.ERROR`).
- `src/core/session.js:1276` — `#requestPairingCode()` on `pairing_unsupported` (`S.ERROR`).
- `src/core/session.js:1338` — `#requestPairingCode()` on `pairing_failed` (`S.ERROR`).
- `src/core/session.js:1381` — `#onOpen()` once transport opens for the generation (pairing is complete).
- `src/core/session.js:1513` — `#onClose()` on `verdict.terminal` (405 / 403 -> `S.DISCONNECTED`).
- `src/core/session.js:1527` — `#onClose()` on `pairing_cancelled` (`S.DISCONNECTED`).
- `src/core/session.js:1557` — `#handleLoggedOut()` on remote 401 (`DisconnectReason.loggedOut`).
- `src/core/session.js:1598` — `#failUnlink()` on `unlink_incomplete` (`S.ERROR`).
- `src/core/session.js:1767` — `#scheduleRetry()` on `retry_exhausted` (`S.RETRY_EXHAUSTED`).

(`#consentAllows()` intentionally preserves `#pairingIntent` so `recheckConsent()` resumes with the operator's chosen method and phone after Terms acceptance.)

## Reaction-command readiness gate

- `src/automation/engine.js:29-30` defines `RUNTIME_READY = Symbol.for("levix.runtimeReady")` and `holdsCommands = (sock) => sock?.[RUNTIME_READY] === false` without importing `session.js` or introducing a singleton. Only an explicit `false` blocks execution, so unmarked test doubles continue to execute.
- Checked at `src/automation/engine.js:748-752` (`submit()` after candidate matching, before spending rate-limit budgets), `src/automation/engine.js:171-174` (`available()`, guarding refreshes, authorization, delivery, and destructive claims if a socket stops being ready mid-job), and `src/automation/engine.js:689-697` (`execute()` around `await commands()` before `loadCommand()`).
- When held, logs `"[Reactions] command dispatch skipped: the session is not ready yet"` at `debug`, sends no user-visible reply, and records `"REACTION_CANCELLED"` through `outcome()` into `src/automation/status.cjs` (a valid non-failure code in both `status.cjs` and `overviewData.ts`).

## Tests added (`tests/session.test.mjs`)

The obsolete assertions requiring reuse after a superseded timeout were rewritten for socket retirement. Phase 02a `readiness:` sections were left untouched.

1. **`stage: all 15 presentation values are derived from driven transitions` (`tests/session.test.mjs:3138`)** — Without it, a missing or misordered branch in `#deriveStage()` can mislabel `initializing` as `ready`, collapse `waiting_for_qr` sub-states, or omit one of the 15 contract stages.
2. **`stage: attemptId tracks the socket generation` (`tests/session.test.mjs:3298`)** — Without it, `attemptId` could drift within one socket's lifecycle or stay constant across socket replacements so consumers cannot drop stale snapshots.
3. **`stage: receivedPendingNotifications is per generation and diagnostic only` (`tests/session.test.mjs:3334`, includes `dashboard.api.esm.js` fallback check)** — Without it, the flag could leak across reconnects, trigger extra transitions on repeated `offline` stanzas, or be missing from the no-session fallback snapshot.
4. **`stage: legacyStatus distinguishes pairing-code states and leaves QR unchanged` (`tests/session.test.mjs:3425`)** — Without it, `status` keeps reporting `"Connecting"` during pairing-code entry or regresses QR status strings.
5. **`pairing: stop and a new attempt during the pairing-code delay or RPC cannot cross attempts` (`tests/session.test.mjs:3470`)** — Without it, an abandoned attempt's delay or RPC blocks the next attempt, overwrites `#pairingCode` over a live QR/code attempt, or pushes the new attempt into `S.ERROR`.
6. **`pairing: a phone switch inside one generation drops the previous number's code and error` (`tests/session.test.mjs:3579`)** — The stale reject is driven while the previous phone's request is genuinely in flight and `#pairingCode` is null, so production awaits that promise. Asserts the rejection is swallowed, the state stays `S.WAITING_FOR_QR`, the stage stays `requesting_code`, no code is stored, no `pairing_failed` reason is published, and the newest phone's request is issued once the stale one settles. Without it, a late response or rejection from the previous phone number overwrites or fails the current phone's pairing request in the same generation.
7. **`pairing: returning to an earlier phone cannot revive its abandoned request` (`tests/session.test.mjs:3676`)** — Drives A → B → A while A1 is pending. Without it, the epoch fence could fall back to phone equality and A1's abandoned code would be published when the operator returns to A.
8. **`pairing: only one code request is in flight per generation` (`tests/session.test.mjs:3731`)** — Without it, a second intent during a pending RPC could issue a second `sock.requestPairingCode` call for one WhatsApp attempt.
9. **`pairing: a phone change with a request in flight still yields the new phone's code` (`tests/session.test.mjs:3768`)** — Without it, superseding a pending request could leave the operator waiting with no code for the new phone.
10. **`pairing: a failed request logs no provider text, code or phone number` (`tests/session.test.mjs:3806`)** — Covers both the superseded reject (debug, safe shape) and the current reject (`S.ERROR`, unchanged `detail`). Without it, `error.message` from a provider could carry the pairing code or phone number into the debug log.
11. **`pairing: pause, offline close and ordinary retry each clear QR and pairing code` (`tests/session.test.mjs:3925`)** — Without it, `GET /bot/session` and `GET /qr` continue serving a dead QR or pairing code throughout an offline pause or 5–25s retry backoff.
12. **`pairing: unlink clears QR and pairing code before socket teardown awaits` (`tests/session.test.mjs:4035`)** — Without it, a dead QR or pairing code remains readable for up to 10s while `sock.logout()` and `sock.end()` await timeouts.
13. **`pairing: stop, unlink and every attempt-ending path reset pairingMethod and pairingPhone` (`tests/session.test.mjs:4126`)** — Without it, `getState()` continues exposing `pairingMethod: "pairing"` and `pairingPhone` in `idle`, `logged_out`, `disconnected`, `error`, or `connected` snapshots after the attempt ended.
14. **Phase 02a `readiness:` suite (`tests/session.test.mjs:2517-3072`, untouched)** — Without it, regressions in the readiness barrier, generation fence, `ACTIVATION_UNSAFE` / `init_failed` handling, warm-up isolation, or `processMessage` command gating go undetected.
15. **`readiness: reaction-triggered commands wait for it` (`tests/session.test.mjs:4203`)** — Without it, reaction rules firing after `connection: "open"` but before `runConnectionBarrier` finishes still execute commands against empty owner/admin rosters.

## Superseded pairing timeout correction (2026-12-10)

- **Base:** `c0a7474`; Linux workstation; candidate is the uncommitted working tree. User supplied the Baileys 7.2.0 analysis: `socket.js:1137` and `auth-utils.js:447` share one ephemeral key pair, `socket.js:1067` overwrites the pairing code, and `messages-recv.js:1284` and `messages-recv.js:1151` can silently use a wrong shared key. A deadline does not cancel the first RPC.
- **Change:** A superseded deadline fences, detaches and ends the socket, resets pairing intent, publishes `S.ERROR` / `pairing_failed`, and asks the operator to press Start. It does not clear credentials or schedule a retry. A new Start creates a new socket. Settled superseded resolves and rejects still drop quietly and allow a follow-up on the same socket. The current-request timeout keeps its existing behavior, including retaining the socket until a later lifecycle action.
- **Tests:** Rewrote `pairing: a superseded timeout retires the socket before a fresh start` for socket retirement, stored and socket credentials, no retry or second old-socket request, fresh Start, and late settlement. Rewrote the other timeout-reuse section to cover a settled request and same-socket follow-up. The existing current-timeout and superseded-rejection sections remain. Guarded indexed event and timer reads.
- **Proof:** NOT RUN — `node tests/session.test.mjs`, Linux, base `c0a7474` plus uncommitted changes, 2026-12-10. The implementer was instructed not to run tests, lint, or builds. The owner-provided 841-check result is the baseline, not evidence for this candidate.
- **Rollback:** Revert this correction's eventual commit; no database migration. Rollback proof: NOT RUN.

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
- **In-place phone switch initiation:** Calling `start({ method: "pairing", phone })` with a new phone during an active pairing-code `waiting_for_qr` generation updates `#pairingIntent` (bumping the request epoch), clears the old code, and awaits the outstanding Baileys RPC rather than starting a second one. When it settles, the follow-up asks for the current phone; the operator gets the new code without a new socket. Today's panel always calls `stop()` before starting a new phone attempt (`ConnectionView.tsx:184`), which rotates the generation immediately.
- **Superseded RPC latency:** the new phone's code waits for the old phone's `requestPairingCode` RPC to settle, because Baileys exposes no cancellation for it. The Levix deadline bounds the wait. A superseded timeout retires the socket and requires manual Start; a settled RPC permits a follow-up on the same socket.

## Next phase recommendation (do not start without owner approval)

Run the orchestrator test and lint gates on `feat/v51-phase02b-core`, integrate with the Phase 02b panel, Android, and i18n branches, and verify `npm test`, `npm run i18n:check`, and `npm run build:frontend`.
