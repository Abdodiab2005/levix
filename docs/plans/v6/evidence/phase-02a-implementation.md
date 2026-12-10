# Phase 02a evidence — readiness barrier in the WhatsApp session

- **Base SHA / head SHA:** `4706702` / uncommitted working tree on `feat/v51-phase02a` (the orchestrator commits).
- **Date / platforms / device and WA versions (redacted):** 2026-12-10 / Linux workstation. `node_modules/` absent by design. No device, no WhatsApp account, no network.
- **Scope and exclusions:** `connected` is published only after the core barrier finishes for the socket that is still current. No `stage`, no `attemptId` (later phase). No change to `frontend/`, `android/`, `i18n/`, migrations, settings, environment variables. Reaction-triggered commands are not gated (see Remaining risks).
- **Confirmed root cause vs hypotheses:** Confirmed from the tree at `4706702`. `S.CONNECTED` was published before `await this.onOpen(...)`; an ordinary `onOpen` failure was logged and swallowed; `ACTIVATION_UNSAFE` stopped the session only after `connected` had been published. Moving the transition below the await alone would have added a stale-open race, because the generation was checked once, before the handler body.
- **Files changed and why:**
  - `src/core/session.js` — fence helper, two readiness facts, new open path, warm-up launcher, resets at every site where a socket stops being current.
  - `src/core/connection.js` — `handleConnectionOpen` split into `runConnectionBarrier` and `warmGroupMetadata`; `RUNTIME_READY` key and `markRuntimeReady`; `cacheAllGroups` takes an `isCurrent` fence. 2026-12-10 blocker fix: `saveBotOwnerMetadata()` returns `true`/`false` (log kept); `runConnectionBarrier()` checks staleness first, then throws `"connection barrier failed: saveBotOwnerMetadata"` or `"connection barrier failed: primePermissions"` so the session takes the existing `init_failed` stop path.
  - `src/utils/permissions.cjs` — `primePermissions()` returns `true` on load, `false` on import failure (log kept). The three per-message/per-tool callers remain best-effort and ignore the return.
  - `src/handlers/message.handler.js` — command gate in `processMessage`.
  - `src/routes/dashboard.api.esm.js` — two fields in the fallback snapshot.
  - `tests/session.test.mjs` — new readiness sections appended before `finish()`.
  - `src/core/events.js` — **not changed**. The gate sits inside the handler, so `events.js` needs nothing.
- **Compatibility / privacy / permissions / migration impact:** No migration, no schema change, no setting, no environment variable. `SESSION_STATES` unchanged (12 values). `getState()` gains `transportConnected` and `runtimeReady`; every existing field is kept. Both booleans are non-secret. Permissions do not widen: a command that arrives before readiness is skipped, never granted.
- **Rollback procedure and proof:** `git revert` of the single commit restores the old open path. No data written by this change needs undoing. Proof: `NOT RUN`.

## Fence helper

`#isCurrentWork(generation, sock)` at `src/core/session.js:988`. True when `#shuttingDown` is false, `sock` is not null, `#generation === generation` and `#socket === sock`.

Every await in the open path, and its re-check:

| Await | Re-check |
|---|---|
| `await this.#onQr(qr)` at `session.js:1142` | `generation !== this.#generation` at `session.js:1145`, before `isNewLogin`, `open` and `close` are acted on |
| `await this.onOpen(...)` (core barrier) at `session.js:1260` | `isCurrent()` at `session.js:1268`, before the `ACTIVATION_UNSAFE` stop, before the `init_failed` stop and before readiness is published |
| `await saveBotOwnerMetadata(sock)` at `connection.js:240` | `isCurrent()` at `connection.js:241`, before the rosters are bootstrapped |
| `await primePermissions()` at `connection.js:259` | `isCurrent()` at `connection.js:260`, before `initializeScheduledJobs(sock)` |
| `await sock.groupFetchAllParticipating()` at `connection.js:422` | `isCurrent()` at `connection.js:427`, before any cache or directory write; also asked at `connection.js:406`, before the request |

