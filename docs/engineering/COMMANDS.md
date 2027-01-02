# Commands and automation

These are on-demand engineering notes extracted from the previous root AGENTS.md. Paths are repository-root-relative; validate examples and version-sensitive details against current source, manifests and tests. The root AGENTS.md controls agent authority. See [known pitfalls](GOTCHAS.md) for historical numbered gotchas.

### Command System

Commands are loaded dynamically from `src/commands/`:
New replies use `t("bot.<area>.<key>", params)`. Put the key in
`i18n/en/bot/<area>.json` and in every required locale (`docs/TRANSLATING.md`).
`tr(en, ar)` returns Arabic only for `ar` and English for every other language
(`src/utils/i18n.cjs`); only two calls remain, both text sent to the AI model
and marked `// i18n-exception`.
- Each command exports: `{ name, aliases, chat, execute }`. `description` and
  `usage` come from `i18n/<locale>/commands.json` through
  `attachCommandDocs` in `src/utils/commandDocs.cjs`, which fills `en`, `ar`,
  `pt-BR`, and `es-419` and falls back to English. A field the module already
  sets is left as it is. `!help` shows the reply language. `!help ar`,
  `!help en`, `!help pt`, and `!help es` pick one. The dashboard shows the
  panel language. `tests/help-i18n.test.mjs` requires an English and an Arabic
  catalog entry for every command.
- `t()` is the API for a new reply. The language is decided once
  per incoming message and carried by AsyncLocalStorage through everything the
  message causes (helpers, status edits, timers), so nothing passes a `lang`
  around. The fixed values are `ar`, `en`, `pt-BR`, and `es-419`:
  - `bot_language` `ar`, `en`, `pt-BR`, or `es-419`: that language, always
  - `auto`: Arabic letters in the arguments -> Arabic; English words that are
    not the command's own syntax -> English; a bare command (`!ping`,
    `!kick @x`, `!todo list`) -> Arabic. `auto` never selects `pt-BR` or
    `es-419`. "Syntax" is the command's name,
    aliases, the Latin keywords in its Arabic `usage`, and any `keywords: []`
    it declares; ids, numbers, links and mentions are never words
  - a command whose arguments are never language (a city `!weather` wants in
    English, a link) sets `neutralArgs: true`
  - outside any message (a scheduled send, a group event) `auto` means Arabic;
    the scheduler judges the scheduled text itself
- `tests/reply-language.test.mjs` runs the commands through the dispatcher in
  English and in Arabic and fails on a reply in the wrong language
- Commands are registered in a Map with aliases
- Loaded on startup via `src/handlers/command.handler.js:16`

**Command Structure Example**:
```javascript
module.exports = {
  name: "ping",
  aliases: ["p"],
  // description and usage: i18n/en/commands.json (docs/TRANSLATING.md)
  chat: "all", // "all", "group", "private"
  async execute(sock, msg, args, body, groupMetadata) {
    // Command logic here
  }
};
```

### 1c. Bot roles (`!perm`) and authorization (`src/capabilities/authorize.cjs`)

Two bot-level roles, stored in `user_metadata` (`is_owner`, `is_admin`) and
mirrored in an in-memory roster so a grant works on the very next message:

- **owner** — everything, including `OWNER_ONLY` commands. In a group,
  `userAdminRequired` commands still need a WhatsApp group admin: a bot role
  never substitutes. In a private chat the owner or a bot admin runs them.
- **admin** — satisfies `ADMINS_ONLY` / `ADMINS_OWNER` in *any* chat (even DMs,
  where there is no group roster), never `OWNER_ONLY`.

Granted three ways: the panel's Roles screen, the `!perm` command
(`!perm add admin @user`, `!perm add owner <number>`, `!perm remove ...`,
`!perm list`), or by asking the AI ("خلي فلان أدمن") — owner only in every case
for the owner role. The account that scanned the QR is an owner from the start.
`src/utils/permissions.esm.js` holds the role rosters; `src/capabilities/authorize.cjs`
is the single authorization gate for typed commands, `!group <sub>`, reactions,
and capabilities:

- The whole `!group` family runs in a group only: in a private chat it answers
  with the group-only message. The direct `!deletenote` still works there.
- In admins-only groups (`announce: true`, community announcements, or unknown
  posting rights), typed and `!group` commands from non-group-admins are ignored
  (and reactions are refused).
- `botAdminRequired` commands also need the linked account to be a group admin.

### 2. Message Scheduling (`scheduler.cjs`)

**Types**:
- **Once**: One-time scheduled message (specific date/time)
- **Recurring**: Cron-based repeating messages

**Creation is silent by design**: `!schedule` / `!autoschedule` confirm with a
✅ reaction on the command message, not a separate "message scheduled" bubble.
Errors still reply as messages.

**Scheduling in a group**: the setting `schedule_group_admin_only` (off by
default) makes `!schedule` and `!autoschedule` require a WhatsApp group admin.
Both refuse an admins-only group where the linked account is not an admin, and
delivery checks this again.

**Commands**:
- `!schedule` - Create new schedule
- `!listschedules` - View all schedules
- `!deleteschedule <id>` - Delete schedule

**Storage**: the `schedules` table (it used to be `config/schedule.json`, which
the panel couldn't see and a crash mid-write could truncate). Jobs are
`{ id, type, targetJid, message, cronString?, date?, status, creatorJid, media? }`.
A panel-created job may carry one file (≤ 20 MB, sent multipart): its bytes
live at `<data>/media/schedules/<id>`, `media` holds `{ kind, mimeType,
fileName }`, and the file is removed when the job is deleted or a one-off is
sent. Audio and stickers take no caption, so their text follows separately.

**Initialization**: called on every successful connection — `scheduleNewJob()`
stops the previous timer for the same id first, or a weekly message would be
sent twice after the first reconnect.

**After restore**: active and pending jobs stay paused until the operator
chooses **Resume schedule** in the connected panel. Expired one-time jobs
cannot resume. Unlinking revokes resume for the previous account's jobs.

**Delivery socket**: a job is always delivered through the scheduler's own live
raw socket (`currentSock`, set by `initializeScheduledJobs()`, cleared by
`stopAllScheduledJobs()`), captured once per attempt. The socket a caller passes
to `scheduleNewJob()` only arms the job: a command's socket is a per-command
reply proxy and must never deliver a later reminder. `!listschedules` and
`!deleteschedule` act only on the current chat's jobs.

### 3. Group Moderation

One policy object, `settings.moderationPolicy`, is resolved by `src/services/moderationPolicy.cjs`. Defaults are simple mode, limit **3**, limit action **KICK**, and **WARN** for all features except anti-forward (**DELETE**). Anti-spam cannot be DELETE. Legacy `warn_system`, `antilink.action`, `media_control.action`, `antiforward.action`, `antispam.action`, and `moderation.forbiddenWords.action` still apply when the policy field is absent. A write through `applyModerationPolicy` mirrors those legacy keys in the same `saveGroupSettings` call. `!setwarn max` writes the limit only and does not stamp an action.

`handleGroupModeration` (`src/handlers/message.handler.js`) ignores a protected sender before any write, collects hits (forbidden, link, media, forward, spam), and calls `enforceHits` once. That opens one `BEGIN IMMEDIATE` transaction: decay the ledger, decide warn / flag / kick, append at most one warning event, upsert or skip the flag, and claim `moderation_applied`. Delete, the notice, and the kick run after commit. A redelivery of the same message id does not add a second point. `enforceGroupRule` is the one-hit wrapper `!warn` and the single-detector handlers still use.

**Warn limit**: KICK removes the member when the bot is a group admin. If it is not, the member is flagged and the group is told an admin must act. FLAG writes `moderation_flags` (`warn_count` is effective points) and mentions admins when `flag.notify` is `group`. `flag.whileFlagged` is `record`, `hold`, or `escalate`.

**Feature actions** (each feeds the same ledger; weights apply only in severity mode):
- Anti-link (`src/commands/group/antilink.cjs`): `DELETE` / `WARN` / `KICK`. `!group antilink action …`
- Media (`src/commands/group/media.cjs`): same three. `!group media action …`
- Anti-forward (`src/commands/group/antiforward.cjs`) starts off per group. Use `!group antiforward on|off|status` or `!group antiforward action <DELETE|WARN|KICK>`. Standard and relaxed delete without warning. Strict warns. Severity weight defaults to 1.
- Forbidden words (`src/commands/mod.cjs`): same three. `!mod action forbiddenWords …`
- Duplicate messages (Groups panel, off by default) compares exact visible text and captions within one group. Defaults are 6 hours, 50 characters, silent deletion. The accepted ranges are 1–24 hours and 1–4096 characters. Changing either resets the window. Copies do not extend it. WARN uses the shared counter (one point in severity mode), KICK requests immediate removal. Owners, admins, emoji-only messages and offline replays are skipped. Local fingerprints expire and are excluded from portable backups.
- Anti-spam (`src/middleware/antispam.middleware.js`, `src/commands/group/antispam.cjs`): `WARN` / `KICK`. `!group antispam action …`
- `!warn` uses `weights.manual` and never deletes the command message.

**Commands and panel**: `!group policy` shows the summary. `!group policy set <field> <value>` and `!group policy reset` (the standard preset) call the same apply path as `PATCH /groups/:id` (`moderation_policy`, `moderation_preset`). The gate is `ADMINS_ONLY`. `GET /groups` adds `moderation_policy` (effective) and `moderation_policy_visibility`. `POST /groups/moderation-preview` returns `{ success, en, ar, visibility, errors }` and does not write.

**Membership**: the default is `clear`. A member who leaves, or is removed by anyone, loses warnings and any flag, and a later `add` starts at 0. `add` itself does not clear. `membership: "keep"` is the explicit choice that leaves the ledger in place. Relaxed and strict presets do not set membership, so they inherit `clear`. The standard preset strips the stored policy and therefore also means `clear`.

**Flagged members**: panel list with Kick / Clear warnings / Dismiss flag (same functions as the commands). `!group flagged` lists them. `!group clearwarns @member` clears warnings and the flag. `!kick` of a flagged member clears the flag. Dismiss removes only the flag.

**Active moderation** summary (`src/utils/moderationSummary.cjs`) is the one builder for `!rules`, welcome, `!group policy`, and the panel preview. It states each feature's effective action and the warn-limit action. A decay line and a flag line appear only when those fields are in effect.

**Other admin commands**: kick, promote, demote, add, removeall, setname, setpp, etc.

### 4. (removed) REST API

`POST /api/send` and its API key are gone, along with
`src/routes/sendMessage.esm.js` and `src/middleware/auth.esm.js`. The control
panel is the only HTTP surface. Don't add an unauthenticated-by-default write
endpoint back without a reason that survives "this holds a whole WhatsApp
account".

### 5. Utility Commands

- **`!update`** — owner-only by default, checks official release metadata with
  channel-aware GitHub/Play handling. No executable download or install.
  Settings/About and Help/About expose official links; Play updates/reviews
  remain optional native flows. `message_watermark` stays false by default and
  retains its existing Free switch; Plus may hide it through the host hook.

- **`!calc <معادلة>`** (`src/commands/calc.cjs`) — delegates expression
  evaluation to `@leviro/toolkit-utils` (`evaluateExpression`, never `eval`),
  mapping error details to Levix's `bot.tools.calc.*` i18n keys. Handles
  `+ - * / % ^ !`, parentheses, implicit multiplication, percentages (`15%`,
  `20% من 300`), Arabic-Indic digits, and a whitelist of math functions.
- **`!loop <عدد|من-إلى[:خطوة]> [نص]`** (`src/commands/loop.cjs`) — repeats text or
  prints a number range; `-s` sends separate messages, `-n` drops the numbering,
  `{n}`/`{i}` are substituted per line. Capped at 100 iterations (15 when split).
- **`!poll <سؤال> | <خيار> | <خيار>`** (`src/commands/poll.cjs`) — native WhatsApp
  poll; `--multi` allows several answers.
- **`!rand`** (`src/commands/rand.cjs`) — random numbers, `dice 2d6`, `coin`,
  `pick a | b | c`.
- **`!send`** (`src/commands/send.cjs`) — reply to a status/story or any
  message with it and the bot re-sends that content here (photo, video, voice
  note, sticker, document or text). Downloads straight from the reply's
  `quotedMessage` — nothing is cached or archived.
- **`!memory`** (`src/commands/memory.cjs`) — the Markdown long-term memory.
- **`!perm`** (`src/commands/perm.cjs`) — bot owner / admin roles.
- **`!sticker`** (`src/commands/sticker.cjs`, aliases `s`, `ملصق`, `tosticker`) —
  an image, GIF, or short video becomes a sticker and is saved in Sticker
  Studio when the sender's library has room. See "Sticker Studio".
- **`!toimage`** (`src/commands/toimage.cjs`, aliases `toimg`, `صورة`) — a
  replied sticker as a PNG, or `gif` / `متحرك` for the animation.
- **`!pack`** (`src/commands/pack.cjs`, alias `حزمة`) — create, fill, and
  manage sticker packs.
- **`!packs`** (`src/commands/packs.cjs`, alias `حزم`) — list packs and the
  library total.
- **`!stickers`** (`src/commands/stickers.cjs`, alias `ملصقاتي`) — page through
  recent, favorite, or packed stickers.
- **`!autodelete`** (`src/commands/autodelete.cjs`, aliases `ad`, `حذف_تلقائي`) —
  owner-only keyword auto-delete. `list` · `add <word> [| <word> ...]` (a
  simple contains / all-chats / everyone rule) · `remove <id>` · `on` / `off
  <id>` · `stats [id]` · `reset <id>`. Advanced options (match mode, chat
  scope, selected senders, includeOwn, forEveryone, keepCopy) are the panel
  JSON API: `GET/POST /dashboard/api/auto-delete/rules`,
  `PATCH/DELETE /dashboard/api/auto-delete/rules/:id`,
  `POST .../rules/:id/reset`, `GET/DELETE /dashboard/api/auto-delete/log`.
- **`!pdf`** (`src/commands/pdf.cjs`, `src/capabilities/pdf-inputs.cjs`,
  `src/capabilities/pdf.cjs`) — local PDF tools under the single `pdf`
  permission and enable gate, with reply-router delivery and `createStatus()`
  progress for single-file ops. Reactions never trigger it, and files stay
  pinned to the source chat.
  - Multi-file merge (unchanged): `!pdf add` (reply to or caption each PDF,
    at least 2 within 10 minutes), `!pdf merge`, `!pdf clear`.
  - Single-file ops work strictly on the replied-to PDF or the PDF captioned
    with the command (no listing, picking, or re-reading prior files), accept
    Arabic-Indic digits in page numbers, and share input download, size/page
    limits (`pdf_merge_max_mb`), delivery guards, and error mapping:
    - `!pdf split <ranges...>` — splits into up to `pdf_split_max_files` parts
      (default 5, range 1–20); `pdf_split_delivery` chooses `files` (default)
      or `zip` (`split.zip` via `createStoreZip`). Ranges are space-separated
      or `|`-separated.
    - `!pdf extract <ranges>` — extracts selected 1-based pages/ranges into
      `extracted.pdf`.
    - `!pdf rotate <90|180|270> [ranges]` — rotates all pages or selected
      ranges into `rotated.pdf`.
    - `!pdf reorder <pages>` — reorders every page of the PDF exactly once
      into `reordered.pdf` (dropping pages uses `extract`).
- **`!translate`** (`src/commands/translate.cjs`, aliases `tr`, `ترجم`, `ترجمة`)
  — Arabic ↔ English by default, or into a chosen language. AI (default, the
  active provider) or Google Translate (`!translate google`). Options:
  `summary` / `ملخص`, `explain` / `اشرح`, `detect` / `اكتشف`, `formal` /
  `رسمي`, `casual` / `عامي`. The AI prompt is the `TRANSLATE_PROMPT` constant
  in the command: code, not a setting and not a file, because it also keeps a
  message to translate from being read as an order to the model. Settings:
  `translate_engine`, `google_translate_api_key`.

### 6. One message per command (`src/utils/statusMessage.cjs`)

Progress callers pass a semantic `phase` to `createStatus` and `update`; the
helper uses transient reactions and keeps final results as messages. Saturated
outbound IDs or an unavailable socket generation suppress progress. The live
`ai_progress_text` setting selects legacy AI progress text when enabled.

The operator picks the look with `progress_style` (read per status): `reaction`
(default), `text` (the legacy edited line, in the chat the reply router picks), or
`private` (that line in the linked account's own chat, through a default
`progress` category override in `src/messaging/router.cjs` that an explicit
`reply_route_overrides` entry beats). `reply_hide_progress` shows nothing in any
style. A progress line that lives in another chat is deleted when the result is
ready, and the result is sent to the source chat, so an answer never lands in the
owner's private chat because of a progress setting.

Commands must not narrate their work with a stream of messages
("searching…", "processing…", "downloading…"). Post one line and rewrite it:

```javascript
const { createStatus } = require("../utils/statusMessage.cjs");

const status = await createStatus(sock, jid, "🔍 بحلل الرابط...", { replyTo: msg });
await status.update("🎬 بنزّل الفيديو...");   // edits the same message
await status.finish("✅ اتبعت (12.3 MB)");    // last edit
await status.fail(error, "حصلت مشكلة");       // error card, same message
await status.remove();                        // delete it (when media IS the answer)
```

Everything is best-effort: if the edit is rejected (message too old, not ours)
it falls back to a normal send.

Already wired: `!gemini`, `!weather`, `!shortlink`, `!stt`, `!tts`, `!translate`,
`!prayer`, `!members`, `!add`, `!setpp`, `!restart`, and `!stopbot`.
`reply_hide_progress` hides a progress line only. The result, the error, and a
security notice still go out. `!status` is a short owner line (running,
connection, uptime, OS family). `!status debug` is owner-only even if the
command permission is lowered, and it does not print paths or the kernel.

### 7. Text decoding (`@leviro/toolkit-text`)

Everything that comes off the network goes through here:

- `decodeBuffer(buffer, contentType)` — decodes with the charset the server
  actually declared (header or `<meta charset>`); windows-1256 / iso-8859-6 are
  common on Arabic pages and were previously read as UTF-8.
- `decodeText(str)` — `\uXXXX` escapes (surrogate pairs intact), HTML entities
  (`&#1575;`, `&quot;`), and latin1 mojibake repair, scored so correct Latin
  text ("Café") is never "fixed" into garbage.
- `stripHtml(html)` — page text for the AI agent.

The AI agent's `fetch_url` tool runs every page it opens through these.

## Creating New Commands

1. Create file in `src/commands/` (use CommonJS)
2. Export object with structure:
   ```javascript
   module.exports = {
     name: "commandname",
     aliases: ["alias1", "alias2"],
     description: { en: "What the command does", ar: "ماذا يفعل الأمر" },
     usage: { en: "commandname <arg>", ar: "commandname <معامل>" },
     chat: "all", // "all", "group", or "private"
     async execute(sock, msg, args, body, groupMetadata) {
       // Implementation
       await sock.sendMessage(msg.key.remoteJid, { text: "Response" });
     }
   };
   ```
3. Restart bot (commands loaded on startup)

**Common Patterns**:
- Get sender: `msg.key.participant || msg.key.remoteJid`
- Check if group: `msg.key.remoteJid.endsWith('@g.us')`
- Parse args: `const arg1 = args[0]` (args array from `body.split(/ +/)`)
- Reply: `await sock.sendMessage(chatId, { text: "..." })`
- Quote reply: Add `quoted: msg` to message object

When group metadata is unavailable, typed commands and `!group` still run commands that need no group role; role requirements stay closed. Reactions are refused.
