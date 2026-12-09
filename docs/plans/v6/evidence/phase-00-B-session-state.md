# Phase 00 evidence — Task B: Session state trace & pairing-label root cause

- **Base SHA / head SHA:** `009bbd9c508505b73da689b304944e62f15862b5` (branch `claude/hopeful-pascal-d0659b`)
- **Date / platforms / device and WA versions (redacted):** 2026-12-09 / Linux workstation / local toolchain Node `v24.19.0`, npm `9.2.0` (mismatch with `.node-version` `24.22.2`; noted, not changed). `node_modules/` is absent. No Android device, no WhatsApp account, no network calls.
- **Scope and exclusions:** Read-only code audit of session state machine, Baileys-to-UI event path (web + Android + headless/CLI), pairing-label mismatch, readiness signals, locale coverage, stale-attempt handling, and Phase 02 proposal. No source/config/dependency/Android edits; no installs, downloads, builds, or runtime tests.
- **Confirmed root cause vs hypotheses:**
  - **CONFIRMED (QR label in pairing-code flow):** `src/core/session.js:872,1109` emit `state: "waiting_for_qr"` for both QR and phone-code flows; `frontend/src/utils/accountCardState.ts:143-151` (used by `ConnectedAccountCard.tsx:88,214` at top of `ConnectionView.tsx:268`) ignores `pairingMethod`/`hasPairingCode` and always maps `"waiting_for_qr"` to `accountCardWaitingQr` (`"Waiting for you to scan the QR code"` in all 4 locales); `frontend/src/types/index.ts:27-51` omits `pairingMethod`/`pairingPhone`; `frontend/src/hooks/useSocket.ts:78-82` hardcodes `state: "waiting_for_qr"` on `pairing_code`; `session.js:221` `legacyStatus()` ignores `hasPairingCode`; `android/host-boot.mjs:81` drops `pairingMethod`/`hasPairingCode`/`hasQr`/`reason` before Kotlin sees the snapshot.
  - **CONFIRMED (premature "connected" before Levix init):** `src/core/session.js:1138` transitions to `S.CONNECTED` before awaiting `handleConnectionOpen()` at `session.js:1141`, so UI/API/Android show connected before backup activation, owner metadata, owner/admin rosters, `primePermissions()`, scheduler arming, and `cacheAllGroups()` complete.
  - **HYPOTHESIS (WhatsApp/Baileys post-open sync lag):** Post-open server sync/offline notification drain may delay real message usability beyond `connection: "open"`; UNVERIFIED because `node_modules/` is absent and no real WhatsApp trace was run.
- **Files changed and why:** `docs/plans/v6/evidence/phase-00-B-session-state.md` (this audit report only).
- **Compatibility / privacy / permissions / migration impact:** Audit only — zero runtime impact. Phase 02 additive plan preserves all 12 existing `SESSION_STATES` values, emits no QR/code secrets in snapshots or logs, and touches no permissions or DB schema.
- **Rollback procedure and proof:** Audit only — delete this report file to revert. Phase 02 rollback is a clean revert of the additive fields and UI label branches.

## Gate table (Session row of `docs/plans/v6/QUALITY-GATES.md:14`)

| Gate | Command or manual scenario | Result (PASS/FAIL/NOT RUN/BLOCKED) | Evidence / counts / artifact |
|---|---|---|---|
| Session: method switching | Switch QR ↔ phone pairing mid-attempt (`tests/session.test.mjs` + live panel) | BLOCKED | `node_modules/` absent (cannot import `@whiskeysockets/baileys`); no live WA account |
| Session: code generation | `start({ method: "pairing", phone })` → 8-digit code display | BLOCKED | `node_modules/` absent; no authorized test WA account |
| Session: actual link/sync milestones | Pair device and observe `isNewLogin`, `open`, `handleConnectionOpen`, post-open events | BLOCKED | No real WA account or Android device; Baileys source/types not installed |
| Session: delayed/missing events | Delayed `qr` / missing `pairing_code` / slow `groupFetchAllParticipating` | NOT RUN | Audit-only run; `node_modules/` absent |
| Session: cancel | Cancel during `starting` / `waiting_for_qr` / `requestPairingCode` delay | NOT RUN | Audit-only run; `node_modules/` absent |
| Session: stale callbacks | Late `connection.update` / late `requestPairingCode` after generation bump | NOT RUN | Audit-only run; `node_modules/` absent (race confirmed by static trace in §6) |
| Session: consent | Terms gate at top of `#open()` (`tests/session-consent.test.mjs`) | NOT RUN | Audit-only run; `node_modules/` absent |
| Session: restart | `session.reconnect()` and process restart (`tests/session-startup-policy.test.mjs`) | NOT RUN | Audit-only run; `node_modules/` absent |
| Session: existing linked account | Boot resume of paired creds (`isLinkedCreds`) without QR/code UI | BLOCKED | `node_modules/` absent; no authorized test WA account |
| Session: invalid code | Bad phone validation (`PAIRING_PHONE`) and rejected pairing code | BLOCKED | `node_modules/` absent; invalid WA code rejection needs real WA server |
| Session: 405 | WhatsApp 405 close stays terminal and preserves credentials (`src/core/connection.js:82-94`) | NOT RUN | Audit-only run; `node_modules/` absent |
| Session: true unlink | `POST /bot/logout` wipes creds + account data + clears QR/code (`tests/session.test.mjs`) | NOT RUN | Audit-only run; `node_modules/` absent |
| Session: native/web consistent labels | Compare web panel + Android Home/StatusSheet/Notification across all 4 locales | BLOCKED | No running panel, Android emulator/device, or Gradle build permitted |

---

## 1. The state machine as it exists (`src/core/session.js`)

### 1.1 States (`SESSION_STATES` / `S`, `src/core/session.js:182-198`)

All 12 frozen string states (CONFIRMED):

| Constant | Value | In `BUSY_STATES` (`:201-208`) | In `NETWORK_RESUME_STATES` (`:216`) | Terminal in `getState()` (`:387-388`) |
|---|---|:---:|:---:|:---:|
| `S.IDLE` | `"idle"` | No | No | No |
| `S.STARTING` | `"starting"` | Yes | Yes | No |
| `S.WAITING_FOR_QR` | `"waiting_for_qr"` | Yes | Yes | No |
| `S.LINKING` | `"linking"` | Yes | Yes | No |
| `S.CONNECTED` | `"connected"` | Yes | Yes | No |
| `S.RECONNECTING` | `"reconnecting"` | Yes | Yes | No |
| `S.PAUSED` | `"paused"` | Yes | Yes | No |
| `S.DISCONNECTED` | `"disconnected"` | No | No | No |
| `S.RETRY_EXHAUSTED` | `"retry_exhausted"` | No | Yes | Yes |
| `S.LOGGED_OUT` | `"logged_out"` | No | No | Yes |
| `S.ERROR` | `"error"` | No | No | Yes |
| `S.CONSENT_REQUIRED` | `"consent_required"` | No | Yes | No |

Initial state: `#state = S.IDLE` (`src/core/session.js:236`).

### 1.2 Every `#transition()` call site (`src/core/session.js`, 23 call sites; definition at `:1541-1554`)

