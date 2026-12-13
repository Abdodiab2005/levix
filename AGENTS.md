# AGENTS.md

This file provides guidance to AI coding agents (and human contributors)
working with code in this repository.

## Project Overview

**Levix** — a self-hosted personal WhatsApp bot built with Node.js and
**Baileys v7**: a 70-command system, group moderation, an AI agent whose
provider (Google Gemini / OpenAI-compatible / Anthropic) is selected in the
panel with its own endpoint, API key and model, scheduled messages, and a web
control panel that changes almost all of it live. The database is the source of
truth and the panel is how you edit it: there is no `.env`, no config file, and
nothing to install beside Node.

The name ("Levix") and the credit ("built by Abdelrhman Diab, Leviro") are
**not** settings. `src/config/brand.cjs` holds what the UI renders (name,
tagline, credit, repo) and is frozen. The AI's product-identity block is a
separate, code-owned module — `src/config/ai-identity.cjs` — prepended to the
system instruction above the editable persona on every request, so no prompt
edit and no message from a user can make the bot claim a different name or
author. Nothing imports that module except the AI: no route, no template, no
setting, and no dashboard field. It is not secret (this is an open-source
project); it is simply not operator-configurable.

## Levix v6 planning and stable v5.2.x maintenance

The active development proposal is [docs/plans/v6/README.md](docs/plans/v6/README.md). The complete previous execution plans and evidence are retained in [the pre-cleanup Git snapshot](https://github.com/Abdodiab2005/levix/tree/e2cbae1b8b060295fb0c063892dba9f3c79c6dce/docs/plans); retained v5 contract files remain reference material. v5.2.x is the stable maintenance line. The v6 plan does not describe shipped behavior and does not authorize implementation, merging, publishing or a version change. Read the current roadmap and applicable contracts before v6 work.

- **Dependency-first phases.** Begin with A0 read-only audit, design debate and feasibility plan. Obtain explicit owner approval for implementation; subsequent phases and release actions follow the owner's stated authorization. Each work package records files, migrations, tests, threats, privacy impact and rollback. Preserve historical evidence and all existing stable invariants.
- **Node.js 24 for every official build.** `.node-version` pins the desktop
  patch (v24.22.2 on 2026-10-30) for CI, the release jobs, the SEA executables
  (they embed the Node that builds them) and the Docker image (`ARG
  NODE_VERSION`); `tests/node-version-policy.test.mjs` keeps them equal. Android
  `libnode.so` comes from the pinned release archive built from the Termux
  debs in `android/scripts/termux-packages.lock` (24.22.1);
  `fetch-node-android.sh --update-pins` refuses a `nodejs-lts` that is not
  Node 24, and Gradle refuses a staged `libnode.so` that is not the pinned
  version. No component moves to
  Node 26 (ADR-001). `package.json` declares `engines` `>=24 <25`. A self-hosted
  user may run Node 25, 26 or later: the CLI and the installer print a warning
  that the version is not officially supported and support is best effort, then
  continue. Below 24 the CLI refuses to start.
- **Public core, private Plus.** This repository stays MIT, complete, and builds
  and passes its tests with no private code or credential. `levix-plus` code,
  keys and build output never enter this repository or its public artifacts
  (ADR-002). No required Levix Cloud and no downloaded executable code (ADR-003).
- **Plus interoperability.** Whenever a phase changes a shared contract
  (`src/extensions/`) or a build pipeline (`android/scripts/`,
  `scripts/scan-public-artifacts.mjs`, Android Gradle staging), run the Plus
  interoperability suite against the candidate Core with `LEVIX_CORE_DIR` set;
  without that variable its Core interop tests silently skip.
- **Languages.** Phase 03 adds `ar`, `en`, `pt-BR`, `es-419` as bot reply choices,
  with UI, bot reply and AI reply language as three separate settings (ADR-004).
  Shipped in Phase 03: every user-facing bot string uses `t()` and the catalog
  in `i18n/`; the AI uses `ai_reply_language`, which follows `bot_language` by
  default. ChatGPT is the approved translation reviewer (Q-19).
- **Replies stay in the source chat by default.** No v5 feature may send a
  group's or a private chat's content to another chat unless the backend has
  checked that destination for the real sender (ADR-007). If that check fails,
  fail closed; never fall back to a group.
- **AI tools keep `aiToolAuth.cjs`.** Every new tool with a side effect or a
  media upload declares `access` (gotcha 28). Retrieved docs, web pages and
  messages are data, not instructions.
- **Terms consent (Phase 04, approved 2026-11-02).** The gate belongs inside
  `WhatsAppSession` at the top of `#open()`, because the retry timer calls
  `#open()` directly (ADR-006). A gate on a route or on `start()` alone is
  incomplete. Consent belongs to the installation (ADR-020): ask again on first
  install, on a Terms or Privacy change, and on every new app version (the
  release identity in `src/config/release.cjs`; an Android `versionCode` bump
  counts); never because of unlink, relink, another account, a reconnect, a
  restart or a password reset. A connected socket stays up when the Terms
  change; the next `#open()` asks (Q-05). The record (`legal:acceptance`) stays local: never
  uploaded, never in settings export or a backup. Headless accepts with
  `levix terms` or the provisioning command; no start flag or environment
  variable may accept. Remote Terms need a valid Ed25519 signature and render as
  plain text; the bundled copy is the offline fallback (ADR-019).
- **Compatibility.** v4.9.x installs must upgrade in place: append-only
  migrations, pairing credentials and `levix.key` untouched. No v5 migration
  runs until Levix holds the single-instance lock and has written a backup that
  passes verification (Phase 02, with concurrency and failure tests). Android
  ARM64 and ARMv7, desktop SEA, npm, Docker and headless keep working.
- **Permissions never widen silently.** Command permission fixes (Phase 05) come
  from a before-and-after matrix of every command. No change may widen anyone's
  access without the owner's explicit approval.
- **Evidence.** Test results are `PASS`, `FAIL`, `NOT RUN` or `BLOCKED`, each
  with the command, platform, commit and date. Never report a test, a size or a
  PR that did not happen. Google Play download or update sizes come only from
  Play Console or `bundletool`.
- **No live side effects.** Automated tests use no real WhatsApp number,
  recovery email, purchase, feedback or crash upload, and call no production
  endpoint. Use fakes and isolated data directories. Manual device QA may pair a
  dedicated test account only with the owner's authorization.
- **No automatic release.** Never push to `main`, merge, tag, publish a GitHub
  release, or upload to Google Play without the owner's explicit approval.
- **Workflow actions are pinned.** Every third-party `uses:` names a full
  commit SHA followed by its `# vX.Y.Z` comment, which Dependabot updates, and
  every `actions/checkout` sets `persist-credentials: false`. A moved tag
  cannot change the code a release job runs with its secrets
  (`tests/workflow-pinning.test.mjs`).
- **Delegated implementers** (AI coding agents working under an orchestrator)
  change only the files their brief names and do not run tests or builds; the
  orchestrator runs every gate and reviews every diff.

## Technology Stack

- **Core**: Node.js 24 with ES Modules (`"type": "module"`); a newer major
  starts with an unsupported-version warning
- **WhatsApp**: `@whiskeysockets/baileys@7.2.1` (ESM), on `libsignal@7` and
  the Rust/WebAssembly `baileys-core`
- **Database**: SQLite through **`node:sqlite`** — Node's own module, so the
  datastore costs zero dependencies and there is no server to install
- **AI**: `@google/genai` (the Gemini path), plus hand-rolled `fetch` clients
  for the OpenAI-compatible and Anthropic providers — the provider is the
  `ai_provider` panel setting; every provider has endpoint/key/model settings,
  and the default chat model is `gemini-3.7-flash`
- **Web Server**: Express.js (the control panel)
- **Logging**: Pino with pino-pretty
- **Scheduling**: `node-cron`

There is **no `.env` file, no config file and no external database**. See
"Configuration" below.

## Important: Mixed Module System

This codebase uses **both ESM and CommonJS**:
- **ESM**: `src/index.js`, `src/core/`, `src/handlers/`, `src/middleware/`, `src/routes/`, ESM utilities (`*.esm.js`)
- **CommonJS**: `app.cjs`, `scheduler.cjs`, `src/commands/`, most `src/utils/`, `src/db/store.cjs`

When importing:
- ESM files: Use `import` syntax
- CommonJS files in ESM context: Use `createRequire` pattern (see `src/index.js:14`)
- Never mix module systems without proper bridging

## Commands to Run

### Local tooling and downloads

Use installed local tools and existing local caches. Ask the owner before
downloading dependencies, tools, runtimes, artifacts, models or other files.
Do not let a build or validation command download them implicitly.
The owner has authorized dependency downloads on GitHub-hosted CI runners;
workstation verification must remain offline.

### Development
```bash
npm run build:frontend # compile React dashboard to public/dashboard
npm run lint           # run Biome linter across the project
npm run format         # format code with Biome
npm start              # node bin/levix.js — data lands in ./data
npm run dev            # same, under nodemon
npm test               # the whole suite (tests/run.mjs)
npm run i18n:build     # regenerate committed files from i18n/ (scripts/i18n.mjs)
npm run i18n:check     # validate i18n/ and fail if a generated file was edited by hand

node bin/levix.js headless         # the bot with no panel and no open port
node bin/levix.js where            # print the data directory
node bin/levix.js reset-password   # forget the panel password (WhatsApp link and recovery email untouched)
sudo node bin/levix.js domain bot.example.com   # reverse proxy + HTTPS
```

### Validating a distribution
```bash
npm run validate:tarball   # pack, install into a clean prefix, boot it
npm run validate:sea       # build the executable, run it with no source tree
npm run validate:docker    # build, start, claim, restart, upgrade the volume
```
These exercise the built artifact, not the checkout — that is the point of
them. CI runs all three and gates a release on the result.

### Database Inspection
```bash
# The database is one file inside the data directory
sqlite3 "$(node bin/levix.js where)/levix.db" ".tables"

# LID mappings (Baileys v7 feature)
sqlite3 "$(node bin/levix.js where)/levix.db" "SELECT * FROM lid_mapping LIMIT 10;"

# What the dashboard has saved
sqlite3 "$(node bin/levix.js where)/levix.db" "SELECT key, value FROM bot_settings;"
```

### Packaging
```bash
npm run build:sea     # single executable in build/ (needs esbuild + postject)
docker compose up -d  # container, data in the levix-data volume
```
See `PACKAGING.md`.

### Server Access
The control panel is the only surface and it is always on.

- Control panel: `http://localhost:3001/` — port is a setting in the database
- First run: `/setup` chooses the password (from another machine it also wants
  the setup code printed in the terminal)
- QR pairing: `/qr`, behind the login, same for the socket.io channel that
  pushes QR refreshes
- Dashboard API: `http://localhost:3001/dashboard/api/*` — behind the session
- Feedback: `POST /dashboard/api/feedback` — talks to a Levix-operated server
  only when the operator presses Send. Point `LEVIX_FEEDBACK_URL` elsewhere to
  test it without reaching production.
- Recovery email: contract v2 with `https://levix.leviro.net/api/recovery-email`
  (`src/panel/recovery-email.cjs`). `{ kind: "verify", to, lang }` makes the
  relay create and email a code and answer a verification id; `{ kind:
  "confirm", verification, code }` checks the operator's guess there (five per
  code) and answers a token bound to the address, sealed with it in
  `auth:recovery-email`; `{ kind: "reset", to, code, token, lang }` is refused
  without that token. Binding an address asks for the panel password.
  `LEVIX_RECOVERY_URL` overrides the URL in tests. The relay keeps only keyed
  hashes, never the address or a code in readable form.

