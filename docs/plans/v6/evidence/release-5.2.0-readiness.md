# Release readiness: v5.2.0

Prepared 2026-12-11. Candidate: `main` at `adfe981` plus the release metadata commit `e8185e0` (version fields, changelog, regenerated docs index) and `d91286b` (the `progress_style` setting, requested by the owner while this release was being prepared). Base: v5.1.0 at `cef96967dcdb0a3222df3a85a16363298caf69a3`.

Labels: PASS, FAIL, NOT RUN, BLOCKED, DEFERRED. A passing automated test does not establish device behavior.

## Scope delivered

| phase | result | PRs | evidence |
| --- | --- | --- | --- |
| 03 Reaction Pipeline | merged | #222, #223 | `phase-03.md` |
| 04 Progress Reactions | merged | #228, #231 | `phase-04.md` |
| 05 Performance and Power | merged, device gates BLOCKED | #218, #219, #220, #221, #225 | `phase-05.md` |
| 06 UI/UX | merged, native screenshots BLOCKED | #224, #226, #227, #230, #229 | `phase-06.md` |
| 07 Integrated QA and Release | this document | release PR | this folder |

Deferred and not started: Media Toolkit, PDF commands, Relay expansion, extension ecosystem, AI platform expansion, MCP, Telegram, artifacts, workflows, Cloud, any v6 work.

## Local gates

Commit `d91286b` (the full suite also ran on `e8185e0`: 78,206 checks, 0 failed). Linux x64, Node v24.22.2 (the pinned official build), npm 11.19.1, offline except the advisory query. 2026-12-11.

| gate | command | result |
| --- | --- | --- |
| Core suite | `node tests/run.mjs` | PASS. 78,264 checks, 0 failed, 0 crashed |
| Lint | `npm run lint` | PASS. 0 errors, 252 warnings (unchanged since v5.1.0) |
| Frontend types | `tsc --noEmit` in `frontend/` | PASS |
| Frontend build | `npm run build:frontend` | PASS |
| i18n | `npm run i18n:check` | PASS |
| Docs index | `npm run docs:check` | PASS |
| Release, version, installer, node-version tests | `node tests/run.mjs release version installer node-version` | PASS (inside the full suite) |
| Dependency advisories, shipped runtime | `npm audit --package-lock-only` | PASS. 0 vulnerabilities |
| Dependency advisories, `frontend/` lock | `npm audit --package-lock-only` in `frontend/` | FAIL on paper, not shipped. See "Known limitations" |
| Licence compliance | `tests/dependency-licences.test.mjs` | PASS (inside the full suite) |
| Plus interoperability | `LEVIX_CORE_DIR=<candidate> npm test` in `levix-plus` at `7eaa7cd` | PASS on `e8185e0` and again on `d91286b`. 390 tests, 390 pass, 0 fail, 0 skipped |
| Upgrade and rollback on isolated data | see `release-5.2.0-rollback.md` | PASS on `d91286b`. 0 table differences in both directions, credentials and `levix.key` byte identical |
| Progress style | `node tests/run.mjs progress-style` | PASS. 38 checks, 6 mutations each fail a named check |

## Gates that run on CI, not on this workstation

These need downloads or the Android toolchain, which the workstation rules forbid or the cache cannot satisfy (offline Gradle is BLOCKED: the staged Node runtime stamp is stale and re-staging needs a download). CI on the release PR and the `ci` job of the release workflow run them.

| gate | where | result |
| --- | --- | --- |
| tests, package install and boot, SEA on 3 operating systems, Docker volume persistence | CI `ci.yml` (`validate:tarball`, `validate:sea`, `validate:docker`) | recorded on the release PR and in `release-5.2.0.md` after the tag |
| Android Kotlin unit tests and APK builds | CI `android` job | same |
| Public-artifact scans (tarball, SEA, Docker image, Android assets zip) | CI `scan-public-artifacts.mjs` | same |
| CodeQL (JavaScript/TypeScript, Actions, Java/Kotlin) | `codeql.yml` | same. The existing triage record is `codeql-triage.md` |

## Compatibility

All rows are automated checks in the full suite. None used a live WhatsApp account.

