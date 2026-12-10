# Phase 02 — connection state and readiness

- Base SHA / head SHA: `4706702` / `323f594` (`integration/v51`, every Phase 02 branch merged)
- Date / platforms: 2026-12-10, linux x64, Node 24.22.2 locally; CI on ubuntu, macos, windows and
  the Android APK build. No device and no WhatsApp account were used.
- Scope: 02a the readiness barrier, 02b the presentation contract across backend, panel and
  Android, plus the release metadata for v5.1.0. Phases 03 to 07 are deferred.
- Exclusions: no live pairing, no Google Play upload, no real-device QA. The 24-hour resource gate
  stays deferred by the owner's decision.
- Compatibility: no migration, no new `SESSION_STATES` value, no new setting, no new environment
  variable. Every existing snapshot field keeps its name and meaning, so an older panel and an
  older Android host render exactly as before. `MIGRATIONS.length` is 12 on both sides.
- Privacy: no QR payload, pairing code, credential or phone number reaches a log, a diagnostic or
  the Android stdout line. The pairing error log carries a name and a status only.
- Permissions: unchanged. No command's permission level moved.
- Rollback: `docs/plans/v6/evidence/release-5.1.0-rollback.md`, pinned to v5.0.4 at
  `e7aba0acafe565f79d9e9864c3531983073f578c`.

Owner authorization: 2026-12-10, both subphases in one session, no approval stop
between them, then the v5.1.0 release.

## What Phase 02 changed

| Subphase | Branch | PR | Head |
| --- | --- | --- | --- |
| 02a readiness barrier | `feat/v51-phase02a` | 206 | `57a2ef5` |
| 02b contract and scope | `docs/v51-release-scope` | 207 | `d69be79` |
| 02b locale catalogs | `feat/v51-phase02b-i18n` | 208 | `81339d2` |
| 02b panel | `feat/v51-phase02b-web` | 209 | `970a1d2` |
| 02b Android | `feat/v51-phase02b-android` | 210 | `7deee8e` |
| 02b backend | `feat/v51-phase02b-core` | 212 | `d55b841` |
| release metadata | `chore/v51-release-prep` | 211 | `bbddcca` |

## Independent verification by mutation

The brief asks for independent verification of the critical regressions, not a
re-reading of the implementer's own test names. Each fix was removed from a
scratch copy of the tree and the suite re-run.

| Fix removed | Mutation | Result |
| --- | --- | --- |
| The readiness barrier in `#onOpen()` | publish `S.CONNECTED` and `markRuntimeReady(sock, true)` before `await this.onOpen(...)` | 32 of 568 checks in `tests/session.test.mjs` FAIL, including `readiness: any other barrier failure is init_failed` reporting `no connected was emitted (expected 0, got 1)` |
| The command gate in `message.handler.js` | `holdsCommands()` returns `false` always | 4 checks FAIL: `before readiness the command did not run (expected 0, got 1)`, `still initializing`, `after readiness the command runs`, `a stopped socket can no longer run commands` |
| Both restored | — | 957 checks across the session files, 0 failed |
| The socket retirement on a superseded timeout | the retirement branch is disabled, so the follow-up asks again on the same socket | 8 checks FAIL, among them `the old socket received no second request (expected 1, got 2)`, `the superseded timeout fails the attempt (expected "error", got "waiting_for_qr")` and `the old socket is detached (expected null)`. The dumped socket also shows `pairingCode: "OLDAAAA"` with `registered: false`, so the credentials were preserved and do not read as linked |
| The pairing request fence in `#requestPairingCode()` | the fence reverts to `(generation, socket, method, phone)` equality, dropping the entry identity and the epoch | 6 checks FAIL, naming the exact sequence: `the abandoned A1 code was not stored (expected false, got true)`, `the current A request supplied the code (expected "NEWAAAA2", got "OLDAAAA")`, `A1 settling triggered a fresh request for A (expected 2, got 1)`, `the fresh request is for A (expected "201011111111", got undefined)`, and two on the published event |
| The pairing-code deadline in `#requestPairingCode()` | `await sock.requestPairingCode(phone)` replaces the bounded call | `tests/session.test.mjs` stops at the first hang section, because `timers` is empty and the read of `timers[0].delay` throws. The reads were guarded so a regression names itself |
| The two `throw` statements in `finishConnectionBarrier()` | neither a failed `saveBotOwnerMetadata()` nor a failed `primePermissions()` can fail the barrier | the four new `readiness:` sections detect it. The first version crashed on a null `detail` instead of failing; that was sent back and the assertions now guard their reads |