| Line | Caller | Target state | `reason` | `detail` | Reachable from |
|---|---|---|---|---|---|
| `:476` | `setInternetOnline(false)` | `S.PAUSED` | `"offline"` | `"Device is offline. Connection and retries are paused until internet is restored."` | Any state in `NETWORK_RESUME_STATES` (`:455`) |
| `:577` | `stop({ reason, state, detail })` | `state` (default `S.IDLE`; `:1145` passes `S.ERROR`) | caller `reason` (default `"manual"`, `"dashboard"`, `"command"`, `"reconnect"`, `"activation_unsafe"`) | caller `detail` (default `null`) | Any state (except incomplete unlink returns `#failUnlink()` at `:576`) |
| `:751` | `shutdown()` | `S.IDLE` | `"shutdown"` | `null` | Any state |
| `:771` | `#open()` (offline guard) | `S.PAUSED` | `"offline"` | `"Device is offline. Connection and retries are paused until internet is restored."` | `start()` / retry timer / `recheckConsent()` when `!#isOnline` |
| `:780` | `#open()` | `S.STARTING` | caller `reason` (`"manual"`, `"dashboard"`, `"reconnect"`, `"autostart"`, `"resume-paired"`, `"network_restored"`, `"consent_accepted"`) | `null` | `IDLE`, `PAUSED`, `DISCONNECTED`, `RETRY_EXHAUSTED`, `LOGGED_OUT`, `ERROR`, `CONSENT_REQUIRED`, `RECONNECTING` (via retry timer `:1492`) |
| `:799` | `#open()` (proxy invalid) | `S.ERROR` | `"proxy_invalid"` | `error?.message \|\| "The proxy configuration is not usable"` | `STARTING` |
| `:841` | `#open()` (`createSocket` threw) | `S.ERROR` | `"socket_failed"` | `describeProxyFailure(...) \|\| createError?.message \|\| "Could not create the WhatsApp socket"` | `STARTING` |
| `:872` | `#open()` (socket created) | `this.#pairing ? S.WAITING_FOR_QR : S.STARTING` | caller `reason` | If `#pairing`: `waitingForCode ? "Waiting for a pairing code…" : "Waiting for a QR code"`; else `"Connecting to WhatsApp"` | `STARTING` |
| `:1055` | `#onConnectionUpdate()` (`isNewLogin`) | `S.LINKING` | `"paired"` | `"Paired. Finishing the handshake…"` | `WAITING_FOR_QR` / `STARTING` (live socket) |
| `:1079` | `#onQr()` (QR mode) | `S.WAITING_FOR_QR` | `"qr"` | `"Scan the code from WhatsApp → Linked devices."` | `WAITING_FOR_QR` / `STARTING` |
| `:1093` | `#requestPairingCode()` (unsupported socket) | `S.ERROR` | `"pairing_unsupported"` | `"Pairing code is not available on this connection. Use QR instead."` | `WAITING_FOR_QR` |
| `:1109` | `#requestPairingCode()` (code received) | `S.WAITING_FOR_QR` | `"pairing_code"` | `"Enter the code in WhatsApp → Linked devices → Link with phone number."` | `WAITING_FOR_QR` |
| `:1120` | `#requestPairingCode()` (request threw) | `S.ERROR` | `"pairing_failed"` | `"Could not get a pairing code. Check the number and try again."` | `WAITING_FOR_QR` (and any active `#pairing` state due to missing generation check, see §6) |
| `:1138` | `#onOpen()` (`connection === "open"`) | `S.CONNECTED` | `"open"` | `null` | `STARTING`, `WAITING_FOR_QR`, `LINKING`, `RECONNECTING` |
| `:1200` | `#onClose()` (`!#isOnline`) | `S.PAUSED` | `"offline"` | `` `Connection closed (${statusCode ?? "no status"}: ${reasonText}). Paused until internet is restored.` `` | Any live-socket state (`STARTING`, `WAITING_FOR_QR`, `LINKING`, `CONNECTED`) |
| `:1213` | `#onClose()` (`verdict.terminal`, non-401: 405/403) | `S.DISCONNECTED` | `verdict.reason` (`"connection_failure"` or `"forbidden"`) | `` `${verdict.detail \|\| ""}${codeInfo}`.trim() `` | Any live-socket state |
| `:1227` | `#onClose()` (`#pairing && !verdict.restartRequired`) | `S.DISCONNECTED` | `"pairing_cancelled"` | `` `The pairing attempt ended before the code was scanned${codeInfo}. Start a session to try again.` `` | `WAITING_FOR_QR` / `STARTING` while `#pairing` |
| `:1293` | `#failUnlink()` | `S.ERROR` | `"unlink_incomplete"` | `UNLINK_INCOMPLETE_DETAIL` (`:82-84`) | Any state via `recoverPendingUnlink()`, `start()`, `stop()`, `#runLogout()`, `#handleLoggedOut()`, `#open()` |
| `:1363` | `#finishUnlink()` | `S.LOGGED_OUT` | `"unlinked"` (`:719`) or `verdict.reason` (`"logged_out"`, `:1263`) | `"The WhatsApp account was unlinked..."` (`:720`) or `verdict.detail` (`:1263`) | Any state (from `logout()` or 401 `#handleLoggedOut()`) |
| `:1409` | `#consentAllows()` | `S.CONSENT_REQUIRED` | `status.reason` or `consent.REASONS.NOT_ACCEPTED` | `consent.describeReason(reason)` | Any state calling `#open()` or `recheckConsent()` |
| `:1443` | `#scheduleRetry()` (`!#isOnline`) | `S.PAUSED` | `"offline"` | `"Device is offline. Connection and retries are paused until internet is restored."` | Any live-socket close |
| `:1461` | `#scheduleRetry()` (`#attempt >= retryDelaysMs.length`) | `S.RETRY_EXHAUSTED` | `"retry_exhausted"` | `` `Gave up after ${len} attempts${codeInfo}. Start the session to try again.` `` | Live-socket close after 5 retries (`5s,10s,15s,20s,25s`) |
| `:1478` | `#scheduleRetry()` (recoverable close) | `S.RECONNECTING` | `verdict.reason` (`"restart_required"` or `"connection_closed"`) | `` `${verdict.detail ? ... : ""}Reconnecting (attempt ${n} of ${max})${codeInfo}.` `` | Live-socket close (incl. 515 restart during pairing/linking) |

### 1.3 Complete `getState()` snapshot (`src/core/session.js:386-432`)

All 24 fields published in `session` events (`:1549-1552`) and `GET /bot/session` (`src/routes/dashboard.api.esm.js:1874`) (CONFIRMED):

| Field | Line | Expression / Type | Notes |
|---|---|---|---|
| `state` | `session.js:391` | `this.#state` (`SessionState`) | Authoritative raw enum |
| `status` | `session.js:392` | `legacyStatus(this.#state, !!this.#qr)` | See `:219-227`: ignores `hasPairingCode`/`pairingMethod`; returns `"Connecting"` when pairing code is active |
| `since` | `session.js:393` | `this.#since` (epoch ms) | Updated only when `state !== this.#state` (`:1543,1547`) |
| `attempt` | `session.js:394` | `this.#attempt` (number) | Reset to 0 on `#onOpen`, `start`, `stop`, `#runLogout`, `#handleLoggedOut`, `setInternetOnline(true)` |
| `maxAttempts` | `session.js:395` | `this.retryDelaysMs.length` (default 5) | Linear backoff `RETRY_SCHEDULE_MS` (`src/config/constants.js`) |
| `nextRetryAt` | `session.js:396` | `this.#nextRetryAt` (epoch ms \| `null`) | Set in `#scheduleRetry` (`:1469`) |
| `canStart` | `session.js:397-401` | `!BUSY_STATES.has(state) && !loggingOut && !shuttingDown && !incompleteUnlink()` | `false` in `PAUSED` even when online until `setInternetOnline(true)` or direct check? Note `PAUSED` IS in `BUSY_STATES` (`:207`)! |
| `canStop` | `session.js:402` | `BUSY_STATES.has(this.#state)` | `true` in `STARTING`, `WAITING_FOR_QR`, `LINKING`, `CONNECTED`, `RECONNECTING`, `PAUSED` |
| `canUnlink` | `session.js:407` | `state !== S.LOGGED_OUT && !loggingOut && !shuttingDown` | Remains `true` on `ERROR` (`unlink_incomplete`) so operator can retry |
| `linked` | `session.js:410` | `state !== S.LOGGED_OUT && !incompleteUnlink() && this.isLinked()` | Delegates to `isLinkedCreds` (`src/utils/linkedCreds.cjs:17-20`) |
| `proxy` | `session.js:412` | `this.#proxyLabel` (`string \| null`) | Redacted label (no password) |
| `proxyChanged` | `session.js:416` | `this.#proxyIsStale()` (`boolean`) | Compares saved proxy fingerprint vs active socket fingerprint |
| `connected` | `session.js:417` | `this.#state === S.CONNECTED` (`boolean`) | True immediately on `connection: "open"`, before `handleConnectionOpen()` completes |
| `consentRequired` | `session.js:418` | `this.#state === S.CONSENT_REQUIRED` (`boolean`) | |
| `isOnline` | `session.js:419` | `this.#isOnline` (`boolean`) | Defaults `true` (`:295`) |
| `terminal` | `session.js:420` | `LOGGED_OUT \|\| RETRY_EXHAUSTED \|\| ERROR` (`boolean`) | Note: `DISCONNECTED` (405/403) has `terminal: false` here even though `classifyDisconnect` returned `terminal: true` |
| `hasQr` | `session.js:421` | `!!this.#qr` (`boolean`) | Raw QR intentionally excluded from `getState()` (`:369-376`) |
| `hasPairingCode` | `session.js:422` | `!!this.#pairingCode` (`boolean`) | Raw code intentionally excluded from `getState()` (`:379-383`) |
| `pairingMethod` | `session.js:423` | `this.#pairingIntent?.method \|\| "qr"` (`"qr" \| "pairing"`) | **Already in snapshot; ignored by all consumers** |
| `pairingPhone` | `session.js:424` | `method === "pairing" ? phone : null` (`string \| null`) | Never cleared on `stop()`/`logout()` |
| `reason` | `session.js:425` | `this.#reason` (`string \| null`) | Machine reason code |
| `detail` | `session.js:426` | `this.#detail` (`string \| null`) | English detail string |
| `lastDisconnect` | `session.js:427` | `{ statusCode, reason, at } \| null` | Cleared on `#onOpen` (`:1137`) |
| `user` | `session.js:428-430` | `{ id, name } \| null` | Read from `this.#socket?.user` |

