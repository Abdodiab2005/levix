# CodeQL alert triage on main

There were 70 CodeQL alerts open on `main` across 13 rules when this branch was audited. 12 alerts are fixed across 3 rules, covering 10 workflow permission alerts and 2 JavaScript defects. The remaining 58 alerts across 10 rules are triaged as not vulnerabilities based on guards or sinks. None of those 58 alerts is dismissed in the GitHub UI, so their full context stays visible. An independent adversarial review (Codex) contested all 6 verdict groups and conceded none.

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

`POST /login` is throttled by `src/panel/login-throttle.cjs`, which CodeQL does not recognise as a rate limiter. That throttle tracks failures through `blockedFor`, `recordFailure`, and `clearAttempts`, and rejects locked clients with `tooManyAttempts`. The other 16 flagged routes sit behind the panel session gate on a single-operator panel. Both `GET /` and `GET /login` are pre-auth routes that only redirect or serve a page.

| Route group | Guard or behaviour |
|---|---|
| `POST /login` | `src/panel/login-throttle.cjs` (`blockedFor`, `recordFailure`, `clearAttempts`, returning `tooManyAttempts`) |
| `GET /` and `GET /login` | Pre-auth routes that only redirect or serve a page |
| Other panel routes | Panel session gate on a single-operator panel |

## js/incomplete-url-substring-sanitization

- Rule ID: `js/incomplete-url-substring-sanitization`
- Count: 14
- Verdict: Not a vulnerability

12 alerts appear in `tests/` and `scripts/validate-sea.mjs`, neither of which is a trust boundary. 2 alerts in `frontend/src/views/AIAssistantView.tsx:130,134` pick which provider preset card to highlight from the configured base URL. That URL is set by the operator in panel settings rather than supplied by untrusted users. Real URL validation runs in `src/utils/providerUrl.cjs`, which parses with `new URL` and checks `url.hostname`.

| Location | Alert count | Reason it is not a vulnerability |
|---|---|---|
| `tests/` and `scripts/validate-sea.mjs` | 12 | Test and validation scripts outside any trust boundary |
| `frontend/src/views/AIAssistantView.tsx:130,134` | 2 | Highlights operator preset card; real validation uses `new URL` and `url.hostname` in `src/utils/providerUrl.cjs` |

## js/path-injection

- Rule ID: `js/path-injection`
- Count: 8
- Verdict: Not a vulnerability

Every flagged path join is guarded immediately beforehand by an anchored hex-only regular expression. A 32-hex or 16-hex identifier cannot contain any slash, backslash, or dot character.

| File | Guard before path join |
|---|---|
| `src/backup/uploads.cjs:15` | Returns `null` unless `/^[0-9a-f]{32}$/` matches |
| `src/diagnostics/crashReports.cjs` | Checks `/^[0-9a-f]{16}$/` at the top of `readReport` and `deleteReport` |
| `src/backup/format.cjs` | Receives only paths built from those validated identifiers |

At `src/diagnostics/crashReports.cjs:82`, `reportFile(id)` joins `id` into a path without validating it first. Both callers are safe because `buildReport` sets `id: newId()` at line 328 and ignores input ids. The retry write at line 458 only writes reports that `readReport` already validated against `/^[0-9a-f]{16}$/`. This is a defence-in-depth gap with no reachable exploit path and is left unfixed here.

## js/incomplete-multi-character-sanitization and js/bad-tag-filter

- Rule IDs: `js/incomplete-multi-character-sanitization`, `js/bad-tag-filter`
- Count: 7 (combined)
- Verdict: Not a vulnerability

None of the 7 alerts produces output that is ever rendered into an HTML sink. Each helper strips markup or comments for plain text, prompt data, or repository documentation builds.

| File | What it strips | Final sink |
|---|---|---|
| `src/utils/linkPreview.cjs` | HTML tags from a preview title | WhatsApp message text |
| `src/utils/memory.cjs` | Metadata comments from memory lines | AI system prompt |
| `src/utils/textDecode.cjs` (`stripHtml`) | HTML tags from fetched pages | Model prompt data (retrieved pages marked as data) |
| `scripts/build-ai-docs.mjs` | Markup while indexing documentation | Repository's own Markdown files |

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

