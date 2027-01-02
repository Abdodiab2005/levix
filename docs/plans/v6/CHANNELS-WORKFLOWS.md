# Telegram, interaction, relay and workflows

## Telegram integration

Use user's own Telegram Bot Token (BotFather), not a Telegram personal account, not a central public Leviro bot. Token encrypted/vaulted; masked setup, validate via getMe, connect/disconnect/rotate/health. Long polling is suitable for local installations without public inbound port; only one consumer per token, manage offset/restart/backoff/rate limits. Verify current Bot API limits and privacy-mode behavior in A0; webhook not required. Dedicated adapter owns lifecycle, never stops/restarts WhatsApp unnecessarily.

App discovers users/groups through actual Bot API updates; do not expose raw IDs as setup burden. List friendly display name/avatar where available, username as hint, pending/allowed/blocked, owner/admin selection, group controls. New users default pending; no automatic access from a name match or first contact. First owner chosen from authenticated local panel with verified user who contacted bot; prevent last-owner lockout. Explicit allow/deny, per-user roles, per-group command policy, group membership and channel admin checks. Distinguish extension publisher categories from user roles. Identifiers remain immutable scoped Telegram IDs internally. Bot only sees messages made available under Telegram rules; no claim to read arbitrary history or personal account chats.

Settings inherit common WhatsApp/general settings by default (prefix, language, command enablement/permissions policy, AI provider, progress), individual overrides e.g. WhatsApp ! vs Telegram .; group identities, owner/allowlists, membership and per-channel destinations stay separate. No blind copying of WhatsApp JIDs/roles. Paid AI Auto Reply via BYOK, scoped and off until configured; Free commands, tools, file conversion, voice transcription and manual AI retain existing entitlement limits. Use platform-specific capability flags for differences in stickers, media, reactions, group operations, size limits. No unsupported capability silently succeeds.

## Interactive messages

Typed functions, not raw protocol/model-generated JS: message.confirm, message.select, message.buttons (proposed IDs). Model only supplies validated parameters; Core binds action id, approved target, permitted choices, actor, chat, expiry and one-time callback token to server-side local state. Render platform-specific WhatsApp/Baileys and Telegram keyboards through adapters; parser normalizes reply/button callback into canonical event and revalidates original action. Test real WhatsApp clients: protocol support alone is not proof of rendering; text-numbered fallback always usable if buttons unavailable. Escape text and mentions; enforce platform limits; no arbitrary URL/action injection, no replay, stale button, forwarding attack or unauthorized member confirmation. Group closed/read-only rules apply to both interactive prompt and final action. Direct explicit commands may satisfy low-risk user intent; destructive moderation actions use policy-driven confirmation.

### One function

One builder owns every interactive message (`buildInteractive`, proposed name). It takes a typed `confirm`, `select` or `buttons` request and returns the WhatsApp content and its numbered text fallback. `deliver` sends it. A test fails when another module writes `interactive` content.

One reader takes the reply, whether a tap or a typed number. It finds the pending action in local state, checks actor, chat and expiry, and runs it through `invoke`. Link, call and copy buttons need no reader.

### Callers

Proposed owner direction, added 2027-01-01. It authorizes no implementation, push, merge or release.

