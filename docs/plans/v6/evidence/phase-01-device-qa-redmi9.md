# Phase 01: real-device QA on Redmi 9

The orchestrator measured the QA Android build over adb on 2026-12-09 and 2026-12-10 UTC.
Device under test is Redmi 9 (`lancelot`) running LineageOS `lineage_lancelot-userdebug 14 UQ1A.240105.004`.
Hardware and platform specs are Android 14, SDK 34, SoC `mt6768`, `MemTotal` 3835328 kB, transport `fcc3e4fb0404`.
Installed build is `net.leviro.levix.dev`, label "Levix QA", versionName 5.0.4, versionCode 88, ABI `arm64-v8a`.
The package targets SDK 36 with minSdk 29 and came from CI run 48414992191 on commit `ed5a9fd`.

## Baseline scope

The Phase 01 baseline in `phase-01-device-baseline.md` uses OPPO `RMX3636` on Android 16 with transport `Z5SOYXKFCAGAJRNR`.
That phone runs production `net.leviro.levix` 5.0.4 versionCode 87, and `RESOURCE-GATES.md` thresholds derive from it.
These Redmi 9 figures form a 2nd baseline and are not comparable to `RESOURCE-GATES.md` thresholds.
Direct threshold comparison is invalid because SoC, Android version, and total memory differ between both devices.

Before installation, `pm list packages` matched 0 entries for `levix` or `leviro` on this phone.
No production package was overwritten, and no existing WhatsApp pairing was present to preserve here.
The QA build installed alone with its own isolated data directory at `/data/user/0/net.leviro.levix.dev`.

## Runtime

The embedded runtime reported Node `v24.22.1` on platform `android` and architecture `arm64` during host startup.
Startup logs recorded both `node sqlite ok` and `node: ca ok 252` during host initialization.
The Termux CA warning appeared after `node: ca ok 252` in the host log output.
That ordering confirms `host-boot.mjs` loaded the CA list before OpenSSL probed the Termux path.

## Pairing, measured

The 1st start ran offline with `Active default network: none` and `wifi_on=0` on the device.
Each of 4 Start presses ended with `state=disconnected code=408 reason=WebSocket Error (getaddrinfo ENOTFOUND web.whatsapp.com)`.
The host showed 0 retry storms and 0 crashes across all 4 offline start attempts.
This matches the documented rule that a pairing attempt closing before scan is not retried.

After Wi-Fi connected, `ping -c 2 8.8.8.8` returned 2 of 2 replies at 9.2 ms average.
The owner scanned the QR with a separate test account and paired through this sequence:

```
waiting_for_qr -> linking -> reconnecting code=515 (Stream Errored, restart required)
               -> starting code=515 -> connected code=null
```

Code 515 is the normal login handshake described in `AGENTS.md` and is not a pairing failure.

## Session persistence and faults

Running `am force-stop` followed by relaunch and Start logged `starting code=null` 2 times before `connected code=null`.
No `waiting_for_qr` state and no new QR appeared, proving the saved pairing survived the restart.
The 2 `starting` lines occurred 1166 ms apart during that restart sequence on the device.
No duplicate socket forms because `start()` awaits an in-flight `#starting` and `BUSY_STATES` blocks a 2nd socket.

A force-stop does not auto-resume the host because Android treats it as a user-initiated stop.
For system kills, `LevixHostService` returns `START_STICKY`, and `BootReceiver` restarts after reboot when `HostPrefs.wantedRunning` is true.
Across the full session, the host log held 0 lines matching `EPIPE`, `uncaught`, `fatal`, or `crash`.
That clean log count covers all 4 no-network attempts, live QR pairing, and the force-stop restart.

## Memory and storage, measured

All memory figures below are in KB and come from `dumpsys meminfo` on the Redmi 9.

| condition | Java | Native | Code | Graphics | TOTAL PSS | Swap PSS |
|---|---|---|---|---|---|---|
| home screen, idle, unpaired | 17632 | 15636 | 17816 | 60252 | 125953 | 377 |
| panel WebView loaded, QR showing | 17820 | 75948 | 21028 | 190672 | 351675 | 16108 |
| connected, panel closed | 18716 | 14008 | 16044 | 57320 | 123650 | 471 |

Graphics changed by 576 kB across 2 consecutive open-panel samples, showing a footprint plateau rather than a leak.
The panel WebView accounts for the entire memory difference between row 2 and row 3 above.
After pairing, the data directory measured 1923 kB total, with `levix.db` at 4 kB and `logs` at 63 kB.

