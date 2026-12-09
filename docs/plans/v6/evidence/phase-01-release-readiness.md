# Release readiness — Baileys 7.2.0 / libsignal 7.0.1 candidate

Branch `claude/hopeful-pascal-d0659b`, PR 203 (draft), 18 commits ahead of
`main`, reviewed 2026-12-09.

**Verdict: every code gate passes; device evidence is still owed.** The two
open items need a connected phone and the owner's release keystore. Neither is
a defect in this code.

An earlier draft of this document recorded the full suite as passing at
commit 3cc30ef. It was not: `tests/run.mjs` printed
`72394 checks, 0 failed, 1 file(s) crashed` and exited 1, because
`v49-upgrade.test.mjs` crashed. A wrapper's exit code was read as the suite's.
CI failed that commit for the same reason. The cause is fixed in `aba4c12` and
described in `## The migration bug the crash was hiding` below.

## What the branch does

| Area | Change |
|---|---|
| WhatsApp | Baileys 7.0.2 to 7.2.0, libsignal 6.0.1 (GPL-3.0) to 7.0.1 (MIT) on Rust/WASM `baileys-core` |
| Key store | `listIds` added, `sender-key` / `sender-key-memory` prefix collision closed, paged cursors |
| Redaction | typed arrays and their post-serialization shape reduced in both sanitizers |
| Packaging | SEA WASM assets rehomed, notices delivered in all four artifacts |
| ffmpeg | `ffmpeg-static` made optional, system binary preferred, version reported, stale and WebP-incapable builds caught |
| Session | one `starting` event per start rather than two |
| Licensing | `THIRD-PARTY-NOTICES.md`, a 67-check gate over 290 shippable packages |
| CodeQL | own workflow, Kotlin on a weekly manual build |
| Docs | the five Phase 00 deliverables, resource gates from measured numbers |

## Gates that pass

| Gate | Result | Where |
|---|---|---|
| Full suite | PASS, 72608 checks, 0 failed, 0 crashed, 513 s | linux x64, Node v24.22.2, commit 377b088 |
| `tests` | PASS | CI, merge commit |
| `package installs and boots` | PASS | CI |
| `executable runs` ubuntu / macos / windows | PASS | CI |
| `android apk builds` | PASS | CI |
| `container persists its volume` | PASS | CI, after the `.dockerignore` fix |
| CodeQL `javascript-typescript`, `actions` | PASS, uploaded | CI, after default setup off |
| CodeQL alerts introduced by this branch | 0, after fixing 1 high | `js/incomplete-url-substring-sanitization` |
| `validate:sea` | PASS, 51 checks | local |
| Key store contract | PASS | `tests/auth-keystore-contract.test.mjs` |
| Signal session privacy | PASS, 262 checks | `tests/signal-session-privacy.test.mjs` |
| Licence gate | PASS, 68 checks | `tests/dependency-licences.test.mjs` |
| ffmpeg distribution and version | PASS, 12 + 52 checks | two test files |

## The migration bug the crash was hiding

`src/db/db.cjs` migrates on first access through `activeDatabase()`. That path
holds no instance lock and writes no pre-migration copy. `prepareDatabase()`
is the only entry point that does both, and it refuses to run without the lock.

So a module that reads a setting while it is being *required* upgrades the
database with nothing to roll back to, which is what Phase 02 forbids. Two
modules did:

| module | the read | origin |
|---|---|---|
| `src/utils/thumbnail.cjs` | a module-scope `probeFfmpegVersion()` reading `ffmpeg_path` | this branch, 3cc30ef |
| `src/services/aiTools.cjs` | `settings.get("bot_timezone")` inside the `TOOLS` object | `main`, reached by 6 modules |

The command loader requires every command at startup, so on a real 4.9 install
the database was migrated before anything took the lock. The seeded schema-10
fixture reached schema 12 with no `backups/pre-migration` directory, and the
test crashed reading that directory rather than reporting the cause.

`tests/no-import-time-migration.test.mjs` now requires all 178 CommonJS
modules under `src/`, one child process each against its own seeded schema-10
database, and fails naming any module whose require changed the schema.

## Closed: the Docker image build

`container persists its volume` failed on the first merge commit:
`"/THIRD-PARTY-NOTICES.md": not found`. `.dockerignore` excludes `*.md` with
an exception only for `README.md`, so the `COPY` added for the licence notices
could not see the file and the image did not build.

Fixed by an exception for `THIRD-PARTY-NOTICES.md`, with a check in
`tests/dependency-licences.test.mjs` that a `COPY` alone does not satisfy the
obligation while `.dockerignore` hides the file. Removing the exception fails
that check by name. Green on 377b088.

