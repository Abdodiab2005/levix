# Levix for Android

Run **Levix** directly on your Android phone as an autonomous background companion — **no VPS, no Termux at runtime, no cloud server, and no subscription fees**.

Levix for Android packages the complete Levix stack into a standalone Android APK:
- **Node.js 24 LTS** compiled for Android Bionic (ARM64 **and** ARMv7)
- **SQLite** datastore powered by Node's built-in `node:sqlite`
- **Baileys v7** WhatsApp protocol engine with local LID mapping
- **AI Agent** with multi-provider support (Gemini, OpenAI, Anthropic)
- **All 71 commands** & group moderation tools
- **Embedded FFmpeg** for native WhatsApp voice notes (`!tts`) and video/image preview thumbnails
- **Local Web Control Panel** accessible only inside the app's built-in WebView; a phone browser cannot open it

---

## Requirements

| Requirement | Specification |
| --- | --- |
| **Architecture** | **ARM64** (`levix-android-arm64.apk` — almost all phones since 2016) or **ARMv7 32-bit** (`levix-android-armv7.apk` — remaining 32-bit-only devices). |
| **Android Version** | **Android 10** or newer (API level 29+; the app targets API 36). |
| **Free Storage** | ~400 MB (APK ~100–110 MB per ABI + unpacked app bundle + SQLite database). |
| **WhatsApp Account** | An active WhatsApp account to link with via pairing code or QR. |

## Updates and support

Open **Settings → About Levix** in the panel to check for an update. An app
installed by Google Play checks with Play and offers a flexible update; you
choose the download and the restart separately. A previously started download
can recover its status when you reopen the panel. A GitHub APK checks official
GitHub release information and opens the release page in your browser.

Official Docs, support, developer and Leviro links open outside the privileged
panel WebView. Rating is optional. **Rate Levix on Google Play** opens the store
listing. Optional in-app review opportunities have a separate switch that is
off by default, a local request interval of at least 120 days, and no rating or
dismissal tracking. Play can choose not to display a review card. GitHub APKs
offer the repository link instead and need no Play account for Free features.

---

## Installation