Commands, dates and platform: `node tests/run.mjs session` in
`/home/abdo/Documents/levix-wt/p02a` at `9ce2e7c`, 2026-12-10, linux x64,
Node 24.22.2.

## Gates

| Gate | Command | Result |
| --- | --- | --- |
| Full Core suite, integration head | `npm test` in `integration/v51` (`1aedd46`, all seven branches merged) | PASS, 73,333 checks, 0 failed, 0 crashed, 2026-12-10 |
| Lint | `npm run lint` (`biome lint`) on the integration head | PASS, exit 0. 252 warnings and 127 infos across 619 files, against 250 and 126 on `main`: three new, all in `tests/session.test.mjs` (one lone block at 2865, two unused `sock` parameters at 2917 and 2934). Cosmetic, the gate is the exit code, and the project baseline is 250 |
| Localization | `npm run i18n:check` | PASS. Two review notices remain (`pt-BR/bot/ai`, `es-419/bot/ai`); `main` has four, so the branch cleared two |
| Documentation index | `npm run docs:check` | PASS |
| Dependency licences | `node tests/run.mjs licence` | PASS, 106 checks |
| Staged dependencies | `node tests/run.mjs deps` | PASS, 15 checks |
| Node version policy | `node tests/run.mjs node-version` | PASS, 50 checks |
| Installer | `node tests/run.mjs installer` | PASS, 154 checks |
| Release identity | `node tests/run.mjs release` | PASS, 42 checks |
| Single executable | `npm run build:sea` then `npm run validate:sea` | PASS, 51 checks, 0 failed, linux x64 |
| Tarball | `npm run validate:tarball` | NOT RUN locally, installs from the registry; CI job "package installs and boots" covers it |
| Docker | `npm run validate:docker` | NOT RUN locally, builds an image; CI job "container persists its volume" covers it |
| Public artifact scan | `npm run scan:public <path>` | NOT RUN locally, takes built artifact paths; CI runs it on the release artifacts |
| Android build and unit tests | Gradle | CI job "android apk builds" |
| CodeQL javascript-typescript, actions, java-kotlin | GitHub `workflow_dispatch` on `integration/v51`: runs 48588900841 and 48591298307 on earlier heads, run 48605710938 on the final head `1aedd46` | PASS on 48588900841 and 48591298307; 48605710938 is the one that counts |
| Plus interoperability | `LEVIX_CORE_DIR=/home/abdo/Documents/levix-wt/int-510 npm test` in levix-plus at `fdecacc` | PASS, 390 tests, 0 failed, 0 skipped |

## Dependency audit

One open Dependabot alert on the default branch, high severity, and it is not a
release blocker:

- `ws` 8.21.3, CVE-2026-140009, vulnerable `>= 8.0.0, < 8.23.0`, patched in
  8.23.0. It appears only in `frontend/package-lock.json`, pulled by
  `engine.io-client` 6.6.6, which pins `~8.21.0`.
- The runtime copy is already patched: the root lockfile has `ws` 8.23.1.
- `frontend/` is not shipped. `package.json` `files` is `["bin/", "src/",
  "public/", "deploy/", "app.cjs", "scheduler.cjs", "README.md", "SETUP.md",
  "LICENSE", "THIRD-PARTY-NOTICES.md"]`, so no artifact carries
  `frontend/node_modules`. The browser bundle in `public/dashboard` is built
  from source and `engine.io-client` resolves `ws` only on its Node path.
- Clearing the alert needs `engine.io-client` to allow `ws >= 8.23.0`, or an
  npm `overrides` entry, and either way a lockfile regeneration with network
  access. Follow-up, not a v5.1.0 change.

### Why the Plus result counts

Without `LEVIX_CORE_DIR` the same suite reports 386 passed and 4 skipped. With it
pointed at the integration head, 390 pass and nothing skips, and the four that
ran are the Core interop tests: "runtime satisfies the public Core extension
API 1" and "Core extension host and Plus runtime end-to-end lifecycle" among
them. The variable was therefore in effect and the tests exercised the
candidate.

## Adversarial review of the complete diff

Codex (codex-cli 0.175.0, read-only, 2026-12-10) reviewed `git diff 4706702..a605ec7` on the
integration head: 2 release blockers and 3 defects, all verified in the tree before any fix.

