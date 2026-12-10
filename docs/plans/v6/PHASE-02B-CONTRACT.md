# Phase 02b — connection presentation contract

Written by the orchestrator before implementation, so the backend, the panel and Android render one
contract instead of three state machines. Every implementer brief for Phase 02b points at this file.

Base: `main` at `4706702`. Phase 02a lands first and owns runtime readiness.

## 1. What stays

All 12 `SESSION_STATES` values in `src/core/session.js` keep their current strings and meanings. No
value is added, renamed or removed. Every existing `getState()` field keeps its name, type and
meaning, `status` (the legacy string) included. Android's 3-token `whatsapp session <state>|<code>|<reason>`
line keeps parsing. A consumer that reads only `state` keeps working.

## 2. Snapshot fields

Phase 02a adds two. Phase 02b adds three more. All five are non-secret and in memory only.

| field | type | owner | meaning |
|---|---|---|---|
| `transportConnected` | boolean | 02a | Baileys reported `connection: "open"` for the live generation |
| `runtimeReady` | boolean | 02a | the required post-open initialization completed for the live generation |
| `stage` | string | 02b | the one presentation value every surface renders from |
| `attemptId` | string | 02b | `String(#generation)`, opaque, so a consumer can drop a stale snapshot |
| `receivedPendingNotifications` | boolean | 02b | Baileys' per-generation offline-notification milestone |

`receivedPendingNotifications` is diagnostic only. It gates nothing, defines no readiness, and no
surface renders it. Baileys sets its flag on each received `offline` stanza with no once-only guard
and no guarantee it arrives at all (`PHASE-00-PLAN.md §2.4`), so Levix resets it to false for every
new socket generation, tolerates its absence, and tolerates repetition.

Never publish the QR payload, the pairing code, or a phone number in a new field. `hasQr` and
`hasPairingCode` stay the only booleans about them, and `pairingPhone` keeps its current rule
(present only while `pairingMethod === "pairing"` and an attempt is live).

## 3. `stage` values and derivation

15 values: `idle`, `starting`, `awaiting_qr`, `requesting_code`, `awaiting_code`, `linking`,
`initializing`, `ready`, `reconnecting`, `paused`, `disconnected`, `retry_exhausted`, `logged_out`,
`error`, `consent_required`.

Derived in `src/core/session.js` and nowhere else, in this order:

1. `state === "connected"` → `ready`.
2. `transportConnected && !runtimeReady` → `initializing`. This is why 02a keeps the pre-open state
   during initialization: the transport is open and the account is not usable yet, on a first pair
   and on every reconnect alike.
3. `state === "waiting_for_qr"` and `pairingMethod === "pairing"` → `awaiting_code` when
   `hasPairingCode`, else `requesting_code`.
4. `state === "waiting_for_qr"` and `pairingMethod === "qr"` → `awaiting_qr` when `hasQr`, else
   `starting`. A socket that has not received the QR stanza yet is connecting, not waiting.
5. otherwise the state's own name: `idle`, `starting`, `linking`, `reconnecting`, `paused`,
   `disconnected`, `retry_exhausted`, `logged_out`, `error`, `consent_required`.

`legacyStatus()` gains the two missing cases: `pairingMethod === "pairing"` without a code reads
"Requesting Pairing Code", with a code reads "Pairing Code Received". Every other legacy string is
unchanged.

## 4. i18n keys

Exact names. English text as given. `ar`, `pt-BR` and `es-419` are required for every key
(`i18n/locales.json`), reviewed per `docs/TRANSLATING.md`.

`i18n/<locale>/dashboard.json`:

| key | English |
|---|---|
| `accountCardRequestingCode` | Requesting a pairing code |
| `accountCardWaitingCode` | Waiting for you to enter the pairing code |
| `accountCardInitializing` | Setting up your account |
| `connectionRequestingCodeBody` | Asking WhatsApp for a pairing code for this number. |
| `connectionWaitingCodeBody` | Enter the code in WhatsApp, Linked devices, Link with phone number. |
| `connectionInitializingAccount` | Connected to WhatsApp. Setting up your account. |

`i18n/<locale>/android.json`:

| key | English |
|---|---|
| `status_initializing` | Initializing |
| `status_requesting_code` | Requesting code |
| `status_waiting_code` | Waiting for code |
| `home_initializing` | Setting up your account |
| `home_initializing_body` | Connected to WhatsApp. Levix is finishing setup. |

