# Phase 00 evidence

- **Base SHA / head SHA:** base `009bbd9c508505b73da689b304944e62f15862b5`
  (`main`, 2026-12-06); Phase 00 audit commits `ca12c2d` and `4a3e1fc` on
  branch `claude/hopeful-pascal-d0659b`.
- **Date / platforms / device and WA versions (redacted):** 2026-12-09 / Linux
  workstation, Node `v24.19.0` (`.node-version` pins `24.22.2`), host npm
  `9.2.0` plus scratchpad npm `11.21.3`. No dedicated Android QA device and no
  authorized test WhatsApp account during Phase 00; owner's personal OPPO
  `RMX3636` remained unread under Phase 00 constraints (`PHASE-00-PLAN.md §4,
  §10.3`).
- **Scope and exclusions:** Consolidation of four Phase 00 read-only audit
  streams (`phase-00-A-baseline-deps.md`, `phase-00-B-session-state.md`,
  `phase-00-C-reaction-status.md`, `phase-00-D-power-ui.md`), adversarial
  review (`phase-00-REVIEW-codex.md`), and the post-install `7.0.2` baseline
  suite (`PHASE-00-PLAN.md §3`). No source, dependency, lockfile, or Android
  code edited in Phase 00.
- **Confirmed root cause vs hypotheses:**
  - **CONFIRMED:** Baileys patch script and repo install hooks are absent
    (`phase-00-A-baseline-deps.md §2`); 405 is terminal and preserves auth
    (`phase-00-A-baseline-deps.md §4.1`); `QUALITY-GATES.md:13` contradicted
    code (`PHASE-00-PLAN.md §11.1`).
  - **CONFIRMED:** Pairing-code QR label bug spans 6 layers ignoring
    `pairingMethod`/`hasPairingCode` (`phase-00-B-session-state.md §3.1`);
    `S.CONNECTED` fires before `handleConnectionOpen()` (`§3.2`);
    `#requestPairingCode` and `#onOpen` lack post-await generation fences
    `phase-00-REVIEW-codex.md:25`).
  - **CONFIRMED:** Unregistered `fromMe: true` notify reactions dispatch as
    owner (`phase-00-C-reaction-status.md §1.4`); `#generation` is not checked
    before reaction effects (`§1.2`); 17 `createStatus` + 4 AI `update` sites
    exist, 6 of which cannot become emoji-only (`§2.1-2.2`).
  - **CONFIRMED:** One lifetime `PARTIAL_WAKE_LOCK`, 30 s heartbeat reposting
    notifications, 5 idle repeaters (7 with socket), 4 ADR-06 UI deviations, 0
    missing i18n keys (`phase-00-D-power-ui.md §1-§2`).
  - **HYPOTHESIS:** Server echo ID parity for reactions, reaction-command
    synthetic key behavior, hidden-ledger slot skew, and Doze wake-lock freeze
    (`phase-00-C-reaction-status.md §1.4`, `phase-00-REVIEW-codex.md:27`,
    `phase-00-D-power-ui.md §1.1`).
- **Files changed and why:** Planning and evidence documents under
  `docs/plans/v6/` only (`PHASE-00-PLAN.md`, `DECISIONS.md`, `PHASE-PLANS.md`,
  `RESOURCE-GATES.md`, `QUALITY-GATES.md`, `evidence/phase-00*.md`).
- **Compatibility / privacy / permissions / migration impact:** None in Phase
  00. No secrets, JIDs, phone numbers, or message text recorded.
- **Rollback procedure and proof:** Delete added files under `docs/plans/v6/`
  and revert `QUALITY-GATES.md`; zero runtime change.

## Stream consolidation

