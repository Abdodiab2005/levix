# Changelog

## Unreleased

- **Android home and settings:** A new home screen with one power button, and a Settings screen. The header keeps its positions in Arabic and English.
- **Fingerprint:** Sign in to the panel with your fingerprint, and optionally lock the app. Turn either off at any time.
- **Start options:** Choose whether Levix starts after a phone restart or after an app update.
- **Share to Levix:** Share photos, videos, files or text from another app, then send them, schedule them, post them to your status or make a sticker.
- **Media Hub:** Opens at once as a grid and scans folders only when you press Refresh. A favorite status is copied into Levix, so it stays after it expires. Searching no longer resizes the grid.
- **Status scheduling:** Schedule photos, videos and voice notes to your WhatsApp status and choose who sees them.
- **Scheduled attachments:** Trim, mute, compress, crop and rotate before scheduling. Android cannot yet compress a video or cut its beginning.
- **Records:** Add, edit and delete debts, tasks, notes and warnings in the panel. The home page shows what is unpaid.
- **Panel on phones:** A new layout with search on the home page. A page help button explains each screen. Search stays above its results.
- **Stickers:** Creating a sticker shows a loading screen. Leaving asks first, then deletes the unfinished work.
- **PDFs:** Set your own merge size limit. Another chat member can no longer push your waiting files out, and an oversized PDF no longer closes the app.
- **Feedback:** A phone number or email address is now required, so the developer can reply.
- **Permissions:** Typed commands, `!group <sub>` and reactions share one permission check.
  - Admin commands in a group need the sender to be a WhatsApp group admin. The bot owner and bot admins are no exception.
  - `!mod` needs a group admin, like the other admin commands.
  - `!group` works in groups only. `!deletenote` still works in a private chat.
  - The owner can manage schedules and notes from a private chat.
- **Scheduling in groups:** A new setting can limit it to group admins. A group that only admins can write in is refused when Levix is not an admin there.
- **PDFs:** Signing out of the control panel or changing the panel password now clears temporary merged PDF files immediately instead of leaving the next sign-in busy.
- **PDF chat tools:** `!pdf split`, `!pdf extract`, `!pdf rotate` (90/180/270), and `!pdf reorder` now work in chat on a replied-to or captioned PDF (with Arabic-Indic digit support). New Settings options control the chat split file limit (default 5) and delivery mode (`files` or `zip`).

## 6.0.0-beta.1

Test release for Google Play Closed testing.

- **New design:** A new look for the control panel and the Android app, with a new icon and motion.
- **PDFs:** Merge PDF files sent in chat, from the panel, or through AI.
- **Faster Android start:** Levix starts without waiting for the network.
- **Smaller Android app:** Language data covers the four shipped languages.
- **Engine:** Android moves to Node.js 24.24.0, which includes security fixes.
- **WhatsApp reset code:** A button copies the code.
- **Terms:** Levix asks again only when the Terms or the Privacy Notice change. This release changes that wording, so every installation is asked once.
- **Commands:** The previous command parser is removed.

## 5.2.10

- **Duplicate messages:** In Groups, turn on exact matching across senders for text and media captions. Keep the first post and delete copies, optionally warning or removing the sender. Choose 1–24 hours and a minimum length. Owners and admins are exempt. The filter is off by default.
- **WhatsApp connection:** Updated Baileys from 7.3.1 to 7.4.0.
- **Upgrade:** Database schema 15 adds expiring fingerprints. Keep the verified pre-migration copy for rollback to 5.2.9.

## 5.2.9

- **WhatsApp library update:** Baileys 7.3.1 fixes six security issues in message resends, logs, history sync, video thumbnails and shared group history. Sending to a large group no longer blocks the bot. Logs kept from older versions can contain media keys, so treat them as private.
- **Group command errors:** A failed `!group` command no longer shows API keys in the chat, the same as commands sent without `!group`.
- **AI reminders:** Reminders created by the AI follow the 50 scheduled message limit, and two reminders created at the same moment no longer replace each other.

## 5.2.8

- **Dashboard security and recovery:** First-time setup requires a setup code when the panel listens beyond localhost. Verified email recovery stays available without displaying the address, and removing a recovery email requires the current password.
- **Safer settings imports and backups:** Shared settings preserve stricter command permissions and report re-enabled commands. Restored schedules stay paused until you resume them from the dashboard.
- **WhatsApp moderation and commands:** Group moderation also covers command messages. Group-wide mentions require admin privileges, and simultaneous scheduled messages receive distinct IDs.
- **Android privacy:** Shared host logs are limited to the logs folder. Viewing logs or saving settings exports from the panel requires a signed-in session.

