# Database and backup contracts

These are on-demand engineering notes extracted from the previous root AGENTS.md. Paths are repository-root-relative; validate examples and version-sensitive details against current source, manifests and tests. The root AGENTS.md controls agent authority. See [known pitfalls](GOTCHAS.md) for historical numbered gotchas.

## Database (SQLite)

One file, `levix.db`, in the data directory. Importing `src/db/db.cjs` does
not open it. Direct store use opens and migrates on first access. Startup
acquires the SQLite instance lock, prepares the database, then runs restore
recovery before commands, session, scheduler or panel use it.

**Why `node:sqlite`**: it ships inside Node, so the datastore adds no
dependency, nothing compiles, and nobody has to install a server before the bot
will start. It is also synchronous, which is what the ~40 storage call sites
already assume — several of them run on the per-message hot path (the anti-spam
and blacklist middleware, the prefix lookup, every permission check) with no
`await` in sight.

**Tables**:

| table | what it holds | expiry |
| --- | --- | --- |
| `bot_settings` | prefix, dashboard settings (`setting:*`), command permission / alias / disabled overrides, the generated session key, the password hash, the sealed recovery email (`auth:recovery-email`) | — |
| `group_settings` | per-group config (welcome, rules, warn limits) | — |
| `warnings` | user warnings per group | — |
| `todos` | `!todo` lists | — |
| `notes` | group notes / saved messages | — |
| `ai_history` | Gemini conversation history per chat | — (wipe with `!del` / `!delall`) |
| `baileys_auth` | WhatsApp creds and session keys, one row per record under the flat key `<type>-<id>`; Baileys 7.2.0 also keeps one `message-secret` row per message that carries a secret | — |
| `qr_codes` | the pairing QR for the dashboard | — |
| `lid_mapping` | LID ↔ phone number mappings (v7) | — |
| `user_metadata` | per-user record; `is_owner` / `is_admin` carry the bot roles | — |
| `debts` | `!debt` ledger | — |
| `schedules` | `!schedule` / `!autoschedule` jobs | — |
| `group_directory` | last known name and member count per group, so the panel can show them while WhatsApp is offline | wiped on unlink (`clearWhatsAppDirectory()`) |
| `forward_scores` | forward counters per message | `forward_score_ttl_days` (30) |
| `sticker_owners` | who a Sticker Studio library belongs to. `id` is an internal 16-hex key; `kind` is `self` (the panel and the linked account, at most one) or `user`. `account` is that person's normalized LID, or the linked phone JID only when the credentials carry no lid. Null means the row is unbound and no sender can open it | wiped on unlink |
| `stickers` | Sticker Studio library, one row per sticker per `sticker_owners` id; the WebP is a file named by its sha256 | wiped on unlink |
| `sticker_packs` | named sticker packs per owner | wiped on unlink |
| `sticker_pack_items` | pack membership and order | cascade with the sticker or the pack; wiped on unlink |
| `auto_delete_rules` | keyword auto-delete rules (keywords, match mode, chat/sender scope, counters) | — (operator config; counters reset on unlink) |
| `auto_delete_log` | opt-in text/caption copies of messages an auto-delete rule actually deleted (never media bytes) | `auto_delete_keep_days` (30), also capped at 5000 newest; wiped on unlink |
| `moderation_flags` | members waiting for admin review after warn-limit FLAG (or a KICK the bot could not perform): canonical id, effective points (`warn_count`), last rule, time, reasons, `last_notified_at`, `repeat_points` | wiped on unlink |
| `moderation_applied` | one row per moderated message id (`outcome`, `kicked`, `notified`) so a WhatsApp redelivery is applied once. Rows older than 7 days are swept | wiped on unlink |
| `reaction_rules` | Free Core reaction rule configuration; disabled by default, no tier rule-count cap; managed only through `src/automation/manage.js` (panel Reaction rules screen, `/dashboard/api/reactions*`) | disabled on unlink and restore |
| `reaction_events` / `reaction_state` / `reaction_slot_aliases` / `reaction_invalidations` | bounded hashed transport claims, latest emoji transitions, the hashed alias key → shared state key map for verified PN/LID forms of one slot, and deletion/edit markers; no original payload | short TTL, wiped on unlink, excluded from backups |
| `permission_profiles` / `permission_grants` | per-person, per-scope (`<id>@g.us` or `private`) permission profiles and their grants (`command:<key>`, `action:send_elsewhere`, `action:schedule`, `action:ai`); managed via `src/capabilities/permissionProfiles.cjs` | wiped on unlink, backed up as account data |

`forward_scores` gains a row per forwarded message, so it expires; the sweep
runs at boot and every six hours (`sweepExpired()` in `db.cjs`). Sticker files
live under `<data>/stickers/<sha[0..2]>/` and are removed with the rows on
unlink (`library.clearAll()`). `auto_delete_log` is swept on the same timer.

The bot does **not** permanently archive other people's messages. Nothing incoming is
written beyond the forward counter, the sender's last-seen row, and — only
when an auto-delete rule with `keepCopy` actually deletes a message — a
text/caption copy in `auto_delete_log`. Deleted and edited messages are not
captured otherwise.

