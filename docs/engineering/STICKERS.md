# Sticker Studio

These are on-demand engineering notes extracted from the previous root AGENTS.md. Paths are repository-root-relative; validate examples and version-sensitive details against current source, manifests and tests. The root AGENTS.md controls agent authority. See [known pitfalls](GOTCHAS.md) for historical numbered gotchas.

### 8. Sticker Studio

The panel and the bot share one library. `src/routes/stickers.api.esm.js` is
mounted at `/dashboard/api` behind the same session as the rest of the panel
(`src/bootstrap/panel.js`). The upload is raw bytes: `jsonUnlessStickerUpload`
skips the JSON parser for `POST /stickers/uploads` so the route can cap the
body while it is still a stream. The panel operator shares the linked account's library.

**Modules** (`src/stickers/`):

| file | what it owns |
| --- | --- |
| `owner.cjs` | who a sticker belongs to (`forPanel`, `forMessage`) |
| `library.cjs` | rows, packs, and the content-addressed files |
| `studio.cjs` | an upload or a WhatsApp buffer, through the queue, into the library; store-only ZIP exports via `@leviro/toolkit-core` (`createStoreZip`) |
| `media.cjs` | the converter for an image, a GIF, a video, or an existing WebP |
| `webp.cjs` | RIFF parse, canonical bytes, and the pack metadata written on send |
| `ffmpeg.cjs` | the one FFmpeg runner |
| `jobs.cjs` | the conversion queue |
| `uploads.cjs` | panel uploads in `<data>/tmp/stickers`, swept by `UPLOAD_TTL_MS` |
| `options.cjs` | the edit schema: fit, zoom, pan, rotate, background, trim |
| `limits.cjs` | the numbers the converter, the library, the API, and the bot share |
| `errors.cjs` | one error vocabulary for the panel JSON and the bot's `tr()` replies |

Bot commands reach the library through `src/utils/stickerBot.cjs`.

**Owners.** A library belongs to one `sticker_owners` row, and `stickers.owner`
/ `sticker_packs.owner` store that row's id (16 hex characters), not a phone
number and not a LID. `forPanel` / `forMessage` in `owner.cjs` are the only
code that turns a WhatsApp identity into an id. `kind = 'self'` is the panel
and the linked account (at most one row). Its `account` is the paired
`creds.me.lid`, normalized (`<digits>@lid`, no device suffix), or normalized
`creds.me.id` only when the credentials have no lid; when Baileys later fills
in `me.lid` for that same pairing, the row moves onto the LID. Everyone else is
`kind = 'user'` with `account` set to the sender's normalized LID. The LID is
the one on the message (`getSenderCandidates`). A message that carries only a
phone JID asks Baileys for the current mapping
(`signalRepository.lidMapping.getLIDForPN`, about five seconds; a throw or a
timeout is "unknown"). Levix's `lid_mapping` table is a history of every LID
ever seen for a number and is not consulted. No LID means the sender is not
identified and the command says so. A recycled phone number comes with a new
LID, so the new person gets an empty library. Relinking to a different account
makes that account's row `self` and leaves the previous account's stickers on
a `user` row that only the previous LID can open. Unlink deletes every
`sticker_owners` row with the stickers and packs.

**Files.** Each WebP is stored by its sha256 at
`<data>/stickers/<sha[0..2]>/<sha>.webp`, with `<sha>.thumb.webp` beside it.
`webp.canonical` strips the EXIF and XMP chunks, and the VP8X flags that
announce them, before that hash, so pack metadata is not part of the saved
bytes. Sending puts the metadata back (`webp.metadata`, through
`media.withStickerMetadata` / `packedSticker`): the pack name is the sticker's
first pack, or the product name from `brand.cjs`, and the publisher is the
product name. The file is removed only when no row, of any owner, still points
at that hash (`removeIfOrphan`).

**Sound.** WebP cannot carry audio, so a sound sticker is WhatsApp's native
`audioStickerMessage` (proto field 134), which wraps a `stickerMessage` whose
`audioMessage` (field 26) is a second, separately uploaded and encrypted file.
A video source with `options.sound: true` (panel "Keep the sound", bot
`!sticker sound` / `صوت`) also stores its audio track, trimmed like the picture
and 0.1 s shorter, as mono 48 kHz Opus in Ogg (about 32 kbps, at most
`AUDIO_MAX_BYTES`) at `<sha>.<tag>.audio.ogg` beside the WebP, one file per
owner: `<tag>` is the first 16 hex characters of a SHA-256 of the owner key
(`library.audioPath(sha, owner)`), so two owners of the same image never share
or replace each other's sound. A 5.2.3 file named `<sha>.audio.ogg` plays only
while a single sticker row uses that image; when a second owner saves it, the
file is renamed to the first owner's name (`claimLegacyAudio`). Every sticker
path goes through `bucket()`, which refuses a hash that is not 64 lowercase hex
characters. The DTO carries `hasAudio` and `audioUrl` (`GET /stickers/:id/audio`).