Note: Fallback snapshot in `src/routes/dashboard.api.esm.js:150-171` (when `session === null`) omits 6 fields: `linked`, `consentRequired`, `isOnline`, `hasPairingCode`, `pairingMethod`, `pairingPhone`.

### 1.4 Overloaded states (CONFIRMED)

1. **`WAITING_FOR_QR` (4 distinct sub-states collapsed into 1):**
   - Unpaired socket created, waiting for QR stanza (`session.js:872`, `hasQr: false`, `pairingMethod: "qr"`).
   - Unpaired socket created, waiting for QR stanza + 1.5s delay + `requestPairingCode()` RPC (`session.js:872`, `hasPairingCode: false`, `pairingMethod: "pairing"`).
   - QR received and displayed (`session.js:1079`, `reason: "qr"`, `hasQr: true`).
   - 8-digit pairing code received and displayed (`session.js:1109`, `reason: "pairing_code"`, `hasPairingCode: true`).
2. **`CONNECTED` (2 distinct sub-states collapsed into 1):**
   - Transport open, `handleConnectionOpen()` still running (`session.js:1138` before `:1141`).
   - Transport open AND owner metadata, permission rosters, `primePermissions()`, scheduled jobs, and `cacheAllGroups()` finished (`session.js:1141` resolved).
3. **`STARTING` (2 sub-states):** socket construction (`session.js:780`) and linked post-create handshake (`session.js:872` when `!this.#pairing`).
4. **`DISCONNECTED` (3 sub-states):** manual/remote 405 refusal (`:1213`, `reason: "connection_failure"`), 403 forbidden (`:1213`, `reason: "forbidden"`), and unpaired close before scan/code (`:1227`, `reason: "pairing_cancelled"`).
5. **`ERROR` (6 sub-states):** `proxy_invalid` (`:799`), `socket_failed` (`:841`), `pairing_unsupported` (`:1093`), `pairing_failed` (`:1120`), `activation_unsafe` (`:1145`), `unlink_incomplete` (`:1293`).

---

## 2. The event path, Baileys to pixel

### 2.1 Hop-by-hop trace (CONFIRMED)

1. **Baileys socket → `src/core/events.js` (`setupEventListeners`, `:42-242`):**
   - `sock.ev.on("connection.update")` (`events.js:100-107`): synchronously calls `reactions.open()` on `update?.connection === "open"` (`:101`); synchronously calls `ownerNames.close()` and `reactions.close()` on `update?.connection === "close"` (`:102-105`); forwards `update` through `contained()` microtask wrapper to `onConnectionUpdate(update)` (`:98,106`), which is `session.#onConnectionUpdate(generation, update)` (`session.js:866`).
   - `sock.ws.on("unexpected-response")` (`events.js:118-124`): forwards HTTP handshake rejection (e.g. proxy 407/403) to `session.#onHandshakeRejected(generation, sock, response)` (`session.js:867,895-915`), which fabricates an error and calls `sock.end(error)`.
   - `sock.ev.on("creds.update")` (`events.js:127`): calls `saveCreds`.
   - `sock.ev.on("contacts.upsert")` / `"contacts.update"` (`events.js:136-137`): persists contact `name` via `applyContactRecord`.
   - `sock.ev.on("lid-mapping.update")` (`events.js:140-144`): persists LID↔PN mappings via `storeLidPnMappings`.
   - `sock.ev.on("groups.upsert")` / `"groups.update"` (`events.js:152-185`): caches group metadata and cancels pending reaction work for updated chats.
   - `sock.ev.on("messages.upsert")` (`events.js:188-191`): sync `reactions.observeUpsert(m)` + async `handleIncomingMessage(sock, m)`.
   - `sock.ev.on("messages.reaction")` / `"messages.update"` / `"messages.delete"` (`events.js:193-207`): sync reaction intake observers.
   - `sock.ev.on("group-participants.update")` (`events.js:216-223`): marks roster stale, cancels chat reactions, runs `handleGroupParticipantsUpdate`.
   - `sock.ev.on("group-requests.update")` (`events.js:226-230`): runs `handleGroupJoinRequests`.
   - `observeOwnerNames(sock, isLive)` (`events.js:67,248-346`): monkey-patches `sock.ev.emit` (`:336`) to inspect `messages.upsert` and `creds.update` and checks `ev.isBuffering?.()` (`:262`) before updating owner display name.

2. **Disconnect classification (`src/core/connection.js:67-129`):**
   - `classifyDisconnect(statusCode)` returns `{ terminal, loggedOut, restartRequired, reason, label, detail }`:
     - `DisconnectReason.loggedOut` (401, `:71-80`): `terminal: true, loggedOut: true, reason: "logged_out"`.
     - `CONNECTION_FAILURE_405` (405, `:57,82-94`): `terminal: true, loggedOut: false, reason: "connection_failure"` — preserves credentials.
     - `DisconnectReason.forbidden` (403, `:96-105`): `terminal: true, loggedOut: false, reason: "forbidden"`.
     - `DisconnectReason.restartRequired` (515, `:110-119`): `terminal: false, loggedOut: false, restartRequired: true, reason: "restart_required"`.
     - All other codes (`:121-128`): `terminal: false, loggedOut: false, restartRequired: false, reason: "connection_closed"`.

3. **Session → Event hub (`src/core/session.js` → `src/bootstrap/events.cjs`):**
   - `src/bootstrap/core.js:74-77` passes `emit: sink.emit` from `src/bootstrap/events.cjs:26-45` into `new WhatsAppSession(...)`.
   - Events emitted by `WhatsAppSession`:
     - `"session"` with full `getState()` snapshot (`session.js:1552`)
     - `"status_update"` with `{ status: snapshot.status, state: snapshot.state }` (`session.js:1553`)
     - `"qr"` with raw QR string (`session.js:1083`)
     - `"pairing_code"` with `{ code, phone }` (`session.js:1113-1116`)
     - `"qr_cleared"` with `{}` (`session.js:1537`)
     - `"pairing_code_cleared"` with `{}` (`session.js:1538`)

4. **Event hub → socket.io (`src/bootstrap/panel.js`, `app.cjs`):**
   - `app.cjs:83-89,192-196` constructs `io = new Server(server, ...)` gated by `sessionMiddleware` and `isPanelSessionValid`.
   - `src/bootstrap/panel.js:116-122` attaches to `events.cjs`: on every event, calls `disconnectInvalidPanelSockets()` (`app.cjs:198-202`) then `io.emit(event, payload)`.

5. **Dashboard HTTP API (`src/routes/dashboard.api.esm.js` & `app.cjs`):**
   - `GET /dashboard/api/bot/session` (`dashboard.api.esm.js:1871-1878`): `{ success: true, session: sessionState(), qr: session?.qr ?? null, pairingCode: session?.pairingCode ?? null }`.
   - `GET /dashboard/api/session` (`dashboard.api.esm.js:2015-2023`): alias returning `{ success: true, status: sessionState(), session: sessionState(), qr, pairingCode }`.
   - `POST /dashboard/api/bot/session/start` (`:1884-1920`, alias `/session/start` `:2025`): accepts `{ method, phone }`, returns `{ success: true, session: state }`.
   - `POST /dashboard/api/bot/session/reconnect` (`:1925-1935`), `/stop` (`:1939-1949`), `/network` (`:1951-1964`), `/bot/logout` (`:1969-1996`), `/legal/accept` (`:1832-1855`): all return `{ success: true, session: state }`.
   - `GET /dashboard/api/stats` (`:264-300`): returns `stats.connection = sessionState()`, `stats.isConnected = connection.connected && !!sock?.user`.
   - `GET /dashboard/api/health` (`:319-334`): returns `health.bot = connection.connected ? "connected" : "disconnected"`, `health.session = connection.state`.
   - `GET /qr` (`app.cjs:545-549`): serves gateway QR shell with `getQrCode()` from SQLite.

