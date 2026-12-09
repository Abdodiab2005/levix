# Phase 00 evidence — Task D: Android power/resource baseline and UI/locale inventory

- **Base SHA / head SHA:** orchestrator base `009bbd9c508505b73da689b304944e62f15862b5`. This working tree `git rev-parse HEAD` at audit time: `ca12c2d122029bb390428e7c13f96d95b9a5c45f`. Branch `claude/hopeful-pascal-d0659b`. `git merge-base` with the base commit returned that base (prefix `009bbd9c508505b73da6`). Citations below are the working tree as read, not a re-checkout of `009bbd9`.
- **Date / platforms / device and WA versions (redacted):** `2026-12-09T10:15:06Z`. Linux workstation. `node -v` = `v24.19.0`. `npm -v` = `9.2.0`. Pinned `.node-version:1` = `24.22.2`. Mismatch noted; not changed. `adb` binary present at `/home/abdo/.cache/levix-build/android-sdk/platform-tools/adb`. `adb devices -l` printed `List of devices attached` and no device rows (exit 0). The adb daemon was started for that check and then `adb kill-server`. `dumpsys` is not on this host PATH. No WhatsApp account, no WhatsApp version, no battery figure. `node_modules/` absent and left absent.
- **Scope and exclusions:** read-only inventory for items 6 and 7 of `docs/plans/v6/prompts/00-planning.md:12-13`, ADR-05 and ADR-06 in `docs/plans/v6/ARCHITECTURE.md:76-82`, and the Power and UI rows of `docs/plans/v6/QUALITY-GATES.md:16-17` plus the power protocol at `docs/plans/v6/QUALITY-GATES.md:24-28`. Pack text says `docs/plans/v5.1/` and `v5.1.0` (`docs/plans/v6/ARCHITECTURE.md:1`, `docs/plans/v6/prompts/00-planning.md:3`). This run uses `docs/plans/v6/`. No source, package, lock, Android, or config edit. No `npm install`, `npm ci`, `npx`, Gradle, Docker, or download. No test suite. No screenshot.
- **Confirmed root cause vs hypotheses:** this phase does not assign a battery cause. The pack's prior claim of a lifetime partial wake lock and a 30s heartbeat (`docs/plans/v6/ARCHITECTURE.md:13`) matches this tree. Energy impact is unmeasured. UI deviations are inventory facts against ADR-06, not a measured user-visible failure.
- **Files changed and why:** `docs/plans/v6/evidence/phase-00-D-power-ui.md` only.
- **Compatibility / privacy / permissions / migration impact:** none. No account, message, QR, or pairing secret recorded.
- **Rollback procedure and proof:** delete this file. No runtime change to roll back.

| Gate | Command or manual scenario | Result (PASS/FAIL/NOT RUN/BLOCKED) | Evidence / counts / artifact |
|---|---|---|---|
| Power — screen off, idle, Doze, weak/offline, Wi-Fi/mobile switch, restart, schedules, incoming commands, foreground/background UI, media workload, runaway timers/CPU/wakelock | Device protocol in §1.7. Source: `docs/plans/v6/QUALITY-GATES.md:16`, `docs/plans/v6/QUALITY-GATES.md:24-28` | BLOCKED | No device attached. `adb devices -l` empty. No batterystats, Perfetto, CPU, RSS, or byte count. |
| UI — refresh, unlink and confirmation, distinct stop/reconnect, pairing/sync, empty/error/loading, RTL/LTR, four locales, themes, 320/360/412 and desktop, large text | Static inventory §2. Screenshot matrix §2.5. Source: `docs/plans/v6/QUALITY-GATES.md:17`, `docs/plans/v6/ARCHITECTURE.md:80-82` | NOT RUN | No browser session and no device. Code inventory only. 4 ADR-06 deviations in §2.1. 0 missing catalog keys in §2.3. |
| `node scripts/i18n.mjs check` | run 2026-12-09 on Node `v24.19.0` | PASS | Exit 0. stdout below in §2.3. Review sha256 mismatches are warnings; the script still printed `i18n check passed`. |

## Metrics (if applicable)

Every row is BLOCKED — no device. No baseline number is invented. "Candidate" is empty because this phase does not change code.

| Metric | Baseline | Candidate | Conditions | Interpretation |
|---|---|---|---|---|
| Battery % / energy, idle screen-off 8h | BLOCKED — no device | | Same device, WA version, account, network, screen off, unplugged, battery range, temperature, ≥3 runs | Not measured |
| Battery % / energy, idle screen-off 24h | BLOCKED — no device | | Release-gate duration from `docs/plans/v6/QUALITY-GATES.md:28` | Not measured |
| WhatsApp-only reference, same window | BLOCKED — no device | | QA phone only | Not measured |
| Held `PARTIAL_WAKE_LOCK` time | BLOCKED — no device | | `adb shell dumpsys power` | Code says the lock is held for the host service lifetime (§1.1). Held time on a device is not measured |
| CPU / RSS / PSS | BLOCKED — no device | | Perfetto or `dumpsys meminfo` | Not measured |
| Bytes transferred | BLOCKED — no device | | Network counters, no secrets | Not measured |
| SQLite writes while idle | BLOCKED — no device | | App diagnostics or SQLite stats | Static writers listed in §1.5. No count |
| Timer fires while idle | BLOCKED — no device | | | Static inventory in §1.2–§1.3. No trace |
| Event latency p50/p95 | BLOCKED — no device | | Controlled burst | Not measured |
| Delivery / scheduled-job success | BLOCKED — no device | | Deterministic workload | Not measured |
| Doze delivery with screen off | BLOCKED — no device | | | Source comment says Doze can ignore the lock (§1.1). Not measured |

## Visual evidence (if applicable)

No screenshot. Matrix the next UI phase owes is in §2.5. Count: **928** shots in the named cross product (608 panel + 320 native). Large text, the notification shade, the battery-restriction card, and the coach-mark tour are extra and are not in that 928.

## 1. Android power and resource inventory

### 1.1 Wake locks

**CONFIRMED.** One acquisition site in this tree.

| Item | Fact | Citation |
|---|---|---|
| Permission | `android.permission.WAKE_LOCK` | `android/app/src/main/AndroidManifest.xml:8` |
| Flag | `PowerManager.PARTIAL_WAKE_LOCK` | `android/app/src/main/java/net/leviro/levix/LevixHostService.kt:226` |
| Tag | `net.leviro.levix:host` | `android/app/src/main/java/net/leviro/levix/LevixHostService.kt:582` |
| Reference counted | `setReferenceCounted(false)` | `android/app/src/main/java/net/leviro/levix/LevixHostService.kt:227` |
| Timeout | none. `lock.acquire()` has no timeout argument. The no-timeout form is suppressed as deprecated | `android/app/src/main/java/net/leviro/levix/LevixHostService.kt:228-229` |
| Acquire | `ensureRunning()` calls `acquireWakeLock()` after `running` is set true. A second call returns immediately if `wakeLock?.isHeld == true` | `android/app/src/main/java/net/leviro/levix/LevixHostService.kt:179-184`, `android/app/src/main/java/net/leviro/levix/LevixHostService.kt:223-230` |
| Release | `teardown()` calls `releaseWakeLock()`. `teardown()` runs from user `ACTION_STOP`, from `onDestroy`, and is idempotent via `tornDown` | `android/app/src/main/java/net/leviro/levix/LevixHostService.kt:117-125`, `android/app/src/main/java/net/leviro/levix/LevixHostService.kt:146-155`, `android/app/src/main/java/net/leviro/levix/LevixHostService.kt:202-216`, `android/app/src/main/java/net/leviro/levix/LevixHostService.kt:233-236` |
| Process lifetime | **CONFIRMED** for the host service lifetime. The comment says the lock is held so the 30s heartbeat can run with the screen off, and that it is not a screen wake lock. `ensureRunning()` returns early when `running` is already true, so a running host does not drop the lock. `BootReceiver` starts the service again after reboot only when `HostPrefs.wantedRunning` is true, which acquires a new lock in the new process | `android/app/src/main/java/net/leviro/levix/LevixHostService.kt:219-221`, `android/app/src/main/java/net/leviro/levix/LevixHostService.kt:179-180`, `android/app/src/main/java/net/leviro/levix/BootReceiver.kt:11-25` |
| Pack claim | **CONFIRMED**, with this bound: the lock is not acquired before `ensureRunning()`, and it is released on stop/destroy. It is not a display lock | `docs/plans/v6/ARCHITECTURE.md:13` |