The entry check at `session.js:1233` (`#onOpen`) uses the same helper. The warm-up fence is built at `session.js:1302`. It is the same helper plus `accountEpoch()` sampled after the barrier.

A continuation that fails the fence returns without transitioning, emitting or writing session fields.

## Readiness definition

Required (the core barrier, `runConnectionBarrier`, `connection.js:227`), awaited: `activatePendingIfMatching`, `saveBotOwnerMetadata`, owner and admin rosters with `bootstrapOwners`/`bootstrapAdmins`, `primePermissions()`, `initializeScheduledJobs(sock)`. Why: all of it is local (SQLite plus in-memory rosters), it is fast, and a command run before it sees empty rosters and refuses a real admin.

Warm-up (`warmGroupMetadata`, `connection.js:285`): `cacheAllGroups(sock)`. Why: it is a network call that can be slow or fail. The account is usable without it, because per-message reads fall back to `resolveGroupMetadata()` on a miss. It starts after readiness is published and is never awaited by the session. A failure is a `warn` log and nothing else.

Published sequence on `connection: "open"`:

1. `#attempt`, `#nextRetryAt`, `#pairing`, QR and `#lastDisconnect` reset as before.
2. `transportConnected = true`, `runtimeReady = false`.
3. Snapshot for the state already held (`STARTING`, `LINKING` or `RECONNECTING`; any other state is shown as `STARTING`) with `reason: "initializing"`.
4. Await the barrier, then fence.
5. `runtimeReady = true`, socket marked ready, transition to `S.CONNECTED` (`reason: "open"`, `detail: null`).
6. Warm-up starts.

`#openedGeneration` ignores a second `open` on the same socket, so a repeat cannot publish `initializing` over `connected`.

## Failure policy as implemented

- `ACTIVATION_UNSAFE`: `stop({ reason: "activation_unsafe", state: S.ERROR, detail })`, credentials untouched, one `log.error` line (an existing test counts it). It can no longer follow a published `connected`, and it is fenced.
- Any other barrier throw, or a barrier step that reports failure (`saveBotOwnerMetadata()` / `primePermissions()` return `false`): `stop({ reason: "init_failed", state: S.ERROR, detail: INIT_FAILED_DETAIL })`. Credentials untouched, no retry armed, Start is the retry. The detail does not echo the raw error. Staleness is checked before the failure so a replaced/stopped socket does not take a second stop.
- Warm-up failure: `warn`, stay ready, no state change.

Disagreements with the brief: none on the policy. Two things the owner should know:

1. **Epoch is not in the barrier fence, only in the warm-up fence.** Backup activation advances `accountEpoch()` inside the barrier (`activatePendingIfMatching`). An epoch check there would fail every activation. The epoch is sampled after the barrier and guards the warm-up only.
2. **One bounded retry for `init_failed`** is not what I implemented. If the owner prefers it: on the first `init_failed`, call `#scheduleRetry` once with a one-shot flag cleared by the next successful `open`. It would cover a transient `SQLITE_BUSY` during a backup. I did not implement it.

## Per-socket readiness for command dispatch

The session writes `sock[Symbol.for("levix.runtimeReady")]`:

- `false` at adoption (`session.js:921`), before the listeners are attached, so no message reaches a handler first.
- `true` once the barrier has finished (`session.js:1286`).
- `false` wherever the socket stops being current: `#onClose` (`:1324`), `#destroySocket` (`:1088`), `#runLogout` (`:715`), and through `stop()`, `shutdown()` and `setInternetOnline(false)` via `#destroySocket`.

The key and `markRuntimeReady` live in `connection.js` (`RUNTIME_READY`). `message.handler.js` reads the same `Symbol.for` key and imports nothing from the session. There is no module-level singleton; the flag dies with the socket.

The gate is in `processMessage` at `message.handler.js:149`, around `handleCommand`. Anti-spam, blacklist, auto-delete and moderation still run. A message before readiness skips the command with a debug log and is not queued.

