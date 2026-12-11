# Phase 05 evidence: Performance and Power

Date: 2026-12-11. Base `68d4d25`. Merged as four PRs: 05a #220, 05c #218, 05d #219, 05b #221.
Platform for local checks: Linux x64, Node v24.19.0, offline. Android Kotlin tests ran only on the CI runner.

This phase changes how often work happens. It does not measure battery. Every number in the "design-level" column is a count produced by a deterministic test or by reading the code. Nothing here is a battery, CPU, memory or network claim for a device.

## Changes

| id | PR | what changed | files |
| --- | --- | --- | --- |
| 05a | #220 | The foreground notification is posted again only when its text changes, when something forces a refresh (language, theme or locale change, service start), and as a 10 minute safety refresh. `host.log` rotates at 512 KiB per copy with one `.1` backup; reads and clear include the backup. | `LevixHostService.kt`, `HostLog.kt`, new `NotificationRefreshPolicy.kt`, `LogRotation.kt`, two Kotlin test files |
| 05b | #221 | Status polling (2 s transitional, 15 s steady) and log polling (3 s) run through one visibility-gated, single-flight poller. Nothing runs while the tab or WebView is hidden, one run happens when it returns, and a slow request never overlaps the next. The Connection view's extra 1.5 s interval is removed. | `pollSchedule.ts`, `App.tsx`, `ConnectionView.tsx`, `LogsView.tsx`, `tests/poll-schedule.test.mjs` |
| 05c | #218 | `combined.log` rotates at 8 MiB and `error.log` at 2 MiB, one `.1` backup each, checked every 64 KiB written and at startup. A 128 KiB newline-aligned tail is kept in the live file. | `src/utils/logger.cjs`, `tests/logger-rotation.test.mjs` |
| 05d | #219 | The extension host poll is a self-rescheduling timeout: 60 s while no Plus module exists (`absent`), 5 s otherwise, never overlapping a slow reconcile. The media retention trim runs on the first open and then at most once an hour on reconnect; the 6 hour cron is unchanged. | `src/extensions/host.cjs`, `scheduler.cjs`, two test files |

Not changed on purpose: `PARTIAL_WAKE_LOCK` (`net.leviro.levix:host`), the 30 s heartbeat itself, notification channels, alerts. ADR-05 forbids touching the lock without device evidence, and none exists.

## Design-level counts

| item | before | after | basis |
| --- | --- | --- | --- |
| Foreground notification posts, steady idle | 47.9 per hour measured on 5.0.4 (833 in 17 h 24 m, `phase-01-device-baseline.md`) | at most 6 per hour by construction | `NotificationRefreshPolicyTest`: a 120-tick hour with unchanged text posts once per 10 minutes |
| Panel status requests, tab hidden | 240 per hour at 15 s, up to 1800 per hour at 2 s | 0 | `poll-schedule.test.mjs`: 10 hidden minutes, 0 runs; one run when visible again |
| Panel status requests, visible and connected | 240 per hour | 240 per hour | unchanged by design |
| Overlapping panel requests | possible (interval) | 0, one in flight | `poll-schedule.test.mjs` single-flight sections |
| Extension poll ticks, no Plus module | 120 per 10 minutes | at most 10 per 10 minutes | `extensions-host-poll.test.mjs` |
| Media trim passes per reconnect cycle | one on every reconnect | first open, then at most 1 per hour | `scheduler-media-trim.test.mjs` |
| `combined.log` and `error.log` size | unbounded | 8 MiB and 2 MiB live, plus one backup each | `logger-rotation.test.mjs`, 21 checks |
| `host.log` size, per copy | unbounded | 512 KiB live plus one 512 KiB backup | `LogRotationTest` |

## Reviewed with no change

| item | finding |
| --- | --- |
| `sweepExpired` every 6 h | one SQLite pass, `unref`'d, once at boot. Not an idle cost worth removing. |
| sticker upload sweep every 15 min | `readdir` of one folder, `unref`'d. |
| reaction lookup sweep every 60 s | in-memory, `unref`'d, exists only while an intake exists. |
| consent poll 5 s | only in `consent_required`, cancelled on any other transition. |
| Plus entitlement refresh | disarmed in this tree (`TRUSTED_KEYS` is empty). |
| unattended 24 hour run | not started (owner rule). |
| bounded concurrency | sticker queue (2 running, 16 waiting), media operations and AI tools already bounded; nothing unbounded found. |

## Verification

| check | result |
| --- | --- |
| `node tests/run.mjs logger` | PASS, 52 checks (21 new) |
| `node tests/run.mjs extension` | PASS, 927 checks, 0 failed (18 + 6 new) |
| `node tests/run.mjs poll-schedule` | PASS, 63 checks (new) |
| Plus interoperability, `LEVIX_CORE_DIR` set to the 05d branch | PASS, 390 pass, 0 fail, 0 skipped |
| `npm run build:frontend`, `tsc --noEmit`, `npm run lint` for 05b | PASS, 0 lint errors |
| Android Kotlin unit tests (`:app:testDebugUnitTest`) | PASS on the CI runner (PR #220). BLOCKED locally: Gradle refuses the staged Node runtime stamp and re-staging needs a download. |
| CI on all four PRs | PASS (tests, package, sea x3, docker, android, CodeQL) |
| mutation 05d: poll delay forced to 5 s | killed: "at most 10 ticks in ten minutes", 2 FAIL |
| mutation 05d: trim on every reconnect | killed: "a file that only aged since the last trim survives" |
| mutation 05b: visibility gate removed | killed: "reschedule while hidden schedules nothing" |
| mutation 05b: single-flight guard removed | first run did NOT fail any check, so a test was added ("visibility returning during an in-flight run never starts a second concurrent run"); the mutation now fails 3 named checks |

One CI run on 05b failed once on `debug-log.test.mjs` ("a passcode value is gone"). The probe `9999` can occur inside the record's epoch time. Fixed in #223 with an 8 digit probe; not related to the poller.

## Device gates

| gate | result |
| --- | --- |
| Foreground notification posts per hour on a device (target at most 10) | NOT RUN, BLOCKED: no device attached |
| Doze behavior, 8 h and 24 h energy | NOT RUN, BLOCKED: need the dedicated test device |
| Idle CPU and RSS | NOT RUN, BLOCKED |
| WebView visibility behavior on Android | NOT RUN, BLOCKED |

The owner's personal phone is not used for any of these.

## Remaining risk

- A swiped or OEM-dropped foreground notification can stay absent for up to 10 minutes before the safety refresh posts it again (it was one heartbeat, 30 s, before). Device behavior unverified.
- A Plus module copied onto disk while Levix runs is noticed within 60 s instead of 5 s. An entitlement change still reconciles at once (`extensions-host-poll.test.mjs`).