Search of `android/**/*.kt` found no other `newWakeLock` or `WakeLock` field. The only other hit is the manifest permission above.

**CONFIRMED comment, not a measurement.** The service comment says that without a battery-optimization exemption, Doze ignores this wake lock, the process freezes, and the 5s reconnect timer fires late. That behavior was not run on a device. Label the freeze itself **HYPOTHESIS** until `dumpsys deviceidle` / batterystats exist. Citation of the claim: `android/app/src/main/java/net/leviro/levix/LevixHostService.kt:239-245`. ADR-05 forbids removing the lock from a code reading alone: `docs/plans/v6/ARCHITECTURE.md:76-78`.

### 1.2 Timers, heartbeats, and polling (Android and the panel WebView)

**CONFIRMED.** The live host heartbeat is **30_000 ms**. `HEARTBEAT_MS = 30_000L`. The runnable calls `HostState.heartbeat()`, writes a host log line, calls `checkStateAndNotify()`, then `handler.postDelayed(this, HEARTBEAT_MS)`. First arm is `removeCallbacks` then `postDelayed` from `ensureRunning()`. `teardown()` removes it. It runs while the service is in `ensureRunning()`, which does not require the activity or the screen. `HostLog.heartbeat` writes logcat every beat and appends `host.log` when `count == 1` or `count % 10 == 0` (every 5 minutes at this interval). `checkStateAndNotify()` posts or updates the foreground notification every beat.

Citations: `android/app/src/main/java/net/leviro/levix/LevixHostService.kt:62-73`, `android/app/src/main/java/net/leviro/levix/LevixHostService.kt:189-190`, `android/app/src/main/java/net/leviro/levix/LevixHostService.kt:206`, `android/app/src/main/java/net/leviro/levix/LevixHostService.kt:411-422`, `android/app/src/main/java/net/leviro/levix/LevixHostService.kt:455-476`, `android/app/src/main/java/net/leviro/levix/LevixHostService.kt:579`, `android/app/src/main/java/net/leviro/levix/HostLog.kt:57-61`.

The pack's "30s heartbeat" is **CONFIRMED** (`docs/plans/v6/ARCHITECTURE.md:13`).

| Repeater | Interval | File:line | Per tick | Screen off / UI closed |
|---|---|---|---|---|
| Host heartbeat | 30s | `LevixHostService.kt:62-73`, `:579` | Increment heartbeat, log, `NotificationManager.notify` | **CONFIRMED** independent of `MainActivity`. Screen-off CPU depends on the partial wake lock plus Doze (Doze effect HYPOTHESIS) |
| Node retry after unexpected exit | one-shot ladder 5/10/15/20/25s, not a loop | `LevixHostService.kt:158-176`, `:581` | `NodeRuntime.start` | Only after a non-zero Node exit while the user still wants the host |
| Home start deadline | one-shot, `WAIT_MS` 120_000 | `MainActivity.kt:495-499`, `HomePresentation.kt:17` | Re-render when the start budget expires | Removed in `onStop` (`MainActivity.kt:361-365`). Not an idle loop. Comment at `MainActivity.kt:495` says this replaced a one-second redraw loop |
| Media Hub rescan | 800ms debounce, not a loop | `media/MediaHubActivity.kt:299-310` | `model.refresh` after a `ContentObserver` | Only while that activity is started (`onStart`/`onStop`) |
| Search debounce | 250ms one-shot | `media/MediaHubActivity.kt:234-241` | Re-render | Only while Media Hub is open |
| Play / billing timeouts | one-shot  (see `PlayExperience.kt:156`, `:236`, `:351`, `billing/BillingHost.kt:165`) | those lines | Cancel a Play request | Not idle work |
| `heartbeat.js` | `setInterval` 30s, `console.log("heartbeat " + Date.now())` | `android/app/src/main/assets/heartbeat.js:8-10` | Would print a line NodeRuntime already parses (`NodeRuntime.kt:221-226`) | **CONFIRMED not started.** Repo search for `heartbeat.js` finds only that file. `NodeRuntime.startBlocking` execs `boot.mjs`, not this asset (`NodeRuntime.kt:117-124`) |
| `AlarmManager` | none | search of `android/**/*.kt` | | |
| `WorkManager` / `PeriodicWork` | none | same search | | |

**WebView / panel polls.** These exist only while the SPA JavaScript context is alive. `PanelActivity` calls `web.destroy()` in `onDestroy` only (`android/app/src/main/java/net/leviro/levix/PanelActivity.kt:633-642`). **HYPOTHESIS:** a `PanelActivity` that is stopped but not destroyed keeps these timers alive, and the host wake lock keeps the CPU able to run them with the screen off. Not measured. The native home does not load this SPA.

| Poll | Interval | File:line | Per tick | When |
|---|---|---|---|---|
| Dashboard status | 2s if `starting`, `linking`, `reconnecting`, or `waiting_for_qr` with no QR and no pairing code; otherwise **15s always** | `frontend/src/App.tsx:182-197` | `refreshStatus()` HTTP | Whenever the signed-in SPA is mounted, including a connected idle panel |
| Connection QR wait | 1.5s | `frontend/src/views/ConnectionView.tsx:128-136` | `onRefresh()` | Only `waiting_for_qr` with no QR and no pairing code. Overlaps the 2s App poll. Effect cleanup clears it |
| Logs view | 3s `setTimeout` chain | `frontend/src/views/LogsView.tsx:66-77` | `refresh()` | Logs view mounted |
| Reaction rules | 30s, skipped when `document.visibilityState === "hidden"` | `frontend/src/views/reactions/ReactionRulesView.tsx:347-360` | `refresh()` | That view mounted and document visible |
| Auto-delete | 30s, same visibility skip | `frontend/src/views/autoDelete/AutoDeleteView.tsx:138-151` | `refresh()` | That view mounted and document visible |
| Relative time ticker | 30s | `frontend/src/components/ui/relative-time.tsx:11-24` | Re-render listeners | Only while at least one `RelativeTime` is mounted. Not used by `ConnectionView.tsx` |
| Backup / sticker job polls | 1s-class `setTimeout` while a job id is in flight | `frontend/src/views/BackupView.tsx:255-262`, `frontend/src/views/stickers/useStickerJob.ts:40` | Job GET | User-started job only |
| socket.io server | `new Server` with no `pingInterval` override | `app.cjs:83-89` | Library default ping | **NOT RUN.** `node_modules` absent, so the library default interval was not read |

### 1.3 Node-side repeating work while idle

`app.cjs` has no `setInterval`. `scheduler.cjs` has no `setInterval`; it uses `node-cron` and one-shot `setTimeout`.

**Idle definition used for the count.** "Idle" means the Android host service is in `ensureRunning()` and the Node process has passed `bootstrapCore`, the panel activity is not required, and no message or command is being handled. Five repo-owned repeaters match that with no WhatsApp socket required. Two more start after a socket exists. One-shot retry and consent timers are listed and are not in the idle count.

