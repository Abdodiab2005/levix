# Quality gates and evidence

## Common rules

Read AGENTS.md and applicable ADRs first. Work on approved branch, no production credentials, no production requests in automated tests, no automatic merge/tag/release/deploy. Use isolated fixtures, sanitized logs and deterministic fake clocks. Real WhatsApp pairing only on authorized dedicated accounts. No regression of existing consent, privacy, billing, authorization, crypto, migration, rate limits or no-private-code artifact boundaries. Node 24 policy stays.

Record commands, exit codes, date, SHA, OS, build flavor and test counts. Report PASS / FAIL / NOT RUN / BLOCKED; a mock is not device evidence. Never weaken tests to turn CI green.

## Gate matrix

| Area | Required cases |
|---|---|
| Baileys | exact version/lockfile; clean install; unmodified dependency; QR + code + existing session; 405 is terminal and preserves auth; stream-error mapping, including the two closes that now clear credentials (a `<conflict>` other than `replaced`, and `code="516"`); upstream breaking changes; send/receive/media, LID/PN, reactions, reconnect and logout |
| Session | method switching, code generation, actual link/sync milestones, delayed/missing events, cancel, stale callbacks, consent, restart, existing linked account, invalid code, 405, true unlink, native/web consistent labels |
| Reaction | owner vs unauthorized sender, linked account on/off, bot self-generated targets/events, aliases, duplicate/out-of-order events, notify/append/history, cache misses/expiry, deletion/edit, removal/replacement, reconnect, storm bounds, rule changes and failed effects |
| Progress | thinking/calc/STT/conversion, correct trigger key, no text progress by default, hide-progress/Plus rules, final text/media/error preserved, cleanup on timeout/cancel, same target concurrency, reaction echo before send resolves, reconnect, no unintended command invocation |
| Power | screen off, idle, Doze, weak/offline network, Wi-Fi/mobile switch, restart, schedules, incoming commands, foreground/background UI, media workload, no runaway timers/CPU/wakelock |
| UI | refresh placement, visible unlink and confirmation, distinct stop/reconnect, pairing/sync state, empty/error/loading, RTL/LTR, all supported locales, themes, 320/360/412px and desktop or equivalent native sizes, large text/accessibility |
| Build | public core independent of Plus, supported npm/SEA/Docker/Android ARM64/ARMv7 packaging as applicable, private Plus verifier/contract checks with authorized repo, i18n, docs, security/public artifact scans |
| Upgrade | copy of supported v5 install with session/settings/reactions/schedules/Plus preserved; migration rollback/recovery test; consent version policy maintained |

Use actual scripts from package.json and CI (current scripts include `npm test`, `npm run check`, `npm run i18n:check`, `npm run docs:check`, `npm run build`, `npm run validate:tarball`, `npm run validate:sea`, `npm run validate:docker`, `npm run scan:public`). Discover exact CI build/test commands; do not claim these scripts suffice for every artifact. Run appropriate Android Gradle unit/instrumentation builds on the supported toolchain.

## Power benchmark protocol

Compare baseline SHA and candidate on same devices, WhatsApp versions, accounts, network quality, screen state, charging state, battery range/temperature, settings, workload and duration. Prefer repeated runs (>=3 where practical); capture variation. Use `adb shell dumpsys batterystats`, `adb shell dumpsys power`, relevant Perfetto/CPU and network counters and app diagnostics, with no secrets. Do not alter battery policy on user's everyday phone; dedicated QA environment only.

Measure WhatsApp alone as reference, then WhatsApp+Levix baseline and candidate: idle screen-off (8h and 24h release gate), controlled message/reaction burst and scheduled jobs, UI closed/open, reconnect and media processing. Report battery delta/energy where measurable, held wake-lock time, CPU, RSS/PSS, bytes transferred, SQLite writes/timers where instrumented, event latency p50/p95, delivery/scheduled job success. No claim of causal attribution based only on battery percentage. Track baseline/candidate absolute and relative values. Initial target: meaningful idle energy reduction; 30% is a stretch hypothesis, not required or measured. Define acceptable reliability/latency thresholds with owner at Phase 00; zero missed/duplicate actions in deterministic test workload; no meaningful regression on device. If no improvement, report it; do not trade reliable automation for a cosmetic battery figure.

## Release decision

