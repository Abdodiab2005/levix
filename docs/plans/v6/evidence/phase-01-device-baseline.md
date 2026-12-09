# Phase 01 — real-device baseline

Read from the owner's own phone over adb on 2026-12-09. Scope held to Levix's
own package: its processes, its UID's battery block, and its own `host.log`.
No WhatsApp data, no message content, no device policy change, no install.

Device: OPPO RMX3636, Android 16 (API 36 target), transport Z5SOYXKFCAGAJRNR.
Installed: `net.leviro.levix` 5.0.4, versionCode 87, updated 2026-12-05, first
installed 2026-10-30. That build runs **Baileys 7.0.2**, so everything here is
a pre-upgrade baseline.

## Memory, both processes

`dumpsys meminfo <pid>` at 1 d 2 h 03 m uptime. USS is Private Dirty plus
Private Clean, which is what the kernel would reclaim if the process exited.

| | host (pid 30619) | Node (pid 30853) | both |
|---|---|---|---|
| **USS** | 4648 KB | 24888 KB | **29536 KB (29 MB)** |
| Private Dirty | 3364 KB | 11396 KB | 14760 KB |
| Private Clean | 1284 KB | 13492 KB | 14776 KB |
| **PSS, resident** | 7955 KB | ~24900 KB | **~32.9 MB** |
| **Swap PSS (ZRAM)** | 1596 KB | 75124 KB | **76720 KB (75 MB)** |
| RSS | 138248 KB | 28744 KB | 167 MB |

Read the `TOTAL PSS` line with care: on Android 16 it adds swap, so Node's
`TOTAL PSS: 100026` is about 24.9 MB resident plus 75.1 MB in ZRAM, not 100 MB
of memory in use. Summing the Pss column of Node's own rows gives 24958 KB,
which is the resident figure.

**The live working set is 29 MB of USS.** The device has compressed 75 MB of
Node's pages into ZRAM and left them there, which is what a long-running
process with a large cold heap looks like. Quoting the 167 MB RSS, or the `ps`
reading of 135 MB for the host, overstates the cost by five times.

Neither process has restarted in over a day.

## Power and data, 17 h 24 m on battery

From the `u0a505` block of `dumpsys batterystats`.

| measure | value |
|---|---|
| CPU, the UID, on battery | u=1 m 10.178 s + s=28.991 s = **99.17 s** |
| CPU share of one core | 0.16% of 62648 s |
| mobile data | **1.64 MB received, 600 KB sent** (5265 / 5067 packets) |
| mobile radio active, for Levix | 31 m 58.245 s, 249 activations, 186 ms per packet |
| radio share of the battery window | **3.06%** (1918.2 s of 62648 s) |
| wake locks held | only `NotificationManagerService:post`, 57.8 s across 833 posts |
| foreground service | the whole window |

### Three numbers that do not add up, and why

**The per-process CPU lines exceed the UID total.** `Proc libnode.so` reports
70.650 s usr + 23.320 s krn and `Proc net.leviro.levix` 15.620 s + 12.960 s,
which sum to 122.55 s against the UID's 99.17 s. libnode's user time alone
(70.650 s) exceeds the UID's user total (70.178 s), so the two cannot be
measuring the same thing. They are not: the UID line is per-UID kernel
accounting reset at the battery-session boundary and covers the 17 h 24 m on
battery, while the `Proc` lines accumulate over each process's whole life,
which is 1 d 2 h here. **Quote the UID line for a battery window**, and treat
the `Proc` split as a lifetime ratio only: Node does roughly 77% of the work.

**The radio percentage is not wall clock.** Android prints
`Mobile radio active: 31m 58s 245ms (8.4%)` for the UID, but 1918.2 s of the
62648 s battery window is 3.06%. Device-wide lines in the same dump do use the
battery window (`Cellular Rx time: 58m 46s 518ms (5.6%)`, and
3526.5 s / 62648 s = 5.63%), so the per-UID denominator is a different one,
most likely the device's total mobile-radio-active time. This dump prints no
such total, so the denominator could not be confirmed. **3.06% is the figure
with a denominator anyone can check.**

**`starting` outnumbers `reconnecting` two to one.** Exact counts over the six
weeks: 1636 `starting`, 791 `reconnecting`, 755 `connected`, 37 `paused`. A
paired install reached `starting` twice per attempt, once before the socket was
created and once after, so 791 x 2 = 1582, and the remaining 54 are the 38
manual starts (`code=null`), 12 x 515 and 4 x 401 that take their own path:
1582 + 54 = 1636. The duplicate is the bug this baseline found and
`src/core/session.js` now fixes, with `tests/session.test.mjs` asserting one
event per start. **The real reconnect count is 791, not 1636.**


