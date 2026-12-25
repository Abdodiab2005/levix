# WhatsApp lifecycle and transport

These are on-demand engineering notes extracted from the previous root AGENTS.md. Paths are repository-root-relative; validate examples and version-sensitive details against current source, manifests and tests. The root AGENTS.md controls agent authority. See [known pitfalls](GOTCHAS.md) for historical numbered gotchas.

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

Baileys' `downloadContentFromMessage` and `downloadMediaMessage` are module-level
functions that do not receive the socket's `options.dispatcher` automatically.
`src/core/socket.js` registers the live socket's dispatcher in
`src/utils/mediaTransport.cjs`, and `src/core/session.js` clears it when
detaching the socket on close or teardown. `geminiMedia.downloadMedia` and
`setpp.cjs` attach `mediaDownloadOptions()` to `opts.options`, and fail closed
if a proxy is enabled in settings without a registered dispatcher so media
downloads never fall back to a direct connection.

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
   - With anti-forward enabled, forwarded text and captions go through group moderation once before dispatch. Protected senders can still run commands.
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
   - `handleGroupModeration` collects forbidden-word, anti-link, media, anti-forward, and anti-spam hits, then `enforceHits` applies them in one transaction. A message with no id is skipped.
   - Detectors stay separate from auto-delete: `src/commands/mod.cjs`, `src/commands/group/antilink.cjs`, `src/commands/group/media.cjs`, `src/commands/group/antiforward.cjs`, `src/middleware/antispam.middleware.js`.

### Offline recovery

`src/core/reconnectWindow.js` classifies each `messages.upsert` item by the
stanza evidence its socket saw on `CB:message`. The batch `type` is never
trusted alone, because Baileys labels offline stanzas, local echoes, history and
resends with the same `append`, and a buffered batch can carry one label.

| Delivery | Evidence | Result |
| --- | --- | --- |
| Live | Non-offline stanza, or a `notify` item with no other evidence | Normal pipeline |
| Decryption resend (`requestId`) | A stanza this socket saw | Routed once; offline origin is verified first |
| Offline after a same-account reconnect | Offline stanza whose sender, chat and server time match; inside the window; after the account's first open | Recovered |
| Anything else | None, unreadable, own echo, duplicate | No routing, no reactions |

- Claims are once only for offline and resend deliveries. Live repeats keep
  their previous behavior.
- A full claim table (10,000) evicts the oldest claim and refuses offline
  deliveries at or before its receive time plus 30 seconds. Recovery degrades
  by age and is logged at most every 10 minutes.
- If a socket loses offline evidence (5,000 limit, invalid ID), its `notify`
  items need their own live stanza for the rest of that socket.
- Recovered items wait for `RUNTIME_READY` for up to 2 minutes. The hold
  counts messages and reaction entries together (500) and the encrypted
  stanza bytes they arrived with (32 MiB). WhatsApp sets no small
  per-message limit, so bytes are measured, never assumed. The budget counts
  encrypted wire bytes, not JavaScript heap. Heap profiling on Node 24 with
  ASCII, Arabic, emoji, 200 KiB texts and 60 KiB thumbnails retained 1.0 to
  1.02 times the payload, plus about 1 MiB for 500 objects: about 33 MiB. Held messages are
  checked against the current window before they run. An account-epoch
  change or a replaced socket discards them with a warning.
- `src/handlers/message.handler.js` reads `Symbol.for("levix.recoveredDelivery")`:
  recovered messages skip anti-spam counting and auto-replies. Commands,
  auto-delete, blacklist and content moderation still apply.
- Stop, logout, terminal disconnects and backup activation clear recovery.

### Baileys v7 (IMPORTANT)

This project uses **Baileys v7.3.1**, which has breaking changes from v6:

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