| area | covered by | result |
| --- | --- | --- |
| Sessions and credentials | `session`, `session-startup-policy`, `auth-keystore-contract`, the drill | PASS |
| QR and pairing | `session`, `session-consent` | PASS |
| Commands, help and reply language | `help-i18n`, `reply-language`, `progress-reactions*` | PASS |
| Reaction automation | `reaction-*` (13 files), `reactions-api` | PASS |
| Scheduler | `scheduling`, `schedule-scope`, `scheduler-media-trim`, `poll-schedule` | PASS |
| Settings export and import | `settings-transfer` | PASS |
| Backups and restore | `backup-*` | PASS |
| Terms and consent | `legal-*`, `session-consent` | PASS |
| Public and private boundary | `public-artifact-scan`, Plus interop | PASS locally; CI scans the real artifacts |
| Plus contracts | Plus interop, `extensions-*` | PASS |
| Schema | `src/db/db.cjs` unchanged since v5.1.0, `user_version` 12 | PASS |

## Version metadata

- `package.json` and both `package-lock.json` version fields: 5.2.0.
- Android `versionName` "5.2.0", `versionCode` 92. **Unverified against Google Play**: Play Console was not reachable. 87 is the highest code known to be published. See `release-5.2.0-rollback.md` for the code plan.
- `src/services/levix-docs.generated.json` regenerated.

## Settings added since v5.1.0

Both are additive `bot_settings` rows that v5.1.0 ignores.

| key | default | what it does |
| --- | --- | --- |
| `ai_progress_text` | off | Brings the AI tool progress line back inside the reaction style. Tool text can carry queries, so it is off. |
| `progress_style` | `reaction` | `reaction` puts a reaction on the message. `text` edits a progress line in the reply chat. `private` puts that line in the linked account's own chat. `reply_hide_progress` shows nothing in any style. Results, errors and security notices always go to the chat that asked. |

## Google Play notes (not uploaded)

Production upload and rollout are not authorized for this release. The text is ready for the owner to gather into `release-notes/production/5.2.0-93.txt` in `levix-plus` (the Play build uses the Core code plus one, as in 5.0.0 to 5.0.4). Each language is under 500 characters (374 and 288). The `progress_style` choice is in the changelog and the pull request's Google Play section, not in this text.

```
Commands and AI answers now show their progress as a small reaction on your message instead of a separate bubble. The Android notification is posted only when its text changes, and the home screen shows the WhatsApp status in your language. Reaction rules ignore reactions that arrive before Levix finishes setup. The Connection screen can reconnect while Levix is retrying.
[ar]
تعرض الأوامر وإجابات الذكاء الاصطناعي تقدّمها الآن كتفاعل صغير على رسالتك بدل رسالة منفصلة. يُنشر إشعار أندرويد عندما يتغيّر نصه فقط، وتعرض الشاشة الرئيسية حالة واتساب بلغتك. تتجاهل قواعد التفاعل التفاعلات التي تصل قبل اكتمال إعداد Levix. وتتيح شاشة الاتصال إعادة الاتصال أثناء المحاولات.
```

## Known limitations

- NOT RUN: a live WhatsApp account. Reaction rendering on a phone, WhatsApp's own limits on reactions, and a real group are unverified for Phases 03 and 04.
- BLOCKED: any Android device or emulator. Notification posts per hour, Doze, idle CPU and memory, WebView visibility, and native screenshots of the Android home and status sheet are unmeasured. The 5.0.4 baseline is 47.9 posts per hour; the new policy allows at most 6 per hour by construction (`NotificationRefreshPolicyTest`).
- Kotlin unit tests and APK builds run only on CI (offline Gradle BLOCKED locally).
- `frontend/package-lock.json` pins `ws` 8.21.3 through `socket.io-client` 4.8.3 and `engine.io-client` 6.6.6. `npm audit` rates it high (GHSA-37g9-w4hg-h9qr, memory exhaustion through automatic pong replies). The finding is unchanged since v5.1.0 and the code is not shipped: the `browser` field of `engine.io-client` swaps the `ws` transport for the native WebSocket one, and none of the `ws` markers (`Sec-WebSocket`, `createWebSocketStream`, `permessage-deflate`, `autoPong`) appear in the 3 built dashboard bundles. The shipped runtime lock at the repository root has `ws` 8.23.1 and a clean audit. Updating the browser client changes shipped code, so it waits for a release that can test it.
- A phone reaction that lands in the same instant as the bot clears its own progress reaction can be read as a repeat of the previous one. WhatsApp exposes no ordering token (`phase-04.md`).
- Google Play: versionCode 92 is not checked against Play Console, and nothing is uploaded.

## Rollback

`release-5.2.0-rollback.md`: v5.1.0 at `cef96967dcdb0a3222df3a85a16363298caf69a3`, npm, Docker, desktop binaries and an Android build at a higher code. The data path was exercised on isolated copies.
