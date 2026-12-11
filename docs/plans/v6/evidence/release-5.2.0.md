# Release record: v5.2.0

Written 2026-12-11 after the tag. Release commit `61969893f0a222c561aab7f08de3f2f4e1a33da5` (PR #232), tag `v5.2.0` (annotated), pushed by the repository owner's account. Pre-tag gates are in `release-5.2.0-readiness.md`; the rollback is in `release-5.2.0-rollback.md`.

## Verdict

COMPLETE. The `publish the public installer` job waited on the `installer-production` environment until the owner approved it (finished 2026-12-11T17:35:41Z). Nothing was approved or bypassed on the owner's behalf. The release workflow run ended `success`.

## Pull requests

| area | PRs |
| --- | --- |
| Scope and evidence | #217, #225, #229 |
| Phase 03 reaction pipeline | #222, #223 |
| Phase 04 progress reactions | #228, #231 |
| Phase 05 performance and power | #218, #219, #220, #221 |
| Phase 06 UI and UX | #224, #226, #227, #230 |
| Release metadata, `progress_style`, readiness and rollback | #232 |
| Plus pin (private repository) | `levix-plus` #41 |

## Published artifacts

Release workflow run 48827389386. Jobs: tag matches package version, the 7 `ci` jobs, android apk (arm64, armv7), binaries on 3 operating systems, image, npm and publish-release all succeeded. A workflow success is not the same as availability, so each artifact was read back.

| artifact | check | result |
| --- | --- | --- |
| GitHub release `v5.2.0` | `gh release view`: not a draft, not a prerelease, published 2026-12-11T16:49:27Z | PASS |
| `SHA256SUMS.txt` | its 6 entries equal the SHA-256 digests GitHub reports for the 6 assets | PASS |
| npm `levix-bot@5.2.0` | registry lookup: shasum `1eccd7cba4c16d74c304312d5f4983ac967d87fd`, unpacked 4,843,472 bytes, provenance attestation present, dist-tag `latest` is 5.2.0, published 2026-12-11T16:51:29Z | PASS. The registry answered 404 for about 2 minutes after the job succeeded. |
| GHCR `ghcr.io/abdodiab2005/levix` | tags `v5.2.0` and `latest` both resolve to `sha256:a22e7989568fc1cb5ebad250474dcb86180c5d5c2898cd0911c7841f38e47d8f`. Tags carry the `v`: `5.2.0` is a 404. | PASS |
| Public installer on `levix.leviro.net` | `install.sh` and `install/v5.2.0.sh` both return `VERSION="5.2.0"`, 10,505 bytes, SHA-256 equal to the release asset `levix-v5.2.0-install.sh` | PASS |

Release assets:

| asset | bytes | SHA-256 |
| --- | --- | --- |
| `levix-android-arm64.apk` | 53,051,350 | `dad4d6e0ae7ae407382b988bc24f72f94e6ff896f7c7676a0c653cbd133e1777` |
| `levix-android-armv7.apk` | 48,623,660 | `38f9cbcc3ee2f6305c9cb26b4354ae6a31b7c07210504bf076ca3ad39f3e1a4e` |
| `levix-linux-x64` | 151,653,568 | `882b85a0024ef958f17f07096fb9d04c4ec6a903dc8eebfa6d0db4b2318bfc54` |
| `levix-macos-arm64` | 146,351,280 | `ef7382fc44ddc1778f7ac75601fc82519ecfe1167a3d1b7422d8e3ccd49757a7` |
| `levix-windows-x64.exe` | 118,737,408 | `ffc4c09a97206280cb53679372c33bbb8cc18398e4f3eb7c1b6f37d84a13e295` |
| `levix-v5.2.0-install.sh` | 10,505 | `e497e421646a62bbeceda1e9c306ef84d78e77eafc54296d95c3587302b80481` |
| `SHA256SUMS.txt` | 524 | `cbd29319304ae63007dbfed5418539f30c8350caeabeec37f158fc065b9c0869` |

Not downloaded or executed: the binaries and APKs. The APK signature was not checked with `apksigner` (that needs the 53 MB download), so the signing result is the workflow's, not an independent check. Sizes and digests are GitHub's own metadata, not Google Play numbers.

## Test results

| gate | result |
| --- | --- |
| Core suite, release candidate | PASS. 78,264 checks, 0 failed, 0 crashed (Node v24.22.2, `d91286b`) |
| Plus interop against a clean `v5.2.0` checkout | PASS. 390 pass, 0 fail, 0 skipped |
| Same Plus suite without `LEVIX_CORE_DIR` | 386 pass, 4 skipped (the Core extension API and host lifecycle tests), so the variable was in effect |
| CI on PR #232 | PASS. One earlier run had `setup-code.test.mjs` crash because a runner port was already taken; the next push passed |
| CI on `main` at the release commit | PASS (`ci` and `CodeQL`) |
| CI inside the release workflow | PASS (tests, package, sea x3, docker, android apk builds) |
| CodeQL JavaScript/TypeScript and Actions | PASS on the PR and on `main` |
| CodeQL java-kotlin | PASS, run on demand against `release/5.2.0` (the job otherwise runs weekly) |
| Open code-scanning alerts | 62 before and after. The newest are #77 to #81, raised 2026-12-10 and triaged in `codeql-triage.md`. This release added none. No alert was dismissed. |
| `npm audit --package-lock-only`, runtime lock | PASS, 0 vulnerabilities |
| `npm audit`, `frontend/` lock | 2 high (`ws` through `engine.io-client`), not shipped; see the readiness document |

## Plus pin

`levix-plus` `core.lock.json` now names `61969893f0a222c561aab7f08de3f2f4e1a33da5` (PR #41, merged as `14cb9cd`; Plus CI passed). No intermediate Core commit was ever pinned in this cycle.

## Google Play

The owner asked for the upload in chat after the release, so it ran through the two owner-gated `levix-plus` workflows. Core never held Play credentials.

| step | result |
| --- | --- |
| Signed AAB build, run 48840808805 | PASS. versionCode 93 (Core's APK is 92 and the build needs a higher code; the owner's last published Play version is 91), versionName 5.2.0, Core `61969893f0a222c561aab7f08de3f2f4e1a33da5`, Plus `14cb9cd3cd44ede659989894136811a4dff2dc1d`, AAB SHA-256 `d37d7400bb45ab5a4df093430b4b07a9488e93451471abcf8c9654af0c15ce3d` (provenance and the downloaded file agree) |
| Pins merged | `levix-plus` #42 (upload) and #43 (production and notes `5.2.0-93.txt`, 321 and 231 characters) |
| Upload to alpha, run 48846292115 | PASS, 14 steps, including the check that production, beta and internal did not change |
| Promotion to production, run 48846804694 | PASS. Log line: "Committed Play edit 00613933669869137748: production release 5.2.0 (93), status completed, rollout 100%" |

Not checked: Play Console itself (not readable here), so Google's review state and when the update reaches devices are unknown. A published versionCode cannot be withdrawn. To stop the rollout, halt it in Play Console. To replace it, upload a build above 93 from a reviewed Core.

## Not done, and why

- Live WhatsApp account, Android device, emulator, battery and Doze measurements: NOT RUN, BLOCKED (no device, and the owner's device is off limits for these tests).
- Kotlin unit tests and APK builds: ran on CI only. Offline Gradle is BLOCKED on this workstation.
- `validate:tarball`, `validate:sea` and `validate:docker`: ran on CI only (they download).

## Remaining risks

- A progress reaction and a phone reaction that land in the same instant can race the dedupe ledger (`phase-04.md`).
- The private progress style was proven against the router and the command dispatcher, not against WhatsApp.
- The notification policy (at most 6 posts per hour) is proven by a unit test, not measured on a device. The 5.0.4 baseline was 47.9 posts per hour.
- `frontend/` still pins `ws` 8.21.3 through the browser client. Not shipped; fix in a release that can test the panel's socket client.

## Rollback

`release-5.2.0-rollback.md`. v5.1.0 is commit `cef96967dcdb0a3222df3a85a16363298caf69a3`; the data path was exercised both ways on isolated copies.