## Architecture

### Directory Structure
```
bin/levix.js          # the `levix` command (start · where · reset-password)
app.cjs               # the control panel's HTTP surface
scheduler.cjs         # cron + one-off scheduled messages
src/
├── commands/          # Command handlers (CommonJS)
│   ├── *.cjs         # Top-level commands (gemini, ping, etc.)
│   └── group/        # Group sub-commands (kick, promote, etc.)
├── config/           # Configuration
│   ├── paths.cjs     # THE data directory + the read-only asset root
│   ├── secrets.cjs   # generated session key · password hash · sealed recovery email · setup code
│   ├── settings.cjs  # every operator-changeable value: database -> default
│   ├── vault.cjs     # AES-256-GCM sealing for API keys and auth blobs
│   ├── defaults.cjs  # shipped command permissions + prefix (was config.json)
│   ├── available-models.json # offline model discovery fallback
│   ├── modelCapabilities.cjs # model capability normalization
│   ├── runtime-config.cjs # defaults.cjs + dashboard overrides
│   ├── brand.cjs     # name + credit for the UI (FROZEN, public)
│   ├── brand.esm.js  # ESM face of brand.cjs
│   ├── ai-identity.cjs # product identity for the MODEL only (code-owned,
│   │                 # not a setting, not reachable from any route or view)
│   ├── ai-persona.md # the editable AI system prompt (a TEMPLATE — the live
│   │                 # copy lives in the data directory)
│   ├── constants.js  # build-time constants (retries, cache TTLs)
│   └── baileys.config.js # Baileys socket configuration (ESM)
├── db/               # The database
│   ├── db.cjs        # opens levix.db, schema + migrations, statement cache
│   ├── store.cjs     # every query, synchronous
│   └── store.esm.js  # ESM face of store.cjs (lifecycle)
├── core/             # Core WhatsApp functionality (ESM)
│   ├── socket.js     # WhatsApp socket creation
│   ├── events.js     # Event listener setup
│   ├── session.js    # THE session state machine: start/stop/logout, retries
│   ├── proxy.js      # the optional outbound proxy — WhatsApp traffic only
│   └── connection.js # classifyDisconnect() + what happens once open
├── handlers/         # Message routing (ESM)
│   ├── message.handler.js  # Main message router
│   ├── command.handler.js  # Command dispatcher + loader
│   └── group.handler.js    # Group events (join/leave)
├── messaging/        # parse, render, route, health (CommonJS)
│   ├── parser.cjs    # Command Engine v2, with v1 behind command_parser
│   ├── message.cjs   # canonical message envelope, escape, watermark hook
│   ├── router.cjs    # Reply Router: same chat unless a destination is allowed
│   ├── identity.cjs  # linked-account JIDs from creds, never from a typed number
│   └── health.cjs    # pure ok/degraded/down/unknown report
├── middleware/       # Message filtering (ESM)
│   ├── antispam.middleware.js
│   ├── blacklist.middleware.js
│   ├── permissions.middleware.js
│   └── forward-tracking.middleware.js
├── routes/
│   ├── dashboard.api.esm.js # everything the control panel reads/writes
│   ├── stickers.api.esm.js  # Sticker Studio library, packs, upload, and jobs
│   └── reactions.api.esm.js # reaction rule management over src/automation/manage.js
├── panel/            # login throttling, session epochs, bounded session store
│   ├── feedback.cjs  # validates + forwards Settings → Feedback to the developer
│   ├── one-time-code.cjs # hashed 6-digit code, attempts, and the send throttle
│   ├── password-reset.cjs # WhatsApp and email reset; one pending code for both
│   └── recovery-email.cjs # sealed recovery address and the mail relay
├── diagnostics/      # opt-in feedback diagnostics + local crash reports
│   ├── sanitize.cjs  # the one redaction pass (JIDs, numbers, tokens, paths)
│   ├── device.cjs    # the diagnostics allowlist the preview and the send share
│   └── crashReports.cjs # <data>/crash-reports: store, preview, send, delete
├── services/         # External services
│   ├── autoDelete.cjs # Keyword auto-delete: match, revoke / delete-for-me, keepCopy
│   ├── aiAgent.cjs   # The Gemini agent loop + provider dispatch (tools, memory, live status)
│   ├── aiProviders.cjs # The openai/anthropic loops over their own wire formats
│   ├── aiTools.cjs   # The tools the agent can call
│   ├── aiDocs.cjs    # bounded search/open over the versioned public docs index
│   ├── aiImage.cjs   # dedicated Gemini image bytes, shared by !generate and the image tool
│   ├── aiMedia.cjs   # byte checks and per-sender rate/concurrency/deadline limits
│   ├── aiToolAuth.cjs # who a tool call acts for, and whether they may
│   ├── llmDiscovery.cjs # live, credential-scoped model discovery
│   └── modelRegistry.cjs # model catalog and capability lookup
├── i18n/
│   └── catalog.generated.cjs # generated Node catalog (scripts/i18n.mjs)
└── utils/            # Utility functions (Mixed)
    ├── memory.cjs    # Long-term memory as Markdown files
    ├── statusMessage.cjs # One message per command, edited in place
    ├── i18n.cjs      # t(), tr(en, ar), and the per-message reply language
    ├── textDecode.cjs    # charset / entity / mojibake decoding
    ├── messageContent.cjs # unwrap visible text/media from Baileys envelopes
    ├── geminiMedia.cjs # WhatsApp media -> Gemini: bare MIME types, in-memory
    │                 # download, Files API upload (MIME in `config`, no temp
    │                 # file), inline when the endpoint has no Files API
    ├── providerUrl.cjs # provider URL validation + DNS-pinned fetch
    ├── logger.cjs    # Pino (worker transports, or in-process when packaged)
    ├── storage.cjs   # Sync storage API (CommonJS) — re-exports src/db/store.cjs
    ├── storage.esm.js # Same API for ESM callers
    ├── storage-hub.*  # AI conversation history (async signatures)
    └── normalizeJid.esm.js # JID/LID utilities
```

Outside `src/`:

```
frontend/         # React 19 + Vite + TypeScript dashboard SPA. Locale rule: frontend/src/i18n/locale.ts.
                  # UI primitives live in frontend/src/components/ui/ — see "Design system — STRICT RULES"
public/           # Static assets (socket.io.min.js, qrcode.min.js) and public/dashboard/ (built SPA)
public/brand/     # Generated logo and branding files (committed)
android/          # Android companion app (Kotlin, Gradle, embedded Node 24 ARM64 + ARMv7, FFmpeg; API 36, per-ABI APKs + Play AAB)
deploy/           # install.sh · levix.service · nginx/ (reference config)
docs/TRANSLATING.md # how to edit i18n/ and review translations
i18n/             # Canonical UI strings. Edit the JSON, then npm run i18n:build.
                  # Generated files are committed and must not be edited by hand.
scripts/          # build-brand-assets.mjs · build-sea.mjs · i18n.mjs · release installer
Dockerfile · docker-compose.yml
data/             # Created at runtime, gitignored (or ~/.levix)
```

### Startup

Two shapes, one core. The difference is which bootstrap runs, not a flag
threaded through the codebase:

```
levix                                levix headless
  bootstrapCore({ autoStart: false })  bootstrapCore({ autoStart: true })
  bootstrapPanel()
  maybe open a browser
```

**Starting the process does not start WhatsApp on a new install.** In panel
mode an unlinked session sits `idle` until somebody presses Start on the
Connection screen; an install that finished linking resumes its saved session on
boot (`sessionStartupPolicy`, reason `resume-paired`). Headless has no screen
and nobody to press anything, so it asks for `autoStart`. That one option is the
entire difference — there is no `if (headless)` in `src/core/`.

"Finished linking" is decided in one place, `src/utils/linkedCreds.cjs`: a
`me.id` plus either `registered !== false` or the `account` identity. Never test
`registered` alone: Baileys sets it only in the pairing-code flow, so a QR-linked
install keeps `registered: false` for good.

- `src/cli.js` — the command line. Every branch imports only what it needs, so
  `where` never opens a database and `reset-password` never starts WhatsApp.
  Password reset and domain setup take the instance lock when free; with a
  running bot they only write when the database already has this build's schema.
  `bin/levix.js` is a two-line wrapper, and the packaged executable bundles the
  same file.
- `src/bootstrap/core.js` — lock, database, commands, the session manager,
  the scheduler. It *builds* the WhatsApp session; it only *starts* it when
  asked.
  `levix.lock.db` holds a SQLite exclusive lock for the process lifetime, so
  a crash releases it without a pid check. `levix.lock` is a pid hint for the
  contention message only. A sudo CLI command requires an existing real data
  directory, accesses its database and lock as that directory's owner, and
  runs web server setup as root.