Enabled reaction-rule chats have a RAM-only lookup capped at 500 sanitized
originals and 8 MiB/64 KiB per entry. It downloads no media, strips quoted
context and thumbnails, excludes hidden or disappearing content, and
invalidates observed edits/deletes. Same-account reconnects
preserve originals for 5, 10, 30 (default) or 60 minutes. Stop, unlink,
account change or process exit clears them. No original payload enters
reaction tables, logs or backups. The same window applies to incoming
offline commands independently of reaction rules. Delivery classification and
its RAM bounds are in [WhatsApp](WHATSAPP.md#offline-recovery).

Long-term AI memory is **not** in the database — it lives in `memory/*.md`
inside the data directory.

### Schema and migrations

`src/db/db.cjs` holds an array of migration functions and stamps
`PRAGMA user_version`. Every start applies what is missing, so upgrading is
just new code. **Append a migration; never edit one that has shipped.**
Startup refuses a newer schema. For an existing older schema it verifies a
pre-migration copy before all pending steps run in one transaction. The copy
holds every table, but leaves out pairing credentials and QR codes, panel
authentication, the recovery email record, the session key, API keys and the
WhatsApp proxy password. These secrets are never written to the copy. The copy
also leaves out the installation's Terms consent record (`legal:acceptance`).
Levix writes a `.part` file, verifies it, then renames it to `levix-v*.db`. With Levix stopped, manual recovery
copies a `backups/pre-migration/levix-v*.db` over `levix.db` and deletes
`levix.db-wal` and `levix.db-shm`. There is no CLI restore. On the previous
build, `/setup` asks for a new panel password and, from another machine, the
setup code printed in the terminal. Levix generates a new session key. Enter
API keys again and pair the same WhatsApp account on the Connection screen.
To start with another account, press Unlink after pairing.

### Access

- CommonJS: `src/utils/storage.cjs`
- ESM: `src/utils/storage.esm.js`
- AI history (async signatures, sync underneath): `src/utils/storage-hub.*`
- Lifecycle: `initStore()` / `flushStore()` from `src/db/store.esm.js`

Both storage modules are thin re-exports of `src/db/store.cjs`, which holds
every query. Reads and writes are synchronous and land on disk immediately —
there is no cache and no write-behind queue to reason about.

### The data directory

`src/config/paths.cjs` resolves the one directory the bot writes to: database,
`memory/`, the editable `ai-persona.md`, `logs/`,
temp `media/`. Order:
`--data <dir>`, then `LEVIX_DATA_DIR` (the only environment variable the code
reads — Docker has no other way to point at its volume), then `<repo>/data`
when running from a clone, then `~/.levix`.

`assetPath()` is the read-only counterpart: `public/` and the persona
template. A packaged build unpacks those and calls
`setAssetRoot()`.

### Backup and restore

`src/backup/` owns format v1, snapshot filtering, restore, journal recovery and
account activation. `src/routes/backup.api.esm.js` exposes the authenticated
panel API; `frontend/src/views/BackupView.tsx` is Settings → Backup. Every new
database table or `bot_settings` key must be classified in the backup allowlist
before creation can succeed. Unknown data must not enter an archive.

Restore journals each change in `<data>/restore/journal.json`; startup recovers
it under the instance lock. Settings apply on restore, but only what the backup
holds: a missing setting, API key or persona keeps its value. `src/backup/plan.cjs`
builds the restore plan (added, replaced, removed, unchanged, kept) for the
preview from the manifest digests; the job decides from the before/after values
inside the apply transaction, side effects included, and rolls back with
`CONFIRM_REQUIRED` unless the request sent `confirmDestructive: true`. The
preview trusts the manifest, so the job recomputes the settings, API key and
Plus digests from the staged database and refuses a backup whose manifest does
not match (`DAMAGED`, `manifestMatches()` in `plan.cjs`). Adding or changing a
setting that says where a secret is sent (`SECRET_DESTINATION_KEYS`: the
provider base URLs and the WhatsApp proxy) counts as destructive, like
`command_permissions`. A sticker row whose hash is not 64 hex characters is
refused. A restore re-reads the journal after the backup is opened, and
`DELETE /backup/pending` answers `BUSY` while a journal exists, so neither can
overwrite an activation that recovery still needs. Account data waits until
the matching WhatsApp account is paired, then activates before roles and
schedules load; activation also resets in-memory account caches including
capability artifacts and staged PDF inputs, and old-epoch artifacts are never
readable or counted against the artifact budget. A different account cannot activate it.

Android's `PanelBridge` delegates `uploadBackup(callId, token, maxBytes)` and
`saveBackup(callId, token, fileName)` to `StickerHost`. Files stream over the
panel socket. Upload is pinned to `POST /dashboard/api/backup/restore/uploads`;
save is pinned to `GET /dashboard/api/backup/exports/<64 lowercase hex>`.
Only small results and progress cross the JavaScript bridge.

On Android, Node listens only on `<data>/panel.sock`, so nothing of Levix's
listens on 127.0.0.1:3001 and another app may. Every WebView request therefore
goes through `shouldInterceptRequest`, which answers every path itself (a
refusal included) and never returns `null`, because `null` lets the WebView
fetch the URL over TCP. A WebSocket upgrade cannot be intercepted, so
`panel-bridge.js` replaces `window.WebSocket` with a constructor that throws,
and `dashboardSocketOptions()` uses polling only (`upgrade: false`) when
`window.LevixHost` exists. The terminal QR printer is not attached on Android
(`LEVIX_ANDROID=1`), so a pairing QR never reaches `host.log`.
