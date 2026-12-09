# Phase 01 — real-device baseline

Read from the owner's own phone over adb on 2026-12-09. Scope held to Levix's
own package: its processes, its UID's battery block, and its own `host.log`.
No WhatsApp data, no message content, no device policy change, no install.

Device: OPPO RMX3636, Android 16 (API 36 target), transport Z5SOYXKFCAGAJRNR.
Installed: `net.leviro.levix` 5.0.4, versionCode 87, updated 2026-12-05, first
installed 2026-10-30. That build runs **Baileys 7.0.2**, so everything here is
a pre-upgrade baseline.

## Processes

| pid | what | elapsed | RSS |
|---|---|---|---|
| 30619 | `net.leviro.levix` (the Kotlin host) | 1 d 1 h 39 m | 136 MB |
| 30853 | `libnode.so` (Node, child of the host) | 1 d 1 h 39 m | 43.8 MB |

PSS total for the host: 11.2 MB, of which 4.1 MB native heap and 1.6 MB Dalvik
heap. Neither process has restarted in over a day.

## Power and data, 17 h 19 m on battery

From the `u0a505` block of `dumpsys batterystats`.

| measure | value |
|---|---|
| CPU, both processes | 1 m 9.9 s user + 28.8 s system = **98.7 s** |
| CPU share of one core | 0.16% |
| Node's share | 1 m 10.5 s user + 23.2 s krn |
| Kotlin host's share | 15.5 s user + 12.9 s krn |
| mobile data | **1.64 MB received, 600 KB sent** (5265 / 5067 packets) |
| mobile radio active | 31 m 58 s (8.4%), 249 activations, 186 ms per packet |
| wake locks held | only `NotificationManagerService:post`, 57.8 s across 833 posts |
| foreground service | the whole 17 h 19 m |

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
| 401 | `loggedOut` | — | — | 12 idle, 8 waiting_for_qr |
| none | — | — | 38 | 755 connected, 6 waiting_for_qr |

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
- **A duplicate `starting` line** is emitted on every reconnect, twice within
  about 30 ms. Cosmetic, in the log and the panel's state feed. Not a crash and
  not fixed here.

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