| # | Interval | File:line | Cost per tick | `unref` | Idle? |
|---|---|---|---|---|---|
| 1 | 6h | `src/db/store.cjs:87-89` | `sweepExpired()`: DELETE on reaction tables, `forward_scores`, `auto_delete_log` (also a 5000-row cap), `moderation_applied` older than 7 days, plus `sweepDebugLogs()` directory stat | **CONFIRMED** `sweepTimer.unref()` `src/db/store.cjs:89`. Also once at boot `src/db/store.cjs:74` | Yes, after `initStore()` (`src/bootstrap/core.js:66`) |
| 2 | 15 min | `src/stickers/uploads.cjs:18`, `:247-255` | `readdir` + `stat` of `<data>/tmp/stickers`, delete files older than `UPLOAD_TTL_MS` (1h, `src/stickers/limits.cjs:40`) | **CONFIRMED** `sweepTimer.unref()` `:255`. Module load also calls `sweepStale()` once `:247`. `initStore` calls it again `src/db/store.cjs:76-78` | Yes, once `uploads.cjs` is loaded |
| 3 | 5 min | `src/utils/recentMessageCache.esm.js:361-367` | In-memory `gc()` / `gcOutbound()`. No SQLite. `gc` drops expired map entries `src/utils/recentMessageCache.esm.js:81-93` | **CONFIRMED** `.unref?.()` `:367`. Starts at import. `src/core/session.js:54` imports the module | Yes |
| 4 | 5s | `src/extensions/host.cjs:18`, `:432-441` | `reconcileNow()`. With no Plus module, `defaultLoadModule()` `fs.existsSync` on `extensions/levix-plus/index.cjs` and returns null (`src/extensions/host.cjs:22-28`, `:167-171`). No verifier call from this tick unless a module is loaded and entitlement is active (`src/extensions/host.cjs:308-341`) | **CONFIRMED** `pollTimer.unref?.()` `:441`. Started from `src/bootstrap/core.js:93-95` | Yes |
| 5 | 30s | Android host heartbeat §1.2 | Notification update + log | Android `Handler`, not Node `unref` | Yes, while the host service is started |
| 6 | cron `0 */6 * * *` | `scheduler.cjs:19`, `:128-138` | `trimMediaDirectory()`: `readdir` + `stat` of `<data>/media`, unlink files older than 3 days (`scheduler.cjs:18`, `:91-111`). Also one trim on every successful open `:143` | **CONFIRMED not unref'd.** `node-cron` task is left running. Guard `cleanupScheduled` is process-global and is not cleared by `stopAllScheduledJobs` (`scheduler.cjs:170-175` stops `runningTasks` only) | After the first successful `initializeScheduledJobs` (`src/core/connection.js:214`). Then it keeps firing even if WhatsApp later drops |
| 7 | 60s | `src/automation/reactions.js:562-569` | In-memory `sweep()` of the reaction lookup. Cleared in `close()` `:553-560` | **CONFIRMED** `timer.unref?.()` `:570` | Only while an intake exists. Created in `createReactionIntake` (`src/automation/reactions.js:249`). `setupEventListeners` builds one automation per socket (`src/core/events.js:54-56`). `close()` runs on socket `connection.update` close (`src/core/events.js:100-105`) and `disposeReactionIntake` (`src/automation/reactions.js:613-615`) from `#detach` (`src/core/session.js:965-966`) |

**Not in the idle count.**

| Timer | Interval | File:line | When | `unref` |
|---|---|---|---|---|
| Consent watch | 5s `CONSENT_POLL_MS` | `src/core/session.js:91`, `:1415-1426` | Only `S.CONSENT_REQUIRED`. `#watchConsent` returns if a timer exists. `#stopConsentWatch` on any other transition `:1542` | Not unref'd |
| Reconnect ladder | 5, 10, 15, 20, 25s then stop | `src/config/constants.js:15-19`, `src/core/session.js:321`, `:1439-1505` | One `setTimeout` per attempt. `#cancelRetry` before arming `:1451`. Reset to 0 on open `:1132-1134` | **CONFIRMED not unref'd** (`src/core/session.js:1499-1504`). One-shot chain, not an interval. Does not run while connected |
| Remote Terms | first 60s, then 24h | `src/legal/remote.cjs:17`, `:23-24`, `:366-394` | **CONFIRMED disarmed.** `REMOTE_TERMS_ENABLED = false` returns a no-op stop function `:367`. `startRemoteTermsSchedule()` is still called (`src/bootstrap/core.js:118-119`) | Would unref if enabled |
| Plus entitlement refresh | first 60s, then at least 60s | `src/extensions/entitlement/index.cjs:11-16`, `:326-338`, `:589-609` | **CONFIRMED disarmed in this tree.** `TRUSTED_KEYS` is `[]` (`src/extensions/entitlement/target.cjs:6`). `start()` returns before `armRefresh` when `trustedKeys().length === 0` (`index.cjs:593-595`). `setTimer` would unref (`index.cjs:21-24`) | |
| Group full roster | not a timer. TTL 6h | `src/core/connection.js:327-336` | `cacheAllGroups` on connection open, skipped when `lastFullGroupSyncAt` is inside `GROUP_SYNC_TTL_MS`. A miss calls `groupFetchAllParticipating()` (network) and `upsertGroupDirectory` (SQLite) `:345-354` | n/a |
| Group metadata cache sweep | config `checkperiod: 60 * 5` (5 min), `stdTTL` 1h | `src/utils/groupMetadataCache.cjs:36-44` | node-cache expiry of group metadata. Comment at `:38` says the library unrefs the timer | **HYPOTHESIS** that node-cache actually starts an unref'd timer. Library source **NOT RUN** (`node_modules` absent). The config value is **CONFIRMED** |
| Baileys `NodeCache` instances | `stdTTL` 1h, `checkperiod` omitted | `src/config/baileys.config.js:20-29` | msg retry, devices, call offer, placeholder resend | **NOT RUN.** Default `checkperiod` was not read from the installed package |
| `constants.js` `CACHE_CONFIG.checkperiod` | 5 min literal | `src/config/constants.js:22-25` | Not passed to a `NodeCache` in this tree. The live cache uses the literals in `groupMetadataCache.cjs` | Not a second timer by itself |
| Per-job cron / `scheduleAt` | the job's own cron or date | `scheduler.cjs:307-347` | Sends a message. SQLite delivery row `:193-195` | Only jobs with status `active` or `pending` (`scheduler.cjs:122-125`) |
| Owner-name buffer | one-shot up to 100ms while Baileys is buffering, deadline 30s | `src/core/events.js:26-27`, `:271-283` | May write the owner display name | Not an idle loop |
| FFmpeg / sticker job timeouts | one-shot | §1.6 | Only while a conversion runs | |

**Idle repeater count.** **5** with the host and Node up and no WhatsApp socket required (rows 1–5). **7** while a socket is up after the first successful open (add rows 6 and 7). Row 6 stays after a later disconnect. Row 7 does not.

### 1.4 Duplicate listeners and leaks