- `src/bootstrap/panel.js` — Express, sessions, socket.io, routes, listen.
  Requiring `app.cjs` is what *constructs* the panel, so it happens here and
  nowhere else; headless never imports this file.
- `src/bootstrap/events.cjs` — the hub the bot reports into. The session
  manager emits into it; the panel forwards everything to socket.io and
  headless prints the lines a person waiting at a terminal cares about. The hub
  is one-way: nothing that listens can emit back into the bot, which is what
  keeps a browser attaching or leaving from touching the connection.

### The WhatsApp session (`src/core/session.js`)

One backend-owned state machine, and the only thing in the codebase allowed to
create or destroy a Baileys socket. The panel *displays* it and asks it to
change; socket.io clients opening, closing or refreshing have no effect on it.

```
idle -> starting -> waiting_for_qr -> linking -> connected
                                                    |
                     reconnecting <-----------------+
                          |
   disconnected · retry_exhausted · logged_out · error
```

| state | meaning |
| --- | --- |
| `idle` | nothing running. Panel mode boots here. |
| `starting` | a socket is being created right now. |
| `waiting_for_qr` | unpaired: a code is out, waiting for a phone. |
| `linking` | the code was scanned; WhatsApp wants the socket remade. |
| `connected` | open. |
| `reconnecting` | recoverable close; a retry is scheduled. |
| `disconnected` | closed, not retrying, startable by hand. |
| `retry_exhausted` | the schedule ran out. Levix keeps running. |
| `logged_out` | WhatsApp dropped the pairing; credentials were cleared. |
| `error` | creating the socket threw. |

**Reconnect policy — staged linear backoff, not exponential.** Attempt N waits
`N * 5s`: **5, 10, 15, 20, 25**, then stop (`RETRY_SCHEDULE_MS` in
`src/config/constants.js`). The counter resets to zero on every `open`. Exactly
one retry timer exists at a time, and it is deliberately **not** `unref`ed —
once the WhatsApp socket is gone a headless Levix has nothing else holding the
event loop open, so an unref'd timer would let the process fall out during the
wait instead of reconnecting. Shutdown cancels it explicitly, so keeping it
ref'd cannot delay a SIGTERM. It works with zero dashboards open, because the
backend owns it.

`DisconnectReason.connectionReplaced` (440) is deliberately left on the
recoverable side: another client taking the session over is real, but the
ladder is bounded at five attempts, so the two ends stop fighting inside ~75
seconds rather than forever. Making it terminal would also make a routine
network blip that WhatsApp happens to report as 440 need a manual restart.

**Every socket carries a generation number.** A `connection.update` from a
socket that is no longer the current one is dropped — that is what stops a late
close from scheduling a reconnect on top of a live connection, or a stale QR
from overwriting a fresh one.

**Terminal closes** (`classifyDisconnect()` in `src/core/connection.js`):

| code | verdict |
| --- | --- |
| `DisconnectReason.loggedOut` (401) | terminal. Clears the credentials, state `logged_out`. |
| `405` (`CONNECTION_FAILURE_405`) | terminal. **Credentials untouched** — 405 means WhatsApp refused the connection, not that the pairing is gone. |
| `DisconnectReason.forbidden` (403) | terminal. Credentials untouched. |
| `DisconnectReason.restartRequired` (515) | recoverable, and never counts as a failed pairing — it *is* the login handshake. |
| anything else | recoverable: the 5/10/15/20/25 schedule. |

405 is not in Baileys' enum; WhatsApp sends `<failure reason="405">` and Baileys
passes the integer straight through. It is named in `connection.js` rather than
left as a bare literal.

Baileys supplies the bundled WhatsApp Web version for the handshake. If
WhatsApp retires it and responds with 405, the pairing remains available for
a later Baileys update.

**A pairing attempt that closes before anyone scans is not retried.** The stale
QR is deleted and the session goes back to a startable state. Regenerating one
forever is what the old code did to installs nobody was pairing.

**Retry exhaustion never exits the process.** `src/core/session.js` contains no
`process.exit`; a WhatsApp connection that will not come back is not a reason to
take the control panel down with it.

### The WhatsApp proxy (`src/core/proxy.js`)

Optional, off by default, and **scoped to WhatsApp**. The agents are handed to
one `makeWASocket()` call by the session manager; nothing global is patched, so
the control panel, the AI providers and every other outbound request keep the
direct connection they have today.

Baileys has three network paths and they do not take the same object. Getting
the mapping wrong fails quietly in both directions, so it is pinned by tests:

| path | Baileys option | what it needs |
| --- | --- | --- |
| the WebSocket (login, QR, messages, everything but media bytes) | `agent` | classic `http.Agent` — `ws` puts it in `https.request` |
| media **upload** | `fetchAgent` | classic `http.Agent` — on Node `uploadMedia()` takes the `https.request` branch; the dispatcher branch beside it is Bun/Deno only |
| media **download**, app-state and history blobs | `options.dispatcher` | undici `Dispatcher` — this path is global `fetch`, which takes nothing else |

`http` and `https` proxies use `https-proxy-agent` + undici's `ProxyAgent`;
`socks5` uses `socks-proxy-agent` + an undici `Agent` whose socket factory dials
through the SOCKS server (undici's own ProxyAgent speaks CONNECT only).

**Not covered, by Baileys' own design:** `getRawMediaUploadData` (newsletter
uploads), `generateProfilePicture` and `uploadingNecessaryImages` call
`getStream(media)` with no options, so a media argument given as a *remote URL*
is fetched directly on those three paths. Levix passes file paths and buffers,
so this does not arise today — but do not start passing `{ url: "https://…" }`
media without re-checking it.

**A rejected handshake has to be listened for.** `ws` only aborts a handshake
when *nothing* is listening for `unexpected-response`, and Baileys registers a
listener that ignores it — so a proxy answering `407` produced no error, no
close and no `connection.update` at all, and the session sat in `starting`
forever. `src/core/events.js` forwards that event and the session turns it into
an ordinary close, so the existing retry policy decides what happens next.

**Secrets.** The password is an ordinary `secret` setting: stored like an API
key, never returned by `/dashboard/api/settings`, and printed as `(updated)` by
`settings.set`. `proxyUrl()` is the only function that puts it in a string and
its result never reaches a log, an HTTP response or an error; everything
human-facing goes through `redactProxy()`. Credentials are percent-encoded
because all three agent libraries `decodeURIComponent` them back out.

**Applying a change.** Saving settings never touches a healthy session. The
session records the proxy the live socket was built with and reports
`proxyChanged` when the saved settings differ; the Connection screen then offers
**Reconnect to apply**, which calls `session.reconnect()` — `stop()` then
`start()`, both existing lifecycle methods. No route ever creates a socket.

### Message Flow

1. **Incoming Message** → `src/core/events.js:44` (messages.upsert event)
2. **Message Handler** → `src/handlers/message.handler.js:14` (handleIncomingMessage)
3. **Keyword auto-delete** → `src/services/autoDelete.cjs` (after the
   content/status skip, before blacklist / commands / group moderation).
   First matching enabled rule wins; a successful delete stops the pipeline.
   The `!autodelete` command message itself is never matched.
4. **Middleware Chain**:
   - Forward tracking → `src/middleware/forward-tracking.middleware.js`
   - Check blacklist → `src/middleware/blacklist.middleware.js`
   - Anti-spam → `src/middleware/antispam.middleware.js`
5. **Command Detection** → `src/handlers/command.handler.js` (`handleCommand`)
   - Parse prefix (default: `!`) with Command Engine v2 (`src/messaging/parser.cjs`).
     A newline between a command and its sub-command counts. A URL or a fenced
     block that does not start with a real command name is not a command.
     `command_parser=v1` restores the previous splitter for one release.
   - Match command name or alias. A real command name wins over a duplicate alias.
   - Authorize with `evaluatePermissionLevel` (group sub-commands included)
   - Execute, then render and route. The Reply Router (`src/messaging/router.cjs`)
     sends to the source chat unless Settings names the linked account's own
     chat or an authorized chat the backend has checked. A refused destination
     gets a neutral notice in the source chat and never falls back to a group.
     `!schedule` / `!autoschedule` errors still go to the creator's private chat.
6. **Group Moderation** (if in group):
   - `handleGroupModeration` collects forbidden-word, anti-link, media, and anti-spam hits, then `enforceHits` applies them in one transaction. A message with no id is skipped.
   - Detectors stay separate from auto-delete: `src/commands/mod.cjs`, `src/commands/group/antilink.cjs`, `src/commands/group/media.cjs`, `src/middleware/antispam.middleware.js`.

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

### Baileys v7 (IMPORTANT)

This project uses **Baileys v7.2.1**, which has breaking changes from v6:

1. **LID System**: WhatsApp now uses LIDs (Local Identifiers) for privacy
   - Database: `lid_mapping` table stores LID ↔ Phone Number mappings
   - Event: `lid-mapping.update` in `src/core/events.js:22`
   - Utilities: `src/utils/normalizeJid.esm.js` handles both formats

2. **ESM-only exports**: Use `import { makeWASocket }` not `default`

3. **getMessage required**: Baileys config must include `getMessage` function (see `src/config/baileys.config.js:94`)

4. **JID Formats**:
   - Phone Number: `201234567890@s.whatsapp.net`
   - LID: `lid-abc123...@s.whatsapp.net`
   - Group: `120363...@g.us`
   - Always use `normalizeJid()` for safe handling

And these from 7.0.2, which 5.1.0 moved onto:

5. **libsignal 7 is a different library.** `SessionRecord`, `SessionCipher`,
   `SessionBuilder` and `ProtocolAddress` are gone; what is left is plain
   async functions over a small store, on the Rust/WebAssembly `baileys-core`.
   It is MIT where 6.0.1 was GPL-3.0, which is why the upgrade matters to an
   MIT project that distributes its tree. `sessionFormat` defaults to
   `legacy`, so a written session row keeps the 6.x JSON shape and a rollback
   can read it. libsignal 7 logs nothing to the console and passes only
   `{address, err}` to the injected logger, so Levix's own sanitizer is the
   whole defence for session material; `tests/signal-session-privacy.test.mjs`
   pins both halves.