## 8 h resource gate, measured

An unattended connected idle window ran on Redmi 9 (`lancelot`), Android 14 SDK 34, `arm64-v8a`, transport `fcc3e4fb0404`, running QA build `net.leviro.levix.dev` versionCode 88, 5.0.4, built from `ed5a9fd`, paired with a separate test account.
Window start was recorded at `2026-12-09T22:56:40Z`; closing samples ran at `2026-12-10T06:57:34Z` (8.01 h elapsed) and `2026-12-10T07:00Z` (8.06 h elapsed).
The workstation was suspended for part of the window and the USB cable was disconnected; the phone kept running unattended and the 8 h gate was measured from `adb` on the device.

### Process identity

Measured from `adb` (`dumpsys meminfo net.leviro.levix.dev`):

- Process ID was `25051` at window start and remained `25051` at 8.06 h.
- One continuous process ran across the window, with no crash, no restart, no system kill, and no `START_STICKY` re-entry.

### Memory

Measured from `dumpsys meminfo net.leviro.levix.dev` (values in KB; `-` indicates not recorded at that sample):

| Elapsed | Timestamp (UTC) | TOTAL PSS | TOTAL RSS | TOTAL SWAP PSS | Graphics | Notes |
|---|---|---|---|---|---|---|
| 0 h | `2026-12-09T22:56:40Z` | 123650 | 213996 | 471 | 57320 | window start, connected, panel closed |
| 7.80 h | - | 80368 | - | - | 4016 | |
| 7.97 h | - | 58383 | - | - | - | |
| 8.01 h | `2026-12-10T06:57:34Z` | 45297 | - | - | - | |
| 8.06 h | `2026-12-10T07:00Z` | 42357 | 111868 | 10192 | - | |

### Storage

Measured with `du -sk` under `/data/user/0/net.leviro.levix.dev`:

- Total app data directory size was 1923 KB at window start, 3135 KB at 7.80 h, and 3139 KB at 8.06 h.
- At 8.06 h, `levix.db-wal` was 2912 KB of the 3139 KB total, and `levix.db` itself was 4 KB.
- `levix.db-wal` measured 2908 KB at 7.80 h and 2912 KB at 7.97 h, 8.01 h, and 8.06 h, growing 4 KB in the last 26 minutes.
- `src/db/db.cjs:51` sets `PRAGMA journal_mode = WAL` and sets no `wal_autocheckpoint`, so SQLite's default of 1000 pages applies. At the default 4096 byte page size that is about 4 MB, and 2912 KB is 728 pages.
- The explicit `wal_checkpoint(TRUNCATE)` at `src/db/db.cjs:975` runs on shutdown and after a backup, and did not run during this window.

### Connection behaviour

Measured from the app's `host.log` (structured `state=` lines only):

- The window recorded 7 `state=reconnecting` and 8 `state=connected` lines; every reconnect recovered.
- The last reconnect logged `state=reconnecting code=428 reason=Connection Terminated` at `2026-12-10T05:59:08.297Z`, then `state=starting` (`state=starting code=428`) at `2026-12-10T05:59:13.309Z`, then `state=connected` at `2026-12-10T05:59:15.286Z`.
- The gap from close to the next attempt was 5.0 seconds, which is rung 1 of the 5/10/15/20/25 ladder in `RETRY_SCHEDULE_MS`. Recovery took 7.0 seconds end to end.
- That `state=starting code=428` line is a second observation of the stale disconnect defect that versionCode 88 predates; commit `2bc648f` fixes it and is not in versionCode 88.
- Across the window, `host.log` had 0 lines matching `EPIPE`, `uncaught`, `fatal`, or `crash`.

### Power and wake lock

Measured from `dumpsys batterystats`, `pm list packages -U`, and `dumpsys power`:

- Over `7h 37m 55s` on battery in `dumpsys batterystats`, device capacity was 3683 mAh, computed device drain was 451 mAh, and actual drain was 295 to 331 mAh.
- UID `u0a361` (`net.leviro.levix.dev` per `pm list packages -U`) was attributed 31.2 mAh: 0.85% of capacity over 7.6 hours, about 0.11% per hour, and 6.9% of the 451 mAh computed device drain.
- The global `wakelock` line was 29.8 mAh over `7h 18m 20s`, and the global `idle` line was 69.3 mAh over `7h 37m 56s` attributed to no app.
- Levix's own CPU time in that window was `28m 15s`.
- `dumpsys power` showed `PARTIAL_WAKE_LOCK 'net.leviro.levix:host'` acquired `8h 4m 17s` earlier and still held, which Android marks `LONG`. `LevixHostService.kt:226` acquires it.
- Because the wake lock remained held, the device did not enter deep sleep while Levix ran (`Time on battery` reported realtime equal to uptime). This is the measured cost rather than a defect: a bot holding a WhatsApp socket needs the CPU reachable, and 31.2 mAh over 7.6 hours is the measured price.
- At 8.06 h, battery level was 78% and temperature was 23.1 C. No battery level was recorded at window start, so battery delta across the window is not measurable.