| Site | What the code does | Verdict |
|---|---|---|
| `scheduleNewJob` | `stopTask(job.id)` before arming a cron or a `scheduleAt` timer | **CONFIRMED** stops the previous timer. `scheduler.cjs:177-186`, `:307-308`. `initializeScheduledJobs` calls it on every successful open (`scheduler.cjs:114-126`, `src/core/connection.js:214`) |
| Media-cleanup cron | `if (!cleanupScheduled)` around `cron.schedule` | **CONFIRMED** one cron per process (`scheduler.cjs:128-138`). Not stopped by `stopAllScheduledJobs` |
| Session retry | `#cancelRetry()` before `#scheduleRetry` arms the next timeout | **CONFIRMED** `src/core/session.js:1449-1451`, `:1507-1512` |
| Consent poll | bails if `#consentTimer` is set | **CONFIRMED** `src/core/session.js:1415-1416` |
| Baileys listeners | `setupEventListeners` returns a disposer that `emitter.off`s only the callbacks it registered (`src/core/events.js:57-73`, `:232-241`). `#detach` calls `disposeReactionIntake` then that disposer (`src/core/session.js:965-978`). `#onClose` nulls `#socket`, bumps generation, and `#detach`s before `#scheduleRetry` (`src/core/session.js:1161-1169`, `:1233`) | **CONFIRMED** the reconnect path does not stack listeners. The events disposer itself does **not** call `reactions.close()` (`src/core/events.js:232-241`). Production `#detach` and the `connection.update` close handler do (`src/core/events.js:100-105`, `src/automation/reactions.js:613-615`) |
| `#open` | Does not call `#destroySocket` before `createSocket` / `attachListeners` (`src/core/session.js:758-869`) | **CONFIRMED** there is no guard inside `#open`. **CONFIRMED** current callers do not hit a live socket: `start()` returns when the state is busy (`src/core/session.js:527`), and retry runs only after `#onClose` cleared the socket. **HYPOTHESIS** a new caller of `#open` that skips that clear would stack a second listener set and a second 60s reaction interval |
| Host heartbeat | `removeCallbacks` before `postDelayed`; `ensureRunning` returns if `running` | **CONFIRMED** `LevixHostService.kt:179-190` |
| `HostState.listen` in the service | previous `unlisten` is invoked before a new subscription | **CONFIRMED** `LevixHostService.kt:191-197`. `teardown` invokes it again `:208-209` |
| `MainActivity` `HostState.listen` | subscribed in `onStart`, removed in `onStop` | **CONFIRMED** `MainActivity.kt:352-364` |
| Network callback and power receiver | return if already registered | **CONFIRMED** `LevixHostService.kt:247-248`, `:281-282` |
| `NodeRuntime.start` | returns if the child is alive, and `starting` is an `AtomicBoolean` | **CONFIRMED** `NodeRuntime.kt:31-37` |
| Extension host `start` | `if (!running)` before `setInterval` | **CONFIRMED** `src/extensions/host.cjs:432-441` |
| Store sweep and upload sweep | `if (!sweepTimer)` / module-scope `const sweepTimer` | **CONFIRMED** one each per process (`src/db/store.cjs:87-89`, `src/stickers/uploads.cjs:248`) |
| Status poll overlap | App 2s and ConnectionView 1.5s both refresh while waiting for a QR with no code | **CONFIRMED** overlap of two live intervals, not a leaked registration. Each effect returns a cleanup (`frontend/src/App.tsx:192-197`, `frontend/src/views/ConnectionView.tsx:131-135`) |
| Logged-out double `#detach` | `#onClose` detaches, then `#handleLoggedOut` detaches the same socket again | **CONFIRMED** second call is a no-op on the disposer map (`src/core/session.js:1169`, `:1250`, `:970-971`). Not a second registration |

### 1.5 Log and write volume

**CONFIRMED log routing.**

| Stream | Level | File:line | Idle cost |
|---|---|---|---|
| `combined.log` | pino base level `trace`, multistream level `trace`, sync destination | `src/utils/logger.cjs:27-28`, `:43-55` | Every record at trace and above is a synchronous append. Volume while idle is whatever the process logs. No byte cap in this file |
| `error.log` | multistream level `error`, sync | `src/utils/logger.cjs:44`, `:51`, `:58` | Errors only |
| Console pretty | level `trace`. In-process `pino-pretty` when `LEVIX_ANDROID=1` | `src/utils/logger.cjs:23-25`, `:59-64`. Android sets `LEVIX_ANDROID=1` `NodeRuntime.kt:128` | stdout. `NodeRuntime.pumpOutput` reads every line (`NodeRuntime.kt:155-160`). Noisy lines are filtered by `isNoisyLoggerLine` before `HostLog.event` (`NodeRuntime.kt:238-243`). Filter body not re-quoted here |
| Debug log | multistream level `debug` into `debugLog.stream`. Separate `logger.debugOnly` writes only there | `src/utils/logger.cjs:56-57`, `:68-72` | Info and above also reach this stream because pino level `debug` includes info |
| Baileys | child of `debugOnly` at `settings.get("connection_log_level") \|\| "info"` | `src/config/baileys.config.js:14-15`, `:46`, `src/diagnostics/baileysLog.cjs:82-85` | **CONFIRMED** default level is `info` (`src/config/settings.cjs:543-547`). Applies on the next socket (`baileys.config.js:10-12`). Byte rate **NOT RUN** |
| Node diagnostics | one boot record always; per-socket DNS/TCP/TLS only when level is `debug` or `trace` | `src/diagnostics/nodeRuntime.cjs:98-128`, `:23-26`. Installed at boot `src/bootstrap/core.js:51` | At default `info`, the per-socket channel callbacks return immediately |
| Debug file cap | 5 MiB per UTC day (`MAX_FILE_BYTES = 5 * 1024 * 1024`), then one warning and further writes dropped. Field cap 2000. Files older than 14 days deleted by `sweepDebugLogs` | `src/diagnostics/debugLog.cjs:31-33`, `:211-232`, `:338-345`. Called from `sweepExpired` `src/db/db.cjs:957-960` | Cap and sweep are **CONFIRMED**. A full day file is a write until the cap |
| `host.log` | append on `HostLog.event` and on heartbeat 1 and every 10th | `HostLog.kt:146-164`, `:57-61` | **CONFIRMED** no size cap in `append`. Two copies (internal filesDir and external `logs/host.log`) `:36-48`. Share reader takes the last 128_000 characters (`HostLog.kt:136-141`) |

**CONFIRMED SQLite while idle.** `sweepExpired` is the repeating writer (§1.3 row 1). Its statements are in `src/db/db.cjs:923-969`. Per-message writes (forward scores, moderation, last-seen, creds on `creds.update`) do not run when no WhatsApp event arrives. There is no write-behind queue (`src/db/store.cjs:97-108` `pendingWrites` returns 0). `checkpoint()` is shutdown and backup, not a timer (`src/db/db.cjs:972-978`).

**HYPOTHESIS.** A connected idle socket still receives Baileys keepalive and may log or write `creds.update` without a user message. The keepalive interval is inside Baileys. **NOT RUN** (`node_modules` absent).

### 1.6 Media and FFmpeg

**CONFIRMED numbers** from `src/stickers/limits.cjs:34-40` and `src/stickers/jobs.cjs:12-17`:

| Limit | Value | Citation |
|---|---|---|
| `JOB_CONCURRENCY` | 2 | `src/stickers/limits.cjs:35` |
| `JOB_MAX_QUEUED` | 16 | `src/stickers/limits.cjs:36` |
| `JOB_TIMEOUT_MS` | 90_000 | `src/stickers/limits.cjs:37` |
| `FFMPEG_STEP_TIMEOUT_MS` | 60_000 | `src/stickers/limits.cjs:38`. Applied as the default `timeoutMs` in `run()` `src/stickers/ffmpeg.cjs:48`, timer `src/stickers/ffmpeg.cjs:82` |
| `timeoutGraceMs` | 5_000 (queue default, not in `limits.cjs`) | `src/stickers/jobs.cjs:17`, used `:117` |
| `JOB_RETENTION_MS` | 10 minutes | `src/stickers/limits.cjs:39` |
| `UPLOAD_TTL_MS` | 1 hour | `src/stickers/limits.cjs:40` |
| FFmpeg stdout cap | default `maxOutputBytes` 32 MiB | `src/stickers/ffmpeg.cjs:47` |
| Bot video input | 10s | `src/stickers/limits.cjs:21` |

**CONFIRMED** FFmpeg does not start by itself. `run()` is a spawn on demand (`src/stickers/ffmpeg.cjs:42-68`). The queue runs a worker only after `submit`. No module-scope spawn.