6. **Web Frontend (`frontend/src/`):**
   - `frontend/src/hooks/useSocket.ts:36-110`: listens to `session`, `status_update`, `status`, `qr`, `pairing_code`, `pairing-code`, `qr_cleared`, `pairing_code_cleared`. Note `:67` and `:80` overwrite `state: "waiting_for_qr"` on `qr` and `pairing_code`.
   - `frontend/src/App.tsx:124-197`: polls `GET /bot/session` (`api.getSession()` at `frontend/src/api/client.ts:203-206`), merges `initialStatus`, `socketStatus`, and `acceptedStatus` into `activeStatus` (`:150-161`). Auto-polls every 2s when `state` is `starting`, `linking`, `reconnecting`, or `waiting_for_qr` with neither `qr` nor `pairingCode` (`:185-191`); otherwise 15s.
   - `frontend/src/views/ConnectionView.tsx:69-95,268,295-303,451-557`:
     - Renders `<ConnectedAccountCard status={status} variant="expanded" />` (`:268`).
     - Branches on `isWaitingQr = state === "waiting_for_qr"` (`:71`). Inside the pairing card (`:464-557`), branches on `status?.pairingCode` (shows 8-digit code UI, `:466-514`) → `qrDataUrl` (shows QR image, `:515-546`) → fallback spinner with `t("connectionPreparing")` (`:547-555`).
     - Action card subtitle (`:295-303`): shows `t("sessionOffline")` for `waiting_for_qr`, `starting`, `linking`, `reconnecting` whenever `!linked`.
     - Local `useState<"pairing" | "qr">("pairing")` (`:65`) never syncs with `status?.pairingMethod`.
   - `frontend/src/views/ConnectedAccountCard.tsx:88-89,112,213-215,285` + `frontend/src/utils/accountCardState.ts:83-85,101-104,123-225`: maps `status.state` to badge tone, `labelKey`, `showProfile`, `action`, `pulsing`. `case "waiting_for_qr"` (`:143-151`) unconditionally returns `labelKey: "accountCardWaitingQr"`.
   - `frontend/src/views/OverviewView.tsx:87,182,242` and `frontend/src/views/overview/overviewData.ts:114-156`: derives quick-start eligibility and Needs Attention items from `status.state`.
   - `frontend/src/gateway/qr.tsx:76-84`: standalone `/qr` page listens to `qr`, `qr_cleared`, `session`; clears frame if `session.state !== "waiting_for_qr"`.
   - `frontend/src/components/Header.tsx:22`: receives `status` as unused `_status`.

7. **Android native layer (`android/`):**
   - `android/host-boot.mjs:78-86,95`: attaches to `events.cjs`, prints `whatsapp session ${payload.state}|${code}|${reason}` to stdout (using `lastDisconnect?.statusCode` and `lastDisconnect?.reason`). **Strips `pairingMethod`, `hasQr`, `hasPairingCode`, `linked`, and `payload.reason`.**
   - `android/app/src/main/java/net/leviro/levix/NodeRuntime.kt:228-236`: parses `line.removePrefix("whatsapp session ").trim().split("|", limit = 3)` and calls `HostState.setWhatsAppStatus(state, code, reason)`.
   - `android/app/src/main/java/net/leviro/levix/HostState.kt:28-31,187-203`: stores `whatsAppState`, `whatsAppCode`, `whatsAppReason`, `whatsAppSinceMs`.
   - `android/app/src/main/java/net/leviro/levix/HomePresentation.kt:35-49`:
     - `"connected"` → `State.READY` (`R.string.home_ready`)
     - `"idle"`, `"waiting_for_qr"` → `State.PAIRING` (`R.string.home_pairing`, `R.string.home_pairing_body`)
     - `"reconnecting"` → `State.RECONNECTING` (`R.string.status_reconnecting`)
     - `"paused"` → `State.PAUSED` (`R.string.status_paused`)
     - `"consent_required"` → `State.ATTENTION` (`R.string.home_terms`)
     - `"logged_out"` → `State.EXPIRED` (`R.string.status_expired`)
     - `"disconnected"`, `"retry_exhausted"`, `"error"` → `State.FAILED` (`R.string.home_connection_failed`)
     - `"starting"`, `"linking"` → `State.STARTING` (`R.string.home_linking`, within 120s `WAIT_MS`) else `State.UNKNOWN`
     - `else` → `State.UNKNOWN`
   - `android/app/src/main/java/net/leviro/levix/MainActivity.kt:447-524`: renders hero (`home.title`/`home.body`) and WhatsApp tile badge from `HomePresentation.from(...)`.
   - `android/app/src/main/java/net/leviro/levix/WhatsAppStatusSheet.kt:92-109,164-178`: maps all 12 raw state strings to `@StringRes` (`"waiting_for_qr"` → `R.string.status_pairing`, `"linking"` → `R.string.notif_starting`, `"starting"` → `R.string.status_starting`, `"connected"` → `R.string.status_connected`, etc.); unknown strings fall back to raw `snapshot.whatsAppState` (`:108`).
   - `android/app/src/main/java/net/leviro/levix/LevixHostService.kt:458-472` (foreground notification): maps all 12 raw state strings (`"waiting_for_qr"` → `R.string.status_pairing`, `"starting"`/`"linking"` → `R.string.notif_starting`, `"connected"` → `R.string.status_connected`, etc.).
   - `android/app/src/main/java/net/leviro/levix/AlertPolicy.kt:29-38` (alert notification): checks `"consent_required"`, `"paused"`, and `FAILED_STATES = setOf("retry_exhausted", "error", "logged_out")`; `LevixHostService.kt:439` checks `"logged_out"`.

### 2.2 Complete blast radius — EVERY consumer of the raw `state` string

| Layer | File:Line | States branched on |
|---|---|---|
| Core | `src/core/session.js:182-227,387-431,514-532,1377-1418,1542-1554` | All 12 `SESSION_STATES` |
| Headless CLI | `src/index.js:144-182` | `connected`, `reconnecting`, `consent_required`, `logged_out`, `retry_exhausted`, `disconnected`, `error` |
| Health probe | `src/messaging/health.cjs:49-62` | `connected`, `idle`, `starting`, `waiting_for_qr`, `linking`, `reconnecting`, `consent_required`, `paused`, any other non-empty (`down`) |
| Backup activation | `src/backup/jobs.cjs:15` | `idle`, `disconnected`, `retry_exhausted`, `logged_out`, `error` |
| Dashboard API | `src/routes/dashboard.api.esm.js:152,329,1917,1932` | `idle` (fallback), passes `connection.state` on `/health`, logs `state.state` |
| Web types | `frontend/src/types/index.ts:13-25` | All 12 `SessionState` union members |
| Web socket hook | `frontend/src/hooks/useSocket.ts:41,50,67,80` | `idle`, `waiting_for_qr` |
| Web app root | `frontend/src/App.tsx:153,157,168,175,180,185-189,290` | `idle`, `consent_required`, `connected`, `starting`, `linking`, `reconnecting`, `waiting_for_qr` |
| Web account card logic | `frontend/src/utils/accountCardState.ts:83,85,101,104,123-225` | All 12 states |
| Web account card UI | `frontend/src/views/ConnectedAccountCard.tsx:89,112,285` | `connected`, `idle`, `disconnected`, `retry_exhausted`, `error` |
| Web Connection screen | `frontend/src/views/ConnectionView.tsx:69-94,208,456` | `idle`, `connected`, `waiting_for_qr`, `starting`, `linking`, `reconnecting`, `consent_required`, `paused`, `logged_out`, `error`, `disconnected`, `retry_exhausted` |
| Web Overview screen | `frontend/src/views/OverviewView.tsx:87,182` | `idle`, `disconnected`, `retry_exhausted`, `error`, `connected` |
| Web Overview alerts | `frontend/src/views/overview/overviewData.ts:114-144` | `consent_required`, `logged_out`, `retry_exhausted`, `error`, `disconnected` |
| Web `/qr` gateway | `frontend/src/gateway/qr.tsx:77,82` | `connected`, `waiting_for_qr` |
| Android Node bridge | `android/host-boot.mjs:81` | Forwards `payload.state` verbatim |
| Android runtime parser | `android/app/src/main/java/net/leviro/levix/NodeRuntime.kt:228-236` | Parses pipe token 0 into `HostState.whatsAppState` |
| Android home model | `android/app/src/main/java/net/leviro/levix/HomePresentation.kt:35-49` | All 12 states |
| Android FGS notification | `android/app/src/main/java/net/leviro/levix/LevixHostService.kt:439,459-469` | All 12 states |
| Android alert policy | `android/app/src/main/java/net/leviro/levix/AlertPolicy.kt:29-38` | `consent_required`, `paused`, `retry_exhausted`, `error`, `logged_out` |
| Android status sheet | `android/app/src/main/java/net/leviro/levix/WhatsAppStatusSheet.kt:92-109` | All 12 states |
| Tests (state assertions) | `tests/session.test.mjs`, `tests/session-consent.test.mjs`, `tests/account-card-state.test.mjs`, `tests/android-home-status.test.mjs`, `android/app/src/test/java/net/leviro/levix/{HomePresentationTest,AlertPolicyTest}.kt` | All 12 states |

