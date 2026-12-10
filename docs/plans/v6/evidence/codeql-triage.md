# CodeQL alert triage on main

There were 70 CodeQL alerts open on `main` across 13 rules when this branch was audited. 12 alerts are fixed across 3 rules, covering 10 workflow permission alerts and 2 JavaScript defects. The remaining 58 alerts across 10 rules are triaged as not vulnerabilities based on guards or sinks. No alert is dismissed in the GitHub UI, and none will be dismissed until the owner decides. An independent adversarial review (Codex) contested all 6 verdict groups and conceded none.

## Alert reconciliation

Each of the 13 open CodeQL rules has 1 row below and 1 matching section in this record. Regrouping alerts by file previously dropped shipped-code alerts 36, 37, and 64, so counts are reconciled by rule.

| Rule ID | Count | Group |
|---|---|---|
| `js/missing-rate-limiting` | 17 | not a vulnerability |
| `js/incomplete-url-substring-sanitization` | 14 | not a vulnerability |
| `actions/missing-workflow-permissions` | 10 | fixed |
| `js/path-injection` | 8 | not a vulnerability |
| `js/incomplete-multi-character-sanitization` | 5 | not a vulnerability |
| `js/incomplete-hostname-regexp` | 4 | not a vulnerability |
| `js/xss-through-dom` | 3 | not a vulnerability |
| `js/incomplete-sanitization` | 2 | not a vulnerability |
| `js/bad-tag-filter` | 2 | not a vulnerability |
| `js/insufficient-password-hash` | 2 | not a vulnerability |
| `js/prototype-pollution-utility` | 1 | fixed |
| `js/clear-text-logging` | 1 | not a vulnerability |
| `js/polynomial-redos` | 1 | fixed |
| **Subtotal (3 rules)** | **12** | **fixed** |
| **Subtotal (10 rules)** | **58** | **not a vulnerability** |
| **Total (13 rules)** | **70** | **all alerts** |

## actions/missing-workflow-permissions

- Rule ID: `actions/missing-workflow-permissions`
- Count: 10 (medium)
- Verdict: Fixed

There were 3 workflow files without top-level `permissions`, so 10 jobs inherited the repository default. That repository default is currently `read`, verified using `gh api repos/Abdodiab2005/levix/actions/permissions/workflow`. Adding top-level `contents: read` provides defence in depth because repository settings can switch to write anytime. Job-level permission blocks in `codeql.yml` and `release.yml` override the top-level floor and remain unchanged.

| Workflow file | Jobs previously inheriting default | Preserved job-level permission blocks |
|---|---|---|
| `.github/workflows/ci.yml` | `test`, `package`, `sea`, `docker`, `android` | None |
| `.github/workflows/codeql.yml` | None | `analyze`, `analyze-android` |
| `.github/workflows/release.yml` | `verify-version`, `ci`, `binaries`, `apk`, `installer` | `npm`, `image`, `publish-release` |

## js/prototype-pollution-utility

- Rule ID: `js/prototype-pollution-utility`
- Count: 1
- Verdict: Fixed

CodeQL flagged `assignPath` at `src/commands/group/policy.cjs:63` where dotted keys are written into a patch object. Triage found a different real defect at the same place because `ENUMS[field]` and `INTS[field]` tested truthiness. Sending `!group policy set __proto__ 5` as a group admin threw `TypeError: ENUMS[field].find is not a function`. The command should have replied unknown field instead of throwing an uncaught error. A separate fix guards both maps with `Object.hasOwn` and adds a guard inside `assignPath`.

## js/polynomial-redos

- Rule ID: `js/polynomial-redos`
- Count: 1
- Verdict: Fixed

CodeQL flagged the trailing-slash regex `/\/+$/` at `src/services/modelRegistry.cjs:372` for quadratic backtracking on repeated slashes. The base URL input is an operator panel setting, so an external attacker cannot reach it. Both call sites are replaced with a linear helper anyway to eliminate quadratic runtime completely.

| Input length | Measured runtime |
|---|---|
| 20000 slashes | 505 ms |
| 40000 slashes | 2002 ms |
| 80000 slashes | 8222 ms |

## js/missing-rate-limiting

- Rule ID: `js/missing-rate-limiting`
- Count: 17
- Verdict: Not a vulnerability