Block release for unresolved relevant critical/high security issue, auth loss/405 regression, duplicate/unauthorized execution, data loss, misleading readiness, progress self-trigger, serious energy or reliability regression, broken supported build, missing required device evidence. Owner may defer a noncritical change with explicit rationale; never silently waive a security gate. A rollback artifact and verified restore steps are mandatory. Stage internal -> closed testing -> RC -> production only with separate explicit approval. Version/build metadata changes only in approved release phase.

## Rollback artifact and verified restore gate

No SQLite schema migration may run until Levix holds the single-instance lock
(`levix.lock.db`) and `makePreMigrationCopy()` (`src/db/db.cjs:820-888`) has
written and verified a secret-free pre-migration copy under
`<data>/backups/pre-migration/levix-v<from>-<stamp>.db` (`PRAGMA
integrity_check`, `user_version`, row counts, secret-row exclusion, fsync,
atomic rename from `.part`). All pending migrations run inside one `BEGIN
IMMEDIATE` transaction so a failed step rolls back without manual recovery.

Before any candidate advances past RC, a last-known-good rollback artifact must
exist for every supported shipping target, its integrity checksum must be
recorded, and a restore drill on an isolated copy must pass (or be recorded as
`BLOCKED` with owner disposition where Android refuses an in-place downgrade).
For Baileys `7.2.0`, `SignalOptions.sessionFormat` stays `"legacy"`, keeping
`baileys_auth` readable on rollback to `7.0.2`
(`evidence/phase-01-migration-report.md:91-95`).

| Target | Rollback artifact | Where it is kept | Restore verification |
|---|---|---|---|
| npm | Exact prior published `levix-bot@<version>` (current baseline: `levix-bot@5.0.4`, `.github/workflows/release.yml:98-109`) | npm registry (`https://registry.npmjs.org/levix-bot`) and pinned installer `/install/v<version>.sh` | Install `levix-bot@<version>` into a clean prefix on Node 24; copy pre-upgrade `<data>` (or pre-migration copy with `levix.db-wal` and `levix.db-shm` removed) into an isolated dir; boot `levix`; verify `/dashboard/api/health` returns 200 and settings/session load |
| SEA binary | Platform executables `levix-linux-x64`, `levix-macos-arm64`, `levix-windows-x64.exe` plus `SHA256SUMS.txt` (`.github/workflows/release.yml:155-163,307`) | Prior tagged GitHub Release on `Abdodiab2005/levix` | Run `sha256sum -c SHA256SUMS.txt`; stop Levix, swap binary, point at isolated restored `<data>` copy, run `levix where` and a clean boot check with no source tree (`validate:sea` equivalent) |
| Docker | Immutable version tag `ghcr.io/abdodiab2005/levix:v<version>` (current baseline: `v5.0.4`, `.github/workflows/release.yml:119-138`) | GitHub Container Registry (`ghcr.io/abdodiab2005/levix`) | Pin `docker-compose.yml` to `:v<version>` (never `:latest`); confirm image digest; mount isolated pre-upgrade `/data` volume copy; start container and verify `/dashboard/api/health` 200 and intact settings/pairing |
| Android | Signed per-ABI APKs (`levix-android-arm64.apk`, `levix-android-armv7.apk`) with `SHA256SUMS.txt` and prior `versionCode` (baseline: `versionName 5.0.4`, `versionCode 86` in repo / `87` on owner device; Play AAB is built in private `levix-plus`, `.github/workflows/release.yml:16-18`) | Prior tagged GitHub Release (APKs) and Google Play Console release library (AAB) | Android refuses in-place `versionCode` downgrades without uninstall, which wipes `<data>` and WhatsApp pairing (`evidence/phase-01-device-baseline.md:164-166`). Verify rollback by: (1) halting Play staged rollout; (2) exporting an encrypted Levix backup (`src/backup/create.cjs`) pre-upgrade and verifying restore into the prior signed APK on a clean QA profile; and (3) confirming a forward-fixed `versionCode + 1` revert build is ready if production needs rollback |

## Staged release approvals

Advance `internal -> closed testing -> RC -> production` only with a separate
explicit owner approval per stage (`AGENTS.md`, `ROADMAP.md`). Leave cells
blank until the owner records approval against a tested commit SHA.

| Stage | Approved by | Date (UTC) | Commit SHA | Notes / gate reference |
|---|---|---|---|---|
| Internal | | | | |
| Closed testing | | | | |
| RC | | | | |
| Production | | | | |
