# Release readiness — Baileys 7.2.0 / libsignal 7.0.1 candidate

Branch `claude/hopeful-pascal-d0659b`, PR 203 (draft), 18 commits ahead of
`main`, reviewed 2026-12-09.

**Verdict: not ready to merge.** Three gates are open, none of them a defect in
the candidate's code. The migration itself is done and every automated gate
that can run has passed.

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
| Full suite | PASS, 493 s | linux x64, Node v24.22.2 |
| `tests` | PASS | CI, merge commit |
| `package installs and boots` | PASS | CI |
| `executable runs` ubuntu / macos / windows | PASS | CI |
| `android apk builds` | PASS | CI |
| CodeQL `javascript-typescript`, `actions` | PASS, uploaded | CI, after default setup off |
| `validate:sea` | PASS, 51 checks | local |
| Key store contract | PASS | `tests/auth-keystore-contract.test.mjs` |
| Signal session privacy | PASS, 262 checks | `tests/signal-session-privacy.test.mjs` |
| Licence gate | PASS, 67 checks | `tests/dependency-licences.test.mjs` |
| ffmpeg distribution and version | PASS, 12 + 52 checks | two test files |

## Open gate 1: the Docker image build

`container persists its volume` failed on the merge commit:
`"/THIRD-PARTY-NOTICES.md": not found`. `.dockerignore` excludes `*.md` with
an exception only for `README.md`, so the `COPY` added for the licence notices
could not see the file and the image did not build.

Fixed by an exception for `THIRD-PARTY-NOTICES.md`, with a check in
`tests/dependency-licences.test.mjs` that a `COPY` alone does not satisfy the
obligation while `.dockerignore` hides the file. Removing the exception fails
that check by name.

Needs one green CI run to close. Docker cannot be built on this workstation:
the user is not in the `docker` group, and adding them is a change to their
machine that was not asked for.

## Open gate 2: no device evidence for the candidate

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

## Open gate 3: the signed production artifact

`versionCode` is now 88, above the installed 87. The release keystore is not on
this machine, so every build here is signed with Android's debug key and
Android refuses it as an update of `net.leviro.levix`.

Only the owner can produce the artifact that a production upgrade test needs.
The forward-versioned rollback build (`main`'s code at `versionCode 89`) has
the same requirement.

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

## What a merge needs

1. One green `container persists its volume` run on the `.dockerignore` fix.
2. The isolated QA build run on a device, with the eight metrics compared
   against `RESOURCE-GATES.md`.
3. The owner's signed build, if an in-place production upgrade is wanted before
   release rather than after.

Items 2 and 3 are device evidence. Item 1 is the only code gate left.
