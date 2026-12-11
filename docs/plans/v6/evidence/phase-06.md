# Phase 06 evidence: UI/UX

Date: 2026-12-11. Visual baseline: `main` at `92db771`. Visual result: `main` at `971e81e`. Merged as four PRs: header #224, Android text #226, Connection controls #227, status dot #230.
Platform for local checks: Linux x64, Node v24.19.0, offline. Browser: Google Chrome through Playwright. Kotlin tests ran only on the CI runner.

Scope is the Connection flow: Android home status text, the dashboard account card, the Connection screen and its header. The visual identity and the design system are unchanged. No new primitive was added.

## Audit findings and fixes

| id | finding | evidence of the defect | fix | PR |
| --- | --- | --- | --- | --- |
| U1 | The panel header title truncated to one letter on a 375 px screen at large text. | `before/connected--en-light-375x812-largetext.png` | The header wraps; the title may take two lines. | #224 |
| U2 | While the session was reconnecting, only Stop and an overflow menu were offered. Reconnect now was offered only when connected. | `before/reconnecting--en-light-1280x900.png` | Reconnect now is shown for `connected` and `reconnecting`. | #227 |
| U3 | The retry-in-seconds notice was a hand-built box. | source | `Callout tone="warn"`. | #227 |
| U4 | On Android the Unlink action sat in an overflow menu with one item (rule R5). | source, `connectionControls` table | A single secondary action is an `IconButton`; the confirm dialog is unchanged and is the only path to unlink. | #227 |
| U5 | The QR image alt text was one English string in every language. | `capture.mjs` waited on the English alt in Arabic and found it | `connectionQrAlt` in four locales. | #227 |
| U6 | The phone field had no accessible name, the pairing code used a hand-rolled `dir="ltr"` div instead of `CodeText`, a failed clipboard copy was an unhandled rejection. | source | label, `CodeText`, translated copy-failed toast. | #227 |
| U7 | Control visibility was spread over inline booleans. | source | One pure function, `connectionControls`, with a table test over every state, stage, Android and linked combination (4425 checks). | #227 |
| U8 | The Android status sheet and the offline alert printed the raw reason token (`offline`, `proxy_invalid`, a Baileys description) and, for an unknown state, the raw state. | source | Every known reason maps to a string resource in `en`, `ar`, `pt-BR`, `es-419`; an unknown one shows one generic localized line; the numeric close code stays as a suffix. | #226 |
| U9 | The host log text could print an exception message. | source | String resources `log_empty` and `log_read_failed`. | #226 |
| U10 | The account card printed the state word in a pill beside a dot and an icon, on a status line of its own. Requested by the owner: the word is unnecessary and the dot belongs in the free space at the top of the card. | `before/reconnecting--en-light-1280x900.png`, `before/connected--ar-dark-375x812.png` | The state is one `StatusDot` at the end of the name row. Its label is the tooltip and the screen reader text; it pulses while the session is changing. The state icon left with the line. The attempt counter and the spinner stay on a line that exists only while one is shown. | #230 |

Reviewed with no change: the account card refresh icon refreshes the WhatsApp profile and appears only when connected. Stop, Reconnect and Unlink stay distinct: Stop and Reconnect are labelled icon buttons, Unlink is a danger item behind a confirmation dialog.

## Visual evidence

`capture.mjs` (this folder) mounts the built panel against a fake backend on localhost, refuses every non-local network destination, and captures the Connection screen. 25 shots per run:

- 9 states in English, light, 1280x900: `connected`, `reconnecting`, `retry_exhausted`, `logged_out`, `error`, `waiting_for_qr`, `consent_required`, `disconnected`, `idle`.
- Arabic dark (RTL), 375x812, for the same states that apply on a phone.
- `pt-BR` and `es-419` dark, 375x812, `connected` and `reconnecting`.
- English light, 375x812, large text, for `connected`, `reconnecting`, `error`.

Six automatic checks per shot, 150 per run: no horizontal overflow, document direction matches the language, every visible button has an accessible name, touch targets are at least 40 px, no raw i18n key is visible, no page error or failed request.

| run | commit | result |
| --- | --- | --- |
| `before/` | `92db771` | 150 checks, 150 PASS, 0 FAIL |
| `after/` | `971e81e` plus the harness | 150 checks, 150 PASS, 0 FAIL |

The automatic checks pass on both sides. The defects U1 and U2 are visible in the screenshots, not in the check results. Compare `before/reconnecting--en-light-1280x900.png` with `after/reconnecting--en-light-1280x900.png` (a reconnect button and a Callout appear, the status word is gone and the dot is in the top corner), and the three `largetext` pairs (the title is no longer cut).

NOT RUN: native Android screenshots (the status sheet, the notification, the home screen). No device or emulator was attached, and the owner's personal device is off limits for screen capture. The WebView branch (`window.LevixHost` present, which hides Restart and makes Unlink a lone icon button) is covered by the `connectionControls` table and not by a screenshot.

## Verification

| check | result |
| --- | --- |
| `node tests/run.mjs connection` | PASS, 4550 checks |
| `node tests/run.mjs ui` | PASS, 10877 checks |
| `node tests/run.mjs account-card` | PASS, 268 checks (includes the dot-only and no-status-line checks) |
| Mutation: a `StatusPill` word put back in the card | FAIL by name (`the status is a dot with no visible word`) |
| `node tests/run.mjs android` (locale parity, home status) | PASS, 157 checks |
| `npm run i18n:check` | PASS |
| `npm run lint` | PASS, 0 errors |
| `tsc --noEmit` (frontend) | PASS |
| Kotlin unit tests (`WhatsAppReasonTextTest`) | PASS on the CI android job of #226. NOT RUN locally: offline Gradle needs a re-staged Node runtime. |
| Mutation: `reconnect` only when connected | FAIL by name (`reconnecting ... -> reconnect`), every reconnecting row |
| Mutation: `unlink` always true | FAIL by name (`... -> unlink`), rows with `canUnlink=false` |
| Mutation: `restart` always true | FAIL by name (`android=true ... -> restart`) |

One existing check, `tests/connection-unlink-ui.test.mjs`, asserted `!unlinkIncomplete` inside `ConnectionView.tsx`. The rule moved to `connectionControls.ts`, so the check now reads that file and also asserts the view calls `connectionControls({`. No assertion was weakened.

## Locales

All four locales (`en`, `ar`, `pt-BR`, `es-419`) carry every new key (`connectionQrAlt`, `connectionReconnectNow`, and 13 Android strings). `npm run i18n:check` and the Android locale parity tests pass. Arabic RTL is exercised in the harness; the Arabic translations were not reviewed by a native speaker in this phase.

## Remaining risk

- Native Android rendering of the new strings in four languages is unverified (above).
- Large text was captured in English only.
- The status is conveyed by dot color, pulse, tooltip and screen reader text. With the word and the icon gone, a sighted user who cannot tell the colors apart has the tooltip and the Connection card text ("Reconnecting...") as the only other cue.
- The fake backend returns canned session states. It proves the screen reacts to each state, not that the real session produces it.
