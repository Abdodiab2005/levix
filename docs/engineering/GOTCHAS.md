# Known pitfalls

Historical numbering retained for references in code and older contracts. These are task-specific notes, not an additional mandatory preload. Root policy takes precedence.

## Common Gotchas

1. **Module System Mixing**: Always check if file is ESM or CommonJS before importing
2. **JID Normalization**: Use `normalizeJid()` for all JID operations (v7 compatibility)
3. **Group Metadata Cache**: one shared instance in
   `src/utils/groupMetadataCache.cjs`, populated on connection open
   (`cacheAllGroups`, TTL-gated), by pushed `groups.*` events, and by
   write-back on miss. Per-message paths must read it through
   `resolveGroupMetadata(sock, jid)` — `sock.groupMetadata()` is ALWAYS a live
   server query (Baileys never consults its own `cachedGroupMetadata` hook for
   it), so calling it per message costs a network round-trip each time.
4. **Async Command Execution**: All command `execute` functions should be `async`
5. **Message Types**: Handle `conversation`, `extendedTextMessage`, `imageMessage`, etc.
6. **Connection Retry**: owned by `src/core/session.js`, staged linear backoff
   (5/10/15/20/25s), never exponential, never a `process.exit`. Nothing else may
   create a Baileys socket — go through the session manager.
7. **Database Operations**: everything through `storage.cjs` /
   `storage.esm.js` is synchronous and lands on disk immediately — SQLite is a
   function call, not a round trip. There is no cache to invalidate and no
   queue to drain. New queries belong in `src/db/store.cjs`; a new column or
   table belongs in a new migration in `src/db/db.cjs` (append, never edit a
   shipped one).
8. **Media Thumbnails**: Baileys can't build them here (no `sharp`/`jimp`, and its
   video path needs `ffmpeg` on the PATH — ours lives in `ffmpeg-static`).
   `src/utils/thumbnail.cjs` generates `jpegThumbnail` + width/height/seconds with
   ffmpeg-static and `src/core/socket.js` patches `sock.sendMessage` so every send
   path gets one. Pass your own `jpegThumbnail` to opt out.
9. **Command `usage`**: Written WITHOUT the prefix, one variant per line, in
   `i18n/<locale>/commands.json` (`<name>.usage`, or `group.<name>.usage`
   for a group sub-command). See `docs/TRANSLATING.md`.
   `!help` prepends the live prefix and prints them as the command's
   parameters. Placeholders are translated; literal sub-commands and flags
   (`add`, `on|off`, `--multi`) are not.
10. **Never post progress messages**: use `createStatus()` and edit one message
    (see "One message per command"). A command that sends "جاري..." and then a
    result is a bug.
11. **Decode anything scraped**: run titles/captions through `decodeText()` and
    page bodies through `decodeBuffer()`; raw scraper output is full of HTML
    entities, `\uXXXX` escapes and mojibake.
12. **`saveUserMetadata` only writes role flags when you pass them**: calling it
    with `isOwner: false` used to demote real owners on their next message.
    Pass `isOwner` / `isAdmin` only when you mean to change them.
13. **Don't reintroduce message archiving**: the bot deliberately keeps no copy
    of other people's messages, and has no anti-delete / anti-edit handler. The
    only in-memory message store is `recentMessageCache.esm.js`, which holds
    messages the bot ITSELF sent so Baileys' `getMessage` can answer a retry.
    Opt-in exception: an auto-delete rule with `keepCopy` stores the
    text/caption (never media bytes) of messages that rule actually deleted, in
    `auto_delete_log`, swept by `auto_delete_keep_days`.
    Phase 07a adds a separate bounded RAM lookup only for enabled-rule chats;
    see the database section above. It never writes original payloads to disk.
14. **Don't add third-party media downloaders**: downloading from YouTube /
    TikTok / Facebook / Instagram violates those platforms' terms, so those
    commands were removed on purpose.
15. **Read runtime settings at call time**: `settings.get(...)` and
    `runtimeConfig.get*(...)` must be called inside the function that uses the
    value. Hoisting one into a module-level `const` re-introduces
    "restart before it applies", which is exactly what the dashboard exists to
    avoid.
16. **The bot's name and author are frozen.** `src/config/brand.cjs` is the
    public half (the UI renders it); `src/config/ai-identity.cjs` is the half
    the model gets, and it must stay first in the system instruction. Never add
    an API field, a setting or a config key for either, never import
    `ai-identity.cjs` from a route or a view, and never put those facts into
    `ai-persona.md` — that file belongs to the operator.
17. **`bot_settings.value` is Mixed**: it holds strings, numbers, booleans AND
    objects (the permission / alias override maps). Don't narrow that schema.
18. **New command? Nothing else to do.** Permissions default from
    `src/config/defaults.cjs`, and the dashboard picks the command up from the
    loader's catalog (`getCommandCatalog()`), so it shows up on its own.
19. **Nothing writes next to the code.** Anything created at runtime goes
    through `dataPath()` / `ensureDataDir()` (`src/config/paths.cjs`); anything
    that ships and is only read goes through `assetPath()`. A global install
    and a packaged binary both depend on that split.
20. **Don't add an environment variable.** `LEVIX_DATA_DIR` is the only one,
    and it exists because a Docker volume can't be expressed any other way.
    Everything else is a setting in `settings.cjs`, so the panel can change it.
21. **Headless must stay headless.** Never require `app.cjs` (or anything that
    requires it) from `src/bootstrap/core.js`, `src/cli.js` or `src/index.js`'s
    headless path — requiring it *is* constructing the panel. `tests/headless.test.mjs`
    checks the loaded-module list, not just the port.