Docker still cannot be built on this workstation: the user is not in the
`docker` group, and adding them is a change to their machine that was not
asked for. CI is the only place this gate runs.

## Open gate 1: no device evidence for the candidate

`adb devices` lists nothing since the baseline was taken earlier on
2026-12-09, so the candidate has never run on an Android device.

The baseline exists and is now reconciled
(`phase-01-device-baseline.md`), and every threshold the comparison needs is
written down with its margin (`RESOURCE-GATES.md`). What is missing is the
after half: CPU, USS, PSS, ZRAM, mobile data, radio share, notification posts,
and reconnect frequency measured on the new build.

`phase-01-upgrade-rollback.md` has the procedure, including why it has to run
as the isolated `net.leviro.levix.dev` build and not as an in-place upgrade of
the owner's live app.

## Open gate 2: the signed production artifact

`versionCode` is now 88, above the installed 87. The release keystore is not on
this machine, so every build here is signed with Android's debug key and
Android refuses it as an update of `net.leviro.levix`.

Only the owner can produce the artifact that a production upgrade test needs.
The forward-versioned rollback build (`main`'s code at `versionCode 89`) has
the same requirement.

## Pre-existing CodeQL alerts on `main`

CodeQL reported one high-severity alert against this branch,
`js/incomplete-url-substring-sanitization` on the licence gate's
`notices.includes("git.ffmpeg.org")`. It was not sanitizing a URL, but a bare
hostname in `includes()` is the shape of a host check, so the gate now matches
whole URLs. Zero alerts remain on the branch.

Scanning `main` itself reports 70 open alerts that predate this work. They are
listed here because the CodeQL workflow this branch adds is what surfaces
them, and because "CodeQL passes" would otherwise read as "the repository is
clean".

| count | rule | severity |
|---|---|---|
| 17 | `js/missing-rate-limiting` | high |
| 14 | `js/incomplete-url-substring-sanitization` | high |
| 10 | `actions/missing-workflow-permissions` | medium |
| 8 | `js/path-injection` | high |
| 5 | `js/incomplete-multi-character-sanitization` | high |
| 4 | `js/incomplete-hostname-regexp` | high |
| 3 | `js/xss-through-dom` | high |
| 2 | `js/bad-tag-filter`, `js/incomplete-sanitization`, `js/insufficient-password-hash` | high |
| 1 | `js/clear-text-logging`, `js/polynomial-redos`, `js/prototype-pollution-utility` | high, high, medium |

None are triaged. Each needs reading before it is called a bug or a false
positive, and that is its own piece of work rather than part of this branch.
`js/insufficient-password-hash` and `js/clear-text-logging` are the two worth
reading first, because both touch the panel password path.

## Risks accepted, with the reason

**A pinned ffmpeg tarball receives no security backports.** The image bakes
8.1.4 by URL and sha256 (`main` 66bf5b1, in production since 2026-12-09).
Bumping it is two lines and a manual decision. `ffmpegInfo()` reports the
running version and warns below 7.1.0, so a stale binary is visible rather
than silent, which is the mitigation rather than a fix.

**`baileys-core` is a WebAssembly blob from npm.** Its own
`THIRD_PARTY_LICENSES.md` runs to 4225 lines and is referenced rather than
reproduced. No source audit of the Rust was attempted; the upgrade's value is
that libsignal moved from GPL-3.0 to MIT, which an MIT project distributing its
tree needs.

**Kotlin is scanned weekly rather than per push.** `build-mode: none` cannot
build a Kotlin database at all, and a manual build costs about twenty minutes
plus large downloads per scan. A Kotlin regression can therefore land and sit
unscanned for up to seven days.

**The 405 close code stays terminal with credentials preserved.** Unchanged by
this branch, and the reasoning is in ADR-04. If WhatsApp retires the bundled
Web version, pairing waits for a Baileys update rather than clearing
credentials.

## What is left

Both remaining items need hardware that is not attached:

1. The isolated QA build run on a device, with the eight metrics compared
   against `RESOURCE-GATES.md`.
2. The owner's signed build, if an in-place production upgrade is wanted
   before release rather than after.

Every code gate passes. Seven of seven CI jobs are green on 377b088, CodeQL
included, and the local suite is 72608 checks with nothing failed or crashed.
No code gate remains open.

The owner directed the merge to `main` with those two items outstanding. That
is recorded here rather than argued: a merge to `main` is not a release, no
tag is pushed, nothing is uploaded to Google Play, and the device comparison
is owed before any release built from this code.