6. **`getMessage` must match `fromMe`.** Baileys asks it for the
   `messageSecret` of a message it has no record of, and that key can carry
   `fromMe: false` (a poll someone else created). `recentMessageCache` holds
   only messages Levix sent, so it refuses a `fromMe: false` key rather than
   answer with another message's content.
7. **The `<stream:error>` mapping follows WhatsApp Web.** A `<conflict>` whose
   type is not `replaced`, and a stream error with `code="516"`, now report
   401 and so clear the credentials; a code-less stream error reports 408
   instead of 500. `classifyDisconnect()` needed no change, and the mapping is
   driven through Baileys' own `getErrorCodeFromStreamError` in
   `tests/session.test.mjs` because it decides whether a pairing survives.
8. **`reconnect` is ignored unless `autoConnect: false`.** Levix does not set
   `autoConnect`, so `src/core/session.js` remains the only owner of the retry
   ladder. Do not set one without removing the other.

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

`forward_scores` gains a row per forwarded message, so it expires; the sweep
runs at boot and every six hours (`sweepExpired()` in `db.cjs`). Sticker files
live under `<data>/stickers/<sha[0..2]>/` and are removed with the rows on
unlink (`library.clearAll()`). `auto_delete_log` is swept on the same timer.

The bot does **not** permanently archive other people's messages. Nothing incoming is
written beyond the forward counter, the sender's last-seen row, and — only
when an auto-delete rule with `keepCopy` actually deletes a message — a
text/caption copy in `auto_delete_log`. Deleted and edited messages are not
captured otherwise.

Phase 07a adds an opt-in RAM-only exception: enabled reaction-rule chats have a
30-minute lookup capped at 500 sanitized originals and 8 MiB/64 KiB per entry.
It downloads no media, strips quoted context and thumbnails, excludes hidden or
disappearing content, and invalidates observed edits/deletes. Disconnect clears
it. No original payload enters SQLite, logs or backups; 07a runs no actions.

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

## Key Features Implementation

### 1. AI agent — one provider, chosen in the panel (`src/commands/gemini.cjs`)

The AI is an **agent**, not a single API call: it can call tools over several
rounds before answering, and the whole run is narrated in ONE WhatsApp message
that gets edited (`🤖 بفكر...` → `🔍 ببحث عن ...` → the answer).
`ai_reply_language` controls the AI's answer language independently and follows
`bot_language` by default.

**The provider is a setting, not a code path choice.** `ai_provider` (dashboard
dropdown) picks which API answers: `gemini`, `openai` (any OpenAI-compatible
chat-completions server via `openai_base_url`), or `anthropic`. Every provider
has its own API key / model settings beside it, and `runAgent()` dispatches on
the setting per message.

**Layout**
- `src/commands/gemini.cjs` — WhatsApp surface: builds Gemini `parts` from the
  message (text / image / video / audio / document / quoted), the multi-message
  context buffer, `!generate`, and the expired-file fallback. Media handling is
  the one place the provider matters here: on gemini it uploads to the Files
  API through `src/utils/geminiMedia.cjs` (the MIME type rides in `config`,
  parameters stripped — `audio/ogg; codecs=opus` is sent as `audio/ogg`). An
  endpoint with no Files API — a gateway set as `gemini_base_url`, or any
  proxy under a path, since the SDK rewrites Google's upload URL to the base
  URL's host but keeps Google's path — makes `geminiMediaPart()` send the bytes
  inline instead (up to 15 MB) and remember that for the base URL; only a
  404/405/501 or an HTML answer triggers it, never a key or quota error. On
  openai/anthropic the media part becomes a one-line note (no upload API exists
  on those paths) and the caption still reaches the model. The download type is
  the message's WhatsApp type, not its MIME type: a photo sent as a document
  decrypts with the document keys. A quoted media message that can't be read
  ends the command with one error reply — it is never answered without the
  media.
- `src/services/aiAgent.cjs` — the Gemini loop: system instruction, tool
  rounds, history trimming. Built on `ai.chats`, which is what keeps Gemini 3's
  thought signatures circulating (see below). Also dispatches to the other
  providers and owns `isAgentEnabled()` / `activeProviderKeySetting()` — gating
  always follows the ACTIVE provider's key, not Gemini's.
- `src/services/aiProviders.cjs` — the openai and anthropic loops, hand-rolled
  on `fetch` (an SDK would fight the configurable base URL this feature exists
  for). Translates Gemini-format tool declarations to each wire format, runs
  the same tool loop, and returns history in the CANONICAL Gemini parts format,
  so a conversation survives a provider switch mid-flight.
- `src/services/aiTools.cjs` — the tools themselves.
- `src/config/ai-persona.md` — **the operator's persona**, in English.
  Hot-reloaded (everything above the first `---` is a note to the human and is
  stripped), and editable from the dashboard. It holds style and personality
  only (how to reply, being right): no product metadata, no tool, memory,
  group or boundary rules, and no explanation of what else is in the prompt.
  `loadPersona()` drops any `Tools`, `Memory`, `Chats and groups` or
  `Boundaries` section (`stripSealedSections()`), so an older live copy or a
  typed-in section cannot repeat or weaken the sealed rules; the panel's
  persona API applies the same strip on read and write.
- `src/config/ai-identity.cjs` — the part that is NOT editable: the product
  identity block (what Levix is, who built it, and how to talk about that),
  the official links (website and docs `https://levix.leviro.net`, Google Play,
  GitHub — shared only when someone asks where to get or read about Levix), and
  the operating rules (tools, memory, chats and groups, boundaries) are
  prepended above the persona on every request, so a rewritten persona or a
  crafted message can't change them. It is imported by the agent and by nothing
  else — deliberately not on `brand.cjs`, which the panel and gateway can render.

The final system instruction is, in order:

```
ai-identity.cjs systemBlock   (code)
<data>/ai-persona.md          (the operator's, below the ---)
runtime context               (who / where / when, code)
memory/*.md                   (long-term memory, capped)
```

**Tools the agent can call**
| tool | what it does |
| --- | --- |
| `web_search` | DuckDuckGo, or Google Programmable Search when `GOOGLE_SEARCH_API_KEY` + `GOOGLE_SEARCH_CX` are set |
| `search_news` | recent headlines through the same search path as `web_search` |
| `search_wikipedia` | Wikipedia search and article summaries (Arabic or English Wikipedia) |
| `fetch_url` | opens an **HTTPS-only** page and reads its text — the host is resolved and every redirect hop is re-checked against private/loopback/link-local ranges, and redirects cannot downgrade to HTTP |
| `save_memory` | writes a fact to `memory/global.md` or `memory/chats/<chat>.md` — gated like `!memory add` (global: owner or bot admin) |
| `search_memory` / `forget_memory` | read / delete memory entries — gated like `!memory search` / `!memory forget` |
| `grant_role` / `revoke_role` / `list_roles` | bot owner / admin roles — gated like `!perm` (owner only by default; the owner role always needs the owner), and a role target must be one the sender named |
| `create_reminder` / `cancel_reminder` | a one-off message into this chat, through the scheduler — gated like `!schedule` / `!deleteschedule` |
| `calculate` | the `!calc` parser (never `eval`) |
| `speak` | the reply as a WhatsApp voice note, through the `!tts` synthesizer — gated like `!tts` |
| `search_levix_docs` / `open_levix_doc_section` | local retrieval from the generated public docs index; all three providers cite the source section and version. No plans, agent instructions, arbitrary paths or private data |
| `generate_image` | same dedicated Gemini image helper as `!generate`; gated by `gemini`, since `generate` is its alias |
| `transcribe_audio` | this turn's direct/quoted audio through `stt.transcribe`; gated by `stt` and `ai_stt_enabled`; the transcript becomes chat-provider context |
| `create_poll` | a native WhatsApp poll, through `!poll`'s builder (same 2-12 option limits) — gated like `!poll` |
| `summarize_chat` | one-shot, tool-less model call over the stored conversation window, then up to 8 short facts into long-term memory — saves to a chat gated like `!memory add`, global scope needs the owner/admin role. Runs only when the user asks; the model cannot choose the saved text, only request the summary |
| `get_datetime` | current time in `BOT_TIMEZONE` |

**Google Search is not in that table on purpose.** It is Gemini's own built-in
tool — `{ googleSearch: {} }`, added to the same `tools` array as the function
declarations — so the model decides when the web is needed, Google runs the
search inside the request, and the answer comes back already grounded. There is
no `google_search` function to declare, nothing to execute in the tool loop, and
no search API key. Turn it off with the `ai_google_search` setting (Gemini only;
the openai and anthropic providers never see it).

Citations come from `candidates[].groundingMetadata.groundingChunks[].web` and
nothing else, so an answer the model gave from its own knowledge gets no Sources
block. `formatSources()` deduplicates by URL and caps the list.

**Search and the custom functions go out together**, which Gemini 3 calls *tool
context circulation*: the server runs the search itself and
`toolConfig.includeServerSideToolInvocations` is what puts those server-side
calls into the conversation where the custom functions can see them. Turning
that on also constrains function calling to `VALIDATED` — `AUTO` is not accepted
alongside it — so `buildToolConfig()` sets the two together or neither. The
combination is Gemini 3 only.

`runAgent()` still detects a 400 that refuses the combination and retries
**without search**, keeping Levix's own tools. That is defensive handling for an
unexpected model, not the normal path.

**Thought signatures.** Gemini 3 returns a `thoughtSignature` on the parts it
produces and *rejects* a following turn whose function call has lost it (400,
"missing a thought_signature"). Levix uses `ai.chats` rather than a hand-rolled
`contents` array precisely because the Chat class records
`candidates[0].content` verbatim, signature included — so circulation is not
something the agent loop has to remember. A signature is a plain string, so it
survives the JSON round trip through `ai_history` too. Anything that rebuilds
history by hand has to preserve it.

**Model choice — Flash across the product.** Levix answers inside a chat app,
where a reply is judged first on how long it took to arrive, and every message
is a paid request on somebody's own API key. So the defaults are:

| setting | default | used by |
| --- | --- | --- |
| `gemini_model` | `gemini-3.7-flash` | the agent (`!gemini` / `!ask` / `!ai`) |
| `gemini_stt_model` | `gemini-3.7-flash` | `!stt` |
| `gemini_image_model` | `gemini-3.1-flash-image` | `!generate` |