Levix holds no wake lock of its own. The only one charged to it is Android's
own notification post for the foreground-service notification, 833 of them in
17 h, about 49 an hour, ~70 ms each.

Device-wide context for the same window: 3154 mAh discharged, 2313 mAh of it
with the screen on, 5 h 56 m of screen time. Levix's 98.7 s of CPU and 32 m of
radio sit inside that.

Data works out at **about 3.1 MB a day**, which is the low-data design goal
measured rather than asserted.

## What the connection actually does

`host.log`, 453 KB, 2026-10-30 to 2026-12-09. Every `state=` transition with
its close code:

| code | meaning | reconnecting | starting | other |
|---|---|---|---|---|
| 428 | `connectionClosed` | 451 | 908 | 23 paused |
| 408 | `connectionLost` / `timedOut` | 331 | 668 | 14 paused |
| 515 | `restartRequired` | — | 12 | — |
| 500 | `badSession` | — | 6 | — |
| 401 | `loggedOut` | — | 4 | 12 idle, 8 waiting_for_qr |
| none | — | — | 38 | 755 connected, 6 waiting_for_qr |

The `starting` column is doubled by the duplicate-event bug described above.
Halve it for 428 and 408 to read actual attempts.

Five codes in six weeks: 428, 408, 515, 500, 401. **No 440 and no 405 at all.**

A typical recovery, 2026-12-09:

```
12:03:32  reconnecting code=408
12:03:37  starting      code=408      (5 s later: RETRY_SCHEDULE_MS[0])
12:03:38  connected
```

Six of those in twenty minutes, each back to `connected` without re-pairing.
The 5 s gap is the first rung of the ladder in `src/config/constants.js`,
observed rather than inferred.

### What this settles for the 7.2.0 migration

- **Session persistence holds.** The pairing survived 755 `connected` events
  and six weeks, including 12 stops.
- **`badSession` (500) occurred six times and recovered every time.** Baileys
  7.2.0's enum now states that 500 keeps the credentials and should be retried
  with backoff. Levix already did, and this is the evidence that it was right.
- **408 is the common close on mobile**, 331 reconnects. 7.2.0 widens 408 to
  cover a code-less stream error as well, so that path gets more traffic, not
  different handling.
- **401 is exercised on a real device**, 12 times ending `idle` and 8 ending
  `waiting_for_qr`. 7.2.0 adds two more ways to reach 401 (a `<conflict>` other
  than `replaced`, and `code="516"`), both of which clear the credentials.
  Neither appears in six weeks of this log.
- **A duplicate `starting` line** was emitted on every reconnect, twice within
  about 30 ms, which doubled every count in the table above.
  `src/core/session.js` now announces a paired start once, and
  `tests/session.test.mjs` fails if it announces twice.

## The EPIPE crash loop

No `EPIPE` line anywhere in `host.log`. The 13 exit lines are all
`node exited after user stop code=0`.

That absence is itself a finding: the 2026-12-07 crash loop filed 130 crash
reports and left **nothing** in the host log. A Node fatal whose stdout is the
closed pipe cannot reach the host log either, because the host log is written
from the lines the host reads off that same pipe. The crash-report files were
the only trace. Both halves of the fix are now in
(`src/utils/stdio.cjs` at 8f4ec21, `NodeRuntime.pumpOutput` at 4c87986), and
neither is on this device yet.

## Not done

- **Pairing a fresh account.** Needs a QR scanned in the owner's WhatsApp.
- **Upgrade and rollback on the device.** Needs an APK built from this branch,
  and an install on a phone with a live pairing. The APK cannot be built on this
  machine: `android/scripts` wants the pinned `libnode.so` and an ffmpeg built
  from source, and `~/.cache/levix-build/levix-app-stage` holds neither. The
  cached APKs are from 2026-10-27, older than the installed build. A rollback
  test also risks the pairing, because a downgrade that Android refuses leaves
  uninstall as the only route and that wipes the data directory.
- **On-device message encryption and decryption.** Reading real traffic means
  reading the owner's messages. Covered instead by a real libsignal 7 session in
  `tests/signal-session-privacy.test.mjs`: prekey bundle, `pkmsg`, `msg`, both
  directions decrypted, zero console output.