| Stream | Source file | Key confirmed findings |
|---|---|---|
| A: Baseline and deps | `evidence/phase-00-A-baseline-deps.md` | 584 `baileys` hits (§1); patch script and repo install hooks gone (§2); no WA Web version override (§3); 405 terminal + auth preserved (§4.1); npm/SEA/Docker/Android gates mapped (§5); npm `9.2.0` strips 60 lockfile lines (`PHASE-00-PLAN.md §10.1`); `ws@8.21.3` `GHSA-37g9-w4hg-h9qr` (`PHASE-00-PLAN.md §3.1`) |
| B: Session state | `evidence/phase-00-B-session-state.md` | 12 `SESSION_STATES`, 23 `#transition()` sites, 24 snapshot fields (§1); 20+ raw-state consumers (§2.2); 6-layer QR-label root cause (§3.1); `S.CONNECTED` emitted before `handleConnectionOpen()` (§3.2); 6 stale-attempt/QR-pinning paths (§6.3); additive Phase 02 contract (§7) |
| C: Reactions and status | `evidence/phase-00-C-reaction-status.md` | 22-stage ingress trace (§1.1); 30 min / 500 items / 8 MiB / 64 KiB bounds verified (§1.2); 2 gaps: missing `#generation` re-check and non-linked history reaction (§1.2-1.3); outbound-ID registration prevents progress loop while blanket `fromMe` breaks owner (§1.4); 17 `createStatus` + 4 AI `update` sites, 6 non-emoji-only (§2.1-2.2) |
| D: Power and UI | `evidence/phase-00-D-power-ui.md` | Lifetime `PARTIAL_WAKE_LOCK` `net.leviro.levix:host` (§1.1); 30 s heartbeat + overlapping 2 s/1.5 s panel polls (§1.2); 5 idle repeaters, 7 with socket (§1.3); uncapped `host.log`/`combined.log` (§1.5); FFmpeg concurrency 2 (§1.6); 4 ADR-06 deviations (§2.1); 0 missing keys across 4 locales (§2.3); 928-shot matrix (§2.5) |
| Codex review | `evidence/phase-00-REVIEW-codex.md` | 1 BLOCKER (02a stale-open race + swallowed `onOpen` errors), 5 MAJOR (`receivedPendingNotifications` semantics, synthetic key/ledger risks, `@google/genai` `ws` path, advisory NOT APPLIED, lockfile reconciliation), 3 MINOR; all accepted in `PHASE-00-PLAN.md §11` |

## Gate results

Every result lists command, platform, commit, and date (`AGENTS.md`).