(Additional consumers of `connected` boolean / `status` string rather than raw `state`: `src/panel/account-profile.cjs:172`, `src/automation/manage.js:214`, `src/commands/stopbot.cjs:29`, `src/commands/restart.cjs:42-46`, `src/routes/dashboard.api.esm.js:280,328,1550`.)

---

## 3. Root cause, CONFIRMED vs HYPOTHESIS

### 3.1 Why a pairing-code user sees QR wording — **CONFIRMED (multi-layer)**

1. **Overloaded backend state name (`src/core/session.js:185,872,1109`) [CONFIRMED]:** Both QR and phone-number pairing transition into `state: "waiting_for_qr"`. Although `getState()` already publishes `pairingMethod: this.#pairingIntent?.method || "qr"` (`session.js:423`) and `hasPairingCode: !!this.#pairingCode` (`session.js:422`), `legacyStatus()` (`session.js:219-227`) checks only `hasQr` — so a pairing-code session emits `status: "Connecting"` even after the code is issued.
2. **Frontend `accountCardState.ts` ignores `pairingMethod` and `hasPairingCode` (`frontend/src/utils/accountCardState.ts:143-151`) [CONFIRMED]:** `ConnectionView.tsx:268` renders `<ConnectedAccountCard status={status} variant="expanded" />` at the top of the Connection screen (and `OverviewView.tsx:242` renders the compact variant). `ConnectedAccountCard.tsx:88,214` renders `t(mapSessionToCard(status).labelKey)`. In `accountCardState.ts:143-151`, `case "waiting_for_qr"` ignores `status.pairingMethod`, `status.hasPairingCode`, and `status.pairingCode`, and unconditionally returns `labelKey: "accountCardWaitingQr"`. In all 4 locales (`i18n/*/dashboard.json:1847`, `frontend/src/i18n/translations.ts:1851,3796,5733,7669`), `accountCardWaitingQr` says `"Waiting for you to scan the QR code"` / `"بانتظار مسح رمز QR"` / `"Aguardando você escanear o código QR"` / `"Esperando que escanees el código QR"`. Thus the user sees a QR-scan status pill directly above their 8-digit pairing code (and during code generation).
3. **Frontend `SessionStatus` type omits `pairingMethod` (`frontend/src/types/index.ts:27-51`) [CONFIRMED]:** The TypeScript interface never declares `pairingMethod` or `pairingPhone`, so no frontend component reads `status.pairingMethod`.
4. **Frontend `useSocket.ts` hardcodes `"waiting_for_qr"` on `pairing_code` (`frontend/src/hooks/useSocket.ts:78-82`) [CONFIRMED]:** `handlePairingCode` sets `state: "waiting_for_qr"`, reinforcing the QR-named state without setting `pairingMethod: "pairing"`.
5. **Frontend `ConnectionView.tsx` secondary status line mislabels active pairing (`frontend/src/views/ConnectionView.tsx:295-303`) [CONFIRMED]:** While `waiting_for_qr`, `starting`, or `linking` with `linked === false`, lines 296-302 fall through to `t("sessionOffline")` (`"Session currently offline"`), contradicting the active pairing card below it.
6. **Android native layer does NOT display QR-only wording, but loses method granularity (`android/host-boot.mjs:81`, `HomePresentation.kt:37`, `LevixHostService.kt:462`, `WhatsAppStatusSheet.kt:95`) [CONFIRMED]:** `host-boot.mjs:81` drops `pairingMethod`, `hasPairingCode`, `hasQr`, and `payload.reason`. Kotlin maps `"waiting_for_qr"` to generic pairing strings (`home_pairing`: `"Engine ready · Connect WhatsApp"`, `status_pairing`: `"Pairing Needed"`), so Kotlin cannot distinguish idle vs requesting code vs awaiting code vs awaiting QR, though it does not print QR-only wording.
7. **Localization gap (`i18n/*/dashboard.json:259,1847`) [CONFIRMED]:** Both `waiting_for_qr` and `accountCardWaitingQr` are QR-specific in all 4 locales, and no pairing-code status-pill keys exist yet.

### 3.2 Why a user sees "connected" before the account is usable — **CONFIRMED + HYPOTHESIS**

1. **CONFIRMED — Premature transition to `S.CONNECTED` before Levix's own post-open initialization (`src/core/session.js:1132-1151`):**
   - `session.js:1138` calls `this.#transition(S.CONNECTED, { reason: "open", detail: null })` **before** `await this.onOpen(this.#socket, this.initializeScheduledJobs)` at `session.js:1141`.
   - Consequently, the dashboard (`ConnectedAccountCard`, `ConnectionView`, `/bot/session`, `/stats`, `/health`), Android (`HomePresentation.State.READY`, `"Your assistant is ready"`, notification `"Connected"`), and `accountProfile` all report connected/ready while `handleConnectionOpen()` (`src/core/connection.js:176-217`) has not yet finished backup activation, saving bot owner metadata, seeding owner/admin permission rosters, loading `permissions.esm.js` (`primePermissions()`), arming scheduled jobs, or fetching all group metadata (`sock.groupFetchAllParticipating()`).
   - Furthermore, `src/core/events.js:101` calls `reactions.open()` synchronously on `connection === "open"` before `handleConnectionOpen()` runs, and `messages.upsert` (`events.js:188-191`) is already armed — so commands arriving in that window run against unprimed `permissions.cjs` sync helpers (which conservatively return `false` per `src/utils/permissions.cjs:10-12,35`).
   - Also, if `activatePendingIfMatching` throws `ACTIVATION_UNSAFE` (`session.js:1143-1147`), the UI already flashed `connected` before reverting to `error`.
2. **HYPOTHESIS — Baileys / WhatsApp post-open protocol sync lag:**
   - Even after `connection: "open"` and `handleConnectionOpen()`, WhatsApp may still deliver queued offline notifications, app-state patches, LID mappings, or Signal session handshakes (especially on a newly paired companion). This is UNVERIFIED without installing `@whiskeysockets/baileys@7.0.2` and capturing a live WhatsApp device trace.

---

## 4. Readiness signals that actually exist

### 4.1 What `connection: "open"` guarantees and does not (CONFIRMED)

- **Guarantees:** The Baileys WebSocket authenticated and transitioned its connection state to `"open"` (`src/core/events.js:100-107`, `src/core/session.js:1061`); `sock.user` is populated for `resolveOwnerSocketIds` (`src/core/connection.js:227-253`).
- **Does NOT guarantee:**
  - Completion of `handleConnectionOpen()` (`src/core/session.js:1138` emits `CONNECTED` before `:1141`).
  - Completion of WhatsApp offline-notification drain, contact/LID push, or group roster push. Note `src/config/baileys.config.js:71-72` sets `syncFullHistory: false` and `shouldSyncHistoryMessage: () => false`, so Levix deliberately disables full history sync.

### 4.2 Baileys 7.0.2 sync / pending-notification events

- **NOT VERIFIABLE WITHOUT INSTALL.** `node_modules/` is absent (`ls -la node_modules` failed as expected) and no Baileys `.d.ts` or upstream source is checked into this repository (`git ls-files | grep -i baileys` returns only `src/config/baileys.config.js`, `src/diagnostics/baileysLog.cjs`, `tests/baileys-log.test.mjs`).
- Repo code confirms only the events currently subscribed in `src/core/events.js:100-231` plus `sock.ev.isBuffering?.()` (`src/core/events.js:262`), and `connection.update` fields `{ connection, lastDisconnect, qr, isNewLogin }` (`src/core/session.js:1045`). Whether Baileys 7.0.2 (or candidate 7.1.0) emits `receivedPendingNotifications` on `connection.update` reliably across first-link and reconnect when `syncFullHistory: false` MUST be verified after Phase 01 install and device trace. **Initial sync completion is NOT currently observable in Levix; do not fabricate a completion event or percentage.**

### 4.3 Levix's own post-open barriers (`handleConnectionOpen()`, `src/core/connection.js:176-217`)

Ordered execution inside `handleConnectionOpen(sock, initializeScheduledJobs)`:

