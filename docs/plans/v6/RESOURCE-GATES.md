# Resource, reliability and latency gates — v5.1.0 (`docs/plans/v6/`)

This document sets the numeric regression thresholds owed by
`QUALITY-GATES.md:28` and `PHASE-00-PLAN.md §11.2`. Thresholds are derived from
the real-device measurement in `evidence/phase-01-device-baseline.md`, taken on
2026-12-09 from the owner's phone under read-only, package-scoped adb rules
(ADR-13).

**Pre-upgrade baseline notice.** Every measured value below comes from
`net.leviro.levix` **5.0.4** (`versionCode 87`, **Baileys 7.0.2**, `libsignal`
6.0.1) on OPPO `RMX3636` (Android 16, API 36 target), before the Baileys
`7.2.0` / `baileys-core` WASM upgrade and before Phases 02 through 06. The
first post-upgrade measurement is therefore a **comparison** against this
baseline and **not a release pass on its own**. A pass requires meeting every
applicable gate below under comparable battery-window conditions, and controlled
8 h / 24 h idle energy gates remain `BLOCKED` until a dedicated QA handset is
available (`PHASE-00-PLAN.md §4`).

## Baseline accounting rules

Four measurement pitfalls were confirmed in
`evidence/phase-01-device-baseline.md` and must be avoided on every rerun:

- **CPU:** read the UID `CPU` line (`u=... + s=...`) in `dumpsys batterystats`,
  which resets at the battery-session boundary (`99.17 s` over `62648 s`). Do
  not sum `Proc` lines (`122.55 s`), which accumulate over full process uptime
  (1 d 2 h).
- **Mobile radio share:** compute `mobile_radio_active_s / battery_window_s`
  (`1918.245 / 62648 = 3.06%`). Do not quote Android's per-UID percentage
  (`8.4%`), whose denominator is not the battery window.
- **Resident PSS:** sum the non-swap resident `Pss Total` rows for host and
  Node (`~32.9 MB`). On Android 16, `TOTAL PSS` adds `SwapPss Dirty` (ZRAM),
  making Node print `100026 KB` instead of `~24900 KB` resident.
- **Reconnect count:** count `state=reconnecting` transitions (`791` in six
  weeks), not pre-fix `state=starting` lines (`1636`, doubled by the duplicate
  start-event bug fixed at commit `33ccd6c`).

All commands below are read-only and scoped to `net.leviro.levix`. Never run
`batterystats --reset`, `deviceidle force-idle`, broad `logcat`, or any read of
`com.whatsapp` on the owner's everyday phone (`PHASE-00-PLAN.md §4`).

## Resource and stability regression gates

Thresholds normalize battery-window metrics to the measured 17 h 24 m window
(`62648 s`) or per-hour / per-day rates so windows of different length stay
comparable. Require at least a 6 h unplugged window for battery-stats
comparisons.