| Caller | What it sends | A choice runs |
|---|---|---|
| Confirmations: send a PDF, delete data, destructive moderation | Confirm and Cancel | the confirmed action; the panel keeps its dialog |
| `!todo` | a list of open tasks | removes the task (see [DATA-PAGES.md](DATA-PAGES.md#open)) |
| `!debt` | a "settled" button on a debt | marks the debt as settled |
| `!help` | a list of the commands this person may run | the command's help |
| Scheduled messages | optional buttons, a list or a poll | nothing |
| AI tool, like `create_poll` | buttons or a list; the model gives text and choices only | nothing |

"Nothing" means the choice arrives as an ordinary reply. A tap on a message written by a person, a schedule or the model never runs a command or an approval. Button ids are made by Core.

There is no command for writing buttons in chat: the schedule and the AI tool cover it.

### Scheduled messages

The schedule is the only panel screen that writes buttons, lists and polls. One schedule takes one or several recipients. Sends to several recipients are paced. This needs a migration: a schedule holds one recipient and no buttons today.

The form hides what a recipient cannot take, and the send checks again, because a group can close after saving.

| Recipient | Link, copy and call buttons | Reply buttons and lists | Poll |
|---|---|---|---|
| A person | yes | yes | yes |
| An open group | yes | yes | yes |
| A group where only admins send | after a phone test | refused | after a phone test |
| A channel | after a phone test | refused | after a phone test |
| Status | refused | refused | refused |

"After a phone test" means refused until the test passes.

### Status posts

Posting to status from the schedule is new: Levix sends no status today. It is free. It gets the phone's three audiences: all contacts, all contacts except some, and only the chosen ones. To settle first: where the contact list comes from, and whether the bot can read the phone's own setting.

Levix puts every file in the format WhatsApp reads before sending it, on every platform.

| Post | Sent as | Status limit |
|---|---|---|
| Voice | OGG/Opus voice note with duration and waveform | 90 seconds |
| Video | MP4, H.264 and AAC, with a thumbnail | 90 seconds |
| Image | JPEG with a thumbnail | the schedule media size limit |

A file that cannot be converted is refused when the schedule is saved, with the reason.

Done when each kind, sent from desktop and from Android, plays on a real phone with its thumbnail and duration.

### Media tools in the schedule

The schedule form offers the media tools of the shared [Toolkit](TOOLS-ARTIFACTS.md), for status and for any other recipient:

- Video and voice: pick the part to keep, as in WhatsApp status. A longer file for status is trimmed to a chosen 90 seconds, never cut silently. For other recipients, trimming is optional.
- Video: compress and mute. Image: crop, rotate, resize and compress.

There is no canvas editor: no drawing, text or layers. A tool that is missing is added to the Toolkit, and the schedule form only calls it.

Android gains the phone's hardware H.264 encoder (FFmpeg `h264_mediacodec`), because its FFmpeg has none. x264 stays out for its licence.

Open before building:

- Prove the hardware encoder from the FFmpeg process on real phones, and measure the size it adds.
- Scheduled media is capped at 20 MB. The upload limit has to be higher, so that a long video can be uploaded and trimmed.
- Scheduled audio goes out today in its uploaded format, as a file. Voice status needs conversion.

### Plus

| Plus | Free, unchanged |
|---|---|
| Buttons and lists in schedules, the AI tool, `!todo`, `!debt` and `!help` | the text form of those commands |
| Scheduled polls | `!poll` and the AI `create_poll` tool |
| Confirm and Cancel buttons | confirmation by a numbered reply |
| | the copy button on the password reset code |

Confirmation and account recovery never depend on Plus. Status posting and its audiences are free.

### Order

1. The builder and the reader, after step 6 of [A1-PLAN.md](A1-PLAN.md) (`deliver`). They do not wait for Telegram.
2. Confirmations.
3. `!todo`, `!debt` and `!help`.
4. Scheduled messages.
5. The AI tool.
6. Media conversion and tools in the schedule.
7. Status posting and its audiences.

Each button type is tried on a real phone, in a private chat and in a group, before a caller depends on it. The copy button on Android is the only one tried so far.

## Relay and manual transfer

Manual !towhatsapp / !totelegram (respect channel prefix) transfers selected/quoted message and supported attachments/caption to an explicitly authorized default destination. Default is own private chat if verified/configured; allow selecting another authorized chat from UI, preview before cross-chat delivery. No destination guess or silent fallback. Include text, images, audio, video, files where platform supports them; define behavior for albums, stickers, quotes, polls and unsupported types. Respect source privacy and permissions, attachment limits, protected content, target group restrictions and final delivery guard. Reuse Relay concepts (inspect actual Relay repo in A0 before reuse, review licence). Relay links source -> destination with explicit direction, filters, transformations, optional bidirectional rules, enable/disable and bounded history. Avoid loops via provenance/correlation/dedupe, hop limits and suppression of system-generated echoes; no history replay or flood. Basic manual transfer Free; advanced automatic relay policies Plus per product scope.

## Workflow model

[AI call workflows](AI-VOICE-CALLS.md) require Plus. They can react to call events, request a permitted call or run an authorized workflow during a call. Check Plus in graph validation, nested imports and execution. Ordinary workflows keep their existing tiers. Free web search cannot invoke a workflow.

Mobile compact node/selection list (mini n8n), not huge canvas. Versioned declarative DAG: trigger, typed conditions, ordered action nodes, input bindings to authorized prior outputs, optional approval/delivery. First nodes: manual, schedule, allowed message/media/reaction event; basic condition; local tools; AI BYOK; MCP call; artifact create; approved delivery. Advanced branches, bounded loops and advanced triggers/schedules/history Plus. Validate graph schema, allowed nodes/capabilities/versions, acyclicity unless explicit bounded loop, variable types, maximum nodes/steps/concurrency, time/bytes/token budget; no eval, scripts, arbitrary expressions or dynamically chosen privilege. Every node invokes Core pipeline, not raw services. Model-assisted creation is optional stretch, creates draft only.

State: draft -> validated -> enabled/paused; run states use Job Runtime. UI test run with mock/explicit selected data, show node status and errors, pause/cancel, inspect bounded history, confirm before enabling event/recurring execution. No blind retries of external writes. Recheck grants/entitlement/destination for every execution; if entitlement lapses, pause paid workflows and show reason. Scheduled tasks require running local host and connectivity; no 24/7 claim when app stopped. Android background scheduling respects platform constraints and existing foreground service.

## Share into Levix (Android)

From any Android app, the operator can share photos, videos, audio, PDFs, documents or text into Levix via an exported share activity (`ShareTargetActivity`) handling `ACTION_SEND` and `ACTION_SEND_MULTIPLE` for `image/*`, `video/*`, `audio/*`, `application/*`, and `text/*`.

- **Native intake and security**: Accepts only `content://` URIs; rejects `file://` and any URI whose authority belongs to Levix's own package or `FileProvider`. Caps each share at 10 items and 64 MiB per file (unknown or zero-byte sizes are refused). Never takes persistent URI grants; forwards temporary read grants via `ClipData` only while the panel needs them, and ignores any sender extras that could choose a recipient or action. Nothing is sent without an explicit tap in the panel.
- **Gates and one-shot hand-off**: Validated shares park in memory (`PendingShares`) and open `PanelActivity` on `#share` (or `MainActivity` first when onboarding is incomplete or the host service is stopped). Login, Terms consent, and onboarding gates apply as for any panel screen; the parked items survive those gates and are consumed once via `LevixHost.takePendingShare()` (which requires an authenticated panel session) into the existing activity-owned host source registry (`StickerSources` / `/__levix-host/source/{token}`).
- **Panel `#share` screen**: Lists the shared items and shows only actions valid for their type (unsupported combinations are hidden, not disabled):
  - **Send now**: picks a recipient and sends immediately via `POST /dashboard/api/share/send` (streams files via `uploadHostForm`; no file bytes enter JS).
  - **Schedule**: opens `#schedules` with the single file or text prefilled (with the schedule's media tools).
  - **Post to status**: opens `#schedules` in status mode with a single image, video or audio file prefilled.
  - **Make a sticker**: hands a single stickerable image or video (up to 16 MiB) into the existing Sticker Studio flow (`uploadHostSource`).
  - **Merge PDFs**: hands 2 or more PDFs into the existing `#pdf` merge screen.
  - Text-only shares offer **Send now** and **Schedule**.
- **Backend send-now**: `POST /dashboard/api/share/send` requires an authenticated operator panel session, is rate-limited, validates the recipient with the schedule's shared recipient helper (refusing `status@broadcast` and malformed JIDs), verifies `accountEpoch` and session validity before delivery, and delivers through the existing guarded send path (`sendBotMessage` + `deliveryGuard` on `withOutboundSavers`). Inline images, video and audio go as media via the schedule's media kind and payload builder; everything else goes as a document with its file name.

## Portable workflows

File format .levix-workflow.json, schema/version, nodes/edges, parameter placeholders, required capabilities/plugin versions, localization and compatibility metadata. Export/share/import/backup Free. Never export API tokens, credentials, raw chat identities, private content or logs by default. Import validates bounded size/schema and entire required entitlement set; Free import containing paid nodes is refused for activation/import as specified, with actionable missing capabilities, no partial execution or auto-upgrade. Resolve bindings for account/chat/MCP/resources explicitly; import disabled, never auto-run. Dedupe or rename conflicts. Backup includes workflows, revisions, enable state metadata and safe settings; restore disabled until rebind/review unless same verified installation and approved restore policy. Separate opt-in encrypted full backup of secrets/artifacts under existing contract. Test downgrade/revocation, paid capability sneaked through nested graph, cross-instance import, malformed payload, duplicate ID, cycles and stale approvals.