The session gate at `src/bootstrap/panel.js:100` is an authentication precondition rather than a resource limit. The 2 expensive operations, export and restore, are each limited to 1 concurrent job by `src/backup/jobs.cjs`. The upload path is separately bounded to 2 concurrent uploads with a byte reservation in `src/backup/uploads.cjs`. Each of the 17 flagged routes has a concrete non-authentication bound verified in code below.

| Route | File and line | Bound that is not authentication |
|---|---|---|
| `POST /login` | `app.cjs:406` | `src/panel/login-throttle.cjs`, 5 failures per peer per 15 minutes, answers `tooManyAttempts` |
| `GET /` | `app.cjs:376` | Redirects, or serves the built page |
| `GET /login` | `app.cjs:400` | Serves the built page |
| `GET /qr` | `app.cjs:545` | `requireLoginPage`, reads the stored QR row |
| `POST /security/password` | `src/routes/dashboard.api.esm.js:1602` | Same `blockedFor(peer)` and `recordFailure(peer)` throttle as login |
| `POST /recovery-email/start` | `src/routes/dashboard.api.esm.js:1682` | `blockedFor(peer)`, plus the send cooldown in `src/panel/one-time-code.cjs` |
| `POST /schedules` | `src/routes/dashboard.api.esm.js:1422` | Refuses past 3 schedules, `existing.length >= 3` |
| `PUT /ai/persona` | `src/routes/dashboard.api.esm.js:532` | 20000 character cap, inside a 2 MB JSON body limit (`app.cjs:119`) |
| `PUT /ai/memory/:scope` | `src/routes/dashboard.api.esm.js:680` | 200000 character cap, same 2 MB body limit, 2000 characters per entry (`MAX_ENTRY_CHARS`, `src/utils/memory.cjs:61`) |
| `GET /ai/persona` | `src/routes/dashboard.api.esm.js:519` | Reads 1 file, bounded by the write cap above |
| `GET /ai/memory` | `src/routes/dashboard.api.esm.js:634` | Stats files and counts entries via `memory.listMemory`, returning metadata only (no content returned) |
| `GET /ai/memory/:scope` | `src/routes/dashboard.api.esm.js:670` | Reads 1 file, bounded by the write cap above |
| `DELETE /ai/memory/:scope` | `src/routes/dashboard.api.esm.js:696` | 1 unlink |
| `POST /backup/exports` | `src/routes/backup.api.esm.js:120` | `src/backup/jobs.cjs:35` throws `BUSY` while a job is active, so 1 at a time |
| `POST /backup/restore/uploads/:id/restore` | `src/routes/backup.api.esm.js:91` | `src/backup/jobs.cjs:67` throws `BUSY` the same way |
| `DELETE /backup/pending` | `src/routes/backup.api.esm.js:109` | 1 delete |
| `GET /backup/exports/:token` | `src/routes/backup.api.esm.js:146` | Streams 1 file named by a 64 hex token, produced by the single-job path above |

An authenticated operator can still repeat any cheap read route as fast as the panel answers. That costs only local CPU and disk IO with no multi-tenant boundary, so no limiter was added.

## js/incomplete-url-substring-sanitization

- Rule ID: `js/incomplete-url-substring-sanitization`
- Count: 14
- Verdict: Not a vulnerability

12 alerts appear in `tests/` and `scripts/validate-sea.mjs`, where 1 weak release-gate check is now fixed. Alerts 36 and 37 at `frontend/src/views/AIAssistantView.tsx:130` and `134` highlight the configured provider preset card. That URL is set by the operator in panel settings rather than supplied by untrusted users. Real URL validation runs in `src/utils/providerUrl.cjs`, which parses with `new URL` and checks `url.hostname`.

| Location | Alert count | Reason it is not a vulnerability |
|---|---|---|
| `tests/` and `scripts/validate-sea.mjs` | 12 | Test and validation scripts; weak assertion at `scripts/validate-sea.mjs:187` fixed in this change |
| `frontend/src/views/AIAssistantView.tsx:130,134` (alerts 36, 37) | 2 | Highlights operator preset card; real validation uses `new URL` and `url.hostname` in `src/utils/providerUrl.cjs` |

## js/path-injection

- Rule ID: `js/path-injection`
- Count: 8
- Verdict: Not a vulnerability

Every flagged path join is guarded immediately beforehand by an anchored hex-only regular expression. A 32-hex or 16-hex identifier cannot contain any slash, backslash, or dot character.

