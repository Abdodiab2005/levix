# Rollback procedure — v5.1.0

Prepared 2026-12-10, before the v5.1.0 tag. Supersedes the Android section of
`phase-01-upgrade-rollback.md`, which was written for the Phase 01 candidate at
`versionCode 88` and named a moving `main` as the rollback source. That document
stays as the Phase 01 record; this one is what a v5.1.0 rollback follows.

**Status: PREPARED, NOT EXECUTED.** No rollback was performed. Every command
below is written out so it can be run without rediscovering it, and each claim is
checked against the tree rather than assumed.

## The rollback source is a fixed commit

```
v5.1.0 rolls back to v5.0.4
tag       v5.0.4
commit    e7aba0acafe565f79d9e9864c3531983073f578c
dated     2026-12-05 16:12:09 +0200
published 2026-12-05T14:26:15Z
```

`main` is not the rollback source. It moves, and a rollback built from it would
carry whatever landed after the failure. Every procedure here names `e7aba0a`.

## Why rollback is data-safe from 5.1.0 to 5.0.4

Three facts, each verified rather than assumed:

1. **No migration was added.** `git diff origin/main..origin/<branch> --
   src/db/db.cjs` is empty for all five branches in the release
   (`feat/v51-phase02a`, `feat/v51-phase02b-i18n`, `feat/v51-phase02b-web`,
   `feat/v51-phase02b-android`, `chore/v51-release-prep`). `MIGRATIONS.length`
   is 12 on 5.1.0 and 12 at `e7aba0a`, so `PRAGMA user_version` stays 12 and
   5.0.4 reads the same schema. A thirteenth migration would make rollback a
   restore-from-backup instead, because `src/db/db.cjs:67` refuses a schema
   newer than the code.

2. **No setting was added or changed.** Phase 02 publishes four additive
   snapshot fields over HTTP and Socket.IO and reads no new `bot_settings` key.
   5.0.4 ignores a key it does not know, so there is nothing to unwind.

3. **Credentials are untouched.** Nothing in Phase 02 calls `authClearAll()`,
   and 401 remains the only close code that clears credentials
   (`src/core/connection.js`). The readiness barrier added one terminal stop
   (`init_failed`, `S.ERROR`) which destroys the socket and leaves
   `baileys_auth` as it is.

## npm

```
npm i -g levix@5.0.4
levix where            # the data directory is untouched by the downgrade
```

The published 5.0.4 tarball is the artifact; nothing has to be rebuilt.

## Docker

```
docker compose down
# docker-compose.yml: image: ghcr.io/abdodiab2005/levix:5.0.4
docker compose up -d
```

The `levix-data` volume carries the database and is not recreated.

## Desktop executables

The v5.0.4 GitHub release already holds every binary, so a desktop rollback is a
download, not a build:

| asset | bytes |
| --- | --- |
| `levix-linux-x64` | 147,721,408 |
| `levix-macos-arm64` | 142,411,440 |
| `levix-windows-x64.exe` | 114,805,760 |
| `levix-v5.0.4-install.sh` | 10,505 |
| `SHA256SUMS.txt` | 524 |

Verify against `SHA256SUMS.txt` from the same release before running one.

## Android

Android refuses an install whose `versionCode` is lower, so a rollback cannot be
an install of the v5.0.4 APK at its own code. It needs the 5.0.4 **code** at a
**higher** `versionCode` than the one it replaces. v5.1.0 ships
`versionCode 90`, so a rollback for a device that has taken it is:

```
git switch --detach e7aba0acafe565f79d9e9864c3531983073f578c
# android/app/build.gradle.kts: versionCode = 91, versionName stays "5.0.4"
./gradlew :app:assembleRelease        # owner's keystore, for the real id
```

Codes in use: 79 highest published on Google Play, 88 the Phase 01 test build,
89 reserved for the Phase 01 forward-versioned rollback build, 90 v5.1.0, 91
this rollback build. Build it before the release goes out, not after: a phone
that will not start Levix is a bad moment to discover the rollback needs a
build.

Record the artifact with its commit SHA. The owner holds the keystore, so only
the owner can produce an artifact the real `net.leviro.levix` will accept as an
update.

## What this procedure does not cover

- **The owner's device.** The rules on it stand: no uninstall, no data wipe, no
  credential clearing, no destructive downgrade, no read of `com.whatsapp`.
  `phase-01-upgrade-rollback.md` records both blockers in full and neither is a
  defect in this candidate.
- **A Google Play rollback.** Play upload and promotion live only in
  `levix-plus` and need the owner. Halting a rollout is a Play Console action.
- **A restore from backup.** Not needed for this release, because the schema
  does not move. A release that adds a migration needs the backup path instead.