## 5.2.7

- **Android 15 and 16 screen fixes:** The app draws behind the status and navigation bars the same way on every supported Android version and no longer uses the window APIs Android 15 deprecates. In Media Hub the last search results stay above the keyboard, and the status viewer keeps its title and its Save and Share buttons clear of the camera cutout and the navigation bar.
- **Smaller Android app:** Built with Android Gradle Plugin 9.5 and Gradle 9.6; unused resources are now removed from the release build, which makes each APK about 0.5 MB smaller.

## 5.2.6

- **Anti-forward rule for groups:** Group admins turn it on with `!group antiforward on` or from the Groups screen in the panel; members' forwarded messages are then deleted automatically; the action can be WARN or KICK instead; admins and the owner are exempt; off by default.
- **WhatsApp library update:** Baileys 7.2.4, with a security fix and more reliable message delivery, retries and reconnects.
- **Proxy covers received media:** With a WhatsApp proxy set, received photos, videos, voice notes and stickers download through it; if the proxy is not ready the download stops and nothing is sent without the proxy.

## 5.2.5

- Fixes the release publishing workflow. This patch brings the 5.2.4 fixes below to the public distribution channels.

## 5.2.4

- **Reconnect reaction & message recovery:** Levix can now match reactions to recent messages after WhatsApp reconnects (configurable 5, 10, 30 or 60 minute window in Reaction rules), and can execute verified incoming commands after reconnecting even when reaction rules are off. The latest reaction result stays visible when the connection returns.
- **Sticker Studio fixes:** Fixes cropped sticker previews in the Arabic interface, reorganizes creation result actions into two mobile-friendly rows, and adds sound playback on the result screen after creating a sticker.
- **Security & reliability hardening:** Hardens the in-app control panel, backup handling, sticker media validation, anti-link detection (skipping bare numbers like prices), and HTML text extraction. Wrong passwords from other devices no longer lock out the local machine's own browser, and sticker sounds remain isolated per owner.

## 5.2.3

- A video sticker can keep its sound. Turn on "Keep the sound" in Sticker Studio, or send `!sticker sound`, and Levix sends it as a native WhatsApp sound sticker. Clients without sound sticker support show a silent sticker.
- Received sound stickers keep their audio when you add them to a pack with `!pack`, and the sticker detail view plays, saves and shares the sound.
- Sticker pack previews show up to four stickers without cropping, the pack detail tiles are wider and no longer covered by buttons, and a missing thumbnail falls back to the full sticker.
- Levix updates its WhatsApp library to Baileys 7.2.1, which sound stickers need.

## 5.2.2

- A reaction rule can now work in all chats or only in the chats you select, independently of who can trigger it. Existing single-chat rules keep their scope, and a rule you edit stays off until you turn it on again.
- Levix recognizes reactions more reliably when WhatsApp names the same chat or person by a phone number in one event and by a LID in another, including a contact who reacts to their own new message. Equivalent emoji variants match too.
- Progress reactions stay visible while a slow send finishes, and the answer still goes to the chat that asked.
- Before it replies or removes a member, Levix checks your current WhatsApp rights. In an admins-only group, both the person who reacted and the linked account must be group admins. Kick needs both roles in every group.
- The dashboard shows the latest reaction result with a refresh button and a plain reason when a reaction was skipped. It keeps only a fixed code, reason and local time, never message text or chat identifiers.
- The control panel now asks browsers to leave its page alone, so automatic translation cannot break it, and the built-in language selector still works. If the main interface fails to render, a reload button appears in the panel language.

## 5.2.1

- Commands arriving in the same WhatsApp batch right after a reaction are no longer dropped: Levix handles every message in the batch in order.
- Reaction rules in private chats now match messages reliably across phone-number and LID identities, and a message that arrives right after you enable a rule in the same second is no longer skipped.
- Progress reactions now detect failed sends and later server rejections instead of silently pretending the reaction was posted, while keeping the final reply in the original chat.
- Verified PN and LID aliases of the same reaction slot now share one stored state, so a progress reaction reset never leaves a stale emoji behind to trigger a remove rule later.

## 5.2.0