| Order | Step | File:Line | Awaited? | Failure behavior |
|---|---|---|---|---|
| 1 | `activatePendingIfMatching(resetActivatedAccountCaches)` — applies staged restore for matching account, resets caches | `src/core/connection.js:177` (`src/backup/activation.cjs`) | Sync | Throws `ACTIVATION_UNSAFE` → `session.js:1143-1147` stops session to `S.ERROR` |
| 2 | `saveBotOwnerMetadata(sock)` — writes paired account as owner in `user_metadata` | `src/core/connection.js:187,274-316` | Awaited | Catches & logs internally (`:313-315`) |
| 3 | `resolveOwnerSocketIds(sock)` + `getAllOwners()` + `getAllBotAdmins()` + `bootstrapOwners(...)` + `bootstrapAdmins(...)` — seeds in-memory permission rosters | `src/core/connection.js:189-203` | Sync | Throws to `session.js:1149` (logged; session stays `CONNECTED`) |
| 4 | `primePermissions()` — lazy-imports `permissions.esm.js` so sync permission gates work | `src/core/connection.js:205` (`src/utils/permissions.cjs:26-32`) | Awaited | Catches & logs internally (`permissions.cjs:29-31`) |
| 5 | `initializeScheduledJobs(sock)` — binds live socket and arms cron/one-off jobs | `src/core/connection.js:214` (`scheduler.cjs:114`) | Sync | Throws to `session.js:1149` |
| 6 | `cacheAllGroups(sock)` — calls `await sock.groupFetchAllParticipating()` (skipped if `< 6h` fresh) | `src/core/connection.js:216,327-365` | Awaited | Catches & logs internally (`:362-364`); network RPC can take seconds |

### 4.4 Candidate observable milestones table

| Signal / Milestone | Source | File:Line | Status |
|---|---|---|---|
| Socket constructed (`createSocket` resolved) | Levix barrier | `src/core/session.js:815,851` | CONFIRMED-OBSERVABLE |
| `connection.update` `{ qr }` (QR mode: code ready; pairing mode: stanza ready to request code) | Baileys event | `src/core/session.js:1047,1065-1084` | CONFIRMED-OBSERVABLE |
| `sock.requestPairingCode(phone)` resolved | Baileys RPC | `src/core/session.js:1106-1116` | CONFIRMED-OBSERVABLE |
| `connection.update` `{ isNewLogin: true }` | Baileys event | `src/core/session.js:1052-1059` | CONFIRMED-OBSERVABLE |
| `creds.update` satisfying `isLinkedCreds(creds)` (`me.id` + (`registered !== false` \|\| `account`)) | Baileys event + Levix predicate | `src/core/events.js:127`, `src/utils/linkedCreds.cjs:17-20` | CONFIRMED-OBSERVABLE |
| `connection.update` `{ connection: "open" }` | Baileys event | `src/core/events.js:101`, `src/core/session.js:1061` | CONFIRMED-OBSERVABLE |
| Core local init done (`activatePendingIfMatching` + `saveBotOwnerMetadata` + `bootstrapOwners`/`Admins` + `primePermissions` + `initializeScheduledJobs`) | Levix barrier | `src/core/connection.js:177-214` | CONFIRMED-OBSERVABLE |
| Full group roster cache done (`cacheAllGroups` / `groupFetchAllParticipating`) | Levix barrier (network RPC, 6h TTL) | `src/core/connection.js:216,330-365` | CONFIRMED-OBSERVABLE |
| `sock.ev.isBuffering()` transitions to `false` | Baileys event-buffer API | `src/core/events.js:262` | CONFIRMED-OBSERVABLE (in code; exact timing vs WA sync UNVERIFIED) |
| `connection.update` `{ receivedPendingNotifications: true }` | Baileys event (candidate) | Not referenced in repo | UNVERIFIED (NOT VERIFIABLE WITHOUT INSTALL) |
| `messaging-history.set` / app-state sync completion | Baileys event (disabled by `syncFullHistory: false`) | `src/config/baileys.config.js:71-72` | UNVERIFIED (NOT VERIFIABLE WITHOUT INSTALL; history sync disabled) |

---

## 5. Locale coverage (`i18n/`, `frontend/src/i18n/`, `android/app/src/main/res/`)

Audited all 4 supported locales (`en`, `ar`, `pt-BR`, `es-419`) across `i18n/{locale}/{dashboard,gateway,android}.json`, generated `frontend/src/i18n/{translations.ts,gateway.generated.ts}`, and `android/app/src/main/res/values{,-ar,-pt-rBR,-b+es+419}/strings.xml`.

- **Key parity across locales (CONFIRMED):** **0 missing keys and 0 extra keys** across all 4 locales in `dashboard.json` (125 connection-related keys checked; entire file parity 0 missing/0 extra), `gateway.json` (17 connection keys), `android.json` (96 connection keys), `translations.ts` (0 missing), `gateway.generated.ts` (0 missing), and all 4 Android `strings.xml` files (0 missing).
- **Selected user-visible connection keys and exact wording issues (CONFIRMED):**

| Catalog | Key | `en` | `ar` | `pt-BR` | `es-419` | Issue |
|---|---|---|---|---|---|---|
| `dashboard` (`:1847`) | `accountCardWaitingQr` | `"Waiting for you to scan the QR code"` | `"بانتظار مسح رمز QR"` | `"Aguardando você escanear o código QR"` | `"Esperando que escanees el código QR"` | **Shown during phone pairing code flow** (`accountCardState.ts:147`) |
| `dashboard` (`:259`) | `waiting_for_qr` | `"Waiting for QR scan"` | `"بانتظار مسح رمز الـ QR"` | `"Aguardando leitura do QR"` | `"Esperando escaneo de QR"` | State-key string is QR-only in all 4 locales |
| `dashboard` (`:1504`) | `connectionPreparing` | `"Preparing pairing details from WhatsApp..."` | `"جارٍ تجهيز بيانات الربط من واتساب..."` | `"Preparando os detalhes de vinculação do WhatsApp..."` | `"Preparando los detalles de vinculación de WhatsApp..."` | Method-neutral (OK), but doesn't distinguish requesting code vs QR |
| `dashboard` (`:1488`) | `connectionFinishingLink` | `"Finishing link handshake..."` | `"جارٍ إتمام الربط مع الهاتف..."` | `"Concluindo a vinculação..."` | `"Finalizando la vinculación..."` | Present in all 4; no post-open `initializing` key exists |
| `dashboard` (`:1490`) | `connectionCreatingSocket` | `"Creating connection socket. Pairing details will appear in just a few seconds."` | `"يتم الآن إنشاء مقبس الاتصال، ستظهر بيانات الربط خلال ثوانٍ معدودة."` | `"Criando o socket de conexão. Os detalhes de vinculação aparecem em poucos segundos."` | `"Creando el socket de conexión. Los detalles de vinculación aparecerán en unos segundos."` | Shown even when resuming an already-linked session (`ConnectionView.tsx:458`) |
| `dashboard` (`:1505`) | `connectionUnlinkConfirm` | Mentions both QR and pairing code | Both | Both | Both | Method-neutral (OK) |
| `android` (`:268`) | `home_pairing` | `"Engine ready · Connect WhatsApp"` | `"المحرك جاهز · اربط واتساب"` | `"Motor pronto · Conecte o WhatsApp"` | `"Motor listo · Conecta WhatsApp"` | Generic (OK), but used for both `idle` and active pairing |
| `android` (`:81`) | `status_pairing` | `"Pairing Needed"` | `"يلزم الربط"` | `"Vinculação necessária"` | `"Se requiere vincular"` | Generic (OK), no initializing/code-ready distinction |
| `gateway` (`:74`) | `qrWaitingCode` | `"Waiting for a code…"` | Present | Present | Present | `/qr` page is QR-only |

- **Missing semantic keys (needed in Phase 02 across all 4 locales):** account-card / status labels for `requesting_code`, `awaiting_code`, and post-open `initializing` (both `dashboard.json` and `android.json`).

---

## 6. Stale-attempt and generation handling

### 6.1 How generation guards work today (CONFIRMED)

- `#generation` (`src/core/session.js:244`) starts at `0`, is captured as `startedAt` before `createSocket()` (`:785`), checked after `createSocket()` (`:823` — overtaken socket is fenced, detached, and ended), and incremented on:
  - adopting a new socket (`:854`),
  - `#destroySocket()` (`:992`),
  - `setInternetOnline(false)` when `#socket` is null (`:474`),
  - `#markTerminalIntent()` from `stop()`/`shutdown()` (`:950`),
  - `#runLogout()` (`:671`),
  - `#onClose()` (`:1167`).
- Stale callbacks dropped:
  - `#onConnectionUpdate(generation, update)`: `if (generation !== this.#generation) return;` (`session.js:1043`).
  - `#onHandshakeRejected(generation, sock, response)`: `if (generation !== this.#generation) return;` (`session.js:896`).
  - Listener teardown: `#detach(sock)` (`session.js:965-984`) invokes `disposeListeners()` from `events.js:232-241` (sets `disposed = true`, removes bindings) and `removeAllListeners("connection.update" | "creds.update")`.

### 6.2 Clearing QR and pairing code (`#clearQr()`, `src/core/session.js:1527-1539`)