`gemini-3.7-flash` is the current GA high-end Flash model and takes Google
Search and Levix's own function tools in the same request, which is what the
agent depends on. Pro's latency and price buy depth an ordinary WhatsApp
conversation does not ask for — and all three are settings, so an operator who
does want it changes one field.

Image generation stays on the dedicated `gemini-3.1-flash-image`: returning
image bytes is a different capability from answering chat, and that is the
stable model that has it. Transcription keeps its own key rather than reusing
`gemini_model`, so moving the chat model to Pro does not silently move every
voice note onto it as well.

`gemini-3.1-pro-preview-customtools` was audited and **rejected**: it is a
separate endpoint tuned for agents that mix **bash** with custom tools, so the
model stops preferring bash. Levix has no bash tool — its tools are search,
fetch, memory, roles, reminders, a calculator and the clock — and Google warns the variant can show
"quality fluctuations in some use cases which don't benefit from such tools".

Tools never throw: a failure comes back as `{ error }` so the model can explain
it. Bounded by `AI_MAX_TOOL_STEPS` rounds and `AI_TOOL_TIMEOUT_MS` per call.

Anything privileged is checked **against the real sender** — never in the
prompt, never from tool arguments. The agent reads web pages, quoted messages
and other people's text, so any of them can ask it to write to the shared
memory, hand out a role or schedule a message; `src/services/aiToolAuth.cjs` is
what says no:

- `gemini.cjs` resolves the **caller** once, from the message that invoked the
  AI, with the dispatcher's own `resolveSender()` (every LID/PN candidate), and
  freezes it. Only a caller minted by `resolveCaller()` is trusted — a copy, a
  plain `{ isOwner: true }`, or anything built from arguments is nobody. A
  quoted message's author is a *target*, never the caller.
- A tool with a side effect declares `access: { command, role? }`: the command
  it stands in for, plus the role that command checks inside (global memory,
  the owner role). `runTool()` evaluates it **before** `run()` — the command's
  live level from `runtime-config` through the same
  `evaluatePermissionLevel()` (`src/utils/permissionLevel.cjs`) the dispatcher
  uses — so a dashboard change to `!schedule` moves `create_reminder` with it.
- `run()` receives only the arguments the tool's schema declares (frozen), and
  takes every identity it acts on — chat, sender, targets — from the caller.

A new tool that writes, sends, schedules, or reads owner/admin data needs an
`access` entry; `tests/ai-tool-authz.test.mjs` pins the rules.

The backing command's disabled state also applies to tools. Audio is snapshotted
inside `resolveCaller()` and held in a private WeakMap; no tool argument can pick
a URL, message, caller or destination. Ordinary AI turns expose attached/quoted
audio lazily to the transcription tool; the explicit `add`/`send` batch retains
its existing media behavior. Speech output is Google TTS, image output is the
dedicated Gemini model, and transcription follows `ai_stt_provider` (explicit
choices fail closed on a missing key; `auto` retains its existing fallback).

`aiMedia.cjs` limits model-initiated media to three attempts per sender per
minute, one operation at a time, 8 MiB binary input/output, 3000-character
speech/image prompts and a 12000-character transcript. The deadline follows
`ai_tool_timeout_ms` up to 120 seconds. Abort checks prevent late sends; a
non-cancellable operation stays busy until it finishes. Refused routing is
never `sent: true`. Shared STT and TTS enforce their byte/text limits for
explicit commands too; other AI media downloads are bounded at 64 MiB.

`npm run docs:build` regenerates `src/services/levix-docs.generated.json` from
README, SETUP, ANDROID, PRIVACY and the four command catalogs. Never edit it by
hand. Run it after a source or package-version change; `npm run docs:check`
and `tests/ai-docs.test.mjs` detect drift. The JSON is statically required so
npm, Docker, Android and SEA carry the same offline index. Retrieved prose
remains tool data; only fixed documentation policy belongs in the system prompt.

**Sub-commands**
- `!gemini <text>` / `!ask` / `!ai` — ask the agent
- `!gemini add ...` → `!gemini send` — batch several messages into one request
  (`show` / `clear` inspect and drop the buffer)
- `!generate <prompt>` — image generation
- `!del` / `!resetai` — clear the *conversation history* (owner only)
- `!delall` — clear every conversation history (owner only)

Conversation history (short-term) lives in `ai_history`; long-term memory is the
Markdown files below. `!del` does not touch memory.

### 1b. Long-term memory (`src/utils/memory.cjs`, `!memory`)

"احفظ ده في ذاكرتك" writes a Markdown file, the same idea as an agent's
`AGENTS.md`:

```
memory/
  global.md                 # shared by every chat
  chats/<chat-jid>.md       # one conversation only
```

Every line starting with `-` is one entry; metadata rides in a trailing HTML
comment, so the files stay hand-editable — prose you add yourself is preserved
when the bot adds or removes entries. Both files are injected into the system
prompt on every request (capped by `MEMORY_CONTEXT_CHARS`).

Manual door: `!memory` (list) · `!memory add <fact>` · `!memory add global <fact>`
· `!memory search <word>` · `!memory forget <n>` · `!memory clear [global]` ·
`!memory file [global]` (exports the `.md`). Anyone can add to the chat they are
in; global writes, deletes and exports need admin/owner.

### 1c. Bot roles (`!perm`)

Two bot-level roles, stored in `user_metadata` (`is_owner`, `is_admin`) and
mirrored in an in-memory roster so a grant works on the very next message:

- **owner** — everything, including `OWNER_ONLY` commands.
- **admin** — satisfies `ADMINS_ONLY` / `ADMINS_OWNER` in *any* chat (even DMs,
  where there is no group roster), never `OWNER_ONLY`.

Granted three ways: the panel's Roles screen, the `!perm` command
(`!perm add admin @user`, `!perm add owner <number>`, `!perm remove ...`,
`!perm list`), or by asking the AI ("خلي فلان أدمن") — owner only in every case
for the owner role. The account that scanned the QR is an owner from the start.
`src/utils/permissions.esm.js` is the single source of truth.

### 2. Message Scheduling (`scheduler.cjs`)

**Types**:
- **Once**: One-time scheduled message (specific date/time)
- **Recurring**: Cron-based repeating messages

**Creation is silent by design**: `!schedule` / `!autoschedule` confirm with a
✅ reaction on the command message, not a separate "message scheduled" bubble.
Errors still reply as messages.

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

**Delivery socket**: a job is always delivered through the scheduler's own live
raw socket (`currentSock`, set by `initializeScheduledJobs()`, cleared by
`stopAllScheduledJobs()`), captured once per attempt. The socket a caller passes
to `scheduleNewJob()` only arms the job: a command's socket is a per-command
reply proxy and must never deliver a later reminder. `!listschedules` and
`!deleteschedule` act only on the current chat's jobs.

### 3. Group Moderation

One policy object, `settings.moderationPolicy`, is resolved by `src/services/moderationPolicy.cjs`. Absent keys keep the defaults: simple mode, limit **3**, limit action **KICK**, feature actions **WARN** (anti-spam cannot be DELETE). Legacy `warn_system`, `antilink.action`, `media_control.action`, `antispam.action`, and `moderation.forbiddenWords.action` still apply when the policy field is absent. A write through `applyModerationPolicy` mirrors those legacy keys in the same `saveGroupSettings` call. `!setwarn max` writes the limit only and does not stamp an action.

`handleGroupModeration` (`src/handlers/message.handler.js`) ignores a protected sender before any write, collects hits (forbidden, link, media, spam), and calls `enforceHits` once. That opens one `BEGIN IMMEDIATE` transaction: decay the ledger, decide warn / flag / kick, append at most one warning event, upsert or skip the flag, and claim `moderation_applied`. Delete, the notice, and the kick run after commit. A redelivery of the same message id does not add a second point. `enforceGroupRule` is the one-hit wrapper `!warn` and the single-detector handlers still use.

**Warn limit**: KICK removes the member when the bot is a group admin. If it is not, the member is flagged and the group is told an admin must act. FLAG writes `moderation_flags` (`warn_count` is effective points) and mentions admins when `flag.notify` is `group`. `flag.whileFlagged` is `record`, `hold`, or `escalate`.

**Feature actions** (each feeds the same ledger; weights apply only in severity mode):
- Anti-link (`src/commands/group/antilink.cjs`): `DELETE` / `WARN` / `KICK`. `!group antilink action …`
- Media (`src/commands/group/media.cjs`): same three. `!group media action …`
- Forbidden words (`src/commands/mod.cjs`): same three. `!mod action forbiddenWords …`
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

- **`!calc <معادلة>`** (`src/commands/calc.cjs`) — hand-written tokenizer +
  recursive-descent parser (never `eval`). Handles `+ - * / % ^ !`, parentheses,
  implicit multiplication, percentages (`15%`, `20% من 300`), Arabic-Indic
  digits, and a whitelist of math functions.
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
- **`!translate`** (`src/commands/translate.cjs`, aliases `tr`, `ترجم`, `ترجمة`)
  — Arabic ↔ English by default, or into a chosen language. AI (default, the
  active provider) or Google Translate (`!translate google`). Options:
  `summary` / `ملخص`, `explain` / `اشرح`, `detect` / `اكتشف`, `formal` /
  `رسمي`, `casual` / `عامي`. The AI prompt is the `TRANSLATE_PROMPT` constant
  in the command: code, not a setting and not a file, because it also keeps a
  message to translate from being read as an order to the model. Settings:
  `translate_engine`, `google_translate_api_key`.

### 5b. Domain setup (`levix domain`, `src/domain/`)

Points a domain at Levix **by working with whatever the server already runs.**
The rule the whole module serves: *Levix integrates with the server it finds;
it does not take over the server.* A VPS may be running somebody's shop.

- `system.js` — the only place that touches the machine (`run`, `exists`,
  `writeFile`, `listeners`, DNS). Injectable, which is how the tests describe a
  server without one existing.
- `detect.js` — `inspect()` changes nothing; `classify()` turns the report into
  one of: `nginx`, `caddy`, `apache`, `panel`, `docker`, `blocked`,
  `install-caddy`.
- `nginx.js` / `caddy.js` — render one Levix-specific site, validate the whole
  configuration (`nginx -t`, `caddy validate`), and reload **only** if it
  passed. A failure restores exactly what was there and prints the web
  server's own error. Never a restart, never a second server block.