**CONFIRMED** thumbnail generation is on the outbound send path, not a scanner. `src/utils/thumbnail.cjs:1-16` describes building `jpegThumbnail` when the bot sends. Remote thumbnail download is behind `settings.get("thumbnail_remote")` (`src/utils/thumbnail.cjs:78`).

**CONFIRMED** Media Hub indexing is activity-scoped: `ContentObserver` registered in `onStart`, unregistered in `onStop`, plus `model.refresh` in `onResume` (`android/app/src/main/java/net/leviro/levix/media/MediaHubActivity.kt:299-318`). It does not run because the host service is up.

**CONFIRMED** the unprompted filesystem scans are the 15-minute sticker-temp sweep, the 6-hour `sweepExpired` debug-log sweep, and, after the first WhatsApp open, the 6-hour media-directory trim (§1.3).

### 1.7 Measurement protocol

Hand this to a device QA session. Do not run it on a daily-driver phone (`docs/plans/v6/QUALITY-GATES.md:26`). Do not claim a percentage from one battery reading (`docs/plans/v6/QUALITY-GATES.md:28`). Initial 30% idle reduction in that file is a stretch hypothesis, not a gate this audit sets.

**Missing on this workstation, one line each.**

- No Android device: `adb devices -l` listed none on 2026-12-09.
- No WhatsApp account and no authorized test number.
- No Play-installed or debug build of this commit on a device, so no process to sample.
- `dumpsys` is not a host binary; it exists only inside `adb shell` on a device.
- Perfetto trace was not captured.
- `node_modules/` is absent, so Baileys keepalive interval and socket.io ping default were not read.

**Controls, fixed for every run.** Same device model and build fingerprint. Same WhatsApp version (record `adb shell dumpsys package com.whatsapp` or the Business package, versionName only). Same dedicated test account. Same network type for a given scenario. Same screen state. Same charging state (unplugged for idle gates). Battery started in the same 20-point band, not below 30% and not above 90%, so the OEM does not change policy mid-run. Record battery temperature at start and end from batterystats. Same Levix settings: default `connection_log_level` `info` unless the scenario says otherwise. Duration as named. At least 3 repeats where the gate says so (`docs/plans/v6/QUALITY-GATES.md:26`). Record variation. Redact JIDs, numbers, and pairing data before the log leaves the device.

**Order.** 1) WhatsApp alone, Levix force-stopped. 2) WhatsApp + this build (baseline SHA recorded). 3) A later candidate build, only after one exists. This audit has no candidate.

**Scenarios (Power row, `docs/plans/v6/QUALITY-GATES.md:16`).**

| ID | Scenario | Duration | What to record |
|---|---|---|---|
| P1 | Idle, screen off, Wi-Fi, host left running, no panel | 8h, and a separate 24h release gate | batterystats uid, power wake lock held time, cpu, network rx/tx |
| P2 | Same, mobile data instead of Wi-Fi | 8h | same |
| P3 | Doze: `adb shell dumpsys deviceidle force-idle` after the screen has been off, then restore with `unforce` | 30 min idle plus one incoming command at the end | whether the command is delivered, and the gap in `host.log` heartbeat lines |
| P4 | Weak / offline: airplane mode 5 min, then radios on | 15 min | session state after restore, reconnect count, no credential wipe |
| P5 | Wi-Fi to mobile and back | 15 min | same, plus rx/tx |
| P6 | Reboot with the host previously left running | until `Levix ready` plus 10 min | `BootReceiver` started the service, one wake lock, one Node process |
| P7 | One scheduled job fired while the screen is off | job interval plus 2 min | one delivery, one SQLite delivery row, no duplicate |
| P8 | 20 incoming commands, screen off | 10 min | delivery, no extra wake lock tag |
| P9 | Panel open vs panel destroyed, screen on | 15 min each | HTTP status polls from §1.2 should appear only while the panel process is alive |
| P10 | One sticker conversion, then idle | job time plus 10 min | FFmpeg processes return to 0. Concurrency never above 2 |
| P11 | Look for a second heartbeat or a second wake lock | any run | `dumpsys power` tag `net.leviro.levix:host` count |

**Commands.** Replace `net.leviro.levix` only if the installed applicationId differs. Reset batterystats only on the QA device, before a run, with the owner present.

```text
adb devices -l
adb shell dumpsys package net.leviro.levix | grep -E 'versionName|versionCode'
adb shell dumpsys package com.whatsapp | grep versionName
adb shell dumpsys batterystats --reset
# run the scenario, screen and charger as specified
adb shell dumpsys batterystats net.leviro.levix
adb shell dumpsys power
adb shell dumpsys deviceidle
adb shell dumpsys activity services net.leviro.levix
adb shell ps -A | grep levix
adb shell dumpsys meminfo net.leviro.levix
adb bugreport bugreport.zip
```

Perfetto, when the QA host has it: a 30s idle screen-off trace is enough to see the 30s heartbeat and any 5s timer. Do not trace a full 8h run.

**Every metric row above stays `BLOCKED — no device` until this protocol is run and the raw output is stored next to a SHA, a date, and the device fingerprint.**

## 2. UI and localization inventory

### 2.1 Connection screen

Rendered by `frontend/src/views/ConnectionView.tsx`. It always mounts `ConnectedAccountCard` `variant="expanded"` (`ConnectionView.tsx:268`). Card labels come from `mapSessionToCard` (`frontend/src/utils/accountCardState.ts:116-225`). Consent copy comes from `consentReasonText` (`frontend/src/views/legal/TermsConsentDialog.tsx:9-22`). The expanded card does not render the compact Start / Manage buttons (`ConnectedAccountCard.tsx:283-321` is `variant === "compact"` only).

| Control | Label key | Type | Primitive | Overflow | Destructive |
|---|---|---|---|---|---|
| Account name | `accountCardTitle` or `UserText` of the profile name | text | `UserText` / plain `p` | no | no |
| Masked phone reveal | `showNumber` / `hideNumber` | icon button | `IconButton` `ConnectedAccountCard.tsx:254-261` | no | no |
| Profile refresh | `accountProfileRefresh` / `accountProfileRefreshSoon` | icon button | `IconButton` `ConnectedAccountCard.tsx:272-278` | no | no |
| Status pill | `mapSessionToCard` `labelKey` | status | `StatusPill` `ConnectedAccountCard.tsx:212-214` | no | no |
| Attempt counter | `accountCardAttempt` | text | none (span) | no | no |
| Proxy-changed notice | `connectionProxyChangedTitle`, `connectionProxyChangedBody` | callout | `Callout` `ConnectionView.tsx:271-289` | no | no |
| Proxy reconnect | `connectionProxyReconnect` | button | `Button` `:275-285` | no | no |
| Reconnect | `reconnect` | icon button | `IconButton` `:257-264` | no | no |
| Stop or cancel | `connectionStopSession` or `connectionCancelAttempt`; toast key `stop` | icon button | `IconButton` `:248-255` | no | no (not `danger`) |
| Overflow | `moreActions` | menu | `OverflowMenu` `:223-246` | yes | holds Unlink |
| Restart | `restart` | menu item | `MenuItem` `:225-233` | yes | no. Hidden when `LevixHost` exists `:221` |
| Unlink | `unlink` | menu item `danger` | `MenuItem` `:235-244` | yes | yes |
| Resume / connect | `connectionResumeSession` or `connectionConnect` | button | `Button` `:332-340` | no | no |
| Method switch | `connection` as `aria-label`; options `connectionPairingCodePhone`, `connectionQrScan` | segmented | `SegmentedControl` `:349-366` | no | no |
| Phone field | placeholder `connectionPhonePlaceholder` | input | `Input` `:379-386` | no | no |
| Get pairing code | `connectionGetPairingCode` | submit button | `Button` `:389-397` | no | no |
| Start QR | `connectionStartQr` | button | `Button` `:408-416` | no | no |
| Unlink retry | `connectionUnlinkRetry` | button | `Button` `:430-432` | no | opens the unlink dialog |
| Review terms | `legalReviewTerms` | button | `Button` `:442-444` | no | no |
| Copy code | `connectionCopyCode` / `connectionCopied` | button | `Button` `:491-497` | no | no |
| Switch to phone | `connectionLinkWithPhoneInstead` | button | `Button` `:537-545` | no | no |
| Unlink dialog | title `unlink`, body `connectionUnlinkConfirm`, `unlinkStickersWarning`, buttons `cancel` and `unlink` | dialog | `Dialog` + `Button` `variant="danger"` `:559-581` | no | yes, confirmed |

