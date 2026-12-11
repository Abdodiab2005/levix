# Rollback procedure: v5.2.0

Prepared 2026-12-11, before the v5.2.0 tag. Same shape as `release-5.1.0-rollback.md`.

**Status: PREPARED. The data path was exercised on isolated copies (below). No production rollback was performed, and no Android rollback build was made.**

## The rollback source is a fixed commit

```
v5.2.0 rolls back to v5.1.0
tag       v5.1.0
commit    cef96967dcdb0a3222df3a85a16363298caf69a3
dated     2026-12-10 20:07:17 +0200
published 2026-12-10T18:43:56Z
```

`main` is not the rollback source. It moves, and a rollback built from it would carry whatever landed after the failure.

## Why rollback is data-safe from 5.2.0 to 5.1.0

1. **No migration was added.** `git diff v5.1.0..HEAD -- src/db/db.cjs` is empty. `PRAGMA user_version` is 12 on both sides, so 5.1.0 reads the same schema. A thirteenth migration would make rollback a restore from backup, because `src/db/db.cjs:67` refuses a schema newer than the code.
2. **Two settings were added, and both are additive.** `ai_progress_text` (default off) and `progress_style` (default `reaction`) are `setting:*` rows in `bot_settings`. 5.1.0 does not read either key, so they stay in the table and do nothing. 5.1.0 shows progress as a text line, which is what `progress_style` `text` means.
3. **Credentials are untouched.** The only change under `src/db`, `src/auth`, `src/config/vault.cjs`, `src/config/secrets.cjs` and `src/core/connection.js` is 9 lines in `store.cjs` (`resetReactionSlots`) and one exported symbol. The call sites of `authClearAll()` are the same two as in 5.1.0 (`auth-storage.cjs`, `session.js`). 401 stays the only close code that clears credentials.

## Drill on isolated data (2026-12-11, Linux x64, Node v24.22.2)

Run on `d91286b`. An empty data directory under the session scratchpad, seeded with the v5.1.0 code (a worktree at the tag): 3 settings, one group, one owner row, one schedule, one reaction rule, and 3 `baileys_auth` rows (an unlinked `creds` blob and two key rows, so nothing connects). No WhatsApp account, no network call.

| step | what ran | result |
| --- | --- | --- |
| baseline | v5.1.0 panel mode boots on the data, answers `/` with 302 (to `/setup`), exits 0 on SIGTERM | PASS |
| upgrade | the 5.2.0 candidate boots on that data, same answer, exits 0 | PASS. `user_version` 12 to 12. 0 table differences (row count and SHA-256 of every table). `baileys_auth` and `levix.key` byte identical. |
| new settings | the candidate sets `ai_progress_text` to true and `progress_style` to `private`, boots again | PASS. Two `bot_settings` rows added, every other table unchanged. |
| rollback | v5.1.0 boots on the upgraded data, same answer, exits 0 | PASS. `user_version` 12. 0 table differences against the upgraded copy. `baileys_auth` and `levix.key` byte identical. |

The drill does not cover a paired session, so it proves the stored credentials survive both directions and does not prove that a live pairing reconnects. That needs a dedicated test account and the owner's authorization.

## npm

```
npm i -g levix@5.1.0
levix where            # the data directory is untouched by the downgrade
```

## Docker

```
docker compose down
# docker-compose.yml: image: ghcr.io/abdodiab2005/levix:v5.1.0   (image tags carry the v)
docker compose up -d
```

The `levix-data` volume carries the database and is not recreated. The v5.1.0 image digest is `sha256:4a6acc18e51e28de8946c790b81363c263112591bc45d1a20047859fc0162953`, read from GHCR on 2026-12-11.

## Desktop executables

The v5.1.0 GitHub release holds every binary, so a desktop rollback is a download:

| asset | bytes |
| --- | --- |
| `levix-linux-x64` | 151,653,568 |
| `levix-macos-arm64` | 146,334,864 |
| `levix-windows-x64.exe` | 118,708,736 |
| `levix-android-arm64.apk` | 53,033,110 |
| `levix-android-armv7.apk` | 48,605,420 |
| `levix-v5.1.0-install.sh` | 10,505 |
| `SHA256SUMS.txt` | 524 |

Verify against `SHA256SUMS.txt` from the same release before running one.

## Android

Android refuses an install whose `versionCode` is lower, so the v5.1.0 APK cannot replace 5.2.0 at its own code (90). The rollback needs the 5.1.0 code at a higher code:

```
git switch --detach cef96967dcdb0a3222df3a85a16363298caf69a3
# android/app/build.gradle.kts: versionCode = 94, versionName stays "5.1.0"
./gradlew :app:assembleRelease        # owner's keystore, for the real id
```

Codes: 87 is the highest known on Google Play, 90 is v5.1.0, 91 is the Play build of 5.1.0, 92 is v5.2.0, 93 is left for the Play build of 5.2.0 and 94 for this rollback. **Play Console was not reachable, so none of these is verified against Play.** Check the Play tracks before building anything with a code from this list.

Build the rollback artifact before it is needed. Only the owner holds the keystore, so only the owner can produce an artifact the real `net.leviro.levix` accepts as an update.

## What this procedure does not cover

- **The owner's device.** No uninstall, no data wipe, no credential clearing, no downgrade, no read of `com.whatsapp`. No device was attached for this release.
- **A Google Play rollback.** Upload and promotion live only in `levix-plus` and need the owner. Halting a rollout is a Play Console action.
- **A restore from backup.** Not needed, because the schema does not move.