**Decision the brief did not make:** only an explicit `false` holds commands. A socket no session ever marked (a test double) is not blocked. Reason: several other test files call `handleIncomingMessage` with unmarked fakes, and I may not edit them. Every production socket is marked `false` at adoption, so production fails closed.

**Second decision:** a held message also skips `host.dispatchAutoReply`, so an auto-reply cannot answer a command the bot declined to read. Moderation still runs.

## Existing assertions

I changed none. Every existing `connected` assertion follows `await h.push({ connection: "open" })`, and `push` returns the whole handler promise. The harness `onOpen` resolves at once, so those assertions hold unchanged. I found no assertion that expects `connected` before the handler finishes. If you know the one you mean, it is not visible in `tests/session.test.mjs` at this base.

## Tests added (all in `tests/session.test.mjs`)

| # | Test | What breaks without it |
|---|---|---|
| 0 | `RUNTIME_READY` equals `Symbol.for("levix.runtimeReady")` | The handler and the session read different keys and the gate silently never fires. |
| 1 | Open keeps the prior state with `reason: "initializing"`, `transportConnected: true`, `runtimeReady: false`, `connected: false`; then `connected` after the barrier; flags reset on stop | `connected` is published before initialization finishes (the original defect). |
| 1b | Same from `LINKING` | A linking session flips to `starting` or `connected` early. |
| 1c | A repeated `open` emits nothing | A duplicate open publishes `initializing` over `connected`. |
| 2 | Recoverable close and 405 during the barrier: the close's verdict stands, no late `connected` (two cases) | A late continuation overwrites `reconnecting` or `disconnected` with `connected`. |
| 3 | `stop()` during the barrier, to `idle` and to `error` (two cases) | A stopped session is resurrected as `connected`. |
| 4 | `logout()` during the barrier: `logged_out` survives, credentials wiped once, no `connected` | The late barrier overwrites the unlink result. |
| 5 | A second socket replaces the first mid-barrier: only the new one reaches ready | A stale continuation marks the new socket ready, or publishes for the old one. |
| 5b | A connection update that waited on a pairing code is stale after `stop()` | The generation is not re-checked after `#onQr`, and `open` is handled on an idle session. |
| 6 | `ACTIVATION_UNSAFE`: no `connected` in the whole `session` and `status_update` sequence, final `error`, credentials untouched | The UI flashes `connected` before the stop, or the stop wipes credentials. |
| 6b | A stale `ACTIVATION_UNSAFE` does not stop again | The stop is not fenced and overwrites the state `stop()` asked for. |
| 7 | Other barrier throw: `error`/`init_failed`, no raw error text, credentials untouched, no retry armed, no `connected` | The failure is swallowed again, or it engages the reconnect ladder on a broken database. |
| 8 | Warm-up rejecting, throwing at once and never settling: session stays `connected` and ready; failures are one warning | A slow or failing group fetch wedges or downgrades the session. |
| 9 | Warm-up fence goes stale on a close, on a stop and on `advanceAccountEpoch()` | A late group write repopulates the previous account's directory (gotcha 26). |
| 9b | Real `warmGroupMetadata`: an answer that lands after the fence turns stale writes no cache and no directory row; a stale call does not fetch; a current call writes | The fence exists in the session but `cacheAllGroups` ignores it. |
| 10 | `processMessage`: `!ping` skipped before and during initialization, runs after readiness, skipped again after `stop()`; auto-reply held and then released | Commands run against unprimed rosters, or a dead socket keeps dispatching. |
| 11 | `runConnectionBarrier` with a stale fence returns `false` and arms no job; control arms once (name narrowed 2026-12-10: proves post-fence work only, not "no writes at all" because `saveBotOwnerMetadata()` runs before the first fence check) | A stale open arms scheduled jobs on a dead socket. |
| 12 | `saveBotOwnerMetadata()` failure (no primaryJid) → `error`/`init_failed`, no `connected`, no retry, creds untouched, socket ended, marked not ready | Owner record missing but session goes connected and OWNER_ONLY commands refuse with no signal. |
| 13 | `primePermissions()` returns `false` → same `init_failed` path | Permission snapshot missing but session goes connected. |
| 14 | Barrier failure lands after fence turns stale (stop during prime) → stop's state/reason wins, no second stop, no retry, no connected | A late failure overwrites the operator's stop/unlink decision. |
| 15 | Control: both succeed (`primePermissions` returns `true`, owner saved) → `connected` once, jobs armed once | A false-positive failure path blocks healthy connects. |
| 16 | `ACTIVATION_UNSAFE` still takes its own path (existing test 6/6b) | The new failure path must not swallow ACTIVATION_UNSAFE. |