Status copy that is not a control: `sessionActive`, `paused`, `connectionSavedReady`, `sessionOffline` (`:295-302`); `connectionReconnectingSoon`, `connectionNextAttempt` (`:313-319`); `connectionPausedResume`, `connectionPausedOffline` (`:326-329`); `connectionPairingHint`, `connectionQrHint`; `connectionFinishingLink` / `connectionInitializing` / `connectionCreatingSocket` (`:451-458`); pairing steps `connectionStepsTitle` through `connectionStepEnterCode`; `connectionPreparing` (`:551-552`); `connectionUnlinkIncomplete`, `connectionUnlinkIncompleteHint`; toasts `connectionPhoneRequired`, `connectionDropLeadingZero`, `connectionRequestingPairing`, `connectionStartingQr`, `connectionCancelledEnterPhone`, `connectionPairingCopied`, `connectionUnlinked`. Card extras: `accountProfileDisconnected`, `accountProfileUnavailable`, `accountCardProfileUnavailable`, `loading`. Consent reasons: `legalReasonChanged`, `legalReasonUpdated`, `legalReasonUnreadable`, `legalReasonNotAccepted`.

Pill keys from `accountCardState.ts:128-220`: `connected`, `accountCardConnecting`, `accountCardWaitingQr`, `accountCardReconnecting`, `accountCardNotConnected`, `accountCardPaused`, `accountCardRetryExhausted`, `accountCardLoggedOut`, `accountCardConsentRequired`, `accountCardError`. Loading: `accountCardLoading` (`accountCardState.ts:32`).

**ADR-06 (`docs/plans/v6/ARCHITECTURE.md:80-82`).** Four deviations.

| # | Clause | Verdict | Evidence |
|---|---|---|---|
| 1 | "Unlink is clearly labeled and accessible without overflow" | **FAIL** | Normal unlink is only the overflow `MenuItem` (`ConnectionView.tsx:235-244`). The overflow is omitted entirely when Android hides Restart and `canUnlink` is false (`:221-222`). The incomplete-unlink card does put `connectionUnlinkRetry` on the surface (`:426-434`), and that button opens the same dialog. That is the retry of a failed wipe, not the normal unlink |
| 2 | "explicit pairing method" and "Correct state-derived labels" | **FAIL** | The snapshot carries `pairingMethod` (`src/core/session.js:423`). `ConnectionView.tsx` keeps its own `useState` (`:65`) and never reads `status.pairingMethod`. Both QR and pairing-code paths transition to `waiting_for_qr` (`src/core/session.js:871-872`, `:1109`). The pill for that state is always `accountCardWaitingQr` (`accountCardState.ts:143-147`). English copy is "Waiting for you to scan the QR code" (`i18n/en/dashboard.json:1847`). The card body does branch on `status.pairingCode` vs `qrDataUrl` (`ConnectionView.tsx:466-547`), so a visible code is not labeled as a QR, but the pill still is. Native home collapses `idle` and `waiting_for_qr` into one `PAIRING` title (`HomePresentation.kt:37`) |
| 3 | "clear synchronization states" | **FAIL** | No view state for synchronizing. `linking` and `starting` share `accountCardConnecting` (`accountCardState.ts:133-141`). The connection card distinguishes them only as `connectionFinishingLink` vs `connectionInitializing` (`ConnectionView.tsx:456`). `HomePresentation` uses `home_linking` for `starting` and `linking` until 120s, then `home_unknown` (`HomePresentation.kt:43-46`) |
| 4 | "visible contextual refresh/reconnect" | **FAIL** for every state except `connected` | Reconnect `IconButton` is rendered only when `isConnected` (`ConnectionView.tsx:257-264`, `:304-309`). While `reconnecting`, the row is Stop + overflow. The expanded account card's refresh icon is also only when `connected` (`ConnectedAccountCard.tsx:272-278`). Status refresh while reconnecting or pairing is the hidden `App.tsx` interval (`frontend/src/App.tsx:182-197`), not a labeled control. The proxy callout is a second, labeled reconnect, only when `proxyChanged` (`ConnectionView.tsx:270-289`) |

**Not deviations.**

- Destructive confirmation is present: `Dialog` `:559-581`.
- Stop and Unlink are distinct. Stop is an `IconButton` with a Square icon and tooltip `connectionStopSession` (`:248-255`). Unlink is a danger menu row with the word `unlink` (`:235-244`). They are not the same control.
- Reconnect is in the same cluster as Stop and the overflow (`:304-309`), not a row that contains only a refresh icon. ADR-06's "Avoid separate row for one refresh icon" holds for that cluster.
- Unlink is not an icon-only destructive control. Stop is icon-only and is not marked `danger`.

### 2.2 Android native home and notification

The home surface is `MainActivity` plus `res/layout/activity_main.xml`, projected by `HomePresentation.from` (`HomePresentation.kt:19-49`). The WhatsApp card opens `WhatsAppStatusSheet` (`MainActivity.kt:149`, `WhatsAppStatusSheet.kt:19-25`). That sheet's own comment says start, stop, unlink, restart, and pairing stay in the panel. The notification is `LevixHostService.buildNotification` and `postAlert` (`LevixHostService.kt:374-523`).

**CONFIRMED** three projections of one session string, not one shared function:

- Panel: `mapSessionToCard` (`accountCardState.ts:116-225`) plus `ConnectionView` branches.
- Home: `HomePresentation.from` (`HomePresentation.kt:35-48`) plus `renderWhatsAppTile` / `renderEngineTile` (`MainActivity.kt:503-547`).
- Notification: a third `when` (`LevixHostService.kt:458-472`). The sheet uses `HomePresentation` for the title and a fourth `when` for the state value (`WhatsAppStatusSheet.kt:92-109`, `:164-177`).

