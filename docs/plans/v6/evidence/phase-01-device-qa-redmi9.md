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

## Defects found and fixed on branch

Device testing surfaced 2 defects that now have fixes on branch `claude/hopeful-pascal-d0659b`.

### 1. Sticker upload 413 socket reset

A 413 response on a sticker upload reset the socket and broke the next pooled keep-alive request.
A 40-round probe measured 40 of 40 failures with `req.destroy()` and 0 of 40 with `Connection: close`.
Commit `f319dec` fixed this socket reset and added a regression test that fails on revert.

### 2. Stale disconnect error in session state

Previously, `src/core/session.js` cleared `#lastDisconnect` only in `#onOpen()`, carrying prior failures into later pre-connection states.
On Redmi 9, a healthy online `waiting_for_qr` state still reported `code=408 getaddrinfo ENOTFOUND` to the Connection screen.
Clearing `#lastDisconnect` inside `#open()` fixes the defect, and 3 checks in `tests/session.test.mjs` fail without it.

## Check and gate status

No resource gate passed in this session, and both 8 h and 24 h gates remain `NOT RUN`.

| Item | Command or procedure | Platform, commit, date | Result | Evidence |
|---|---|---|---|---|
| Clean install check | `pm list packages` matching `levix` or `leviro` | Android 14 SDK 34 `arm64-v8a` Redmi 9, `ed5a9fd`, 2026-12-09 to 2026-12-10 UTC | PASS | 0 matches before install; isolated `/data/user/0/net.leviro.levix.dev` |
| Runtime boot | Host boot of `net.leviro.levix.dev` | Android 14 SDK 34 `arm64-v8a` Redmi 9, `ed5a9fd`, 2026-12-09 to 2026-12-10 UTC | PASS | Node `v24.22.1` `android` `arm64`; `node sqlite ok`; `node: ca ok 252` before Termux CA warning |
| Offline start handling | 4 Start presses with `Active default network: none`, `wifi_on=0` | Android 14 SDK 34 `arm64-v8a` Redmi 9, `ed5a9fd`, 2026-12-09 to 2026-12-10 UTC | PASS | 4 `disconnected code=408 ENOTFOUND`; 0 retry storms; 0 crashes |
| Live QR pairing | `ping -c 2 8.8.8.8` then QR scan with separate test account | Android 14 SDK 34 `arm64-v8a` Redmi 9, `ed5a9fd`, 2026-12-09 to 2026-12-10 UTC | PASS | 2 of 2 ping at 9.2 ms avg; 515 handshake reached `connected code=null` |
| Stale disconnect state on installed build | Online `waiting_for_qr` after offline 408 errors | Android 14 SDK 34 `arm64-v8a` Redmi 9, `ed5a9fd`, 2026-12-09 to 2026-12-10 UTC | FAIL | Healthy `waiting_for_qr` carried `code=408 getaddrinfo ENOTFOUND`; fixed in `#open()` on branch |
| Session persistence | `am force-stop`, relaunch, Start | Android 14 SDK 34 `arm64-v8a` Redmi 9, `ed5a9fd`, 2026-12-09 to 2026-12-10 UTC | PASS | 2 `starting code=null` lines 1166 ms apart then `connected code=null`; 0 new QR |
| Host log fault scan | Search host log for `EPIPE`, `uncaught`, `fatal`, `crash` | Android 14 SDK 34 `arm64-v8a` Redmi 9, `ed5a9fd`, 2026-12-09 to 2026-12-10 UTC | PASS | 0 matching lines across 4 offline starts, pairing, and restart |
| Memory and storage snapshot | `dumpsys meminfo` across 3 states and data directory size | Android 14 SDK 34 `arm64-v8a` Redmi 9, `ed5a9fd`, 2026-12-09 to 2026-12-10 UTC | PASS | 125953, 351675, 123650 KB TOTAL PSS; 576 kB graphics delta; 1923 kB data dir; not a `RESOURCE-GATES.md` pass |
| Sticker 413 keep-alive probe | 40-round 413 upload probe (`req.destroy()` vs `Connection: close`) | Branch `claude/hopeful-pascal-d0659b`, `f319dec`, 2026-12-09 to 2026-12-10 UTC | PASS | 40 of 40 failures with `req.destroy()`; 0 of 40 with `Connection: close` |
| 8 h resource gate | Connected idle window on Redmi 9 | Android 14 SDK 34 `arm64-v8a` Redmi 9, `ed5a9fd`, 2026-12-09 to 2026-12-10 UTC | NOT RUN | Window marked while connected; 8 h not elapsed; battery exemption absent |
| 24 h resource gate | Connected idle window on Redmi 9 | Android 14 SDK 34 `arm64-v8a` Redmi 9, `ed5a9fd`, 2026-12-09 to 2026-12-10 UTC | NOT RUN | Window marked while connected; 24 h not elapsed; battery exemption absent |
| Battery optimization exemption | Inspect `deviceidle` whitelist | Android 14 SDK 34 `arm64-v8a` Redmi 9, `ed5a9fd`, 2026-12-09 to 2026-12-10 UTC | BLOCKED | 0 Levix entries among 30 whitelist entries; screen-off window stays doze-restricted |
| Live bot messaging | Send and receive live messages through paired bot | Android 14 SDK 34 `arm64-v8a` Redmi 9, `ed5a9fd`, 2026-12-09 to 2026-12-10 UTC | NOT RUN | Live messaging through the bot was not exercised |

## Not done

- The 8 h and 24 h resource gates are `NOT RUN` because neither connected window has elapsed yet.
- A measurement window was marked while connected, so no gate pass can be claimed from this session.
- Battery optimization exemption is `BLOCKED` with 0 Levix entries among 30 entries in the `deviceidle` whitelist.
- Without that exemption, a screen-off window measures a doze-restricted app instead of the intended gate condition.
- Live messaging through the paired bot is `NOT RUN` and was not exercised during this QA session.
- At 2026-12-09 22:29:21 UTC, the orchestrator ran `dumpsys batterystats --reset` 1 time, clearing device-wide battery statistics.
- That reset affects pre-reset battery figures, so later samples read absolute counters and take deltas instead.