Item 11 of the brief (existing regressions: consent gate, 405 with credentials kept, 515 recoverable, the retry ladder, no `process.exit`) is covered by the existing sections of the same file, which I left untouched. `NOT RUN`.

2026-12-10 blocker-fix addendum: tests 12-16 added in the same file (same group, before "commands wait for it"). They cover both barrier-step failures, stale-fence-wins-over-failure, control success, and re-confirm ACTIVATION_UNSAFE. `NOT RUN`.

## Gates

| Gate | Command or manual scenario | Result (PASS/FAIL/NOT RUN/BLOCKED) | Evidence / counts / artifact |
|---|---|---|---|
| Parse check of the four changed `src` files and the test file | `node --check <file>` | PASS (syntax only) | Run on 2026-12-10, Linux, base `4706702` plus working tree. It proves the files parse. It proves nothing about behaviour. |
| Session tests | `node tests/session.test.mjs` | NOT RUN | `node_modules/` absent |
| Backup activation tests (`onOpen: handleConnectionOpen`, one-error-log assertion) | `node tests/backup-activation.test.mjs` | NOT RUN | |
| Group roster sync tests (`cacheAllGroups`) | `node tests/group-roster-sync.test.mjs` | NOT RUN | |
| Low-data tests (`cacheAllGroups` TTL) | `node tests/low-data.test.mjs` | NOT RUN | |
| Message-pipeline tests (`processMessage` gate) | `node tests/auto-delete.test.mjs && node tests/autoreply-decisions.test.mjs && node tests/retry-message-cache.test.mjs && node tests/debug-log.test.mjs` | NOT RUN | |
| Whole suite | `npm test` | NOT RUN | |
| Lint | `npm run lint` | NOT RUN | |
| Plus interoperability (shared contract untouched, so likely a no-op) | `LEVIX_CORE_DIR=$PWD` suite in `levix-plus` | NOT RUN | |

## Remaining risks / blockers

- **Reaction-triggered commands are not gated.** The reaction automation calls `executeCommandInvocation` directly (`events.js:55`). It can run a command inside the barrier window. Closing it needs a change in `events.js` or `command.handler.js`; I did not widen the change.
- **Moderation runs before readiness**, as specified. If `isProtectedMember` consults the owner or admin rosters, a bot admin could be moderated during the window. I did not trace that path.
- **Timing change for injected callers.** A session built without an `onOpen` used to wait for `cacheAllGroups` before `connected`. It no longer does. A test that expected groups cached the moment `push(open)` resolved would break. I found none by grep (`groupFetchAllParticipating` appears only in `backup-activation`, `group-roster-sync`, `low-data`).
- **`warmUp` default.** It is `warmGroupMetadata` only when no `onOpen` is injected. A caller that injects `onOpen` owns its warm-up, which keeps every existing harness free of a real group fetch.
- **Log level.** `cacheAllGroups` failure moved from `logger.error` to `logger.warn`, as the brief asks for the warm-up.
- **Dashboard frontend and Android** still read `connected` and `status`. They stay correct. Neither shows `initializing` text; that is a later phase.

## Next phase recommendation (do not start without owner approval)

The later phase the brief names: add `stage` and `attemptId`, and show `initializing` in the panel and the Android home screen.