| # | Finding | Verdict | Resolution |
| --- | --- | --- | --- |
| 1 | `finishConnectionBarrier()` awaits `saveBotOwnerMetadata()` and `primePermissions()`, and both catch their own errors, so neither can fail the barrier. A SQLite write failure or a failed `permissions.esm.js` import published `connected` with no owner record and no permission snapshot, and every `OWNER_ONLY` command was then refused silently | blocker, confirmed at `src/core/connection.js:383` and `src/utils/permissions.cjs:26` | both functions return a boolean and keep their logs; the barrier throws, which reaches the existing `init_failed` branch. Staleness is still checked first, so a close during the barrier wins. The three best-effort callers of `primePermissions()` are unchanged |
| 2 | Pairing requests deduplicated on `(generation, phone)`, so A then B then A inside one generation ran two requests at once and let A's first response publish a code the operator had abandoned | blocker, confirmed at `src/core/session.js:1249` and `1266` | request identity replaces phone equality: one request per generation, an epoch that moves whenever the intent changes, and the entry object itself in the fence. A superseded request writes, emits and transitions nothing, and the current phone's request is arranged once the RPC it cannot cancel settles |
| 3 | A failed `requestPairingCode()` logged the provider's own message, which the debug sanitizer does not strip an eight-character alphanumeric code from | defect, conditional on the provider's text and unverified | the log carries a fixed message and a status only, never the message string or the phone number |
| 4 | `readiness: the core barrier stops writing once its fence turns stale` asserted only the return value and the job count, while `activatePendingIfMatching()` and `saveBotOwnerMetadata()` run before the first fence check | defect in the proof, no production path | the section is renamed to what it covers, and the new sections assert the barrier's failure effects |
| 5 | The Android parser's only test transcribed it in JavaScript, and a legacy three-token line whose reason contains `|` parsed `replaced` as a stage, which no renderer knows | defect, unreachable in a shipped APK because both halves ship together | the parser moved into `parseWhatsAppSessionLine()` with a Kotlin test of seven cases, and tokens 4 and 5 are now accepted only as one of the 15 contract stages or `qr`/`pairing` |

Codex also confirmed what the diff does not touch: the Terms gate at the top of `#open()`,
`classifyDisconnect()` as the only decider of terminal versus recoverable, the 401/403/405
credential policy, readiness checks on both command entry points, and no new state, migration,
setting or environment variable. On the failure policy it agreed manual Start is the right default
after `init_failed`, and that `ACTIVATION_UNSAFE` must never be retried.

Codex ran no tests; its verification was code inspection. Every finding above was re-read in the
tree by the orchestrator, and findings 1 and 2 were mutation-tested after the fix.

## The hanging pairing RPC, and Baileys' credential writes

The owner asked whether a superseded pairing-code RPC that hangs can block the current pairing
intent, and whether the fix stays safe against Baileys' own credential mutations. It could, and the
answer came from reading the installed `@whiskeysockets/baileys@7.2.0`.

`sock.requestPairingCode()` has no deadline of its own, and Baileys does not give it one:

| file | line | what it does |
| --- | --- | --- |
| `lib/Socket/socket.js` | 1087 | `sendCompanionHello()` calls `query({...})` with no second argument |
| `lib/Socket/socket.js` | 179 | `query(node, timeoutMs)` passes `timeoutMs` through, undefined included |
| `lib/Utils/generics.js` | 113 | `promiseTimeout(ms, promise)` begins `if (!ms) return new Promise(promise)` |

So Baileys' `defaultQueryTimeoutMs` of 60000 never reaches this path, and an `iq` reply that never
arrives means the promise never settles. With the request-identity fix alone, that holds the whole
attempt: the `finally` never clears `#pairingCodeRequest`, the one-request-per-generation check then
drops every later QR stanza, the follow-up after `await entry.promise` never runs, and `getState()`
reports `stage: "requesting_code"` with no code and no error until the operator presses Stop and
Start. Levix now bounds the call and routes an expiry into the existing `pairing_failed` path.

On the credential question, `requestPairingCode` at `socket.js:1057` writes
`authState.creds.pairingCode` and `authState.creds.me = { id: <phone>@s.whatsapp.net, name: "~" }`
and emits `creds.update` **before** it awaits the RPC, so Levix has already persisted both by the
time anything can time out. Three consequences, all verified:

- The rollback in Baileys' own catch is identity-guarded
  (`creds.pairingCode === pairingCode && creds.me === me`), so a later call's values are never
  reverted by an earlier call's failure. Overlapping calls do not corrupt each other's credentials.