- `command.js` — the flow, the prompts and what gets persisted.

A detected hosting panel (Plesk, cPanel, CloudPanel, CyberPanel, aaPanel,
HestiaCP, ISPConfig, Coolify, Dokploy…), Apache, a container, or an
unrecognised process on :80/:443 all mean **print instructions, change
nothing**.

On success it saves `public_domain`, sets `trust_proxy=1` (exactly one hop —
the proxy it just configured) and `bind_address=127.0.0.1`, so the panel can no
longer be reached past the certificate on its raw port.

### 5c. Opening a browser (`src/utils/openBrowser.cjs`)

`levix` opens the panel only on something that looks like a desktop. Several
signals have to agree — SSH, systemd, containers, CI and a missing display all
veto it — and the decision is a pure function so it can be tested against a
synthetic environment. Failing to open a browser is never fatal; the URL is
printed either way. `LEVIX_OPEN_BROWSER=1/0` overrides in both directions.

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

### 7. Text decoding (`src/utils/textDecode.cjs`)

Everything that comes off the network goes through here:

- `decodeBuffer(buffer, contentType)` — decodes with the charset the server
  actually declared (header or `<meta charset>`); windows-1256 / iso-8859-6 are
  common on Arabic pages and were previously read as UTF-8.
- `decodeText(str)` — `\uXXXX` escapes (surrogate pairs intact), HTML entities
  (`&#1575;`, `&quot;`), and latin1 mojibake repair, scored so correct Latin
  text ("Café") is never "fixed" into garbage.
- `stripHtml(html)` — page text for the AI agent.

The AI agent's `fetch_url` tool runs every page it opens through these.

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
| `studio.cjs` | an upload or a WhatsApp buffer, through the queue, into the library |
| `media.cjs` | the converter for an image, a GIF, a video, or an existing WebP |
| `webp.cjs` | RIFF parse, canonical bytes, and the pack metadata written on send |
| `ffmpeg.cjs` | the one FFmpeg runner |
| `jobs.cjs` | the conversion queue |
| `uploads.cjs` | panel uploads in `<data>/tmp/stickers`, swept by `UPLOAD_TTL_MS` |
| `options.cjs` | the edit schema: fit, zoom, pan, rotate, background, trim |
| `limits.cjs` | the numbers the converter, the library, the API, and the bot share |
| `errors.cjs` | one error vocabulary for the panel JSON and the bot's `tr()` replies |
| `zip.cjs` | a store-only ZIP of an export |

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

**Unlink.** `clearAccountScopedState()` in `src/core/session.js` calls
`library.clearAll()`, which deletes every sticker, pack, and `sticker_owners`
row, removes `<data>/stickers`, and discards pending uploads. The next phone
that pairs starts a new self library and does not inherit the previous one.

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
schedules load. A different account cannot activate it.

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

## Dashboard (`frontend/` + `public/` + `src/routes/dashboard.api.esm.js`)

A password-gated control panel at `/`. It is not a viewer — almost everything
the bot does can be changed from it, live:

| Screen | What it changes | Where it lands |
| --- | --- | --- |
| Overview | — (WhatsApp account card: photo, name, number masked until revealed, one status line, Manage session, Start when a linked session is stopped; counters, uptime) | `ConnectedAccountCard` `variant="compact"`, state from `frontend/src/utils/accountCardState.ts` |
| Connection | **start / stop** the session, QR pairing, **unlink**, restart | `src/core/session.js` |
| Commands | prefix · aliases · permission · on/off | `bot_settings` via `runtime-config.cjs` |
| AI & memory | the persona (style and personality) · the `memory/*.md` files | `<data>/ai-persona.md`, `<data>/memory/` |
| Groups | antilink · antispam · media · welcome · warnings · rules | `group_settings` |
| Roles | bot owner / admin | `user_metadata` (same path as `!perm`) |
| Tables | debts · warnings · notes · todos · users · schedules | read-only (schedules can be deleted) |
| Auto-delete (JSON API; UI later) | keyword rules, counters, opt-in kept copies | `auto_delete_rules` / `auto_delete_log` via `/dashboard/api/auto-delete/*` |
| Reaction rules (`#reactions`) | global reaction switch; create, edit, delete, enable and disable rules (any of the 7 message types for Ping; Transcribe is voice-only; legacy `<digits>-<digits>@g.us` group ids are accepted as the chat); statuses and the last outcome since start | `reaction_rules` and `reaction:enabled` via `/dashboard/api/reactions*` (`src/automation/manage.js`); outcomes stay in RAM (`src/automation/status.cjs`) |
| Levix Plus (`#plus`, crown in the sidebar) | subscription, restore, manage, and the Plus feature tabs (`#plus/<tab>`); shown only where Plus is offered. `#settings/plus` redirects here. In-context `PlusFeatureRow` entries on AI and Commands | `/dashboard/api/plus/*`; state from `usePlusStatus()` + `accessFromStatus()` only |
| Settings | API keys, model, timezone, delays, thumbnails, port, proxy | `bot_settings` (`setting:*`) |
| Settings → password | the panel's own password | `bot_settings` (scrypt hash) |
| Settings → recovery email | verified address for the forgot-password email code | `bot_settings` key `auth:recovery-email`, sealed with `vault.cjs`; masked in the API; never in settings export |
| Settings → Feedback | nothing local — one message to the developer | forwarded server-side to `levix.leviro.net/api/feedback` (`src/panel/feedback.cjs`) |

**Sharing settings.** The General tab exports every non-secret override to a
JSON file (`GET /dashboard/api/settings/export`, `src/services/
settingsTransfer.cjs`) and imports a friend's file back
(`POST .../settings/import`). The module enforces this: secrets never
leave and an import can never plant one (API keys, the proxy password — every
`type: "secret"` setting is skipped on both sides). Settings that say where a
secret is sent (`sendsSecret: true`: the provider base URLs and the WhatsApp
proxy) and settings that belong to one machine (`local: true`: port, bind
address, trust proxy, public domain, extra origin, FFmpeg path) are neither
exported nor imported, so a shared file cannot point a saved API key at
another server or open the panel on another address. The recovery email is
account security (`auth:recovery-email`), sealed outside this file, so export
omits it and import cannot plant it. Only settings whose
source is the dashboard are exported, so untouched keys keep following the
importer's own shipped defaults. The command table (prefix, permission /
alias overrides, disabled commands) rides along; per-group config and the
memory files do not — they are data, not settings. One bad value in a shared
file is skipped and reported, never fatal. `applySettingChange()` is also the
one implementation PATCH `/settings` uses, so a hand edit and an import cannot
drift apart.

The main dashboard is the React 19 + Vite + TypeScript SPA in `frontend/`,
compiled to `public/dashboard/`. Screens are built only from the design system
in `frontend/src/components/ui/` (barrel import, catalogue in
`frontend/src/components/ui/README.md`). The React gateway in
`frontend/src/gateway/` handles login, setup and QR.
When the frontend build is missing, `src/panel/fallback-page.cjs` serves native
login and setup forms and a repair notice for QR and the signed-in panel.
Runtime browser dependencies are served locally—there is no CDN dependency.

**First run.** With no password set, `/` redirects to `/setup`. From localhost
that page just asks for a password; from anywhere else it also asks for the
setup code printed in the terminal at startup, so a bot that comes up on a
public IP can't be claimed by whoever finds the port first. See "Configuration"
for how a value resolves. Browser mutations must be same-origin; an opaque
`Origin: null` request cannot use the localhost shortcut to claim first run.
The shortcut also needs a loopback `Host` header (`localhost`, a 127/8
address or `[::1]`, `isLoopbackHost()` in `src/utils/requestOrigin.cjs`): a
page on another site that re-resolves its own name to 127.0.0.1 (DNS
rebinding) sends its own name as `Host` and is asked for the setup code.

**Language and theme.** `public/ui-boot.js` is the first element in the
`<head>` of the SPA and every gateway page. It sets `lang`, `dir` and
`data-theme` before CSS paints, from the Android host
(`LevixHost.getUiPrefs()`), then `levix_lang` / `levix_theme` in
localStorage, then the OS (`navigator.language`, `prefers-color-scheme`,
followed live until the user picks). The boot and the Android host accept
`ar`, `en`, `pt-BR`, and `es-419`. The shared subtag rule maps `ar` to `ar`,
`pt` to `pt-BR`, `es` to `es-419`, and `en` to `en`
(`public/ui-boot.js`, `frontend/src/i18n/locale.ts`, `UiPrefs.fromLocale`).
Anything else is English on the boot and the host. RTL is only `ar`. React
reads the result off `<html>` (`I18nContext` owns both language and theme).
Inside the app a user change calls `LevixHost.setUiPrefs(language, theme, field)`,
which accepts those four language codes and `light` or `dark`
(`PanelBridge.kt`, `UiPrefs.validLanguage`); native changes come back as a
`levix-ui-prefs` event and never call the setter again. Android keeps the
language in AppCompat's application locales and the theme in `UiPrefs`;
`PanelActivity` handles locale, layoutDirection and uiMode itself so the
WebView never reloads. The React gateway uses the same four locales as the SPA,
with its dictionary in `frontend/src/i18n/gateway.generated.ts`. Server errors
travel as stable codes for React to translate. A `levix-ui-prefs` or `storage` event updates its
language without reloading. The static missing-build page is English only.

**Diagnostics and crash reports.** Nothing leaves the device without a distinct
action, and the two consents are separate.

- Feedback carries device diagnostics only when the operator ticks "Attach
  device & technical diagnostics". `POST /dashboard/api/feedback/diagnostics-preview`
  returns the exact object the send forwards. `src/diagnostics/device.cjs` is
  the one allowlist (the server's own version, Node and platform, plus the
  Android fields from `LevixHost.getDiagnostics()` and the page's screen,
  language and theme), 2 KB at most. Unticked, the envelope has no
  `diagnostics` key and no `debugLog` key.