`src/domain/nginx.js:137` escapes only dots because every domain already passed `DOMAIN_PATTERN` in `src/domain/command.js:27`. That anchored pattern allows only `a-z0-9-` and `.`, so no other metacharacter can reach it. The second alert sits in `tests/setup-code.test.mjs`, which is test code outside production paths.

| Location | Guard or reason |
|---|---|
| `src/domain/nginx.js:137` | Domain already validated by anchored `DOMAIN_PATTERN` (`a-z0-9-` and `.`) in `src/domain/command.js:27` |
| `tests/setup-code.test.mjs` | Test file only |

## js/clear-text-logging

- Rule ID: `js/clear-text-logging`
- Count: 1
- Verdict: Not a vulnerability

The single alert is inside `tests/fixtures/backup-restore-target.mjs`, which is a test fixture for restore verification. No production logger prints secrets or sensitive values at this location.

## What was fixed and commit areas

12 of the 70 open alerts are resolved across 3 focused commit areas covered by this triage.

| Rule ID | Alerts | Files | Commit area | Fix |
|---|---|---|---|---|
| `actions/missing-workflow-permissions` | 10 | `.github/workflows/ci.yml`, `.github/workflows/codeql.yml`, `.github/workflows/release.yml` | CI workflow permissions | Top-level `permissions: contents: read` floor with existing job overrides kept |
| `js/prototype-pollution-utility` | 1 | `src/commands/group/policy.cjs` | Group policy command | `Object.hasOwn` map checks plus key guard in `assignPath` |
| `js/polynomial-redos` | 1 | `src/services/modelRegistry.cjs` | Model registry service | Linear trailing-slash helper replacing `/\/+$/` at both call sites |

## Real defect outside the CodeQL alert set

The adversarial review found 1 real defect in `src/backup/uploads.cjs` that is not a CodeQL alert. In `receiveUpload`, Levix allows 2 concurrent uploads and caps each file at `LIMITS.file`, 16 GiB (`src/backup/format.cjs:20`). Before accepting an upload, `receiveUpload` calls `fs.statfsSync(root())` and requires `length + 64 MiB` free space. There is no async interleaving race because lines 88 to 100 contain 0 `await` expressions. The count check, the free-space check, and `receiving += 1` all execute inside 1 synchronous block.

The defect is that the free-space check reserves no bytes for uploads already in flight. Upload A increments `receiving` to 1 and starts streaming into a `<id>.levixbak.part` file on disk. When upload B arrives, its count check runs `readdirSync(root()).filter(/^[0-9a-f]{32}\.levixbak$/).length + receiving >= 2`. Because A's file ends in `.part`, it does not match, giving `0 + 1 < 2`. Upload B then proceeds, and its `statfsSync` sees free space that upload A has not consumed yet. Both uploads can stream up to 16 GiB each, so a filesystem with 20 GiB free fills.

Only an authenticated panel operator can trigger this path because no unauthenticated route reaches `receiveUpload`. This defect is left unfixed in this pass because it is outside the CodeQL alert set. Fixing it would change upload behaviour that nothing else in this work touches. A proper fix would reserve promised bytes for every in-flight upload instead of checking free space independently.

## Dismissal policy and re-triage triggers

None of the 58 non-vulnerability alerts is dismissed in the GitHub security UI. Dismissing an alert hides it from future readers, whereas this record explains each verdict openly. Any sink listed above requires fresh re-triage whenever a new caller feeds data into it. There are 2 areas that would flip verdict first if callers change without new protections. First, `stripHtml` in `src/utils/textDecode.cjs` becomes a real risk if its output ever reaches an HTML sink. Second, the path-injection sites in `src/backup/` and `src/diagnostics/crashReports.cjs` break if an unvalidated id ever arrives.