### What this gate does not cover

- The 24 h gate was not run because the window was stopped at 8.06 h after the 8 h sample by the owner's decision on 2026-12-10; a 24 h result needs a fresh window.
- No live bot messaging was exercised during the window.
- The battery optimization exemption is still absent (0 Levix entries among 30 `deviceidle` whitelist entries).
- No battery level was recorded at window start, so battery delta across the window is not measurable.
- The workstation was suspended for part of the window and the USB cable was disconnected, so sampling is not evenly spaced.
- These figures are a 2nd baseline from a Redmi 9 and are not comparable to the OPPO `RMX3636` thresholds in `RESOURCE-GATES.md`.

## Defects found and fixed on branch

Device testing surfaced 2 defects that now have fixes on branch `claude/hopeful-pascal-d0659b`.

### 1. Sticker upload 413 socket reset

A 413 response on a sticker upload reset the socket and broke the next pooled keep-alive request.
A 40-round probe measured 40 of 40 failures with `req.destroy()` and 0 of 40 with `Connection: close`.
Commit `f319dec` fixed this socket reset and added a regression test that fails on revert.

### 2. Stale disconnect error in session state

Previously, `src/core/session.js` cleared `#lastDisconnect` only in `#onOpen()`, carrying prior failures into later pre-connection states.
On Redmi 9, a healthy online `waiting_for_qr` state still reported `code=408 getaddrinfo ENOTFOUND` to the Connection screen, and during the 8 h window a reconnect attempt logged `state=starting code=428` at `2026-12-10T05:59:13.309Z` after `code=428 reason=Connection Terminated`.
Clearing `#lastDisconnect` inside `#open()` in commit `2bc648f` (not in versionCode 88) fixes the defect, and 3 checks in `tests/session.test.mjs` fail without it.

## Check and gate status

The 8 h resource gate is `PASS` on this 2nd baseline; the 24 h resource gate is `NOT RUN` because the window was stopped at 8.06 h by the owner's decision on 2026-12-10.

