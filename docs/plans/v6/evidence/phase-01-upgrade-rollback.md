# Device upgrade and rollback procedure — v5.1.0 candidate

Prepared 2026-12-09 for the Baileys 7.2.0 / libsignal 7.0.1 branch
(`claude/hopeful-pascal-d0659b`, `versionCode 88`).

> Superseded for the v5.1.0 release by
> [`release-5.1.0-rollback.md`](release-5.1.0-rollback.md), which pins the
> rollback source to the v5.0.4 commit `e7aba0a` and recomputes the Android
> `versionCode`. This document stays as the Phase 01 record.

**Status: PREPARED, NOT EXECUTED.** Two independent blockers, both recorded
below with what would clear them. Neither is a defect in the candidate.

## The constraint this procedure is built around

The phone is the owner's everyday device, running the real Levix with a live
WhatsApp pairing. The owner's rules for it: no uninstall, no data wipe, no
credential clearing, no destructive downgrade, no read of `com.whatsapp`, no
message content, and adb reads scoped to Levix's own package.

A procedure that needs any of those is not a procedure for this phone.

## Blocker 1: the production package cannot be updated from this machine

`net.leviro.levix` on the device is signed with the owner's release key.
`android/app/build.gradle.kts:220` reads that keystore from
`LEVIX_KEYSTORE_FILE`, and falls back to the Android debug key when the
variable is unset. It is unset here, and no release keystore is on this
machine.

Android refuses an install whose signing certificate differs from the installed
one. So a build produced here cannot replace `net.leviro.levix` at all, by
`INSTALL_FAILED_UPDATE_INCOMPATIBLE`, before any Levix code runs.

This is a safety property rather than an obstacle: the one artifact that could
disturb the live pairing is the one artifact this machine cannot produce. A
production upgrade test needs the owner to build and sign it.

## Blocker 2: the device is not connected

`adb devices` lists no device as of 2026-12-09 16:40 UTC. The baseline in
`phase-01-device-baseline.md` was taken earlier the same day while it was
attached. Every step below is written to be run when it is attached again.

## The non-destructive path: an isolated build beside the real one

`android/app/build.gradle.kts:241` already has what this needs.
`-PlevixIsolatedDebug=true` sets `applicationIdSuffix = ".dev"` and the app
name to "Levix QA", so the build installs as `net.leviro.levix.dev`.

Android gives a separate application id its own data directory, so the QA
build and the real app share nothing: separate database, separate pairing,
separate credentials, separate notification channel. Installing it is an
install rather than an update, so the signing key does not have to match, and
removing it later touches nothing belonging to the real app.

Build it with the CI job added for this purpose (`ci.yml`, `workflow_dispatch`
with `qa_apk: true`), which produces `levix-qa-apk`:

```
gh workflow run ci.yml --ref claude/hopeful-pascal-d0659b -f qa_apk=true
gh run download <run-id> -n levix-qa-apk -D /tmp/levix-qa
adb install /tmp/levix-qa/app-debug.apk        # install, never -r on the real id
```

Pair it with a **second** WhatsApp account, never the owner's. The QA build has
no access to the real app's pairing and cannot read it.

Verify the isolation before pairing anything:

```
adb shell pm list packages | grep leviro      # expect both ids, .dev added
adb shell dumpsys package net.leviro.levix | grep versionCode   # still 87
```

If the second line does not still say 87, stop: something replaced the real app.

## Why rollback is data-safe on this candidate

Three facts, each verified in the tree rather than assumed:

1. **No migration was added.** `git diff main..HEAD -- src/db/db.cjs` is empty
   and `MIGRATIONS` still holds 12 entries, so `PRAGMA user_version` stays 12.
   Older code reads the same schema. A branch that added a thirteenth migration
   would make rollback a restore-from-backup instead, because
   `src/db/db.cjs:67` refuses a schema newer than the code.

2. **Session rows keep the 6.x shape.** libsignal 7.0.1 takes a
   `sessionFormat` option that defaults to `'legacy'`
   (`node_modules/libsignal/dist/cjs/store.d.ts:92`,
   `dist/cjs/session.js:23,72`). Levix passes nothing, so rows written by
   7.2.0 stay readable by 7.0.2.

3. **Credentials are untouched by the upgrade path.** Nothing on this branch
   calls `authClearAll()`, and the one close code that clears credentials is
   still 401 alone (`src/core/connection.js`).

## The forward-versioned rollback artifact

Android refuses a lower `versionCode`, so a rollback cannot be an install of
`versionCode 86`. It has to carry a **higher** code than whatever it replaces
while containing the older code. For a device that has taken 88:

```
git switch --detach main
# android/app/build.gradle.kts: versionCode = 89, versionName unchanged
./gradlew :app:assembleRelease        # owner's keystore, for the real id
```

That artifact is Baileys 7.0.2 and libsignal 6.0.1 at `versionCode 89`,
installable over 88 as an ordinary update, preserving data. Build it before
the upgrade, not after: a phone that will not start Levix is a bad moment to
discover the rollback needs a build.

Keep it as an artifact with its commit SHA recorded. `main` moves.

## Destructive scenarios belong on another handset

A downgrade that drops `versionCode`, a data-wipe test, a pairing-loss test and
an `INSTALL_FAILED_UPDATE_INCOMPATIBLE` recovery all require uninstall. None
may run on this phone. They stay `BLOCKED`, even though a dedicated QA handset
now exists and the 8 h idle energy gate passed on Redmi 9: these tests have not
run because they need an uninstall and a data wipe, which the owner has not
authorized, and a production upgrade path needs the owner's release keystore.
Per the owner's instruction on 2026-12-10, production upgrade and rollback stay
separate release gates.

## What to measure after the QA build has run

Compare against `phase-01-device-baseline.md` using the exact commands and the
accounting rules in `RESOURCE-GATES.md`. The QA build is a different package,
so its UID differs: read `net.leviro.levix.dev` in every command, and do not
mix its numbers into the real app's history.

A QA-build comparison is weaker evidence than the same package upgraded in
place, because the pairing, the chat volume and the group count differ. It
settles whether the candidate regresses CPU, memory, radio or reconnect
behaviour under a comparable load. It does not settle the production upgrade.

| What the QA build can answer | What it cannot |
|---|---|
| Does 7.2.0 start, pair and stay connected on this Android 16 device | Whether an in-place upgrade preserves the owner's pairing |
| CPU, USS, PSS, ZRAM, radio share, notification posts against the gates | Energy over 8 h and 24 h under controlled conditions |
| Reconnect frequency and close-code mix over a 24 h window | Behaviour at the owner's real chat and group volume |
| That WASM loads on ARM64 and the Node runtime boots | That the release-signed artifact installs over 87 |