`#clearQr()` nulls `this.#qr` and `this.#pairingCode`, deletes persisted QR via `deleteQrCode()`, emits `"qr_cleared"` if `hadQr` (`:1537`), and emits `"pairing_code_cleared"` if `hadCode` (`:1538`).

Lifecycle behavior:
- **Cancel (`stop()`, `:556-579`):** calls `#settleStarts()`, `#destroySocket()`, `#clearQr()` (`:572`), sets `#pairing = false`. Does NOT reset `#pairingIntent` or cancel `#pairingCodeRequest`.
- **Method switch (`ConnectionView.tsx:184-187`):** calls `POST /bot/session/stop` then user submits new `POST /bot/session/start`. Relies on `stop()` + `#open()`.
- **Restart (`reconnect()`, `:733-737`):** calls `stop()` then `start({ reason })` (with no `method`/`phone`, so if unlinked, `parseStartOptions({})` resets `#pairingIntent` to QR at `:535`).
- **Unlink (`logout()` → `#runLogout()`, `:585-722`):** marks `auth:unlink-pending` (`:640`), advances account epoch (`:656`), bumps `#generation` (`:671`), fences & calls `sock.logout()` (up to 5s timeout, `:680`), detaches & ends socket (up to 5s timeout, `:690`), wipes credentials (`:704`), calls `#clearQr()` (`:715`), clears account data (`:1356`), transitions to `S.LOGGED_OUT` (`:1363`). Does NOT reset `#pairingIntent`.

### 6.3 Confirmed paths where a stale QR, pairing code, or callback can survive (CONFIRMED)

1. **`#requestPairingCode()` has NO generation or socket guard (`src/core/session.js:1086-1130`) [CONFIRMED]:**
   - It checks only `if (!this.#pairing || this.#shuttingDown) return;` at `:1105`, `:1107`, and `:1119`.
   - If the operator cancels (`stop()`) and starts a new attempt (`start({ method: "qr" })` or `start({ method: "pairing", phone: otherPhone })`) while the old `#pairingCodeRequest` is inside its 1500ms `pairingCodeDelayMs` sleep (`:1103`) or awaiting `sock.requestPairingCode(phone)` (`:1106`):
     - `#pairing` is `true` again for the new attempt, so the stale promise passes `:1105,1107,1119`.
     - On resolve, it overwrites `#pairingCode` with the dead socket's code and emits `pairing_code` on top of the new QR or new-phone attempt.
     - On reject (caused by tearing down old `sock`), it transitions the NEW attempt to `S.ERROR` (`pairing_failed`, `:1120`).
     - While the old promise is still in flight, `:1087` (`if (this.#pairingCode || this.#pairingCodeRequest) return;`) silently drops the new attempt's pairing-code request!
2. **Offline pause and retryable close do not clear `#qr` / `#pairingCode` (`src/core/session.js:463-481,1197-1204,1439-1484`) [CONFIRMED]:**
   - `setInternetOnline(false)` destroys the socket and transitions to `S.PAUSED` without calling `#clearQr()`.
   - `#onClose()` when `!this.#isOnline` and `#scheduleRetry()` (e.g. `restartRequired`) also omit `#clearQr()`.
   - Stale QR/code remains in memory (and QR in SQLite) and is returned by `GET /bot/session` (`dashboard.api.esm.js:1875-1876`) until `#open()` runs or retries exhaust.
3. **Unlink teardown window (`src/core/session.js:680-715`) [CONFIRMED]:**
   - `#clearQr()` runs at `:715` — AFTER up to 10s of `sock.logout()` + `sock.end()` timeouts — so `GET /bot/session` can serve the old QR/code during unlink teardown.
4. **Post-await generation gaps in `#onConnectionUpdate` and `#onOpen` (`src/core/session.js:1047-1062,1141-1147`) [CONFIRMED]:**
   - `#onConnectionUpdate` does not re-check `generation !== this.#generation` after `await this.#onQr(qr)` (`:1047`).
   - `#onOpen` does not check `generation` before stopping the session on `ACTIVATION_UNSAFE` (`:1145`).
5. **Frontend stale QR/code pinning on missed socket event (`frontend/src/hooks/useSocket.ts:37-44,64-94` + `frontend/src/App.tsx:150-161`) [CONFIRMED]:**
   - `handleSession` spreads `...prev, ...snapshot`, and `snapshot` omits `qr`/`pairingCode`, so `handleSession` never clears `prev.qr`/`prev.pairingCode` even when `snapshot.hasQr === false` or `snapshot.hasPairingCode === false`.
   - `App.tsx:154-155` merges `{ ...(initialStatus || {}), ...(socketStatus || {}) }`: if `qr_cleared` or `pairing_code_cleared` is dropped over socket.io, `socketStatus.qr` / `socketStatus.pairingCode` continues overriding `initialStatus.qr: null` from HTTP polls.
6. **Stale `#pairingIntent` after `stop()` / `logout()` (`src/core/session.js:423-424,556-579,635-722,1236-1264`) [CONFIRMED]:**
   - Neither `stop()` nor unlink resets `#pairingIntent`, leaving `pairingMethod: "pairing"` and the previous `pairingPhone` in `getState()` while `IDLE` or `LOGGED_OUT`.

---

## 7. Phase 02 proposal

### 7.1 Recommendation: Extend the existing snapshot additively (do NOT replace `state`)

Recommend **extending `getState()` additively** rather than replacing `SESSION_STATES` with ADR-02's brand-new enum as the primary `state` field.

**Why:** 20+ consumers across backend (`health.cjs`, `backup/jobs.cjs`, `src/index.js`, `dashboard.api.esm.js`), web (`App.tsx`, `ConnectionView.tsx`, `ConnectedAccountCard.tsx`, `accountCardState.ts`, `OverviewView.tsx`, `overviewData.ts`, `gateway/qr.tsx`), and Android (`HomePresentation.kt`, `LevixHostService.kt`, `WhatsAppStatusSheet.kt`, `AlertPolicy.kt`) switch on the 12 raw `SESSION_STATES` strings. Replacing `state` creates unnecessary migration risk across every consumer and test suite. Keeping all 12 `state` values intact while adding explicit presentation/readiness fields gives ADR-02's semantics with zero breaking changes.

### 7.2 Minimal additive contract