| Surface control | String / behavior | File:line | Duplicates panel logic |
|---|---|---|---|
| Brand title, tagline | `app_name`, `brand_tagline` | `activity_main.xml:52`, `:65` | No. Frozen brand, not session state |
| Language | `action_switch_language`, picker `language_picker_title`, `language_name_ar`, `language_name_en`, `language_name_pt_br`, `language_name_es_419` | `activity_main.xml:73`, `MainActivity.kt:127-129`, `:241-259` | Panel language is a different setting surface. Same four codes via `UiPrefs` |
| Theme | `action_switch_theme` | `activity_main.xml:80`, `MainActivity.kt:130-133` | Panel theme is separate. Native toggles `UiPrefs` |
| Start circle | `btn_start_host`. Shown only when `action == START` | `activity_main.xml:154`, `MainActivity.kt:450`, `:478-488` | Panel uses `connectionConnect` / `connectionResumeSession` on the connection screen, not this button |
| Primary text button | `home.actionLabel`: `btn_start_host`, `home_connect`, `btn_open_panel`, `home_connection_details`, `home_review_terms`, `section_diagnostics_short`, or `home_starting` | `HomePresentation.kt:24-48`, `MainActivity.kt:490-492` | **Yes.** `Action.CONNECTION` opens the panel at connection (`MainActivity.kt:375-378`). It does not start or stop WhatsApp itself |
| Stop | `btn_stop_host`. Visible when `snapshot.running` | `activity_main.xml:220`, `MainActivity.kt:170-173`, `:493-494` | Stops the **host service** (`LevixHostService.stop`), which is a different action from the panel's WhatsApp `api.stopSession` |
| Hero title and body | `home.title` / `home.body` from the table in `HomePresentation.kt:24-48` | `MainActivity.kt:462-470` | **Yes.** A second mapping of `whatsAppState`, including `idle` and `waiting_for_qr` both to `home_pairing` / `home_pairing_body` (`HomePresentation.kt:37`) |
| Steps | `home_step_start` or `home_step_connect` | `MainActivity.kt:471-476` | No panel equivalent |
| WhatsApp tile | badge from `renderWhatsAppTile`; titles `card_whatsapp_title`; static XML defaults `status_offline`, `card_whatsapp_desc_offline` | `MainActivity.kt:503-523`, `activity_main.xml:399`, `:417`, `:440` | **Yes.** Another mapping. `waiting_for_qr` becomes `status_pairing_short`, not the panel's QR sentence |
| WhatsApp card click | opens the sheet. `action_show_whatsapp_status` | `MainActivity.kt:149`, `activity_main.xml:373` | Read-only. No session mutation |
| Engine tile | `card_engine_title`, `status_stopped`, `status_operational`, `status_failed`, `status_starting`, `status_unknown_short`, `card_engine_desc_*`, `home_engine_error_body`, `home_start_timeout` | `MainActivity.kt:526-547`, `activity_main.xml:476-508` | Node-process state. The panel does not show this tile. `nodeError` text is not placed in the tile; the tile uses `home_engine_error_body` |
| Battery card | `card_battery_title`, `status_checking`, `battery_hint`, `btn_battery`, `status_restricted`, `status_protected`, `battery_ok_short` | `activity_main.xml:274-325`, `MainActivity.kt:551-570` | No panel equivalent. Button calls `HostBattery.requestUnrestricted` (`MainActivity.kt:178`) |
| Media Hub row | `media_hub_title`, `media_hub_subtitle` | `activity_main.xml:544-554`, `MainActivity.kt:175-177` | Opens `MediaHubActivity`. Not the connection screen |
| Diagnostics row | `section_diagnostics_short`, `diagnostics_panel_hint` | `activity_main.xml:599-608`, `MainActivity.kt:179` | Opens `LogsActionsSheet` (`logs_actions_body`, `no_logs`, `logs_action_save_open`, `logs_action_share`, and the `_sub` variants: `LogsActionsSheet.kt:42-62`) |
| Guide row | `guide_again_title`, `guide_again_sub` | `activity_main.xml:647-655`, `MainActivity.kt:134-136` | Coach marks. Not session state |
| Section headers | `hero_eyebrow`, `hero_title`, `section_overview`, `section_overview_sub` | `activity_main.xml:100`, `:115`, `:345`, `:353` | No |
| Start rejected | `home_start_rejected` | `MainActivity.kt:388-392` | Shown when `startForegroundService` throws. The exception message is not shown |
| Notification permission hint | `notifications_required` | `MainActivity.kt:91` | No |
| Crash prompt | `crash_prompt_title`, `crash_prompt_body`, `crash_prompt_review`, `crash_prompt_later`, `crash_prompt_delete` | `MainActivity.kt:435-441` | Not the connection screen. Included because `MainActivity` shows it |

**Status sheet strings** (`sheet_whatsapp_status.xml` and `WhatsAppStatusSheet.kt`): `wa_status_sheet_title`, `wa_status_header_cd`, `wa_detail_state`, `wa_detail_since`, `wa_detail_error`, `wa_detail_network`, `wa_detail_engine`, `wa_detail_unknown`, `wa_network_online`, `wa_network_offline`, `wa_engine_running`, `wa_engine_stopped`, `card_whatsapp_desc_offline_long`, plus the hero strings from `HomePresentation`. No buttons. **CONFIRMED** `views.error.text` is `whatsAppCode` plus `whatsAppReason` with no catalog lookup (`WhatsAppStatusSheet.kt:137-152`). **CONFIRMED** an unknown `whatsAppState` is printed raw (`WhatsAppStatusSheet.kt:106-109`).

**Notification.** Ongoing: content title is one of `status_terms`, `status_paused`, `status_connected`, `status_pairing`, `status_reconnecting`, `status_failed`, `status_expired`, `wa_detail_error`, `status_offline`, `status_stopped`, `notif_starting` (`LevixHostService.kt:458-472`). Actions: `btn_open_panel`, `notif_stop` (`:515-516`). Channel names: `notif_channel_name`, `notif_channel_description`, `notif_alerts_channel_name`, `notif_alerts_channel_description` (`:547-567`). Alert: `notif_terms_title`, `notif_terms_text`, `notif_offline_title`, `notif_offline_network`, `notif_offline_wa`, `notif_open`, and for non-logout WhatsApp alerts the raw `whatsAppReason` (`:425-450`). `notif_heartbeat` exists in `i18n/en/android.json` and `res/values/strings.xml` and is not referenced by `LevixHostService.kt` (search of the service found no `R.string.notif_heartbeat`).

`waiting_for_qr` on the notification is `status_pairing` ("Pairing Needed", `i18n/en/android.json:81`), which does not say "QR". That is a different label from the panel pill.

### 2.3 Locale completeness

Required locales are `en`, `ar`, `pt-BR`, `es-419`, each `"required": true` (`i18n/locales.json:3-28`).

**Panel keys.** 87 distinct `t()` keys from `ConnectionView.tsx`, `ConnectedAccountCard.tsx`, `accountCardState.ts`, and `consentReasonText`. Each key is present in `i18n/en/dashboard.json`, `i18n/ar/dashboard.json`, `i18n/pt-BR/dashboard.json`, and `i18n/es-419/dashboard.json`. **Missing catalog keys: 0.**

**Android keys used by the home, the sheet, the notification, and the diagnostics sheet opened from home.** 107 names checked against `i18n/{en,ar,pt-BR,es-419}/android.json` and against `res/values/strings.xml`, `res/values-ar/strings.xml`, `res/values-pt-rBR/strings.xml`, `res/values-b+es+419/strings.xml`. **Missing: 0.** Sheet labels that the first pass had to include: `wa_status_sheet_title`, `wa_detail_state`, `wa_detail_since`, `wa_detail_network`, `wa_detail_engine`.

**String that is not a catalog key.** The QR image alt is the English literal `WhatsApp QR Code` (`frontend/src/views/ConnectionView.tsx:529`). It is not passed through `t()`. That is one hardcoded string, not a missing key in the four locales.

**`node scripts/i18n.mjs check`.** Working directory: repo root. Node `v24.19.0`. Exit code **0**. Combined stdout (the `NO_COLOR` warning was from `npm -v` in a different command, not from this script):

```text
review pt-BR/dashboard: sha256 does not match the file
review pt-BR/gateway: sha256 does not match the file
review es-419/dashboard: sha256 does not match the file
review es-419/gateway: sha256 does not match the file
review pt-BR/bot/ai: sha256 does not match the file
review es-419/bot/ai: sha256 does not match the file
i18n check passed
```

Those six lines are review-metadata mismatches. They are not missing keys for this surface. The script still exited 0.

### 2.4 Design-system compliance

Grep of `frontend/src/views/ConnectionView.tsx` and `frontend/src/views/ConnectedAccountCard.tsx` for `ml-`, `mr-`, `pl-`, `pr-`, `left-`, `right-`, `text-red-`, `bg-slate-`, `bg-[#`, a raw hex, and `err.message`: **no matches.** Errors go through `userErrorMessage` (`ConnectionView.tsx:151`, `:215`). The account card's profile `catch` sets no message (`ConnectedAccountCard.tsx:153-157`).