| File | Guard before path join |
|---|---|
| `src/backup/uploads.cjs:15` | Returns `null` unless `/^[0-9a-f]{32}$/` matches |
| `src/diagnostics/crashReports.cjs` | Checks `/^[0-9a-f]{16}$/` in `readReport`, `deleteReport`, and `reportFile` |
| `src/backup/format.cjs` | Receives only paths built from those validated identifiers |

The earlier defence-in-depth gap at `src/diagnostics/crashReports.cjs:82` is now fixed inside `reportFile`. `reportFile(id)` now throws `"Invalid crash report id"` unless `id` is a string matching `ID_PATTERN`, which is `/^[0-9a-f]{16}$/`. All 3 call sites in `src/diagnostics/crashReports.cjs` remain throw-safe with this guard active. `readReport` tests `ID_PATTERN` first and calls `reportFile` inside a `try`, so bad ids still return `null`. `deleteReport` has the same structure and still returns `false` on any invalid id. `writeReport` has no `try`, but its 2 callers in `src/diagnostics/crashReports.cjs` are both safe. `createReport` passes the id from `buildReport` at line 334, generated by `newId()` via `crypto.randomBytes(8).toString("hex")`. That generator always produces 16 lowercase hex characters and ignores caller input ids. The retry write at line 464 sits inside a `try` block with an empty `catch`.

In `tests/crash-store.test.mjs`, 24 new checks raise the file from 38 checks to 62 checks. Removing the guard fails 12 named checks, leaving 50 passing across the file. Those failing checks cover traversal, short, long, non-hex, and uppercase ids, plus wrong-length ids through `writeReport`. The 8 path-injection alerts remain not vulnerabilities because every caller already validated the id beforehand.

## js/incomplete-multi-character-sanitization

- Rule ID: `js/incomplete-multi-character-sanitization`
- Count: 5
- Verdict: Not a vulnerability

None of these 5 alerts, or the 2 alerts under `js/bad-tag-filter`, outputs to an HTML sink. Each helper strips markup or comments for plain text, prompt data, or repository documentation builds.

| File | What it strips | Final sink |
|---|---|---|
| `src/utils/linkPreview.cjs` | HTML tags from a preview title | WhatsApp message text |
| `src/utils/memory.cjs` | Metadata comments from memory lines | AI system prompt |
| `src/utils/textDecode.cjs` (`stripHtml`) | HTML tags from fetched pages | Model prompt data (retrieved pages marked as data) |
| `scripts/build-ai-docs.mjs` | Markup while indexing documentation | Repository's own Markdown files |

## js/bad-tag-filter

- Rule ID: `js/bad-tag-filter`
- Count: 2
- Verdict: Not a vulnerability

Both alerts share the exact non-HTML sink reasoning and file table in `## js/incomplete-multi-character-sanitization` above. Neither alert produces output that is ever rendered into an HTML sink.

## js/incomplete-hostname-regexp

- Rule ID: `js/incomplete-hostname-regexp`
- Count: 4
- Verdict: Not a vulnerability

All 4 alerts live in `tests/domain.test.mjs` and `tests/fixtures/start-order-child.mjs`, which are test files only. No production hostname matcher or request routing path is affected by these 4 alerts.

## js/xss-through-dom

- Rule ID: `js/xss-through-dom`
- Count: 3
- Verdict: Not a vulnerability

The original local-file reason for this verdict was wrong because blobs do not come only from local picks. There are 2 paths that fetch server bytes and build a blob before calling `URL.createObjectURL`. Both paths reach `URL.createObjectURL` at `frontend/src/views/stickers/CreateView.tsx:115` and render into `<img>` and `<video>` at `frontend/src/views/stickers/CreateStage.tsx:213`. The verdict still holds because `createObjectURL` always produces `blob:<origin>/<uuid>`, not an attacker URL. Neither `<img src>` nor `<video src>` executes script regardless of what bytes the blob contains. No path puts a hand-off URL straight into those sinks or renders it as HTML.

| Source path | What it fetches | Object URL and DOM sink |
|---|---|---|
| `frontend/src/views/StickerStudioView.tsx:134` | Existing library sticker bytes from the server | `CreateView.tsx:115` (`URL.createObjectURL`) to `CreateStage.tsx:213` (`<img>`, `<video>`) |
| `frontend/src/views/stickers/hostHandoff.ts:61` | Android hand-off URL bytes from the server | `CreateView.tsx:115` (`URL.createObjectURL`) to `CreateStage.tsx:213` (`<img>`, `<video>`) |