| Metric | Measurement (exact adb command) | Measured 5.0.4 baseline | Regression threshold (margin and rationale) | Action when exceeded |
|---|---|---|---|---|
| CPU on battery (UID total) | `adb shell dumpsys batterystats --charged net.leviro.levix` (UID `CPU` line `u + s`, normalized to `62648 s` and `s/h`) | `99.17 s` (`u=70.178 s + s=28.991 s`; `0.16%` of one core; `5.70 s/h`) over `62648 s` | **<= 150 s** per 17 h 24 m window (`<= 8.6 s/h`, `<= 0.24%` of one core); **+50% margin** over `99.17 s` because cellular reconnect bursts and `baileys-core` WASM crypto vary with network traffic, while >+50% signals a timer spin or crash loop | FAIL gate; cross-check `host.log` reconnect counts, isolate repeating timers (`phase-00-D §1.3`), capture 30 s Perfetto trace on QA device; block release |
| USS, both processes (host + Node) | `adb shell dumpsys meminfo $(adb shell pidof net.leviro.levix)` and `adb shell dumpsys meminfo <node-pid>` (PID from `adb shell ps -A \| grep libnode.so`; sum `Private Dirty + Private Clean`) | `29536 KB` (`29 MB`: host `4648 KB` + Node `24888 KB`) at 1 d 2 h uptime | **<= 45000 KB** (`~44 MB`) combined; **+52% margin** (+15 MB over `29536 KB`) to absorb `baileys-core` Rust/WASM pages and `protococktail` without hiding a heap leak; no monotonic growth over 24 h | FAIL gate; diff `dumpsys meminfo` heap sections against 5.0.4 table (`phase-01-device-baseline.md:17-24`) and audit Node cache bounds; block Phase 01/05/07 sign-off |
| Resident PSS, both processes (excl. ZRAM) | Same `adb shell dumpsys meminfo <pid>` for host and Node; sum resident non-swap `Pss Total` rows | `~32.9 MB` (host `7955 KB` + Node `~24900 KB`, row sum `24958 KB`) | **<= 50 MB** combined; **+52% margin** over `32.9 MB`, matching the USS budget for WASM/shared-library growth while keeping resident RAM safe on ARMv7/ARM64 phones | FAIL gate; inspect Native Heap, `.so` mmap, and Node resident rows; fix regression before merge |
| Swap PSS (ZRAM), both processes | Same `adb shell dumpsys meminfo <pid>` for host and Node (`SwapPss Dirty` total) | `76720 KB` (`75 MB`: host `1596 KB` + Node `75124 KB`) | **<= 115000 KB** (`~112 MB`) combined; **+50% margin** over `76720 KB` because Android compresses cold Node/WASM heap pages into ZRAM across multi-day uptime, while >+50% indicates retained dead objects spilling to swap | FAIL gate; audit listener/cache retention in Node and re-measure at 24 h uptime to verify plateau rather than steady climb |
| RSS, both processes (secondary) | Same `adb shell dumpsys meminfo <pid>` (`TOTAL RSS` for host + Node) | `167 MB` (host `138248 KB` + Node `28744 KB`) | **<= 220 MB** combined; **+32% margin** over `167 MB` (informational bound: USS and resident PSS govern because RSS double-counts shared Android mappings by ~5x) | Investigate shared-library or asset bloat; block release only if USS or resident PSS also fails |
| Mobile data (RX + TX) | `adb shell dumpsys batterystats --charged net.leviro.levix` (`Mobile network:` RX + TX bytes, scaled to 24 h rate) | `1.64 MB` RX + `600.15 KB` TX (`2.23 MB` in `17 h 24 m`, `~3.1 MB/day`; `5265` / `5067` packets) | **<= 4.65 MB/day** (`<= 3.37 MB` per 17 h 24 m); **+50% margin** over `3.1 MB/day` for day-to-day chat variance and prekey refills (`INITIAL_PREKEY_COUNT` is 812 in both 7.0.2 and 7.2.0), while catching accidental history sync or polling loops | FAIL low-data gate; check `syncFullHistory: false` (`baileys.config.js:71`), prekey upload rate, and panel polls; block release |
| Mobile radio active share and activations | `adb shell dumpsys batterystats --charged net.leviro.levix` (`Mobile radio active:` duration and activation count; divide by battery-window seconds) | `31 m 58.245 s` (`3.06%` of `62648 s`), `249` activations (`14.3/h`), `186 ms/packet` | **<= 4.6%** of battery window (`<= 48 min` per 17 h 24 m) and **<= 21.5 activations/h** (`<= 375` per 17 h 24 m); **+50% margin** over `3.06%` and `249` activations for cellular signal variability while catching new periodic network wakes | FAIL power/network gate; correlate activations with `host.log` reconnect timestamps and Node timers (`phase-00-D §1.2-1.3`) |
| Wake locks and notification activity | `adb shell dumpsys batterystats --charged net.leviro.levix` (`Wake lock` rows) and `adb shell dumpsys power \| grep -i levix` | `0` app-owned wake-lock rows in batterystats; `NotificationManagerService:post` `57.8 s` across `833` posts (`47.9/h`, `~70 ms/post`) | **Phases 01-04:** **<= 60 posts/h** (`<= 1044` per 17 h 24 m, **+25% margin**) and **<= 87 s** wake time (**+50% margin**); zero wake-lock tags other than `net.leviro.levix:host`. **Phase 05 target (after heartbeat dedupe):** **<= 10 posts/h** during steady idle (**>= 80% reduction**) | FAIL power gate; inspect `LevixHostService.kt` for duplicate heartbeat timers or unthrottled `NotificationManager.notify` calls; revert offending change |
| Reconnect frequency and close-code health | `adb shell run-as net.leviro.levix cat files/logs/host.log` (or app-scoped `host.log` export per `phase-01-device-baseline.md:3-4,96`), tallying `state=reconnecting`, `state=connected`, and close codes | `791` reconnects in 40 days (`19.8/day`, `0.82/h`); `755` reaching `connected` (`95.4%`); codes `428` (451), `408` (331), `515` (12), `500` (6), `401` (4); **0 `405`, 0 `440`, 0 `516`**, 0 `EPIPE` loops | **<= 30 reconnects/day** (`<= 1.25/h`, **+50% margin** over `19.8/day`) over >= 24 h; **>= 90%** recovery to `connected` (5.4-point margin below `95.4%`); **0** credential wipes on non-401 closes (`405`/`408`/`428`/`500`/`515`/`440`); **0** duplicate `starting` events per reconnect; **0** `EPIPE` crash loops; audit any `401` caused by `516` or non-`replaced` `<conflict>` | FAIL reliability gate; inspect close-code breakdown and `classifyDisconnect()`; block release and roll back if upgrade or power tuning caused the regression |