1. **In `WhatsAppSession.getState()` (`src/core/session.js:386-432`):**
   - Keep all 24 existing fields (also align the fallback in `src/routes/dashboard.api.esm.js:150-171`).
   - Add 4 additive fields (matching ADR-02's concepts without breaking `state`):
     - `stage`: `"idle" | "starting" | "awaiting_qr" | "requesting_code" | "awaiting_code" | "linking" | "initializing" | "ready" | "reconnecting" | "paused" | "disconnected" | "retry_exhausted" | "logged_out" | "error" | "consent_required"`
       - Derived from `state`, `pairingMethod`, `hasQr`, `hasPairingCode`, and `#runtimeReady`.
       - Use `"initializing"` (not `"synchronizing"`) unless Phase 01 verifies a real Baileys sync-completion signal.
     - `transportConnected`: `boolean` (`true` once `connection === "open"` on the live generation).
     - `runtimeReady`: `boolean` (`true` only after `handleConnectionOpen()` completes for the live generation).
     - `attemptId`: `string` (`String(this.#generation)`, non-secret opaque token).
   - **Fix premature "connected" (`src/core/session.js:1132-1151`):**
     - On `connection === "open"`, capture `generation`, mark `#transportConnected = true`, `#runtimeReady = false`, transition to `S.LINKING` (`reason: "initializing"`, `stage: "initializing"`), then `await this.onOpen(...)`.
     - Only if `generation === this.#generation && !this.#shuttingDown` after `this.onOpen(...)` completes (without `ACTIVATION_UNSAFE`): mark `#runtimeReady = true` and transition to `S.CONNECTED` (`reason: "open"`, `stage: "ready"`).
     - Note: split `handleConnectionOpen()` or bound `cacheAllGroups()` (e.g. run fast local barriers `activatePendingIfMatching`, `saveBotOwnerMetadata`, `bootstrapOwners`/`Admins`, `primePermissions`, `initializeScheduledJobs` before `S.CONNECTED` + `runtimeReady: true`, and either await `cacheAllGroups` with a short timeout or keep it non-blocking after core readiness so a slow/failing group fetch cannot wedge the bot in `"initializing"` forever). Verify in Phase 02 whether `reactions.open()` in `events.js:101` should also wait for the local permission bootstrap.
   - **Fix `legacyStatus()` (`src/core/session.js:219-227`):** handle `hasPairingCode` (`"Pairing Code Received"`) and `pairingMethod === "pairing"` (`"Requesting Pairing Code"`).
   - **Fix stale-attempt / cleanup races (`src/core/session.js`):**
     - Capture `generation` and `sock` in `#requestPairingCode()`; abort if `generation !== this.#generation || this.#socket !== sock || !this.#pairing || this.#shuttingDown`; key `#pairingCodeRequest` by generation so a new attempt is never blocked by an abandoned RPC.
     - Re-check `generation !== this.#generation` after every `await` in `#onConnectionUpdate` and `#onOpen`.
     - Call `#clearQr()` in `setInternetOnline(false)`, `#onClose()` offline branch, `#scheduleRetry()`, and at the start of `#runLogout()` (before `sock.logout()`).
     - Reset `#pairingIntent = { method: "qr", phone: null }` on `stop()`, `#runLogout()`, and `#handleLoggedOut()`.

2. **Web frontend:**
   - `frontend/src/types/index.ts`: add optional `pairingMethod`, `pairingPhone`, `stage`, `transportConnected`, `runtimeReady`, `attemptId` to `SessionStatus`.
   - `frontend/src/hooks/useSocket.ts` & `frontend/src/App.tsx`: when `handleSession` receives `hasQr === false` / `hasPairingCode === false`, explicitly set `qr: null` / `pairingCode: null` in `socketStatus` so missed `*_cleared` events cannot pin stale codes; in `handlePairingCode`, also set `pairingMethod: "pairing"` and `hasPairingCode: true`.
   - `frontend/src/utils/accountCardState.ts`: branch on `stage` (with fallback to `state` + `pairingMethod`/`hasPairingCode`) so `requesting_code` / `awaiting_code` render pairing-code labels, `awaiting_qr` renders QR label, and `initializing` renders `"Initializing..."` (never `"Connected"`).
   - `frontend/src/views/ConnectionView.tsx`: fix `:295-303` subtitle for active pairing/starting/linking/initializing states (stop showing `"Session currently offline"`); align `:451-461` (`connectionCreatingSocket`) so linked reconnects and `initializing` show truthful copy; show method-specific spinner text when `stage === "requesting_code"` vs `"awaiting_qr"`.

3. **Android native layer:**
   - `android/host-boot.mjs:78-82`: append optional pipe fields `whatsapp session ${state}|${code}|${reason}|${stage}|${pairingMethod}` (or JSON-safe trailing fields, no phone number/code/QR).
   - `NodeRuntime.kt:228-236` & `HostState.kt:28-31,187-203`: parse optional `stage` and `pairingMethod` while defaulting gracefully if absent.
   - `HomePresentation.kt`, `LevixHostService.kt`, `WhatsAppStatusSheet.kt`: use `stage` (falling back to `whatsAppState`) so `initializing` shows connecting/initializing rather than `READY`, and `requesting_code`/`awaiting_code`/`awaiting_qr` show truthful pairing copy.

4. **i18n (`i18n/{en,ar,pt-BR,es-419}/{dashboard,android}.json` + `npm run i18n:build`):**
   - Add keys for `accountCardRequestingCode`, `accountCardWaitingCode`, `accountCardInitializing`, `connectionRequestingCodeBody`, `connectionInitializingAccount`, and Android `status_initializing` / `home_initializing` / `home_initializing_body` across all 4 locales (reviewed per `docs/TRANSLATING.md` / Q-19).

### 7.3 Files to change in Phase 02 & migration risk per consumer

| File | Change | Migration risk |
|---|---|---|
| `src/core/session.js` | Additive `stage`/`transportConnected`/`runtimeReady`/`attemptId`, hold `S.CONNECTED` until post-open barriers, generation-guard `#requestPairingCode`, fix `#clearQr()` & `#pairingIntent` resets | **Medium** — tests that assert `session.state === "connected"` immediately on `open` before `onOpen` resolves will need to await `onOpen` or check `stage: "initializing"` |
| `src/core/connection.js` | Bound/separate `cacheAllGroups` or expose core-ready vs groups-cached barrier | **Low** — internal to `handleConnectionOpen` |
| `src/routes/dashboard.api.esm.js` | Add missing default fields to `sessionState()` fallback (`:150-171`) | **Low** — strictly additive |
| `frontend/src/types/index.ts` | Add optional fields to `SessionStatus` | **Low** — additive TypeScript fields |
| `frontend/src/hooks/useSocket.ts`, `frontend/src/App.tsx` | Clear `qr`/`pairingCode` when `hasQr`/`hasPairingCode` is false; include `pairingMethod` on `pairing_code` | **Low** — prevents stale code pinning |
| `frontend/src/utils/accountCardState.ts`, `frontend/src/views/ConnectionView.tsx` | Use `stage`/`pairingMethod` for labels and subtitles | **Low** — update `tests/account-card-state.test.mjs` |
| `android/host-boot.mjs`, `NodeRuntime.kt`, `HostState.kt`, `HomePresentation.kt`, `LevixHostService.kt`, `WhatsAppStatusSheet.kt` | Pass and render optional `stage`/`pairingMethod`; fallback to `whatsAppState` | **Low** — backward-compatible pipe extension; update `HomePresentationTest.kt` |
| `i18n/{en,ar,pt-BR,es-419}/{dashboard,android}.json` (+ generated outputs) | Add pairing-code & initializing strings in all 4 locales | **Low** — verified by `npm run i18n:check` |
| Unchanged consumers (`health.cjs`, `backup/jobs.cjs`, `AlertPolicy.kt`, `src/index.js`, `gateway/qr.tsx`, `overviewData.ts`, `account-profile.cjs`) | No breaking change because all 12 `SESSION_STATES` values stay intact | **Very low** — verify with existing unit tests |

### 7.4 Tests to write in Phase 02

1. `tests/session.test.mjs`:
   - `start({ method: "pairing", phone })` exposes `stage: "requesting_code"` → `"awaiting_code"`, `pairingMethod: "pairing"`, `hasPairingCode: true`, updated `legacyStatus`.
   - Fast `stop()` + `start({ method: "qr" })` (and phone switch) during `pairingCodeDelayMs` / in-flight `requestPairingCode` drops stale resolve AND stale reject; new attempt succeeds unaffected.
   - `setInternetOnline(false)` and `#scheduleRetry()` and early `#runLogout()` clear `#qr` / `#pairingCode` and emit `qr_cleared` / `pairing_code_cleared`.
   - `stop()` and `logout()` reset `#pairingIntent` so `pairingPhone` does not leak in `IDLE`/`LOGGED_OUT`.
   - `connection: "open"` stays `stage: "initializing"`, `transportConnected: true`, `runtimeReady: false` until `onOpen` resolves; only then reaches `state: "connected"`, `stage: "ready"`, `runtimeReady: true`; socket close during `onOpen` prevents late `CONNECTED` transition; `ACTIVATION_UNSAFE` transitions to `ERROR` without flashing `CONNECTED`.
2. `tests/account-card-state.test.mjs`:
   - `waiting_for_qr` + `pairingMethod: "pairing"` (with and without `hasPairingCode`) maps to pairing-code labels, never `accountCardWaitingQr`.
   - `waiting_for_qr` + `pairingMethod: "qr"` keeps `accountCardWaitingQr`.
   - `stage: "initializing"` maps to non-connected initializing state (`showProfile: false`).
3. `tests/android-home-status.test.mjs` + `android/app/src/test/java/net/leviro/levix/HomePresentationTest.kt`:
   - Extended `whatsapp session` line parsing (3-part legacy and 5-part extended).
   - `initializing` stays non-`READY` (`State.STARTING`); `awaiting_code` vs `awaiting_qr` map cleanly without breaking existing `HomePresentationTest` / `AlertPolicyTest`.

---

## Metrics (if applicable)

N/A — read-only Phase 00 audit; no runtime measurements taken.

## Visual evidence (if applicable)

BLOCKED — no built/running panel or Android device in this audit run. Capture before/after screenshots across `en`, `ar` (RTL), `pt-BR`, `es-419` during Phase 02/06.

## Remaining risks / blockers

- `node_modules/` is absent, so Baileys 7.0.2 (and candidate 7.1.0) `connection.update` / `receivedPendingNotifications` behavior is UNVERIFIED until Phase 01 installs dependencies and inspects upstream types/source.
- Local toolchain mismatch (Node `v24.19.0` vs `.node-version` `24.22.2`) remains for the orchestrator/owner to resolve.
- Real WhatsApp device traces (first-link pairing code + QR + reconnect) are BLOCKED until an authorized dedicated test account and device are available.

## Next phase recommendation (do not start without owner approval)

Complete Phase 01 (Baileys verification + clean install) first so `connection.update` / `receivedPendingNotifications` behavior in the target Baileys version can be verified against real types/source; then execute Phase 02 using the minimal additive snapshot extension in §7.