## js/insufficient-password-hash

- Rule ID: `js/insufficient-password-hash`
- Count: 2
- Verdict: Not a vulnerability

Neither flagged call hashes a password, because both calls compute non-secret cache fingerprints from API keys. The panel password uses `crypto.scryptSync` in `src/config/secrets.cjs:62` with a per-install salt for real credentials.

| Location | Algorithm | Purpose |
|---|---|---|
| `src/commands/gemini.cjs:78` | SHA-256 | Settings fingerprint of API key to invalidate cached conversation state |
| `src/services/modelRegistry.cjs:370` | SHA-256 | Part of a 5-minute in-memory discovery cache key |
| `src/config/secrets.cjs:62` (reference) | `crypto.scryptSync` | Real panel password hashing with a per-install salt |

## js/incomplete-sanitization

- Rule ID: `js/incomplete-sanitization`
- Count: 2
- Verdict: Not a vulnerability

Alert 64 at `src/domain/nginx.js:137` escapes only dots because every domain already passed `DOMAIN_PATTERN` in `src/domain/command.js:27`. That anchored pattern allows only `a-z0-9-` and `.`, so no other metacharacter can reach it. The second alert sits in `tests/setup-code.test.mjs`, which is test code outside production paths.

| Location | Guard or reason |
|---|---|
| `src/domain/nginx.js:137` (alert 64) | Domain already validated by anchored `DOMAIN_PATTERN` (`a-z0-9-` and `.`) in `src/domain/command.js:27` |
| `tests/setup-code.test.mjs` | Test file only |

## js/clear-text-logging

- Rule ID: `js/clear-text-logging`
- Count: 1
- Verdict: Not a vulnerability

The single alert is inside `tests/fixtures/backup-restore-target.mjs`, which is a test fixture for restore verification. No production logger prints secrets or sensitive values at this location.

## Privilege and reachability check on tests and scripts

18 of the 58 non-vulnerability alerts sit in `tests/` and `scripts/`, audited for privilege and reachability.

- No CI job running files under `tests/` or `scripts/` holds a write token. `.github/workflows/ci.yml` sets top-level `permissions: contents: read` with no job override, keeping `test`, `package`, `sea`, and `docker` read-only. In `.github/workflows/release.yml`, `binaries` and `installer` inherit `contents: read` and require `if: github.triggering_actor == github.repository_owner`.
- Neither `tests/` nor `scripts/` ships in the published npm package. `package.json` `files` lists `bin/`, `src/`, `public/`, `deploy/`, `app.cjs`, `scheduler.cjs`, `README.md`, `SETUP.md`, `LICENSE`, and `THIRD-PARTY-NOTICES.md`. Running `npm pack --dry-run` reports 0 entries from `tests/` or `scripts/`.
- `tests/fixtures/backup-restore-target.mjs:25` triggers `js/clear-text-logging` while logging 5 booleans and no secret values. Those 5 fields are `keyUsable`, `storedSealed`, `passwordKept`, `pairingKept`, and `matchesPaired`. All literal strings in that file are synthetic fixtures, so no secret reaches a CI log.
- Several flagged test assertions are negative containment checks, including `!text.includes("s.whatsapp.net")` at `tests/debug-log.test.mjs:205`. A substring absence check is the right tool to verify removal, so the query concern does not apply.
- 1 of the 18 alerts is a weak release-gate assertion at `scripts/validate-sea.mjs:187`, fixed in this change. That gate previously checked `(await socketClient.text()).includes("socket.io")` and now compares exact bytes against `public/socket.io.min.js`.

## What was fixed and commit areas

12 of the 70 open alerts are resolved across 3 focused commit areas covered by this triage.

| Rule ID | Alerts | Files | Commit area | Fix |
|---|---|---|---|---|
| `actions/missing-workflow-permissions` | 10 | `.github/workflows/ci.yml`, `.github/workflows/codeql.yml`, `.github/workflows/release.yml` | CI workflow permissions | Top-level `permissions: contents: read` floor with existing job overrides kept |
| `js/prototype-pollution-utility` | 1 | `src/commands/group/policy.cjs` | Group policy command | `Object.hasOwn` map checks plus key guard in `assignPath` |
| `js/polynomial-redos` | 1 | `src/services/modelRegistry.cjs` | Model registry service | Linear trailing-slash helper replacing `/\/+$/` at both call sites |