| Item | Command or procedure | Platform, commit, date | Result | Evidence |
|---|---|---|---|---|
| Clean install check | `pm list packages` matching `levix` or `leviro` | Android 14 SDK 34 `arm64-v8a` Redmi 9, `ed5a9fd`, 2026-12-09 to 2026-12-10 UTC | PASS | 0 matches before install; isolated `/data/user/0/net.leviro.levix.dev` |
| Runtime boot | Host boot of `net.leviro.levix.dev` | Android 14 SDK 34 `arm64-v8a` Redmi 9, `ed5a9fd`, 2026-12-09 to 2026-12-10 UTC | PASS | Node `v24.22.1` `android` `arm64`; `node sqlite ok`; `node: ca ok 252` before Termux CA warning |
| Offline start handling | 4 Start presses with `Active default network: none`, `wifi_on=0` | Android 14 SDK 34 `arm64-v8a` Redmi 9, `ed5a9fd`, 2026-12-09 to 2026-12-10 UTC | PASS | 4 `disconnected code=408 ENOTFOUND`; 0 retry storms; 0 crashes |
| Live QR pairing | `ping -c 2 8.8.8.8` then QR scan with separate test account | Android 14 SDK 34 `arm64-v8a` Redmi 9, `ed5a9fd`, 2026-12-09 to 2026-12-10 UTC | PASS | 2 of 2 ping at 9.2 ms avg; 515 handshake reached `connected code=null` |
| Stale disconnect state on installed build | Online `waiting_for_qr` after offline 408 errors; reconnect `state=starting` after `code=428` in 8 h window | Android 14 SDK 34 `arm64-v8a` Redmi 9, `ed5a9fd`, 2026-12-09 to 2026-12-10 UTC | FAIL | Healthy `waiting_for_qr` carried `code=408 getaddrinfo ENOTFOUND`, and 8 h window logged `state=starting code=428` at `2026-12-10T05:59:13.309Z`; fixed in `2bc648f` (not in versionCode 88) |
| Session persistence | `am force-stop`, relaunch, Start | Android 14 SDK 34 `arm64-v8a` Redmi 9, `ed5a9fd`, 2026-12-09 to 2026-12-10 UTC | PASS | 2 `starting code=null` lines 1166 ms apart then `connected code=null`; 0 new QR |
| Host log fault scan | Search host log for `EPIPE`, `uncaught`, `fatal`, `crash` | Android 14 SDK 34 `arm64-v8a` Redmi 9, `ed5a9fd`, 2026-12-09 to 2026-12-10 UTC | PASS | 0 matching lines across 4 offline starts, pairing, and restart |
| Memory and storage snapshot | `dumpsys meminfo` across 3 states and data directory size | Android 14 SDK 34 `arm64-v8a` Redmi 9, `ed5a9fd`, 2026-12-09 to 2026-12-10 UTC | PASS | 125953, 351675, 123650 KB TOTAL PSS; 576 kB graphics delta; 1923 kB data dir; not a `RESOURCE-GATES.md` pass |
| Sticker 413 keep-alive probe | 40-round 413 upload probe (`req.destroy()` vs `Connection: close`) | Branch `claude/hopeful-pascal-d0659b`, `f319dec`, 2026-12-09 to 2026-12-10 UTC | PASS | 40 of 40 failures with `req.destroy()`; 0 of 40 with `Connection: close` |
| 8 h resource gate | Unattended 8.06 h connected window (`2026-12-09T22:56:40Z` to `2026-12-10T07:00Z`) via `adb`: `dumpsys meminfo net.leviro.levix.dev`, `du -sk`, `host.log`, `dumpsys batterystats`, `pm list packages -U`, `dumpsys power` | Android 14 SDK 34 `arm64-v8a` Redmi 9, `ed5a9fd`, 2026-12-09 to 2026-12-10 UTC | PASS | Continuous pid 25051 (0 crashes, 0 restarts, 0 fault lines); TOTAL PSS 123650 to 42357 KB; data dir 1923 to 3139 KB (`levix.db-wal` 2912 KB); 7 of 7 reconnects recovered (8 `state=connected`); UID `u0a361` 31.2 mAh over `7h 37m 55s` (0.85% of 3683 mAh); 2nd baseline only, not comparable to `RESOURCE-GATES.md` |
| 24 h resource gate | Connected idle window on Redmi 9 (`2026-12-09T22:56:40Z` start) | Android 14 SDK 34 `arm64-v8a` Redmi 9, `ed5a9fd`, 2026-12-09 to 2026-12-10 UTC | NOT RUN | Window was stopped at 8.06 h by the owner's decision on 2026-12-10 (would have reached 24 h at `2026-12-10T22:56:40Z`); a 24 h result needs a fresh window; battery exemption absent |
| Battery optimization exemption | Inspect `deviceidle` whitelist | Android 14 SDK 34 `arm64-v8a` Redmi 9, `ed5a9fd`, 2026-12-09 to 2026-12-10 UTC | BLOCKED | 0 Levix entries among 30 whitelist entries; held `PARTIAL_WAKE_LOCK 'net.leviro.levix:host'` kept CPU out of deep sleep during 8 h window, but intended exemption condition is unmet |
| Live bot messaging | Send and receive live messages through paired bot | Android 14 SDK 34 `arm64-v8a` Redmi 9, `ed5a9fd`, 2026-12-09 to 2026-12-10 UTC | NOT RUN | Live messaging through the bot was not exercised |

## Not done

- The 24 h resource gate is `NOT RUN` because the connected window started at `2026-12-09T22:56:40Z` was stopped at 8.06 h by the owner's decision on 2026-12-10 (would have reached 24 h at `2026-12-10T22:56:40Z`); a 24 h result needs a fresh window.
- Battery optimization exemption is `BLOCKED` with 0 Levix entries among 30 entries in the `deviceidle` whitelist.
- Even though the held wake lock kept the device out of deep sleep during the 8 h window, the intended battery optimization exemption condition is still unmet.
- Live messaging through the paired bot is `NOT RUN` and was not exercised during this QA session.
- At 2026-12-09 22:29:21 UTC, the orchestrator ran `dumpsys batterystats --reset` 1 time, clearing device-wide battery statistics.
- That reset affects pre-reset battery figures, so later samples read absolute counters and take deltas instead.