Arabic keeps the project's existing tone in `i18n/ar/*.json`. A command, a prefix or a number inside
an Arabic string is wrapped in U+2066 and U+2069 (`tests/bidi-command-text.test.mjs`).

## 5. Panel rendering

`frontend/src/types/index.ts`: add `stage`, `transportConnected`, `runtimeReady`, `attemptId`,
`receivedPendingNotifications`, `pairingMethod` and `pairingPhone` as optional fields on
`SessionStatus`. Optional, because an older backend answers without them.

`frontend/src/utils/accountCardState.ts`: branch on `stage` first, and fall back to today's `state`
switch when `stage` is absent. Mapping:

| stage | labelKey | tone | showProfile | pulsing | action |
|---|---|---|---|---|---|
| `ready` | `connected` | ok | true | false | manage |
| `initializing` | `accountCardInitializing` | neutral | false | true | manage |
| `requesting_code` | `accountCardRequestingCode` | warn | false | true | manage |
| `awaiting_code` | `accountCardWaitingCode` | warn | false | true | manage |
| `awaiting_qr` | `accountCardWaitingQr` | warn | false | true | manage |

Every other stage keeps the label, tone, action and pulse its `state` produces today.
`shouldShowProfile()` keeps `state === "connected" && connected !== false` as the only profile
condition, so `initializing` never shows a profile.

`frontend/src/hooks/useSocket.ts` and `frontend/src/App.tsx`: a snapshot with `hasQr === false` sets
`qr: null`, and `hasPairingCode === false` sets `pairingCode: null`, so a dropped `qr_cleared` or
`pairing_code_cleared` event can no longer pin a dead code on screen. `handlePairingCode` also sets
`pairingMethod: "pairing"` and `hasPairingCode: true`.

`frontend/src/views/ConnectionView.tsx`: stop showing the offline subtitle while a stage is active
(`starting`, `awaiting_qr`, `requesting_code`, `awaiting_code`, `linking`, `initializing`,
`reconnecting`). Show `connectionRequestingCodeBody` for `requesting_code`,
`connectionWaitingCodeBody` for `awaiting_code`, and `connectionInitializingAccount` for
`initializing`. No redesign: same components, same layout, truthful strings.

## 6. Android rendering

`android/host-boot.mjs`: the session line becomes
`whatsapp session <state>|<code>|<reason>|<stage>|<pairingMethod>`. The first three tokens keep
today's meaning and order. `<code>` keeps today's meaning and never carries a pairing code, a QR
payload or a phone number.

`<reason>` is free text from a WhatsApp close and can itself contain `|`, which today lands
harmlessly in the third field because `NodeRuntime.kt:250` splits with `limit = 3`. With two tokens
after it, an unescaped pipe would be read as a stage. So `host-boot.mjs` replaces every `|` in
`<reason>` with a space before it prints the line, and the parser moves to `limit = 5`. Both halves
ship in the same APK, so no build ever sees the other half's format.

`NodeRuntime.kt` and `HostState.kt`: parse tokens 4 and 5 when present, default to null when absent,
and never log them beside a phone number. A 3-token line stays valid input, so an older host line
still yields state, code and reason with no stage.

`HomePresentation.kt`, `LevixHostService.kt`, `WhatsAppStatusSheet.kt`: render from `stage` when it is
present, from `whatsAppState` when it is not. `initializing` renders as a connecting or setup state
and never as READY. `requesting_code` and `awaiting_code` render pairing-code copy, `awaiting_qr`
renders QR copy. `AlertPolicy.kt` keeps its current behaviour.

## 7. Tests

- `tests/session.test.mjs`: every `stage` value from a driven transition; `attemptId` changes with
  the generation; `receivedPendingNotifications` false on a new generation, true after one `offline`
  stanza, unchanged after a repeat, false again after the socket is replaced; `legacyStatus` for both
  pairing-code cases.
- `tests/account-card-state.test.mjs`: the five stage rows above; `waiting_for_qr` plus
  `pairingMethod: "pairing"` never reads as the QR label; a snapshot without `stage` keeps today's
  mapping.
- `tests/android-home-status.test.mjs` and `HomePresentationTest.kt`: 3-token and 5-token lines;
  `initializing` is not READY; `awaiting_code` and `awaiting_qr` map to different copy.
- `npm run i18n:check` and `npm run build:frontend` are orchestrator gates, not implementer work.

## 8. Out of scope

No new state value, no database migration, no new setting, no new environment variable, no UI
redesign, no change to the Terms gate, to `classifyDisconnect()`, or to the retry ladder. Phases 03
to 07 are not in this release.