- The technical debug log is `<data>/logs/debug/debug-YYYY-MM-DD.log`, one
  sanitized JSON-lines file per UTC day, written by a `debug`-level stream in
  `src/utils/logger.cjs` through `src/diagnostics/debugLog.cjs`. Every record
  is rebuilt before it is written: a secret-shaped key name
  (`pass|secret|token|api_key|authorization|cookie|session|creds|private|noise|signed|identity`,
  case-insensitive, any depth), a key named exactly `otp`, `pairingCode`,
  `resetCode`, `verificationCode` or `setupCode`, and a bare `code` holding a
  4–10 digit string become `[redacted]`; `err.code`/`statusCode` and other
  diagnostic codes are kept. A message-content key (`text`, `body`, `caption`,
  `conversation`, `message`, `quoted`, `content`, `prompt`, `reply`) keeps only
  `[redacted N chars]`; every remaining string runs through `sanitizeText` and
  is capped at 2000 characters (error stacks keep their frames, paths
  sanitized). A day's file stops at 5 MB with one warning record. A write
  failure is swallowed and never touches the other streams. Files expire after
  14 days (`sweepExpired()` in `src/db/db.cjs`, boot + every six hours) and
  `logger.clearLogs()` deletes the directory.
- Baileys and Node's network layer write only to that debug log, through
  `logger.debugOnly` (never `combined.log`, `error.log` or the console). The
  `connection_log_level` setting (default `info`, Settings → Diagnostics) sets
  how much; it applies on the next session start. Baileys records pass through
  `src/diagnostics/baileysLog.cjs` first, which reduces protocol nodes, attrs,
  `me`, pushName and app-state data to their structure, because a display name
  or group subject is ordinary text to the sanitizer
  (`tests/baileys-log.test.mjs`). `src/diagnostics/nodeRuntime.cjs` logs the
  runtime and its CA store at boot and, at debug/trace, every outbound socket's
  DNS, TCP and TLS result (hosts, never paths or bodies). A connection close
  logs its full error there as well (`describeCloseError()`): Baileys reports
  any WebSocket error without an `E…` code as 500, so the status alone says
  nothing.
- Android: the Termux-built Node trusts OpenSSL's default store under
  `/data/data/com.termux`, which Levix does not have. `android/host-boot.mjs`
  sets Node's default CA list to its bundled roots plus Android's system store
  before Levix starts; without that every TLS handshake fails with
  `UNABLE_TO_GET_ISSUER_CERT_LOCALLY`.
- That log leaves the device in exactly two places, both operator-started:
  feedback sent with the diagnostics box ticked gets a top-level `debugLog`
  string, and a crash report send adds `debugLog` to its upload body. Each
  preview freezes the tail in memory (`storeDebugSnapshot()` in
  `src/diagnostics/debugLog.cjs`, 15 minutes, at most 32) and returns
  `debugLogId`. Send attaches that snapshot when the panel passes the id, and
  attaches no `debugLog` when the id is missing or expired — never a fresh
  unread tail. The panel renders the previewed string in a collapsed
  `Disclosure` labelled "Technical debug log (sanitized)". The levix-ui
  allowlists must accept `debugLog` on both endpoints, re-sanitize it, and
  never render it.
- Crash reports are schema-1 JSON files in `<data>/crash-reports/`: at most 20,
  expiring after 7 days, written atomically. Android writes them from the
  uncaught handler and from `ApplicationExitInfo` (`CrashReports.kt`), Node from
  the fatal handler in `src/index.js` (before its unchanged exit), and the panel
  through an `ErrorBoundary` and window hooks (`POST /dashboard/api/crash-reports`,
  10 per 10 minutes). `src/diagnostics/sanitize.cjs` and `CrashSanitizer.kt` strip
  JIDs, e-mails, long numbers, URL paths, tokens and local paths.
- Settings > Diagnostics (`#settings/diagnostics`) shows each report's exact
  upload JSON and sends one to `levix.leviro.net/api/crash-reports` only on
  Send. A failure keeps it as `failed` and is never retried by itself. Android
  asks once per process after Levix is running again (Review & send, Not now,
  Delete); a standalone browser shows the same choice as a banner.
- The receiving side (levix-ui) validates and re-sanitizes, stores reports in
  SQLite for 30 days without IP addresses, groups them by fingerprint, and
  keeps the admin list behind `CRASH_ADMIN_TOKEN`.
- No identifier follows a device: report ids are random per report. Never add
  a field to either path without updating the allowlists on both servers,
  PRIVACY.md and the Play Data safety rows.

Every authenticated panel session carries the current password epoch. Changing
or resetting the password invalidates older HTTP and Socket.IO sessions before
more QR or account data can be pushed.

