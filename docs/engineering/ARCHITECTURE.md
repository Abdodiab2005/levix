# Core architecture and configuration

These are on-demand engineering notes extracted from the previous root AGENTS.md. Paths are repository-root-relative; validate examples and version-sensitive details against current source, manifests and tests. The root AGENTS.md controls agent authority. See [known pitfalls](GOTCHAS.md) for historical numbered gotchas.

## Project Overview

**Levix** — a self-hosted personal WhatsApp bot built with Node.js and
**Baileys v7**: a command system, group moderation, an AI agent whose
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

## Technology Stack

- **Core**: Node.js 24 with ES Modules (`"type": "module"`); a newer major
  starts with an unsupported-version warning
- **WhatsApp**: `@whiskeysockets/baileys@7.4.0` (ESM), on `libsignal@7` and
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

## Capabilities (`src/capabilities/`)

Capabilities share one registry, authorization gate, worker slot, and in-memory
artifact store (`index.cjs`, `authorize.cjs`, `actors.cjs`, `worker.cjs`,
`artifacts.cjs`, `errors.cjs`; one sender keeps 10 result files, and a single larger job replaces them). `invoke()` returns `{ status: "ok", artifact }`
for single-file handlers, `{ status: "ok", artifacts }` (stored atomically via
`putArtifacts`) for multi-file handlers, and `{ status: "ok", data }` (with no
artifact stored) for capabilities registered with `resultType: "data"` (default
`"file"`). All result types share the same authorization, cancellation, account
epoch, entitlement, and limit checks.

PDF capabilities (`src/capabilities/pdf.cjs`, `src/capabilities/pdf-worker.cjs`)
delegate all PDF work to `@leviro/toolkit-pdf` inside the single worker thread
(bundled as the `pdf-worker.cjs` SEA asset) under `permissionKey: "pdf"` and
live limits derived from `pdf_merge_max_mb` (`maxFiles: 20`, `maxPages: 1000`,
per-file/total/output/worker memory caps, plus `maxPixels` 12–40 MP and
`maxTotalPixels` 24–160 MP for image decoding) and share one in-process busy lock:

- `pdf.merge` — `{ files: Buffer[] }` (2..`maxFiles`) → `merged.pdf` (`artifact`)
- `pdf.split` — `{ file: Buffer, ranges: string[] }` (1..`maxFiles` 1-based range specs) → `split-1.pdf`..`split-N.pdf` (`artifacts`; cumulative pages ≤ `maxPages`, cumulative bytes ≤ `maxOutputBytes`)
- `pdf.extract` — `{ file: Buffer, ranges: string }` (1-based range spec) → `extracted.pdf` (`artifact`)
- `pdf.rotate` — `{ file: Buffer, degrees: number, ranges?: string }` (safe-integer multiple of 90; all pages when `ranges` omitted) → `rotated.pdf` (`artifact`)
- `pdf.reorder` — `{ file: Buffer, order: number[] }` (every page exactly once, 1-based) → `reordered.pdf` (`artifact`)
- `pdf.imagesToPdf` — `{ files: Buffer[], pageSize?: "fit"|"a4"|"a4-landscape", imageFit?: "contain"|"scale-down", margin?: number }` (1..`maxFiles` JPEG/PNG images; header-checked before embedding: a JPEG is copied without decoding and may be up to 250 MP, a PNG is decoded and stays within `maxPixels` and `maxTotalPixels`, pure-JS only with no runtime `sharp` fallback) → `images.pdf` (`artifact`)
- `pdf.inspect` — `{ file: Buffer }` (`resultType: "data"`) → `{ pageCount, pages: [{ width, height, rotation }] }` (`data`, no artifact stored; pages ≤ `maxPages`, encrypted PDFs fail with `ENCRYPTED_INPUT`, no document metadata text or page text returned)

Chat (`!pdf`) wires `pdf.merge`, `pdf.split`, `pdf.extract`, `pdf.rotate`, and
`pdf.reorder`; panel (`/dashboard/api/pdf/*`) and AI (`merge_pdfs`) remain on
`pdf.merge`, while `pdf.imagesToPdf` and `pdf.inspect` are backend-only until
exposure is decided.

## Important Files Reference

- **Capabilities**: `src/capabilities/` (`index.cjs`, `authorize.cjs`, `artifacts.cjs`, `worker.cjs`, `pdf.cjs`, `pdf-worker.cjs`, `pdf-inputs.cjs`)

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
