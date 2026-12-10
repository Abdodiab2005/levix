# Phase 01 evidence: Plus compatibility

- **Base SHA / head SHA:** `claude/hopeful-pascal-d0659b` at `b666327` (46 commits ahead of the Core commit pinned by `levix-plus`).
- **Date / platforms / device and WA versions (redacted):** 2026-12-10 / Linux workstation, local Plus run on Node `24.19.0` (not the pinned `24.22.2`); both repositories pin Node `24.22.2` in `.node-version`. CI artifact `levix-app.zip` from the APK built by CI run `48426479269`. No real-device Plus build installed on Redmi 9; no WhatsApp account or live device exercised.
- **Scope and exclusions:** Automated compatibility verification between public Core (`b666327`, Baileys 7.2.0, libsignal 7.0.1) and private `levix-plus` through the public extension contract and Android staging/scanning pipeline. Excludes the paid AAB build, entitlement purchase, and real-device Plus validation (listed in Not performed below).
- **Confirmed root cause vs hypotheses:**
  - **CONFIRMED:** `src/extensions/` is a 0 line diff between the commit `levix-plus` pins and `b666327` across 46 commits, and that directory is the only code path between the two repositories.
  - **CONFIRMED:** Core's `CAPABILITIES` in `src/extensions/contract.cjs:7` is exactly the 5 capabilities the Plus runtime declares: `templates`, `watermark`, `progress`, `autoReply`, `panelApi`.
  - **CONFIRMED:** `levix-plus` references neither `baileys` nor `libsignal` anywhere, so Baileys 7.2.0 and libsignal 7.0.1 reach it only through unchanged `src/extensions/`.
  - **CONFIRMED:** Running the Plus suite with `LEVIX_CORE_DIR` unset reports 386 passed and 4 skipped, and those 4 skipped are the Core interop tests themselves; a green Plus suite without that variable proves nothing about Core.
  - **CONFIRMED:** `scripts/scan-public-artifacts.mjs` uses a denylist of `extensions/levix-plus` and `levix-plus/runtime`, so new paths (including the 8 new native licence files inside `levix-app.zip`) cannot trip it.
  - **CONFIRMED:** `android/scripts/fetch-node-android.sh` stages the 8 licence texts at top-level nesting depth 0, so on every no-argument invocation; its 4 `exit 0` paths are CLI subcommands, not cache-hit exits.
- **Files changed and why:** Evidence record only (`docs/plans/v6/evidence/phase-01-plus-compatibility.md`). No Core source code changed; no file in `levix-plus` changed.
- **Compatibility / privacy / permissions / migration impact:** Public repository remains MIT with no private source, keys, credentials, private file paths beyond the repository name, or private test names beyond the 2 interop descriptions below (ADR-002). Per owner decision on 2026-12-10, `core.lock.json` stays pinned to the current stable Core for now and moves to the final approved Core SHA in Phase 07, when the paid AAB is built and validated before release.
- **Rollback procedure and proof:** Delete this evidence file; zero runtime or build impact.

## Verdict

**Phase 01 Plus compatibility: PASS (automated only).** Accepted by the owner as `PASS` for Phase 01 on 2026-12-10.

## Gate results

| Gate | Command or manual scenario | Result (PASS/FAIL/NOT RUN/BLOCKED) | Evidence / counts / artifact |
|---|---|---|---|
| Phase 01 Plus compatibility (automated only) | Full `levix-plus` suite with `LEVIX_CORE_DIR` set to this worktree, 3 Core interop files, contract/diff/reference inspection, and `scripts/scan-public-artifacts.mjs` on CI `levix-app.zip` (Linux, Node `24.19.0`, Core `b666327`, 2026-12-10) | PASS | Owner accepted as `PASS` for Phase 01 (automated only) on 2026-12-10. Full Plus suite with `LEVIX_CORE_DIR` set: 390 of 390 passed, 0 failed, 0 skipped. The 3 interop files alone: 7 of 7, including a Core extension host and Plus runtime end-to-end lifecycle check and a Core entitlement client and Plus verifier wire contract check. `scripts/scan-public-artifacts.mjs` exited 0 on `levix-app.zip` from the APK built by CI run `48426479269` (4574 entries, 46.1 MiB, with the 8 new native licence files inside). Local Plus run used Node `24.19.0`, not the pinned `24.22.2`. |
| Paid AAB build | Build signed paid AAB with Android toolchain and owner's signing keystore | NOT RUN | Needs the Android toolchain and the owner's signing keystore; scheduled for Phase 07 when `core.lock.json` moves to the final approved Core SHA. |
| Entitlement purchase | Real or test entitlement purchase flow | NOT RUN | Not performed in Phase 01. |
| Real-device Plus validation | Install and validate Plus build on device | NOT RUN | No Plus build is installed on the Redmi 9. |

