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