Sending (`studio.sendStickers`, `sendLibrarySticker`) passes
`src/stickers/sound.cjs` `soundContent()` to `sock.sendMessage` as
`{ soundSticker: { sticker, audio, seconds, ... } }`. That is a Levix content
form, not a Baileys one: `withOutboundSavers` (`src/core/socket.js`) catches it
and `src/core/soundSticker.js` uploads both files, sets `premium = 0`,
`emojis = "🔊"`, the audio mimetype `audio/ogg; codecs=opus` with `ptt: false`,
and relays it with `relayMessage`. The same guards as a normal send apply
(cancellation, delivery guard, echo id, retry cache), and the command proxy
passes the content through unchanged, so the Reply Router still decides the
destination. The WebP EXIF carries `sound-sha256`, the base64 SHA-256 of the
Ogg. Baileys 7.2.1 is the first version that unwraps `audioStickerMessage` for
the media type and for `normalizeMessageContent`; do not go below it. A client
that does not support sound stickers yet shows a silent sticker.

A received sound sticker is unwrapped by `messageContent.unwrapMessage`
(`pickMedia` returns the sticker; `soundOf` returns its `audioMessage`).
`!pack` downloads that audio (`stickerBot.downloadSound`, at most
`AUDIO_KEEP_MAX_BYTES`) and saves it with the sticker (`soundBuffer` on
`studio.createFromBuffer`). A source with no audio track makes a plain sticker;
with a full library `!sticker` sends without saving and so without sound. The
file goes with the sticker (`removeIfOrphan`), the unlink wipe and the backup
(`kind: "sticker"`). Off by default, so no existing send changes. The detail
dialog plays it and, in the Android app, saves or shares it through the export
bridge (`audio/ogg` is on `PanelFiles.SHARED_MIMES`).

**Pack previews.** `listPacks` and `getPack` return `previewUrls` (the first
four stickers in pack order, `coverUrl` is the first). A sticker with no
thumbnail file previews as its own WebP instead of a 404.

**Packs and deletion.** A pack name is 1–40 graphemes, unique per owner
ignoring case, and it cannot be a `!pack` sub-command word
(`PACK_SUBCOMMANDS`). It may hold letters, marks, digits, spaces, `- _ ' . & ,`,
ZWNJ/ZWJ, and emoji. One surrounding quote pair (`"…"`, `'…'`, `«…»`, `“…”`) is
decoration and is stripped; a control or bidi-format character (U+202A–202E,
U+2066–2069) is refused rather than collapsed to a space. `normalizePackName` in
`src/stickers/library.cjs` is the only entry point: it strips the pair, rejects
the forbidden class, applies NFC, collapses whitespace, counts graphemes and
tests the charset. Names are stored and keyed in NFC, but `findPackByName`
also tries the NFKC key, so a pack stored by older code (which normalized
NFKC) stays addressable without a migration; the same key list makes create and
rename see an NFC/NFKC duplicate as `PACK_EXISTS`. An owner can keep
`PACKS_MAX_PER_OWNER` (100) packs. Deleting a pack leaves its stickers in the
library; `deleteStickers` on that call removes only stickers that belonged to
the pack alone. Deleting a sticker that is still in a pack returns `IN_USE`
unless the caller passes `confirm` (`DELETE /stickers/:id?confirm=1`). Removing
a sticker from a pack does not delete it. How many stickers one owner can keep
is the `sticker_library_limit` setting (default 1000), read on every save. A
full library refuses a new row. `!sticker` still converts and sends the result
without saving when `hasRoom` is false.

Pack names appear inside sentences, so a reply isolates them with
`isolate()` (`src/utils/bidi.cjs`, U+2068…U+2069) — a Latin name inside an
Arabic reply (or the reverse) would otherwise reorder around the punctuation
next to it. The copyable `commandHint(...)` forms are never isolated.