Grep of `activity_main.xml` and `sheet_whatsapp_status.xml` for `layout_marginLeft`, `paddingLeft`, `layout_marginRight`, `paddingRight`, and a `#` hex: **no matches.** Colors are `@color/levix_*` or `R.color.levix_*`.

`MainActivity.kt:112` applies `insets.left` and `insets.right` from `WindowInsetsCompat.Type.systemBars`. That is the platform inset API for physical display edges, not a Tailwind `left-`/`right-` layout class. **Not counted** as a design-system violation.

| File:line | Rule | Fix |
|---|---|---|
| `frontend/src/views/ConnectionView.tsx:313-320` | Hand-rolled status box (icon, `border-warn/30`, `bg-warn/10`) instead of the `Callout` primitive. The same file uses `Callout` at `:271`. STRICT RULE: callouts come from `frontend/src/components/ui` | Replace the div with `Callout` |
| `android/.../WhatsAppStatusSheet.kt:137-152` and `LevixHostService.kt:438-444` | Raw `whatsAppReason` is shown. `#onClose` sets that reason from `lastDisconnect?.error?.message` (`src/core/session.js:1157-1160`) and later from `verdict.detail` | Map `reason` codes to string resources. Do not append `error.message` into the sheet or the alert |
| `android/.../WhatsAppStatusSheet.kt:106-109` | Unknown `whatsAppState` is printed as the raw state token | Use `wa_detail_unknown` for the else branch |
| `android/.../HostLog.kt:138-142` | `getFullLogText` returns the English literals "No host log entries recorded yet." and "Error reading log: " plus `e.message`. `HostLogShare.kt:57` is the share path from the home diagnostics sheet | Use string resources. Do not put `e.message` in the text the user shares |

### 2.5 Screenshot plan

Gate text: `docs/plans/v6/QUALITY-GATES.md:17` (refresh, unlink and confirmation, distinct stop/reconnect, pairing/sync, empty/error/loading, RTL/LTR, all supported locales, themes, 320/360/412px and desktop, large text).

**Widths.** 320, 360, 412, and desktop. The gate does not name a desktop pixel width. Both existing capture scripts use `1100×900` (`docs/plans/v5/evidence/phase09/capture.mjs:15`, `docs/plans/next/evidence/phase11/browser-qa.mjs:27`). Use 1100×900 as desktop so a new script matches those files. Height for the phone widths: 800, full-page screenshot, same as a narrow phone with the page scrolled to the end of the connection column.

**Locales.** `ar` (RTL), `en`, `pt-BR`, `es-419`. **Themes.** `light` and `dark` (`data-theme` / `UiPrefs`).

**Panel states** (19), each a different control set or a different sentence in `ConnectionView` / the account card:

1. `status === null` (skeletons, `accountCardLoading`).
2. Unlinked, phone method (default `pairingMethod`).
3. Unlinked, QR segment selected (local UI state).
4. `starting`.
5. `linking`.
6. `waiting_for_qr`, no code and no QR (preparing spinner).
7. `waiting_for_qr` with `pairingCode`.
8. `waiting_for_qr` with QR image.
9. `connected`.
10. `connected` and `proxyChanged`.
11. `reconnecting` with `retryInSeconds`.
12. `paused`, `isOnline !== false`.
13. `paused`, `isOnline === false`.
14. Linked and stopped (`idle` or `disconnected`): resume button, pill `accountCardNotConnected`.
15. `retry_exhausted`.
16. `logged_out` (pairing form, pill `accountCardLoggedOut`).
17. `error`, linked, reason not `unlink_incomplete`.
18. `error` reason `unlink_incomplete`.
19. `consent_required`.

Panel shots: 19 × 4 × 2 × 4 = **608**.

**Native home states** from `HomePresentation.State` (`HomePresentation.kt:13`): `STOPPED`, `STARTING`, `PAIRING`, `READY`, `RECONNECTING`, `PAUSED`, `FAILED`, `EXPIRED`, `ATTENTION`, `UNKNOWN`. 10 × 4 × 2 × 4 = **320**.

**Total in the named cross product: 928.**

**Not in the 928.** Record separately, do not multiply:

- Large text: one extra pass at font scale 1.3 and 320px, `ar` and `en`, both themes, states 2, 7, 8, 9, and 18 (20 shots) if the accessibility clause is shot exhaustively later.
- Battery card restricted vs unrestricted (`MainActivity.kt:551-570`): one device, `en`, both themes, `READY`.
- Notification titles in `LevixHostService.kt:458-472`, plus one alert for terms and one for offline. Device only.
- Coach-mark overlay. One `en` light shot at 360px. It covers the home, not the connection form.
- Unlink dialog open on top of state 9. The dialog is part of proving confirmation. Add 4 locales × 2 themes × 4 widths = 32 if Phase 06 treats the open dialog as its own state. Not in the 928 above.

**Existing scripts.**

| Script | What it already shoots | Reuse | Prerequisites |
|---|---|---|---|
| `docs/plans/next/evidence/phase11/browser-qa.mjs` | `#connection`, four locales, dark theme, viewports 1100 and 390, a fake connected account, then private / disconnected / slow profile. Writes PNGs into its own evidence directory (`browser-qa.mjs:7`, `:34-61`) | **Partial.** The harness (`tests/harness.mjs`, `app.cjs`, a fake `getState`) can host later connection shots. The script itself does not set 320/360/412, does not set light theme except one English shot, and does not drive pairing, QR, unlink, consent, or reconnect. It must not be run as-is: it writes outside `docs/plans/v6/` | `node_modules` (imports `app.cjs` and the dashboard route), Playwright chromium passed as `process.argv[2]`, Chrome at `/usr/bin/google-chrome` (`browser-qa.mjs:27`). **NOT RUN** here. `node_modules` absent |
| `docs/plans/v5/evidence/phase09/capture.mjs` | `#settings/about`, four locales, dark, 1100 and 390, offline update status (`capture.mjs:22-37`) | **No** for this matrix. Wrong screen. Same Chrome path and a fixture server (`tests/fixtures/server.mjs`, `capture.mjs:10-14`) | Chrome `/usr/bin/google-chrome`, the fixture server, `node_modules` for the server import. **NOT RUN** |

Native shots need a device or an emulator. **BLOCKED** — no device.

## Remaining risks / blockers

- Wake-lock held time, Doze interaction, and idle energy are unmeasured. ADR-05 says not to remove the lock from this reading (`docs/plans/v6/ARCHITECTURE.md:78`).
- The 5s extension-host poll runs on every public install, including ones with no Plus module (`src/extensions/host.cjs:440`, `src/extensions/entitlement/target.cjs:6`). Cost is an `existsSync` per tick until a module loads. Not a network call in that case. Still a wake-lock-backed timer.
- `host.log` has no size cap (`HostLog.kt:146-164`). The Node debug log does (5 MiB/day).
- `heartbeat.js` is dead weight. Leaving it in assets does not cost CPU. Deleting it is out of scope for this audit.
- Panel `waiting_for_qr` is labeled as a QR wait for both link methods (§2.1 deviation 2). A device QA pass that only looks at the native "Pairing Needed" string will not see that.
- `node scripts/i18n.mjs check` passed with six review sha256 mismatches (§2.3). Those files were not edited here.
- Local Node is `v24.19.0`. The pin is `24.22.2` (`.node-version:1`). This audit did not change the toolchain.
- Baileys keepalive interval and socket.io ping interval were not read. `node_modules` is absent.

## Next phase recommendation (do not start without owner approval)

Do not start a power change and do not start a UI change from this file. Phase 00 still needs the owner to accept the plan. The first device session should run §1.7 on the current SHA before any wake-lock or heartbeat edit. The first UI edit, when approved, should target the four ADR-06 rows in §2.1 and the raw `whatsAppReason` display in §2.4, then shoot the 928-state matrix or a written subset the owner accepts. No subset was approved in this audit.
