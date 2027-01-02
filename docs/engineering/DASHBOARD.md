# Dashboard and panel contracts

These are on-demand engineering notes extracted from the previous root AGENTS.md. Paths are repository-root-relative; validate examples and version-sensitive details against current source, manifests and tests. The root AGENTS.md controls agent authority. See [known pitfalls](GOTCHAS.md) for historical numbered gotchas.

### Server Access
The control panel is available in panel mode; headless mode must not start it.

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

## Dashboard (`frontend/` + `public/` + `src/routes/dashboard.api.esm.js`)

A password-gated control panel at `/`. It is not a viewer — almost everything
the bot does can be changed from it, live:

| Screen | What it changes | Where it lands |
| --- | --- | --- |
| Overview | — (WhatsApp account card: photo, name, number masked until revealed, one status line, Manage session, Start when a linked session is stopped; counters, uptime) | `ConnectedAccountCard` `variant="compact"`, state from `frontend/src/utils/accountCardState.ts` |
| Connection | **start / stop** the session, QR pairing, **unlink**, restart | `src/core/session.js` |
| Commands | prefix · aliases · permission · on/off | `bot_settings` via `runtime-config.cjs` |
| AI & memory | the persona (style and personality) · the `memory/*.md` files | `<data>/ai-persona.md`, `<data>/memory/` |
| Groups | antilink · antispam · antiforward · media · welcome · warnings · rules | `group_settings` |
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

**Feedback contact.** A message needs a phone number (7 to 15 digits) or an
email address. `validateFeedback()` enforces it on the server and
`frontend/src/utils/feedbackValidation.ts` mirrors it in the form. The receiver
requires a message, so a rating alone cannot be sent.

**Page help.** The header's info button shows one entry per view from
`frontend/src/utils/pageHelp.ts`. Keep explanations there and keep page and
section descriptions to one short line.

**Long jobs.** `LoadingOverlay` with `useLeaveGuard` blocks the screen while a
job runs and asks before navigation, Back or reload discards it. Sticker
creation uses both.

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
more QR or account data can be pushed, and drops older-epoch capability
artifacts and approvals. Panel logout and session expiry/eviction also drop
that session's artifacts (`src/capabilities/artifacts.cjs`), and
`POST /dashboard/api/pdf/merge` discards its result if the session became
invalid during the merge.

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