22. **Never decide "is this local" from `req.ip`.** Express derives it from
    `X-Forwarded-For` as soon as `trust proxy` is set, so a remote client picks
    its own value. Use `src/utils/requestOrigin.cjs`; see the note at the top
    of that file for the takeover it prevents.
23. **`levix domain` may run as root on somebody's production server.** Inspect,
    generate a Levix-only file, validate, and only then reload. If validation
    fails, restore and print the server's own error. Unrelated sites are never
    touched.
24. **`deploy/install.sh` is the only installer.** The files served from
    `levix.leviro.net/install.sh` and `/install/vX.Y.Z.sh` are generated from
    it during a release (`scripts/build-release-installer.mjs` rewrites the one
    `VERSION=` line) and published by `scripts/publish-installer.sh`. Never
    commit a generated copy, never add a second installer, and keep that
    `VERSION="latest"` line exactly one assignment on one line — the generator
    and `tests/installer.test.mjs` both require it. Everything that acts runs
    inside `main`, called on the last line, so a cut-off download runs nothing.
    The unit file is found through root's `npm root -g`, never the current
    directory.
25. **Keep the loaders manifest-friendly.** `command.handler.js` and
    `group.cjs` read a directory, and fall back to a generated `_manifest.cjs`
    when there isn't one (that's how the single-executable build works). If you
    add another directory scan at load time, give it the same fallback.
26. **Unlink is an account boundary.** It clears the WhatsApp directory, roles,
    AI history, long-term memory and buffered AI context, the sticker library
    (every sticker, pack, and file), auto-delete kept copies and counters
    (the rules themselves stay — they are operator configuration), and pauses
    schedules created for the old account. Do not leave account-derived state
    active for the next phone that pairs. The panel password and the recovery
    email are not WhatsApp state, and unlink does not clear them. Sticker unlink
    deletes the `sticker_owners` rows as well as the stickers, packs and files,
    so the next pairing starts a new `self` library. Work already running when
    the account changes must not write afterwards: capture `accountEpoch()`
    (`src/db/store.cjs`) when the work starts and skip account-scoped writes
    once it moved. Unlink, logged-out and backup activation advance it; AI tools
    refuse through `aiToolAuth.authorize()`. Capability artifacts and staged
    PDF inputs clear first and independently on unlink (even when credential
    wipe or an earlier cleanup step fails) and on backup activation; old-epoch
    artifacts are neither readable nor counted toward the budget. Socket listeners come from
    `setupEventListeners()`, whose disposer `#detach` calls.
27. **Compare WhatsApp identities with the shared helpers.** LIDs, phone-number
    JIDs and device suffixes can name the same user. Moderation and role gates
    must use `sameUser()`, `getSenderCandidates()` and `isAdminInGroup()` rather
    than exact string equality.
    **Role recovery:** roles match exact identity or a verified current mapping.
    An unverifiable legacy row needs a re-grant by phone number from the Roles
    screen (or `!perm add`). The paired account is re-recorded on connection open.
28. **An AI tool with a side effect declares `access`.** Name the command it
    stands in for (`{ command: "schedule" }`) and let `runTool()` enforce it
    against `ctx.caller`. Never read who is calling from the tool's arguments,
    and never hand-roll `isOwner` checks inside `run()` — see
    `src/services/aiToolAuth.cjs`.
29. **New replies use catalog keys.** Put new user-facing text through `t()`
    with catalog keys in the English `i18n/` JSON and the same key in every
    required locale (`docs/TRANSLATING.md`). `tr(en, ar)` is not for user-facing
    text; an exception needs a `// i18n-exception: <reason>` comment.
    Build the reply inside the function that sends it because the language is
    per message. Arabic words a command *accepts* (`اضف`, `عام`) are input,
    not replies, and stay as they are.
30. **`require()` of an ESM module returns the namespace, not the default.**
    When a module has named exports (`normalizeJid.esm.js`), CommonJS callers
    must take `.default` explicitly — `block.cjs`/`unblock.cjs` once called the
    namespace itself and every `!block` died with "normalizeJid is not a
    function". Modules whose only export is `default` come through `require()`
    unwrapped, which is why the bug hid until someone ran the command.
31. **Levix implements Baileys' `SignalKeyStore` itself.**
    `src/auth/use-database-auth-state.js` is that store, over the
    `baileys_auth` table, so nothing Baileys adds to the interface arrives for
    free. It implements `get`, `set`, `clear`, `list` and `listIds`;
    `transaction` and `transactWith` belong to Baileys'
    `addTransactionCapability`, which Levix does not wrap.
    `list` and `listIds` are async iterables and must stay paged
    (`store.authListPrefix`, 500 rows a page): the caller deletes rows while it
    walks them, and `q()` hands out shared cached statements, so a cursor held
    open across a yield would read the table its own loop is writing.
    `keys.clear()` drops the records and keeps `creds`; the credential wipe is
    `authClearAll()` on the unlink path, which also fences the store.
    A record type whose name is the prefix of another type shares its rows, so
    every `sender-key-memory-<id>` row also reads as a `sender-key` row:
    `SIGNAL_DATA_TYPES` exists to exclude those, and
    `tests/auth-keystore-contract.test.mjs` parses Baileys' own
    `SignalDataTypeMap` out of the installed `lib/Types/Auth.d.ts` and fails
    when a declared type is missing from that list. Add the type there, never
    only in a call site.
    `message-secret` is why `listIds` matters: Baileys writes one record per
    message with a secret, about 100 bytes each, and without enumeration the
    records of a cleared or deleted chat are never removed.