## Reliability and latency thresholds (power protocol)

`QUALITY-GATES.md:28` also requires reliability and latency thresholds for the
deterministic workload and device power protocol (`phase-00-D-power-ui.md
§1.7`). Because no dedicated QA device has run controlled bursts, Doze, or
8 h / 24 h idle energy yet, unmeasured device items are explicitly marked
`BLOCKED` with proposed initial ceilings for owner sign-off.

| Metric | Measurement | Baseline status | Threshold (and rationale) | Action when exceeded |
|---|---|---|---|---|
| Deterministic workload missed or duplicate actions (P7, P8) | Controlled scheduled-job and 20-command burst (`phase-00-D §1.7`) plus unit/fixture suites | `BLOCKED` on device; required by `QUALITY-GATES.md:28` | **0 missed actions, 0 duplicate actions**, 1 SQLite delivery row per scheduled job (zero-tolerance rule from `QUALITY-GATES.md:28`) | FAIL gate; block release; revert change causing drop or duplicate |
| First-rung online reconnect latency | `host.log` delta from `state=reconnecting` to `state=connected` (`phase-01-device-baseline.md:113-123`) | **6 s** observed (`12:03:32` -> `12:03:37` `starting` -> `12:03:38` `connected`: 5 s `RETRY_SCHEDULE_MS[0]` + 1 s handshake) | **<= 15 s** for a single-rung online recovery (5 s fixed backoff + 10 s handshake margin) and **<= 90 s** across all 5 rungs (`5+10+15+20+25 = 75 s` backoff + 15 s handshake) | FAIL gate; inspect DNS/TLS/proxy or Baileys handshake regressions |
| Screen-off command latency p50 / p95 (P8) | Timestamp delta from incoming trigger to bot reply across 20 screen-off commands on dedicated QA phone (`phase-00-D §1.7`) | `BLOCKED` — no dedicated QA device | **Proposed (unmeasured):** `p50 <= 3 s`, `p95 <= 10 s` on active Wi-Fi/mobile; under forced Doze (P3), record observed OEM delay with **0 dropped commands** after network resumes | Record as `BLOCKED` until dedicated QA phone runs P8/P3; if exceeded once measured, revert wake-lock or timer change |
| Scheduled-job fire jitter outside Doze (P7) | `host.log` and SQLite delivery timestamp minus scheduled trigger time (`phase-00-D §1.7`) | `BLOCKED` — no dedicated QA device | **Proposed (unmeasured):** fire delay **<= 60 s** outside Doze, **100%** single delivery | Revert power change that delays `scheduler.cjs` timers |
| Controlled idle screen-off energy (8 h and 24 h) | Dedicated QA phone: WhatsApp-only reference vs WhatsApp + baseline vs WhatsApp + candidate, >= 3 runs (`QUALITY-GATES.md:26-28`) | `BLOCKED` — no dedicated QA device | **No meaningful energy regression** vs 5.0.4 baseline; initial 30% reduction in `QUALITY-GATES.md:28` stays a stretch hypothesis, never a release requirement or pass/fail gate | Block any battery-reduction claim until measured; revert any change that regresses idle energy or screen-off reliability |

## Recording a post-upgrade comparison

Every post-upgrade measurement written to `evidence/phase-01.md`,
`evidence/phase-05.md`, or `evidence/phase-07.md` must record: device model,
Android version, installed `versionName` and `versionCode`, git commit SHA,
Baileys version, battery-window duration in seconds, screen-on time, and both
absolute values and percentage delta against the 5.0.4 baseline above. If a
dedicated QA phone is still unavailable, copy `BLOCKED` verbatim for the P3,
P7, P8, and 8 h / 24 h controlled energy rows; never substitute code review or
emulator readings for device evidence.