- A leftover `creds.me` from an abandoned request does not read as a linked install.
  `src/utils/linkedCreds.cjs` requires `me.id` plus either `registered !== false` or the `account`
  identity, and `requestPairingCode` sets neither. A timeout therefore does not clear credentials,
  and must not: that would be a credential loss for an install that is still paired.
- A second RPC on the same socket while the first is **unsettled** is not safe, and the
  identity-guarded rollback above does not make it safe. A Levix deadline does not cancel the
  Baileys RPC, so the server may still hold the first `companion_hello`, and the two handshakes
  share secret state:

  | file | line | shared state |
  | --- | --- | --- |
  | `lib/Socket/socket.js` | 1137 | `generatePairingKey()` reads `creds.pairingEphemeralKeyPair.public` and does not create it |
  | `lib/Utils/auth-utils.js` | 447 | that key pair is created once per credential set |
  | `lib/Socket/socket.js` | 1067 | each request overwrites the single `creds.pairingCode` |
  | `lib/Socket/messages-recv.js` | 1284 | `decipherLinkPublicKey()` derives its secret from that one `creds.pairingCode`, and `aesDecryptCTR` is unauthenticated, so a wrong code yields 32 bytes of garbage instead of an error |
  | `lib/Socket/messages-recv.js` | 1151 | the garbage becomes `codePairingPublicKey` and goes into `Curve.sharedKey()`, where any 32-byte string is a valid X25519 key, so nothing throws and `companion_finish` is sent with a bundle the phone cannot decrypt |

  So a timed-out superseded request retires the socket: `pairing_failed`, credentials preserved,
  manual Start, and the next socket is the only place it is safe to ask again. A superseded request
  that genuinely **settles** is still dropped quietly, and the follow-up asks for the current phone
  on the same socket, because the client then knows the server processed the first one.

## Agents

| Task | Implementer | Outcome |
| --- | --- | --- |
| 02a readiness barrier | agy, Claude Sonnet 5.5 High | complete, one defect found in review |
| 02b contract and locale catalogs | agy, Claude Sonnet 5.5 High | complete |
| 02b panel | agy, gemini-4-carbon-high | complete |
| 02b Android presentation | agy, Claude Sonnet 5.5 High | complete, two defects found in review and CI |
| 02b backend | agy, gemini-4-carbon-high | complete, two defects found in review |
| Android home copy, parser extraction | OpenCode, seaglass-alpha-free | complete |
| 02b backend review fixes, 02a barrier fix | OpenCode, big-pickle | complete; the free limit was reached mid-run on the last dispatch, after the work was written |
| Adversarial review of the whole diff | Codex, codex-cli 0.175.0, read-only | 2 blockers and 3 defects, all verified |
| Test guards on 12 indexed reads | Codex, codex-cli 0.175.0 | complete |

Four dispatches failed on quota and were redirected: agy's Claude lane twice (5-hour limit, zero
edits), agy's Gemini lane twice (individual quota, zero edits), and `opencode/tidepool-alpha-free`
once ("Model is unavailable"). The orchestrator wrote no implementation code; it wrote the briefs,
ran every gate, reviewed every diff, mutation-tested the critical fixes, and committed.

## Deferred

- The 24-hour resource gate stays deferred by the owner's decision of 2026-12-10 and is not a
  release blocker. The 8-hour gate passed on the Redmi 9 in Phase 01.
- The `ws` 8.21.3 alert in `frontend/package-lock.json` needs a lockfile regeneration with network
  access. Nothing shipped carries it.
- Phases 03 to 07 of the v6 roadmap are deferred past v5.1.0.
- Live pairing on a device: NOT RUN. No authorized test account in this session, and the owner's
  phone is disconnected from the workstation.
- Google Play upload and promotion: not in this repository. Only owner-gated levix-plus workflows
  reach Play.

## Remaining risks

- A pairing-code request that WhatsApp never answers costs the operator 60 seconds and a manual
  Start. Shortening that deadline would risk failing a slow but working request on a poor mobile
  link, which is the connection this project is built for.
- The five new lint findings are all in `tests/session.test.mjs`: three lone blocks, which is the
  file's own section style, and two unused `sock` parameters. `npm run lint` exits 0 and the
  project baseline is 250 warnings.
- No live pairing was exercised, so the pairing paths are covered by unit tests and code reading
  only. The owner's QA phone is disconnected from the workstation.

## Next phase recommendation

Phases 03 to 07 of the v6 roadmap stay deferred. Do not start one without the owner's approval.