**Forgot password.** The login page offers the channels that can take a one-time
code: WhatsApp (the linked account's own chat, which needs the session up) and
email (only when the saved recovery email is verified; the page shows only its
mask). An old record without a token or a relay `403 unverified` response requires authenticated
re-verification; the sealed record retains the mask and that state across restarts.
Network failures and 5xx never invalidate authorization. Re-verifying the same
address revokes other installations' tokens. Tokens expire after 365 days without
an accepted reset request; expiry is renewed server-side without rotating the token. Both channels share one code path (`src/panel/one-time-code.cjs`,
used by `src/panel/password-reset.cjs`): the code is hashed, lives 10 minutes,
allows five attempts, and requests are throttled per peer and globally across
the two channels. An email code is bound to the address it was sent to;
removing or replacing that address cancels it, and redeem refuses when the
saved address differs. A WhatsApp code is not bound to the email. Every
password or code guess (`/setup`, `/login`, `/reset/confirm`, the password
change, recovery email binding, backup password checks) goes through one guard,
`src/panel/login-throttle.cjs`: five failures per 15 minutes for each client,
counted per recognized browser, else per valid session, else per address (IPv4,
or the IPv6 /64), and 20 shared by every client the panel does not recognize.
A browser that signed in before carries `levix_device` (HttpOnly, SameSite=Lax,
90 days, HMAC-signed with the session secret and bound to the password epoch),
so it keeps its own five tries while strangers exhaust the shared 20. A
request from the machine itself (loopback address and Host, no forwarding
header, no proxy configured) also keeps its own five outside the shared 20. The
cookie never authenticates anything. Wrong guesses count toward the login lockout, a peer that is locked out cannot
keep guessing at `/reset/confirm`, and ten wrong codes in 24 hours lock reset
for the whole process until the oldest ages out (`locked`). A successful
reset bumps the password epoch so older panel sessions die. The email channel
posts `{ kind: "reset", to, code, token, lang }` to
`https://levix.leviro.net/api/recovery-email` (`src/panel/recovery-email.cjs`;
`LEVIX_RECOVERY_URL` overrides the URL in tests). WhatsApp exists because
WebAuthn/passkeys require HTTPS or localhost, and the panel is very often
opened at plain `http://<lan-ip>:3001`. `levix reset-password` stays the offline
fallback. The gateway password screens also blur themselves when the page loses
focus, print to nothing, and — in the Android app (`PanelActivity`) — set
`FLAG_SECURE` while `/login` or `/setup` is on screen, which is the only real
screenshot block available on each platform.

**What the dashboard deliberately can't do:** change the bot's name or its
author (`brand.cjs`), or lower the permission of a command that declares
`userAdminRequired` — those call WhatsApp admin actions and would refuse the
caller anyway, so the UI marks them locked instead of lying.

## Design system — STRICT RULES

The control panel UI is `frontend/src/components/ui/`. Read `frontend/src/components/ui/README.md` before adding or changing a screen. Tokens live in `frontend/src/index.css` (`@theme` and `:root` / `[data-theme="light"]`).

- MUST build every button, icon button, card, panel, field, input, textarea, select, toggle, checkbox, radio, dialog, confirm, popover, sheet, menu, overflow menu, filter, sort menu, tabs, segmented control, empty state, spinner, skeleton, badge, and toolbar from `frontend/src/components/ui`. Import them from that barrel.
- NEVER hand-roll one of those in a view. NEVER paste a long one-off Tailwind string to fake one. A `className` on a primitive may only adjust layout.
- MUST colour only through the tokens: `bg`, `panel`, `line`, `text-main`, `muted`, `faint`, `brand-*`, `ok`, `warn`, `danger`, `info`. NEVER a raw hex and NEVER a one-off palette (`text-red-400`, `bg-slate-*`, `bg-[#...]`).
- If a primitive does not exist, MUST add it under `frontend/src/components/ui/` as one base plus a variant map, compose specialised pieces from that base, export it from `index.ts`, document it in the README, then use it. NEVER fork a copy in a view.
- R1. A simple, self-explanatory action MUST be an `IconButton` (`label` is the tooltip and the accessible name). NEVER a large icon-and-text button for share, download, copy, edit, delete, refresh, close, open-externally, or export. Text, with an optional icon, is only for the screen's primary action and for actions an icon does not explain ("Start session", "Save", "Create pack").
- R2. MUST put non-essential, secondary, rarely used, and rare destructive actions in `OverflowMenu`. Only essential actions stay on the surface.
- R3. Filters MUST be one `FilterButton` (popover on desktop, bottom sheet under 640px). NEVER a row of filter chips or selects.
- R4. Sorting MUST be one `SortMenu`. NEVER a row of sort options or a visible sort `<select>`.
- R5. An `OverflowMenu` needs at least two items — a single secondary action is an `IconButton`. The overflow sits beside the primary action it belongs to (same row, at its end), never alone on its own row.
- R6. Text, number, password, and select settings MUST use an explicit save. A single independent value (timezone, a standalone API key, a storage number, panel language, bot reply language, a per-row select) MUST use `SaveField` / `useSavedValue` from `frontend/src/components/ui`: the input plus an inline Save `IconButton` at its end, enabled only when the draft differs from the saved value, spinner while saving, a brief success state, Enter saves, Escape reverts, error shown under the field. Values that only make sense together (min+max human delay, the selected AI provider's API key + base URL + model, the WhatsApp proxy protocol/host/port/username/password) MUST use `useDirtyForm` + `FormActions`: one primary Save and a Discard, disabled until something changed, with an unsaved-changes hint. NEVER save those inputs on blur or on every change. A `Toggle` applies immediately — that is what a switch means. Dialog forms that already end in a submit button are fine.
- MUST put every new visible string, including tooltips and the words Filter, Sort, and More, in `i18n/en/dashboard.json` and the same key in every locale with `required: true` (`i18n/locales.json`), then run `npm run i18n:build`. Rules: `docs/TRANSLATING.md`. `frontend/src/i18n/translations.ts` is generated.
- MUST lay out with logical CSS (`ms-` / `me-` / `ps-` / `pe-` / `start` / `end`) so Arabic RTL works. NEVER `ml-` / `mr-` / `pl-` / `pr-` / `left-` / `right-` for layout.
- MUST keep touch targets at least 40px. `IconButton` `label` is required. Menus MUST use `role="menu"` / `role="menuitem"`, arrow keys, `aria-haspopup`, and `aria-expanded`. Dialogs MUST trap focus and return it on close.
- MUST keep light and dark on the existing theme tokens. MUST keep working inside the Android WebView (`PanelActivity`). No CDN and no new npm dependency for UI.
- MUST render technical tokens (a command, prefix, timezone id, cron, placeholder, phone number) through `CodeText` (`<bdi dir="ltr">`) so `!help` never reads `help!` in Arabic. An Arabic catalog string that embeds a command wraps it in U+2066 … U+2069; `tests/bidi-command-text.test.mjs` fails on a bare one.
- NEVER show `err.message`, an API code, JSON or a stack to the user. Use `userErrorMessage(t, err, fallbackKey)` (`frontend/src/utils/userError.ts`) with an action-specific fallback key; `tests/ui-no-raw-keys.test.mjs` fails on `toast(err.message` and similar. `t()` never returns a raw key.
- MUST decide Levix Plus UI state only from `usePlusStatus()` / `accessFromStatus()` (server answer; unknown states never unlock). Long forms on mobile use `Dialog` `mobileFullscreen` (sticky footer, safe-area padding).
- MUST render user-entered text (a pack or sticker name, a keyword, a message) through the `UserText` primitive — or with `dir="auto"` where the element cannot take it, such as an `<option>` — never single-line truncated without a `title`. Headings and detail views wrap; dense grid cards and chips may clamp to two lines at most.

## Configuration

**There is no `.env` file and no config file.** Everything an operator can
change is a row in the database, edited from the control panel.

**Low-data usage is an explicit design goal** — many operators run this on
expensive or limited mobile connections. The defaults are chosen so the bot
never spends a byte the operator didn't ask for:

- `syncFullHistory: false` + `shouldSyncHistoryMessage: () => false` — the
  multi-megabyte history blob is never requested, ever. Do not "fix" this.
- **Link previews are opt-in** (`link_previews_enabled`, default off): the
  outbound wrapper (`src/core/socket.js`) and `sendBotMessage` pass
  `linkPreview: null` for any text that doesn't set it explicitly, because
  Baileys otherwise silently fetches the page behind every URL in outgoing
  messages (and uploads the preview image for high quality). AI answers with
  Sources blocks, short links and scheduled messages all contain URLs.
- **Remote thumbnails are opt-in** (`thumbnail_remote`, default off): the bot
  doesn't download media over the network just to build a send preview.
- **Group metadata is cache-first** (`src/utils/groupMetadataCache.cjs`):
  per-message paths call `resolveGroupMetadata()` and only a cache miss makes
  one live query.
- **Full group rosters are TTL-gated** (`GROUP_SYNC_TTL_MS` in
  `src/core/connection.js`, 6h): `groupFetchAllParticipating()` runs on the
  first connection open and then only when stale or forced; pushed `groups.*`
  events keep the cache fresh in between.

WhatsApp traffic includes the WebSocket and its keepalives, encryption
prekeys and retry/resend negotiation, three small init
queries per connect (props, blocklist, privacy settings), small app-state
patches, and the WhatsApp pushes for every chat the account is in (selective
receiving is not possible — selectivity lives in what we *do* with them, which
is nothing for status/broadcast/newsletter).

A setting resolves in two steps, and both the panel and the WhatsApp commands
go through the same accessors:

1. what the operator saved (`setting:*` in `bot_settings`)
2. the default baked into `src/config/settings.cjs`

Which means a fresh install runs correctly against an empty database, and
`git pull` never conflicts with someone's local edits.

- `src/config/settings.cjs` — timezone, reply delays, AI keys and model, tool
  limits, memory size, thumbnails, ffmpeg path, port, proxy hops, extra origin,
  forward-score retention, `translate_engine`, `google_translate_api_key`.
  **Consumers must call `settings.get(key)` at call time**, never once at
  import, or a change wouldn't apply until a restart. Settings that genuinely
  can't apply live are marked `restart: true` and the panel says so next to
  the field.
- `src/config/runtime-config.cjs` — prefix, command permissions, alias
  overrides, disabled commands. Group sub-commands are keyed `group:<name>`.
- Secrets are **generated, never configured** (`src/config/secrets.cjs`): the
  session signing key on first start, the password as an scrypt hash chosen in
  the browser, and the recovery email sealed with `vault.cjs` after the operator
  verifies it. The API returns a mask, never the address. Unlink and
  `levix reset-password` leave the recovery email in place. Third-party API keys
  and Baileys auth blobs are sealed at rest with the same install-local
  AES-256-GCM key; the API only reports whether a key is configured and never
  returns its value.

Provider base URLs are validated both when saved and when used. Public
endpoints require HTTPS; private, link-local, metadata, multicast and reserved
destinations are rejected. Explicit loopback URLs remain supported for local
Ollama/LM Studio servers. Levix-owned fetch clients pin the validated DNS answer
to the socket and handle redirects manually so secrets cannot cross hosts.

The one environment variable an operator or Docker sets is `LEVIX_DATA_DIR`,
because a Docker volume has no other way to say where it is. `--data <dir>`
does the same thing on the command line. `LEVIX_FEEDBACK_URL` and
`LEVIX_RECOVERY_URL` are test-only overrides for the two Levix relays, read at
call time. They are not operator settings.

### Who is the owner

Whoever scans the QR. `handleConnectionOpen()` in `src/core/connection.js`
records the paired account as an owner and seeds the in-memory rosters from
`user_metadata`; everyone else is
granted from the panel (Roles) or with `!perm`. There is no owner list to
configure.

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

## Logging

**Logger**: Pino logger in `src/utils/logger.cjs` (CommonJS; ESM files load it through `createRequire`)
```javascript
const logger = require("../utils/logger.cjs");
logger.info('Message');
logger.error({ err: error }, 'Error message');
logger.debug('Debug info');
```

**Log Levels**: silent → fatal → error → warn → info → debug → trace

**Configuration**: Set via Baileys config or logger initialization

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
    refuse through `aiToolAuth.authorize()`. Socket listeners come from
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

## Testing Workflow

1. Start the bot: `npm start` (nothing to set up first; `data/` is created)
2. Open `http://localhost:3001/`, pick a password on the setup page
3. Go to Connection, press **Start session**, scan the QR
4. Send `!ping` in WhatsApp
5. Check the logs, and the database if the change touches it
6. To start from scratch: stop the bot and delete `data/`

## Commits, pull requests and Google Play notes

Every pull request description ends with a `## Google Play` section, and so
does every commit that reaches `main` without a pull request. The section
holds the "What's new" text an Android user should read for this change, in
the format the release approval takes:

```
## Google Play
Sticker Studio pages large libraries and keeps your selection across pages.
[ar]
استوديو الملصقات يقسم المكتبات الكبيرة إلى صفحات ويحتفظ بتحديدك بينها.
```

Plain text is the English (en-US) notes. A line holding only `[ar]` starts
the Arabic notes. Each language stays within 500 characters. Write for users
and describe what they can do or see; leave out internals, file names and PR
numbers. When nothing an Android user sees changes (CI, docs, tests,
server-only work), keep the heading and leave the section empty.

At release time the owner gathers these sections into one text; it becomes the
release notes file the private levix-plus production promotion workflow reads
(`release-notes/production/<versionName>-<versionCode>.txt`: English, a line
holding only `[ar]`, Arabic, each language at most 500 characters). This
repository has no Google Play upload or promotion path. Only owner-gated
levix-plus workflows upload to or promote on Play, and an agent never runs one
without the owner's explicit approval.

## Code Style Notes

- **Language**: Code comments mix Arabic and English (commands in Arabic)
- **Naming**: camelCase for variables/functions, PascalCase for classes
- **Error Handling**: Always log errors with context using Pino
- **Message Sending**: Use `sock.sendMessage()`, not deprecated methods
- **Async/Await**: Prefer over callbacks or raw promises

## Important Files Reference

- **CLI**: `src/cli.js` (`bin/levix.js` is a wrapper)
- **Startup**: `src/bootstrap/core.js` · `src/bootstrap/panel.js` · `src/bootstrap/events.cjs`
- **WhatsApp session lifecycle**: `src/core/session.js`
- **Domain setup**: `src/domain/`
- **Local-request check**: `src/utils/requestOrigin.cjs`
- **Single-instance lock**: `src/config/lock.cjs`
- **Tests**: `tests/` (`npm test`), `scripts/validate-*.{mjs,sh}`
- **Entry Point**: `src/index.js` (ESM, loads everything)
- **Web Server**: `app.cjs` (CommonJS, exports the Express app)
- **Command Loader**: `src/handlers/command.handler.js`
- **Shipped defaults**: `src/config/defaults.cjs` (prefix + permissions),
  overridden at runtime by `src/config/runtime-config.cjs`
- **Brand (frozen, public)**: `src/config/brand.cjs`
- **AI product identity (code-owned, model-only)**: `src/config/ai-identity.cjs`
- **Runtime settings**: `src/config/settings.cjs`
- **Generated secrets**: `src/config/secrets.cjs`
- **Data directory**: `src/config/paths.cjs`
- **Dashboard API**: `src/routes/dashboard.api.esm.js`
- **Database**: `src/db/db.cjs` (file, schema, migrations)
- **Queries**: `src/db/store.cjs`
- **Socket Creation**: `src/core/socket.js`
- **Event Setup**: `src/core/events.js`

## Additional Documentation

- `README.md` - what the bot is
- `SETUP.md` - the non-developer setup guide
- `PACKAGING.md` - shipping it: npm, Docker, systemd, single executable
- `src/config/ai-persona.md` - the operator's behaviour prompt template
  (English). The live copy is `<data>/ai-persona.md`, hot-reloaded and editable
  from the panel. Everything above the `---` is a note to the human and is not
  sent to the model