**The queue** (`limits.cjs`, enforced by `jobs.cjs`). Two conversions run at
once (`JOB_CONCURRENCY`) and sixteen more may wait (`JOB_MAX_QUEUED`); past
that, `submit` throws `BUSY`. A job times out at `JOB_TIMEOUT_MS` (90s). The
slot stays taken for 5 seconds (`timeoutGraceMs`) while the aborted worker
finishes. A finished record is dropped after `JOB_RETENTION_MS` (10 minutes).
Each FFmpeg step is capped by `FFMPEG_STEP_TIMEOUT_MS` (60s). An upload file
lives for `UPLOAD_TTL_MS` (1 hour).

**Commands.** All five default to `MEMBERS` in `src/config/defaults.cjs`.

- `!sticker` — aliases `s`, `ملصق`, `tosticker`. An image, GIF, or video
  attached or replied to becomes a sticker. The bot accepts at most
  `BOT_VIDEO_MAX_SECONDS` (10) of video, because it has no trim control.
  `crop` / `قص` uses cover fit; `nobg` / `بدون-خلفية` keys out a flat
  background (`removeBackground.mode: "plain"`). Replying to a sticker runs
  `!toimage`. When the library has room the sticker is saved with source
  `BOT_COMMAND` and sent back from the library; otherwise it is converted and
  sent without a row.
- `!toimage` — aliases `toimg`, `صورة`. Reply to a sticker. The default is a
  PNG image; `doc` / `ملف` sends that PNG as a document; `gif` / `متحرك` sends
  an animated sticker as a video. A static sticker asked for as a gif comes
  back as a PNG.
- `!pack` — alias `حزمة`. `create` / `new` / `إنشاء` / `انشاء` / `جديد`, `add`
  / `أضف` / `اضف` / `إضافة` / `اضافة`, `remove` / `rm` / `أزل` / `ازل` /
  `إزالة` / `ازالة`, `rename` / `تسمية` / `إعادة-تسمية` / `اعادة-تسمية`,
  `delete` / `del` / `احذف` / `حذف`, `show` / `list` / `عرض`. Replying to
  media with `!pack <name>` creates the pack when it is missing and adds the
  sticker. An existing sticker is saved as `WHATSAPP_STICKER`; other media as
  `BOT_COMMAND`. `delete` removes the pack and keeps the stickers. `rename`
  takes `<old> | <new>`; without a `|` it treats the longest leading run of
  words that names an existing pack as `<old>` and the rest as `<new>`, and
  prints the usage line when it cannot resolve one.
- `!packs` — alias `حزم`. Lists up to 30 packs and the library total.
- `!stickers` — alias `ملصقاتي`. Sends one page (`BOT_PAGE_SIZE`, 5) of recent
  stickers, favorites (`favorites` / `المفضلة`), or one pack (`pack` / `حزمة`
  plus the name). A trailing number is the page, unless the whole text
  including it names an existing pack — a pack can end in a number (`عيد 2`) —
  in which case the name wins and the page is 1.

**Media Hub.** On Android, the viewer and a single selection in Media Hub
hand one stickerable item to the panel. `StickerHandoffs.prepare` parks the
content URI already granted to the hub (`PendingStickers`, in memory only)
and opens the panel at `#stickers` (`PANEL_HASH`). The page calls
`LevixHost.takePendingSticker()` (`PanelBridge`) for a token and
preview URL, with intent `create` for an image or video (trim, frame, re-encode)
or `save` for an existing WebP (keep the file, add it to the library). Android
streams the URI to the local Node upload route; file bytes never enter the
JavaScript bridge. The holder is cleared on the one-shot hand-off, so a failed
pick is not converted twice. Voice notes, audio, and documents are not offered. The bytes
then go to `POST /dashboard/api/stickers/uploads`, and the conversion job is
`POST /dashboard/api/stickers/jobs` with `source: "MEDIA_HUB"` (the other
accepted source is `PANEL_UPLOAD`). The cap is 16 MB
(`PendingStickers.MAX_BYTES`, the same ceiling as `UPLOAD_MAX_BYTES`).
Re-editing a library sticker in the Android panel uses
`POST /dashboard/api/stickers/:id/uploads` to create an upload on the server;
its preview Blob is not posted through the WebView bridge.

**Cancel.** `DELETE /dashboard/api/stickers/jobs/:id` cancels one job for its
owner. It deletes the sticker only when that job created it, and discards the
upload when no other job holds it.

**Unlink.** `clearAccountScopedState()` in `src/core/session.js` calls
`library.clearAll()`, which deletes every sticker, pack, and `sticker_owners`
row, removes `<data>/stickers`, and discards pending uploads. The next phone
that pairs starts a new self library and does not inherit the previous one.