1. Go to the [Levix Releases](https://github.com/Abdodiab2005/levix/releases) page on GitHub.
2. Download the APK that matches your device:
   - **`levix-android-arm64.apk`** — 64-bit devices (almost all phones since 2016).
   - **`levix-android-armv7.apk`** — 32-bit-only devices.
   - Not sure? Install the [AIDA64](https://play.google.com/store/apps/details?id=com.finalwire.aida64) app or check your phone's specs; if it says `arm64-v8a` / `aarch64` / "64-bit", use the arm64 build.
3. Open the downloaded APK on your device and tap **Install**.
   - If prompted by Android, enable **"Install unknown apps"** for your browser or file manager.
4. Open the **Levix Host** app from your home screen or app drawer.

---

## First-Time Setup & WhatsApp Pairing

### Step 1: Grant Permissions & Start the Host
1. Launch **Levix Host**. The first launch runs a short guided tour over the home screen: it dims the page, highlights one real button at a time and explains it in a card. **Back**, **Next**, **Done** and **Skip** are on the card, so the tour never leaves you stuck. **Show guide again** on the home screen replays it.
2. Tap the big circle (**Start Assistant**).
3. When prompted, grant **Notification** permissions so the host can maintain an ongoing foreground service and keep the bot running while the screen is off.
4. When prompted, tap **Allow** to disable battery optimization for Levix.

The circle becomes a progress state while the engine starts. Once ready, **Connect WhatsApp** opens the secure Connection workflow. Engine readiness and WhatsApp connectivity are shown separately, and the ongoing notification reports the session state.

### Step 2: Set Admin Password
1. Tap **Connect WhatsApp** in the app to open the panel on Connection. Once fully connected, the home action becomes **Open Control Panel**.
2. The initial setup screen will appear (`/setup`). Choose a secure master password for your web control panel and submit.

### Step 3: Link WhatsApp via Pairing Code (Recommended)
Because you are running the bot on a phone, scanning a QR code on the same screen is difficult. Levix provides a direct **Pairing Code** option:
1. In the Web Control Panel, navigate to **Connection**.
2. Select **Pairing Code** (selected by default on Android).
3. Enter your WhatsApp phone number with international country code (e.g. `201012345678` — do **not** include `+`, `-`, or leading `0`).
4. Tap **Request Pairing Code**.
5. An 8-character code will be generated (e.g., `ABCD-1234`).
6. On your phone, open **WhatsApp**:
   - Tap **Settings** (or the three dots menu `⋮`).
   - Tap **Linked Devices**.
   - Tap **Link a Device**.
   - Tap **Link with phone number instead** at the bottom of the screen.
   - Enter the 8-character code displayed in your Levix panel.
7. WhatsApp will complete the handshake. Within a few seconds, the connection status will turn green: **Connected**.

### The home screen

- **Header** — fixed above the scroll with the Levix mark and app name on the left and the language and settings controls on the right in both LTR and RTL. Tap the globe to pick the app language, and the gear to open **Settings** (fingerprint sign-in, auto-start after restart or update, animations, language, theme, and battery protection).
- **Power circle & panel action** — the power circle starts, shows starting progress, and stops the assistant. Below it, the state title, activation steps, guidance, and the full-width primary action (**Open Control Panel**, **Connect WhatsApp**, **Review Terms**, or **Diagnostics**) adapt to engine and WhatsApp state.
- **Status & tools rows** — flat divided rows (no nested cards): **WhatsApp** (opens the read-only connection sheet), **Bot Engine**, **Battery protection** (tapping when restricted opens Android's unrestricted-battery request), **Media Hub**, **Logs** (save & open or share), and **Show guide again** (replays the guided tour).

### Fingerprint sign-in and app lock

Both are off by default and live in **Settings**.

- **Fingerprint sign-in** keeps the panel password encrypted under an Android Keystore key that needs a strong biometric for every use. The stored copy is excluded from backups. Enrolling a new fingerprint invalidates it, and you type the password once to turn it on again.
- **Lock the app** asks for a fingerprint or the phone's screen lock on a cold start and after 30 seconds away. Turning it off takes effect at once.

### Share to Levix

Levix appears in the Android share sheet for photos, videos, audio, files and text. One share takes up to 10 items of at most 64 MiB each, or 16,000 characters of text. The panel then offers the actions that fit what you shared: send now, schedule, post to status, make a sticker, or merge PDFs. Recipients are people and groups.

### UI pattern

Native Android screens follow one fixed pattern with no extra UI dependencies:

- **`LevixHeader`** sits outside the `ScrollView` so it stays fixed, keeps brand-left/actions-right in both LTR and RTL, and absorbs top/horizontal system bar insets.
- **`Widget.Levix.SectionLabel`** titles row groups; **`ListRow`** renders every status, navigation, and switch row (icon tile, title, subtitle, and badge, chevron, or `MaterialSwitch`).
- **`PowerButton`** renders the off, starting, and running host circle; **`ScreenControls`** holds pickers and row binders shared across screens (language picker, battery protection row).
- **`Motion`** gates every native animation on both the in-app **Animations** switch (`UiPrefs.animations`) and Android's `ValueAnimator.areAnimatorsEnabled()`.
- Colors and fonts come only from `res/values` and `res/values-night` so light and dark themes share the same layout.

---

## Keeping Levix Running in the Background

Android manufacturers apply aggressive battery-saving algorithms that kill background processes. To keep Levix connected 24/7 with the screen locked:

### Xiaomi / Redmi / POCO (HyperOS / MIUI)
1. Open **Settings** → **Apps** → **Manage apps** → **Levix**.
2. Enable **Autostart** (or **Background autostart**).
3. Tap **Battery saver** → select **No restrictions**.
4. Open the Android **Recents** screen (app switcher), press and hold the **Levix** card, and tap the **Lock icon** to lock it in memory.

### Samsung Galaxy (One UI)
1. Open **Settings** → **Apps** → **Levix**.
2. Tap **Battery** → select **Unrestricted**.
3. Open **Settings** → **Battery** → **Background usage limits** → **Never sleeping apps** → tap `+` and add **Levix**.

### OnePlus / OPPO / Realme (OxygenOS / ColorOS)
1. Open **Settings** → **Apps** → **App management** → **Levix**.
2. Tap **Battery usage** → enable:
   - **Allow foreground activity**
   - **Allow background activity**
   - **Allow auto-launch**

### Google Pixel / Motorola / LineageOS / Stock Android
1. Open **Settings** → **Apps** → **Levix**.
2. Tap **App battery usage** (or **Battery**) → select **Unrestricted**.

---

## Real-Time Notifications & Offline Handling

Levix includes intelligent network and connection lifecycle handling:

- **Ongoing Foreground Notification**:
  The notification drawer displays the live state of both the host service and WhatsApp:
  - `WhatsApp: Connected`
  - `WhatsApp: ⏳ Reconnecting (code: reason)`
  - `WhatsApp: ⏸️ Paused (No Internet)`
- **Offline Alerts (`levix-alerts`)**:
  If your phone loses Wi-Fi and mobile data or WhatsApp disconnects, Levix posts a high-priority alert. When internet returns, the alert automatically dismisses.
- **Smart Pause & Auto-Reconnect**:
  When you enter airplane mode or lose connectivity, Levix immediately pauses retries instead of burning your 5 retry attempts. As soon as connectivity is restored, Levix resets the retry counter and automatically reconnects within 2 seconds.

---

## Media & Native Audio Transcoding (FFmpeg)

### Media Hub

Open **Media Hub** from the native host screen to browse WhatsApp and WhatsApp Business statuses, photos, videos, voice notes, audio, documents, and stickers. Search, filter, favorite, share, and save copies to user-visible Levix folders. Files show as a grid. Folders are scanned when you press **Refresh**, and the last result opens at once. Storage Insights shows local totals and large files. Only copies saved by Levix can be deleted in the hub.

The header has Back, Refresh, Sort and Storage Insights, in the same places in Arabic and English. The search row below it has source, media-type and filter icons. Tap a choice icon to see its options. Long-press a card to select it; its border covers the whole preview. The selection bar keeps Save, Share, and Delete as icons, with Select all, Favorite, sticker actions, and Clear selection in the three-dot menu.

**Favorites** is a category of its own. Favoriting a status copies it into Levix's private storage, because a status expires after 24 hours. Favoriting any other file only marks it. Removing a status copy whose original is gone asks first. Uninstalling Levix deletes the copies.

The hub asks for media permission when you open it, after an explanation. Android 14's selected-media permission shows only the items you selected; you can select more or allow full access in system settings. Hidden `.Statuses` folders and some documents may not appear in MediaStore. In that case, use **Enable status access** to grant read-only access to the WhatsApp Media folder through Android's folder picker. Levix remembers the grant and asks again only if access is removed. Media Hub never uploads files, names, thumbnails, or folder details.

Levix bundles a native build of **FFmpeg** (`libffmpeg.so` — ARM64 or ARMv7, matching the APK) inside the APK, compiled from source with NDK r29 so it is safe on 16 KB-page devices.
- **Voice Notes (`!tts`)**: The Text-to-Speech command automatically transcodes Google TTS MP3 audio into true WhatsApp PTT voice notes (`audio/ogg; codecs=opus`).
- **Media Previews**: Video and picture thumbnails (`jpegThumbnail`) are generated locally on the phone before sending, ensuring crisp previews in chat bubbles and quotes.
- **Stickers**: The WebP encode, animation and muxing that Sticker Studio needs (see below).
- No external packages or Termux setup are required.

---

## Sticker Studio

Sticker Studio is the panel's sticker screen. It is reached from the native side rather than opened by hand, because the panel runs in a WebView with no file picker of its own and no way to reach a `content://` URI belonging to the Media Hub.

### The two actions in the Media Hub

Any single item in **Media Hub** can be turned into a sticker, in two places:

- the **viewer**, on the action row under the picture — hidden for items with no sticker form;
- the **selection bar’s three-dot menu**, on **Make sticker** — offered only when exactly one stickerable file is selected, since Sticker Studio takes one file at a time.

The label follows the file:

| Label | When | What the panel does |
| --- | --- | --- |
| **Make sticker** | an image, GIF or video | opens the converter: trim, frame, and re-encode to WebP |
| **Add to stickers** | a WhatsApp sticker (`.webp`) | keeps the file as it is and only adds it to your library |

Voice notes, audio and documents get no action at all — they have no sticker form, so nothing is shown rather than something that would always refuse.

Tapping either one opens the panel on its Sticker Studio screen. Nothing is read on the phone at that moment: the app records the URI it already has permission to read, and the panel picks it up from there. If the file is over the cap, or Android never reported its size, you get a message instead of a screen.

### Source and export transfers

The Media Hub offers files up to 16 MB, mirroring Sticker Studio's server upload limit (`src/stickers/limits.cjs`, `UPLOAD_MAX_BYTES`). It still rejects items with unknown size before opening the panel. This is an offer rule, not a WebView bridge limit: Android streams the selected `content://` URI to Node over the local unix socket, and Node enforces the upload limit again while reading. The panel receives a short-lived token and a loopback preview URL. A preview GET opens the URI as a stream in `shouldInterceptRequest`; no source file is copied into the bridge.

### Sticker Studio host methods

| Method | What it does |
| --- | --- |
| `takePendingSticker()` | One-shot Media Hub hand-off; returns `intent`, `token`, `url`, `name`, `mime`, and `size`, with no bytes |
| `pickStickerSource(callId)` | Opens Android's image/video picker, then returns source metadata through `window.__levixHostDone` |
| `uploadSource(callId, token, fileName, maxBytes)` | Streams the selected URI to the local Sticker Studio upload route |
| `exportFile(callId, action, path, method, jsonBody, fileName, mime)` | Streams an export from Node to the share cache or Downloads/Levix |
| `cancel(callId)` | Closes an active transfer and returns a cancelled result |
| `pickFile(callId)` | Opens an openable document and returns a source token and metadata |
| `uploadBackup(callId, token, maxBytes)` | Streams the picked document to `POST /dashboard/api/backup/restore/uploads` with exact length |
| `saveBackup(callId, token, fileName)` | Opens Create Document and streams `GET /dashboard/api/backup/exports/<64 lowercase hex>` to it |

The asynchronous methods acknowledge immediately and deliver small JSON through `window.__levixHostDone(callId, result)`. Tokens expire after one hour; the activity keeps at most eight and clears them when it closes. Share files are written to `cache/shared/` and swept after 24 hours. Save writes a pending MediaStore Downloads row and publishes it only after the stream finishes. Both export destinations enforce the Sticker Studio MIME allowlist and sanitize the file name.

Backup bytes never enter JavaScript. Backup upload reports progress through
`window.__levixHostProgress(callId, bytes, total)` and requires a known size up
to 16 GiB. Backup save uses Android's document picker; cancellation or transfer
failure deletes a created partial document where the provider permits it.

The ordinary `request()` bridge still carries other panel POST bodies; the small settings JSON export still uses `saveExportFile()`.
Re-editing a sticker from the library creates its upload on the server, so its preview Blob is never posted through the bridge.

### The FFmpeg components this needs

`android/scripts/build-ffmpeg-android.sh` builds **libwebp 1.6.0** (with a pinned SHA-256) and adds these components:

| Kind | Components | Why |
| --- | --- | --- |
| libraries | `libwebp` + `libwebpmux` + `libsharpyuv` | WebP encode/decode, animation, and muxing; libwebp's own sharp/colour-space helpers |
| encoders | `libwebp`, `libwebp_anim`, `rawvideo` | still stickers, animated stickers, and raw frames |
| demuxers | `rawvideo`, `image_gif_pipe` | reading GIF frames to animate them |
| muxers | `webp`, `rawvideo` | writing a `.webp` container |

Static and PIC, `CC`/`AR`/`RANLIB` supplied by the cross toolchain, so the result stays position-independent and safe on 16 KB-page devices. The ARM64 binary grows by roughly 5% against the build without it.

The filters FFmpeg already enables at defaults are what the studio's own pipeline needs — `pad`, `fps`, `scale`, `crop`, `trim`, `transpose`, `split`, `colorkey`, `overlay`, `palettegen`, `paletteuse` — so nothing was added or removed there.

---

## Data Management & Backups

All state is stored in your device's private app storage:
```text
/data/data/net.leviro.levix/files/data/
├── levix.db           # SQLite database (settings, auth creds, notes, schedules)
├── levix.key          # Key for sealed API keys and WhatsApp session data
├── logs/              # Bot activity logs
└── memory/            # AI long-term memory markdown files
```

### Backing Up Your Data
- **Settings → Backup (recommended)**: create an encrypted `.levixbak` file with
  a password of at least 12 characters, then save it with Android's save picker
  (Download, Drive or any document provider you choose). It holds bot settings,
  command setup, API keys, the AI persona, conversations, memory, schedules,
  group data, roles and stickers. It never holds the WhatsApp pairing, the panel
  password, the recovery email, `levix.key` or Android preferences. To restore,
  open the file with the Android picker, enter its password, review what the
  restore adds or replaces, confirm, and link the same WhatsApp account by hand.
  Settings, API keys and a persona the backup does not hold keep their values.
  Levix never uploads a backup anywhere. See [SETUP.md](SETUP.md#back-up-and-restore).
- **Via Root / File Manager** (full copy, including the WhatsApp session):
  Copy the whole `/data/data/net.leviro.levix/files/data/` folder to private storage.
  `levix.db` alone cannot restore API keys or the WhatsApp session: both are
  sealed with `levix.key` in the same folder. Anyone holding both files can
  read those secrets, so keep the copy private.

---

## Upgrading

To update Levix to a newer version:
1. Download the new APK from [Releases](https://github.com/Abdodiab2005/levix/releases) — `levix-android-arm64.apk` or `levix-android-armv7.apk`, whichever you installed before.
2. Install it directly over the existing app.
3. Your database, WhatsApp pairing, settings, and passwords will remain completely intact.
4. On first launch after updating, Levix automatically detects the version upgrade and refreshes the application bundle in the background.

---

## Building the APK from Source

If you prefer to compile Levix Host from source:

### 1. Prerequisites
- **JDK 17** & **Android SDK 36** (`$ANDROID_HOME` configured). The Gradle wrapper (Gradle 9.6.1, checked by sha256) and the Android Gradle Plugin 9.5.3, which compiles Kotlin itself, are fetched on the first build.
- **Node.js 24** on your development machine (the version in `.node-version`)
- Tools: `zip`, `unzip`, `rsync`, `curl`, `python3`, `make` and `pkg-config` (for building FFmpeg). `dpkg-deb` is needed only for `--build-archive`, not for a default build. `--update-pins` needs `curl` and `python3`.

### 2. Fetch the Embedded Node.js Runtimes (ARM64 + ARMv7)
Download and unpack the Node.js 24 binaries for Android and build FFmpeg for each ABI (the first run downloads NDK r29 unless `$ANDROID_HOME/ndk/29.0.14206865` exists):
```bash
android/scripts/fetch-node-android.sh                 # both ABIs
android/scripts/fetch-node-android.sh arm64-v8a       # one ABI only
```
The runtime comes from `levix-node-runtime-24.24.0-android.tar.xz`, a release asset pinned by sha256 in `android/scripts/node-runtime.lock`. The script downloads that one file, checks its sha256 and size, then extracts the ABI through `node-runtime-archive.py`, which checks `MANIFEST.json`: schema 1, Node 24, the package rows in `termux-packages.lock` (package, version, sha256, url), every file sha256, and every symlink target. It never contacts Termux and never falls back to another Node.

The script verifies every 64-bit ELF is safe on 16 KB-page devices — 16 KB aligned, RELRO not sharing a page with writable data, built with NDK r28+ — as Google Play requires for apps targeting API 35+, and fails the build otherwise.

Each staged runtime is stamped (`~/.cache/levix-android/node-runtime/<abi>/.levix-stamp`) with the sha256 prefixes of `build-ffmpeg-android.sh`, `fetch-node-android.sh`, `termux-packages.lock`, `node-runtime.lock` and `node-runtime-archive.py`. Gradle recomputes the stamp and refuses to package a runtime staged from older recipes or pins, one whose `libffmpeg.so` lacks the `libwebp`/`libwebp_anim` sticker encoders, or one whose `libnode.so` is not the Node version in the lock, and prints the command that refreshes it (`LEVIX_ANDROID_ABIS=<abi> bash android/scripts/fetch-node-android.sh`). Re-run the script whenever a recipe or a lock changes; Gradle will not run it for you.

#### Rebuilding the runtime archive

Maintainers refresh the deb pins with `bash android/scripts/fetch-node-android.sh --update-pins` while Termux still serves Node 24, then build the archive with `bash android/scripts/fetch-node-android.sh --build-archive`. Publishing the new release asset needs the owner's approval; after it is published, put its file name, sha256, size and URL in `android/scripts/node-runtime.lock`. The archive build is deterministic, so a rebuild from the same pinned debs gives the same sha256 with the same Python and liblzma. Every file is checked against the manifest either way.

A default build uses the cached copy when its sha256 matches `node-runtime.lock`, and otherwise downloads the release asset. If that download fails it prints the URL and stops. It never rebuilds the archive by itself. Maintainers rebuild with `bash android/scripts/fetch-node-android.sh --build-archive`. The recovery order for them is: the release asset; any cached copy with the pinned sha256; that rebuild from the pinned debs; otherwise an owner decision, because Termux may stop shipping Node 24.

### 3. Build the APKs
Run Gradle to assemble one APK per ABI:
```bash
cd android
./gradlew :app:assembleDebug
```
> The Gradle `stageLevixApp` task automatically runs `npm run build:frontend` to compile the React dashboard into `public/dashboard`, stages the production server bundle into `levix-app.zip`, and embeds it inside the APK assets. Staging fails rather than packaging an APK whose panel would render unstyled: it checks that `public/dashboard/index.html` exists, links a stylesheet, and that every asset it references is present both on disk and inside `levix-app.zip`.

The archive holds production dependencies only. They are installed from `package-lock.json` into a separate directory, checked by `check-stage-deps.mjs`, and written by `zip-tree.mjs` as a byte-reproducible zip. `node scripts/size-report.mjs <apk|aab>` prints the component sizes, and CI adds that table to each run's summary.

> The panel's CSS is built for the system WebView, which on the 32-bit (`armeabi-v7a`) devices the APK supports is far behind current desktop browsers. `frontend/vite.config.ts` flattens Tailwind's `@layer` blocks — a WebView without cascade layers (pre-Chrome 99) drops them wholesale and renders the panel with no styling at all — and downlevels `oklch()` through Lightning CSS.

> It also re-states Tailwind's `translate`/`rotate`/`scale` utilities as `transform` behind `@supports not (translate: 0px)`. Those standalone properties need Chrome 104, and a WebView that drops them leaves the mobile sidebar parked over the page (its `-translate-x-full` never moves it off-screen), the settings toggles stuck showing "off", and the RTL icon flips dead. The build fails rather than emit a transform it cannot downlevel, so a Tailwind upgrade that uses a new shape is caught here instead of on someone's phone.

Outputs land in `android/app/build/outputs/apk/<buildType>/` as `levix-android-arm64.apk` and `levix-android-armv7.apk`.

### 4. Install onto Device
```bash
adb install -r app/build/outputs/apk/debug/levix-android-arm64.apk
```

### 5. Build an AAB locally
The Google Play bundle is built, signed and uploaded only by the private levix-plus repository, which ships the combined Free + Plus app. This repository has no Play bundle task.

`./gradlew :app:bundleRelease` still builds an AAB for local inspection or size checks. It is signed with the debug key unless the `LEVIX_KEYSTORE_*` variables are set, and such a bundle must never be uploaded to Play.

---

## Sending Feedback & Reaching the Developer

Levix has no support desk, and nothing about your installation is reported
automatically. When something is wrong — or right — the panel is where you say so:

1. Tap **Open Control Panel** in the app.
2. Go to **Settings → Feedback**.
3. Pick what it is about (a bug, an idea, a question, or how it is going), write
   the message, and press **Send**.

The message goes to the developer directly. What travels with it: your text, the
topic, an optional 1–5 rating, an optional way to reach you, one optional file
you attach yourself (a screenshot or a log, up to 20 MB), and the Levix version
and platform so a bug report says which build it came from. Nothing from
WhatsApp is attached — no message, chat, contact, credential or key — and nothing
is sent until you press Send. The same form is on the web at
[levix.leviro.net/feedback](https://levix.leviro.net/feedback) if the host will
not start at all.

Leave the contact field empty and nothing you send names you; fill it in if you
want an answer. For a bug you would rather see tracked in public with logs
attached, open a [GitHub issue](https://github.com/Abdodiab2005/levix/issues)
and use **Diagnostics → Share logs** in the app to attach the host log.

---

## Troubleshooting & FAQ

#### Why did WhatsApp show "Couldn't link device" when using a pairing code?
Make sure you enter your phone number with the international country code and without leading zeroes or symbols (e.g. `2010XXXXXXXX` for Egypt, `1XXXXXXXXXX` for USA). Do **not** enter `010...` or `+20...`.

#### Why does the Web Control Panel say "Connection Refused"?
Make sure the host service is running. Open the Levix Host app and verify the Bot Engine card shows that the engine is operational. If it is stopped, tap the big circle (**Start Assistant**).

#### Can I access the Web Control Panel from my PC on the same Wi-Fi?
No. The Android panel listens on a private socket file, not a TCP port. By
design, it is reachable only inside the Levix app; other devices and other
apps cannot reach it.

#### Does Levix work on 32-bit (armv7) phones?
Yes — install **`levix-android-armv7.apk`**. (Most phones from 2016 onward are 64-bit and should use `levix-android-arm64.apk` instead; the 64-bit build is the one Google Play serves by default.)

#### How do I report a bug or ask for a feature?
**Settings → Feedback** in the control panel — see "Sending Feedback & Reaching
the Developer" above. It reaches the developer directly, and the app version and
platform travel with it so nothing has to be guessed.

#### Will Levix drain my battery?
Levix is optimized to idle at negligible CPU usage (~0.1% - 0.5% CPU when no messages are being processed). RAM usage typically hovers around 90–140 MB.