## Measured findings (2026-12-10)

- **Plus suite with `LEVIX_CORE_DIR` set:** 390 of 390, 0 failed, 0 skipped, with `LEVIX_CORE_DIR` set to this worktree (`b666327`).
- **Plus suite with `LEVIX_CORE_DIR` unset:** 386 passed and 4 skipped; those 4 skipped are the Core interop tests themselves. A green Plus suite without `LEVIX_CORE_DIR` proves nothing about Core.
- **Core interop files:** The 3 interop files alone give 7 of 7, including a Core extension host and Plus runtime end-to-end lifecycle check and a Core entitlement client and Plus verifier wire contract check.
- **Extension directory diff:** `src/extensions/` is a 0 line diff between the commit Plus pins and `b666327` across 46 commits. That directory is the only code path between the two repositories.
- **Capabilities parity:** Core's `CAPABILITIES` in `src/extensions/contract.cjs:7` is exactly the 5 the Plus runtime declares: `templates`, `watermark`, `progress`, `autoReply`, `panelApi`.
- **Dependency isolation:** `levix-plus` references neither `baileys` nor `libsignal` anywhere, so Baileys 7.2.0 and libsignal 7.0.1 reach it only through unchanged `src/extensions/`.
- **Public artifact scan:** `scripts/scan-public-artifacts.mjs` exits 0 on the real `levix-app.zip` taken from the APK that CI run `48426479269` built, 4574 entries, 46.1 MiB, with the 8 new native licence files inside. Its rule is a denylist of `extensions/levix-plus` and `levix-plus/runtime`, so new paths cannot trip it.
- **Native licence staging:** `android/scripts/fetch-node-android.sh` stages the 8 licence texts at top-level nesting depth 0, so on every no-argument invocation. The 4 `exit 0` paths in that script are CLI subcommands, not cache-hit exits.
- **Node version:** Both repositories pin Node `24.22.2` in `.node-version`. The local Plus run used Node `24.19.0`, not the pinned `24.22.2`.

## Not performed

These checks have NOT been performed:

- The paid AAB build, which needs the Android toolchain and the owner's signing keystore.
- An entitlement purchase, real or test.
- Any real-device Plus validation; no Plus build is installed on the Redmi 9.

## Owner pin decision (2026-12-10)

- `core.lock.json` stays pinned to the current stable Core for now.
- `core.lock.json` moves to the final approved Core SHA in Phase 07, when the paid AAB is built and validated before release.

## Metrics (if applicable)

| Metric | Baseline | Candidate | Conditions | Interpretation |
|---|---|---|---|---|
| Plus suite (`LEVIX_CORE_DIR` set) | n/a | 390 of 390, 0 failed, 0 skipped | Linux, Node `24.19.0` (pinned `24.22.2`), Core `b666327`, 2026-12-10 | Automated interop passes against candidate Core |
| Plus suite (`LEVIX_CORE_DIR` unset) | n/a | 386 passed, 4 skipped | Same environment, `LEVIX_CORE_DIR` unset | 4 skipped are Core interop tests; proves nothing about Core |
| Core interop files (3 files) | n/a | 7 of 7 | Linux, Node `24.19.0`, Core `b666327`, 2026-12-10 | Host/runtime lifecycle and entitlement wire contract verified |
| `src/extensions/` diff vs pinned Core | 0 lines | 0 lines across 46 commits | `b666327` vs pinned Core | Only code path between repositories is unchanged |
| Public artifact scan (`levix-app.zip`) | exit 0 | exit 0 (4574 entries, 46.1 MiB, 8 new native licence files) | CI run `48426479269` APK artifact, 2026-12-10 | Denylist (`extensions/levix-plus`, `levix-plus/runtime`) clean |

## Visual evidence (if applicable)

Not applicable. No UI or device run was performed for Plus in Phase 01.

## Remaining risks / blockers

- Local Plus run used Node `24.19.0`, not the pinned `24.22.2`.
- Paid AAB build, entitlement purchase (real or test), and real-device Plus validation remain unperformed until Phase 07.
- `core.lock.json` remains pinned to the current stable Core until Phase 07 moves it to the final approved Core SHA.

## Next phase recommendation (do not start without owner approval)

Phase 01 Plus compatibility is `PASS` (automated only) as accepted by the owner on 2026-12-10. Keep `core.lock.json` pinned to the current stable Core until Phase 07, then update the pin to the final approved Core SHA and run the paid AAB build, entitlement, and real-device checks before release. Obtain explicit owner approval before starting the next phase.