- Commands and AI answers now show their progress as a small reaction on your message (thinking, searching, converting, downloading and so on) instead of a "working on it" bubble that is edited later. The reaction disappears when the answer arrives. `!restart` and `!stopbot` still reply in text. Settings, General, has a new Progress style: a reaction on the message (the default), a text line in the reply chat, or a text line in your own private chat, and the answer always goes to the chat that asked. Hide progress messages still shows nothing in any style. "Show AI tool progress text" brings the old AI tool line back inside the reaction style; it is off because tool text can contain your queries.
- A reaction rule no longer runs on a reaction that arrived as history or while Levix was still finishing setup, and Levix's own progress reactions never start a rule. A reaction you make from your own phone still works.
- The foreground notification on Android is posted again only when its text changes, with a 10 minute safety refresh, instead of every 30 seconds. The Android log file stops growing at 512 KiB per copy.
- The control panel stops polling while its tab is hidden, never has two status requests in flight at once, and polls again when you come back. `combined.log` and `error.log` rotate at 8 MiB and 2 MiB. The extension check runs every 60 seconds when no Plus module is installed.
- The Android home screen and its alerts show the WhatsApp status in your language, with no raw error text.
- The Connection screen offers Reconnect now while Levix is retrying, keeps a single secondary action as an icon button, and shows the retry countdown in a notice. The account card shows its state as a dot at the top corner (hover or screen reader text names it) and its title wraps at large text sizes.

## 5.1.0

- Levix no longer runs a command in the seconds after a connection opens but before setup finishes. A command sent in that window used to see empty owner and admin lists, so it could be refused or run with the wrong permissions. It now waits, and the Connection screen says Levix is finishing setup.
- The Connection screen and the Android home screen say which linking step is in progress: asking WhatsApp for a pairing code, waiting for you to enter it, or finishing setup after you link. One "connecting" used to cover all three.
- A QR code or pairing code from a cancelled or paused attempt disappears instead of staying on screen. Cancelling a pairing-code attempt and starting a new one no longer leaves the new attempt without a code.
- Levix stops with an error you can see when it cannot set up your account, instead of reporting a finished connection and then refusing your own commands. Your link is left intact.
- Asking for a pairing code for one number and then another gives you the second number's code, never the first one's. A request WhatsApp never answers stops after a minute with a clear message, closes that connection cleanly and asks you to start again, so two pairing attempts never overlap.
- Baileys 7.2.0 with libsignal 7 handles handshakes, media and session records. The new library is MIT licensed, so every Levix artifact ships under terms that match the project's own.
- Sticker conversion checks FFmpeg before it starts: a system FFmpeg is used when it can encode WebP, the bundled one is a fallback, and a build that cannot make stickers says so instead of failing per sticker.
- A sticker upload the panel refuses as too large no longer drops the connection with it.
- A restart of a failed connection reports what is happening now, not the previous attempt's error.
- Settings and About on Android list the licences of the native components the app ships.
- The panel serves the Terms and Privacy pages from memory instead of reading them from disk on every request.
- Two defects a security scan found are fixed, and the crash-report path no longer trusts a size a caller promised.

## 5.0.4

- Baileys 7.0.2 and libsignal 6.0.1 harden WhatsApp handshakes, media downloads, retry receipts, and session logging. Baileys also acknowledges status updates so queued messages can keep arriving.
- Levix uses Baileys' bundled WhatsApp Web version for connections. Installation no longer patches Baileys.

## 5.0.3

- WhatsApp refused every new connection with 405 because Levix announced a fixed WhatsApp Web version that WhatsApp has retired. Levix now reads the current version from WhatsApp before each connection, through the WhatsApp proxy when one is set.
- `npm install` writes the current WhatsApp Web version into Baileys' bundled default (`scripts/patch-baileys-version.mjs`, shipped in the package). Offline, the install continues and Levix still reads the version on each connection.
- engine.io 6.6.13 fixes a high-severity advisory.

## 5.0.1

- Reaction rules can run supported commands with the reacting person's permissions. Existing rules keep their sender filters. Reactions from other people on messages authored by the linked account require an explicit rule setting.
- The reaction editor explains which commands are available and previews who can trigger a rule and what it will do.
- Levix Plus Auto Reply supports all chats, exclusions, or selected chats, with a separate group switch. It can reply, react, or stay silent. Existing chat selections carry forward.
- Login, Connection, and Overview are more compact. The account card keeps the current display name when WhatsApp replays older messages.
- Gemini chat history recovers from incompatible thought signatures without deleting the conversation.