## Real defect outside the CodeQL alert set

The adversarial review found 1 real defect in `src/backup/uploads.cjs` outside the CodeQL alert set, now fixed. In `receiveUpload`, Levix allows 2 concurrent uploads and caps each file at `LIMITS.file`, 16 GiB (`src/backup/format.cjs:20`). Previously, `receiveUpload` called `fs.statfsSync(root())` and required `length + 64 MiB` free without tracking in-flight bytes. There was no async interleaving race because the checks and `receiving += 1` ran inside 1 synchronous block.

Upload A incremented `receiving` to 1 and began streaming into an `<id>.levixbak.part` file on disk. When upload B arrived, its count check ran `readdirSync(root()).filter(/^[0-9a-f]{32}\.levixbak$/).length + receiving >= 2`. Because A's file ended in `.part`, it did not match the filter, giving `0 + 1 < 2`. Upload B then proceeded, and `statfsSync` saw free space that upload A had not consumed yet. Both uploads could stream up to 16 GiB each, so a filesystem with 20 GiB free filled. Only an authenticated panel operator could trigger this path because no unauthenticated route reaches `receiveUpload`.

The fix adds a module-level `reservedBytes` total in `src/backup/uploads.cjs` to track promised bytes across active uploads. The space check now requires free space minus `reservedBytes` to be at least `length + 64 MiB`. After both checks pass, `receiveUpload` adds `length` to `reservedBytes` in the same synchronous block as `receiving += 1`. Lines 99 to 111 still contain 0 `await` expressions, so concurrent requests cannot interleave between checking and reserving. The existing `finally` block subtracts `length` beside `receiving -= 1` on success, `BackupError`, client disconnect, or IO failure. The full `length` stays reserved even though `statfsSync` already counts `.part` bytes written so far on disk. Over-reserving by written `.part` bytes is the safe direction and is commented as deliberate in `src/backup/uploads.cjs`. The module exports `reservedUploadBytes()` as a read-only test seam and exposes no setter for the counter.

Verification added 7 new checks in `tests/backup-restore.test.mjs`, raising that test file from 248 checks to 255 checks. Removing only the subtraction from the space check fails 1 check, "two concurrent uploads cannot exceed the reserved budget". Removing the whole reservation fails all 7 checks in the new upload space reservation section. Those tests stub `fs.statfsSync` inside a `try` block, restore it in `finally`, and pause uploads using a gated readable. They assert `reservedUploadBytes()` returns to 0 after a successful upload, after a length mismatch, and after a stream error.

## Verdict review

All 58 non-vulnerability verdicts were re-reviewed directly against the source code rather than against the summary tables. None of those 58 alerts is dismissed in the GitHub security UI, keeping every verdict visible for audit.

- The codebase has 0 uses of `innerHTML`, `dangerouslySetInnerHTML`, or `outerHTML` across `src/`, `frontend/src/`, and `app.cjs` excluding tests. That absence settles the 7 sanitization alerts, and `src/panel/fallback-page.cjs` references none of the 3 sanitizers.
- Those 3 sanitizers reach only 3 runtime consumers across the entire codebase, with no other callers anywhere. `pageMetadata` feeds the Baileys message preview at `src/utils/linkPreview.cjs:59`, while `stripHtml` feeds the model at `src/services/aiTools.cjs:133`, 141, and 371. `memoryFileContext` feeds only the AI system prompt through `src/utils/memory.cjs:701` and `src/utils/memory.cjs:702`.
- 13 of the 17 rate-limiting alerts sit in `src/routes/dashboard.api.esm.js` and `src/routes/backup.api.esm.js` behind `requireLoginApi` at `src/bootstrap/panel.js:100`. That session gate is an authentication precondition, while non-authentication throttles, caps, and single-job locks bound those routes. The other 4 rate-limiting alerts sit in `app.cjs` at lines 376, 400, 406, and 545.
- The 7 sanitization alerts are the only group settled by a current condition rather than an active guard. Those 7 sanitization alerts are the primary tripwire to re-check immediately if any HTML sink is ever added.

## Dismissal policy and re-triage triggers