| Gate | Command or manual scenario | Result | Evidence / counts / artifact |
|---|---|---|---|
| Offline package checks | `node tests/package.test.mjs`, `public-artifact-scan.test.mjs`, `zip-tree.test.mjs` (Linux, Node `v24.19.0`, `009bbd9`, 2026-12-09) | PASS | 62, 45, 139 checks; 0 failed (`phase-00-A-baseline-deps.md §5.2, §6`) |
| Offline repo checks | `node scripts/i18n.mjs check`; `build-ai-docs.mjs check`; `scan-public-artifacts.mjs public` (Linux, Node `v24.19.0`, `009bbd9` and `ca12c2d`, 2026-12-09) | PASS | Exit 0 on all three; 6 review sha256 warnings (`phase-00-A §6`, `phase-00-D §2.3`) |
| Clean-install reproducibility | Fresh checkout, `npm ci` from committed `package-lock.json`, then `node tests/run.mjs` (GitHub-hosted `ubuntu-latest`, `main` at `aa6cf92`, 2026-12-09) | PASS | Workflow `ci.yml` run `48362357851` on `main` at `aa6cf92` succeeded on 2026-12-09 with conclusion success. The `test` job runs `npm ci` at `.github/workflows/ci.yml:37` and then `npm test` (`node tests/run.mjs`), proving lockfile reproducibility. This preserves the original objective that declared dependencies are complete with nothing loaded from global or cached packages. The old gate ran `node tests/run.mjs` without `node_modules` and exited 1 at `Cannot find module 'pino'` (`PHASE-00-PLAN.md:233`). That failure occurs because `src/utils/logger.cjs` requires a declared runtime dependency, and no device or download would change it. |
| Post-install baseline suite | `npm test` (`node tests/run.mjs`) at Baileys `7.0.2` (Linux, Node `v24.19.0`, `ca12c2d`, 2026-12-09) | PASS | 182 files, 72072 checks, 0 failed, 0 crashed, 529.2 s, exit 0 (`PHASE-00-PLAN.md §3`) |
| Lint baseline | `npm run lint` (Linux, Node `v24.19.0`, `ca12c2d`, 2026-12-09) | PASS | 0 errors, 250 warnings, 126 infos, 613 files (`PHASE-00-PLAN.md §3`) |
| Security advisory check | `npm audit --package-lock-only` (Linux, Node `v24.19.0`, npm `11.21.3`, `e8e1b19`, 2026-12-09) | PASS | Output reported `found 0 vulnerabilities` with `ws` at `8.23.1` and `@types/ws` at `8.18.1` in `package-lock.json`. Original Phase 00 run on `ca12c2d` was FAIL with `ws@8.21.3` (`GHSA-37g9-w4hg-h9qr`), fixed by Dependabot pull request 203 (`PHASE-00-PLAN.md §3.1`). |
| Packaging and CI gates | `validate:tarball`, `validate:sea`, `validate:docker`, Android Gradle, `shellcheck` via `ci.yml` run `48362357851` (GitHub-hosted CI runners, `main` at `aa6cf92`, 2026-12-09) | PASS | CI workflow `ci.yml` run `48362357851` on `main` at `aa6cf92` succeeded across all 7 jobs on 2026-12-09. Passing jobs cover `validate:tarball` (`package installs and boots`), `validate:docker` (`container persists its volume`), and Android Gradle (`android apk builds`). `validate:sea` passed on `executable runs (ubuntu-latest)`, `executable runs (macos-latest)`, and `executable runs (windows-latest)`. `shellcheck` passed in the `tests` job `shell scripts` step (`.github/workflows/ci.yml:48`): `shellcheck deploy/install.sh scripts/publish-installer.sh scripts/deploy-installer.sh scripts/validate-docker.sh`. Evidence comes from CI rather than a local run because `AGENTS.md` authorizes CI downloads while workstation checks stay offline. `shellcheck` is not installed on the workstation, so CI is the sole evidence for it (`phase-00-A §5`). |
| Power 8 h / 24 h & live WA | `phase-00-D-power-ui.md §1.7` device protocol (`dumpsys meminfo`, `du -sk`, `host.log`, `dumpsys batterystats`, `pm list packages -U`, `dumpsys power`); live QR/code/reaction/405 (Redmi 9 Android 14 SDK 34 `arm64-v8a`, `ed5a9fd`, 2026-12-09 to 2026-12-10 UTC) | BLOCKED (8 h: PASS; 24 h, live WA: NOT RUN) | Redmi 9 (`fcc3e4fb0404`) ran QA build `net.leviro.levix.dev` 5.0.4 versionCode 88 (`ed5a9fd`) paired with a separate test account (`evidence/phase-01-device-qa-redmi9.md`). The 8 h resource gate is PASS over an 8.06 h unattended window (`2026-12-09T22:56:40Z` to `2026-12-10T07:00Z`): continuous pid 25051 with 0 crashes/restarts/fault lines, TOTAL PSS 123650 to 42357 KB, data dir 1923 to 3139 KB (`levix.db-wal` 2912 KB), 7 of 7 reconnects recovered (8 `state=connected`), and UID `u0a361` 31.2 mAh over `7h 37m 55s` on battery (0.85% of 3683 mAh, 6.9% of 451 mAh computed drain). The 24 h resource gate is NOT RUN (window stopped at 8.06 h by the owner's decision on 2026-12-10; a 24 h result needs a fresh window), live bot messaging remains NOT RUN, and battery optimization exemption remains BLOCKED (0 of 30 `deviceidle` entries). No start battery level was recorded, workstation suspend caused uneven sampling, and Redmi 9 figures form a 2nd baseline not comparable to `RESOURCE-GATES.md` thresholds derived from OPPO `RMX3636`. |

## Metrics (if applicable)

| Metric | Baseline | Candidate | Conditions | Interpretation |
|---|---|---|---|---|
| Automated checks (`7.0.2`) | 72072 (182 files, 0 failed) | — | Linux, Node `v24.19.0`, `ca12c2d`, 2026-12-09 | Phase 01 comparison floor (`PHASE-00-PLAN.md §3`) |
| High advisories (`7.0.2`) | 2 (`GHSA-37g9-w4hg-h9qr`) | 0 (`ws` 8.23.1, past 8.17.1; `npm audit --omit=dev` reports `found 0 vulnerabilities`, every severity 0 in JSON metadata) | Baseline: npm `11.21.3`, `ca12c2d`, 2026-12-09. Candidate: `claude/hopeful-pascal-d0659b` at `b666327`, 2026-12-10 | Resolved: blocker cleared (`PHASE-00-PLAN.md §3.1`) |
| Production `createStatus` sites | 17 (+4 AI `update`, 6 non-emoji-only) | — | Source read, `009bbd9` | Phase 04 migration scope (`phase-00-C §2.1-2.2`) |
| Idle repeating timers | 5 no-socket / 7 with socket | — | Source read, `ca12c2d` | Phase 05 static inventory (`phase-00-D §1.3`) |
| Missing i18n keys (4 locales) | 0 (87 panel + 107 Android) | — | `i18n.mjs check`, `ca12c2d` | Parity intact (`phase-00-D §2.3`) |
| Controlled idle energy (8 h/24 h) | 8 h: not run in Phase 00 (later package-scoped 5.0.4 sample in `evidence/phase-01-device-baseline.md`); 24 h: NOT RUN | 8 h: PASS (continuous pid 25051, TOTAL PSS 123650 to 42357 KB, UID `u0a361` 31.2 mAh over `7h 37m 55s` on battery, 0.85% of 3683 mAh); 24 h: NOT RUN (window stopped at 8.06 h by owner's decision on 2026-12-10) | Redmi 9 (`lancelot`, Android 14 SDK 34, `arm64-v8a`, transport `fcc3e4fb0404`), QA build `net.leviro.levix.dev` 5.0.4 versionCode 88 | 8 h gate PASS on Redmi 9 (`evidence/phase-01-device-qa-redmi9.md`); 24 h NOT RUN; package-scoped 5.0.4 baseline in `evidence/phase-01-device-baseline.md` |

## Visual evidence (if applicable)

None captured in Phase 00 (read-only audit, no browser/device session). The
928-shot matrix (608 panel + 320 native, plus large-text/dialog/notification
additions) is specified in `evidence/phase-00-D-power-ui.md §2.5`.

## Remaining risks / blockers

- Missing dedicated Android QA handset blocks 8 h / 24 h controlled idle energy
  gates and native device screenshots (`PHASE-00-PLAN.md §4, §7`).
- Missing authorized dedicated WhatsApp test account blocks live pairing, 405,
  reconnect, and reaction-echo verification (`PHASE-00-PLAN.md §7`).
- Pending GitHub PR list could not be queried offline (`phase-00-A §7`);
  `origin/fix/android-r8-release-optimization` has 2 unmerged commits.
- Local workstation runs Node `v24.19.0` / npm `9.2.0` vs `.node-version`
  `24.22.2`; final packaging gates must run on Node `24.22.2` in CI.

## Next phase recommendation (do not start without owner approval)

Phase 00 audit and planning deliverables are complete (`PHASE-00-PLAN.md`,
`DECISIONS.md`, `PHASE-PLANS.md`, `RESOURCE-GATES.md`, `QUALITY-GATES.md`, and
this report). Obtain explicit owner approval before starting Phase 01,
following the revised phase order in `PHASE-00-PLAN.md §5`.