No alert is dismissed in the GitHub UI, and none will be dismissed until the owner decides. Dismissing an alert hides it from future readers, whereas this record explains each verdict openly. Any sink listed above requires fresh re-triage whenever a new caller feeds data into it. The 2026-12-10 section below adds a 3rd trigger: either `__levixHostDone` callback widening from `JSONObject` to `String`. There are 2 areas that would flip verdict first if callers change without new protections. First, `stripHtml` in `src/utils/textDecode.cjs` becomes a real risk if its output ever reaches an HTML sink. Second, the path-injection sites in `src/backup/` and `src/diagnostics/crashReports.cjs` break if an unvalidated id ever arrives.

## Re-check on 2026-12-10, after the v5.1.0 release

The audit above counted 70 alerts across 13 rules. There are 62 open across 13 rules at
`cef96967dcdb0a3222df3a85a16363298caf69a3`, the commit tagged `v5.1.0`. The sections above
are left as they were written. This section records only what changed.

| Change | Count | Effect |
|---|---|---|
| `js/incomplete-url-substring-sanitization` alert 38 closed as fixed | 1 | that rule drops from 14 to 13 |
| `js/prototype-pollution-utility` alert 30 still open, fix is on main | 1 | counted open, verdict unchanged |
| `java/xss` raised by the java-kotlin analysis | 3 | new, triaged below |
| `java/zipslip` raised by the java-kotlin analysis | 1 | new, triaged below |

57 of the original 58 non-vulnerability alerts remain open, alert 30 adds one, and the 4
new alerts bring the total to 62. Alert 38 closed because
`scripts/validate-sea.mjs:187` now compares the served bytes against the vendored
`public/socket.io.min.js` instead of testing a URL substring. It was not dismissed.

Alert 30 is recorded as Fixed above and the fix is on main: `assignPath` at
`src/commands/group/policy.cjs:63` rejects `__proto__`, `constructor`, and `prototype`
before any key is written. CodeQL does not model that `parts.some(...)` guard as a
sanitizer for the later `cursor[parts[i]] ||= {}`, so the alert stays open with the fix in
place. The verdict does not change.

The 4 new alerts are the first java-kotlin results in this record. That analysis runs only
on a schedule or a `workflow_dispatch`, and it was dispatched 4 times on 2026-12-10 during
the Phase 02 gates. Neither file is Phase 02 code: Phase 02 touched
`NodeRuntime.kt`, `HomePresentation.kt`, `HostState.kt`, `LevixHostService.kt`, and
`WhatsAppStatusSheet.kt`.

## java/zipslip

- Rule ID: `java/zipslip`
- Count: 1
- Verdict: Not a vulnerability

CodeQL flagged `unzipAsset` at `android/app/src/main/java/net/leviro/levix/LevixAppBundle.kt:61`,
where a zip entry name becomes a destination file. Two independent reasons settle it.

The guard is complete. The destination is resolved with `File(root, entry.name).canonicalFile`,
so `..` segments collapse before the check, and `root` is `dest.canonicalFile`. The test is
`!out.path.startsWith(root.path + File.separator) && out != root`, which throws
`SecurityException`. Appending the separator is what blocks the sibling-prefix bypass, where
`/data/levixEvil` would otherwise pass a bare `startsWith("/data/levix")`.

The input is not attacker-controlled. The archive is `context.assets.open(ASSET_ZIP)`, a file
inside the signed APK, so changing an entry name requires re-signing the application.

CodeQL does not recognise a `canonicalFile` plus `startsWith` pair as a sanitizer, which is a
known limitation of the query rather than a gap in the guard.

## java/xss

- Rule ID: `java/xss`
- Count: 3
- Verdict: Not a vulnerability

All 3 alerts are `web.evaluateJavascript("window.__levixHostDone(...)", null)` calls at
`android/app/src/main/java/net/leviro/levix/PanelActivity.kt:223`, `:265`, and `:276`. Each
interpolates two values into the script, and both are safe by construction.

The callback id goes through `JSONObject.quote()`, which emits an escaped JSON string literal.

The result is typed. `StickerHost` declares `deliver: (String, JSONObject) -> Unit` at
`StickerHost.kt:28`, and `PlayExperience.kt:44` declares the same shape, so `${result}` calls
`JSONObject.toString()`. That serializer escapes quotes, backslashes, and control characters in
every nested string, so no value inside it can close the literal or add a statement.
`</script>` does not matter here because `evaluateJavascript` runs script text and parses no
HTML.

The 3 alerts are the first `java/xss` findings in this record and need re-triage if either
callback type ever widens from `JSONObject` to `String`. A raw string interpolated at these
3 call sites would be a real injection into the panel's own JavaScript context.
