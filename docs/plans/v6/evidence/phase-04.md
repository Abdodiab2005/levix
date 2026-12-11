# Phase 04 evidence: Progress Reactions

Date: 2026-12-11. Base `4b3dbf4`. Delivered as two PRs: the lifecycle (#228) and the caller migration (this PR).
Platform for local checks: Linux x64, Node v24.19.0, offline. No live WhatsApp account was used.

## What changed

A status message can carry a semantic `phase`. With a phase, progress is one reaction on the trigger message instead of a text bubble that is edited. The phase is a key in code (`PHASES` in `src/utils/progressReaction.cjs`); no localized string is parsed.

| phase | emoji | callers |
| --- | --- | --- |
| `thinking` | 🧠 | `!gemini` chat and image, AI tool rounds with no known tool |
| `calculating` | 🧮 | AI `calculate` |
| `searching` | 🔍 | `!weather`, `!prayer`, AI search tools |
| `transcribing` | 🎙️ | `!stt`, AI `transcribe_audio` |
| `converting` | 🔄 | `!sticker`, `!toimage`, `!pack`, `!setpp`, AI `generate_image` |
| `downloading` | ⬇️ | `!send` |
| `translating` | 🌐 | `!translate` |
| `shortening` | 🔗 | `!shortlink` |
| `membership` | 👥 | `!add`, `!members` |
| `speaking` | 🔊 | `!tts`, AI `speak` |

Source census (a test reads the files): 17 `createStatus(` calls in `src/commands`; 15 migrated; 2 stay text (`!restart`, `!stopbot`); 4 AI update sites (`aiAgent.cjs` x2, `aiProviders.cjs` x2). The historical "about 15 + 4" matches the source.

Rules the helper enforces:

- One owner per target (chat, message id, fromMe). A second status on the same target omits progress and cannot clear the first one's reaction.
- The newest requested phase wins; an in-flight send coalesces intermediate phases. The same phase twice is a no-op.
- 1 s minimum gap per target, 30 sends per 60 s per chat, 256 owners, 5 min watchdog, 5 s clear deadline.
- Nothing is sent when the outbound id store is saturated, the socket generation is superseded, the runtime is not ready, the trigger key is malformed, the trigger was synthesized by a reaction rule (`reactionTriggered`), or `reply_hide_progress` / Plus `hideProgress` hides progress. The result and the error still go out as messages.
- `finish`, `fail`, `remove` and `cancel` clear the reaction first. In text mode (no phase, or category `system`) nothing changes: the legacy path is pinned byte for byte.
- The relay refuses a progress reaction whose id cannot be registered before it is sent, so the local echo is always recognized and never runs a reaction rule. After the bot clears its own reaction, the ledger slot is reset so the owner's next identical reaction is a new transition.
- `ai_progress_text` (default off): AI tool text can carry query parameters, so Gemini chat passes a phase only while the setting is off. On, it uses the old text line.

Not changed: the owner's phone reactions still arrive `fromMe` with notify provenance and still work (Phase 03 invariant). `!restart` and `!stopbot` stay text, as the Phase 04 scope requires.

## Behavior to know

- For a command sent from the owner's own phone, the proxy's edit-in-place rewrites the first plain text reply into the command message. That used to be the progress line; it is now the result. The end state is the same bubble holding the result, and the reaction is cleared before the edit. A test pins both the other-sender case (new message) and the owner case (edit of the command key).
- A Gemini turn that exits early (stale caller, no result) ends its status in a `finally`. In text mode that deletes the progress bubble that would otherwise stay forever.

## Defects found while reviewing, and what changed

| finding | how found | resolution |
| --- | --- | --- |
| Five tests from the lifecycle PR did not fail when the protection was removed (ownership re-check, `reply_hide_progress`, serialization, pre-relay registration, one mutation aimed at redundant code). | Orchestrator ran every one-line mutation. | The mutation targets were corrected. Four tests were bounded so a broken guard fails by name instead of leaving an unsettled await (the runner reports that as a crash). All 10 now fail a named check with no crash. |
| The first migration patch wrapped 90 lines of `gemini.cjs` in a `try`, which made two function declarations block-scoped and failed lint with `noInnerDeclarations`. | `npm run lint` showed 2 errors. | Replaced by a `finally` on the existing `try`; diff is 17 added lines. Lint is back to 0 errors, 252 warnings. |
| Tests for `!prayer`, `!shortlink` and the Gemini tool-update check asserted the old text progress line (15 assertions). | Full suite: 15 failures in 3 files. | Updated to the new contract (reaction, its clear, one result message). The Gemini check asks for the text path with `ai_progress_text` on. No assertion was loosened: each one now checks the equivalent fact for the new behavior. |
| The delegate reported a blocker (owner-sent command edits the command bubble). | Codex stopped and asked. | Decision above: existing edit-in-place behavior, not a defect. |

## Verification

| check | result |
| --- | --- |
| `node tests/run.mjs progress-reactions` | PASS, 216 checks (102 lifecycle, 114 callers) |
| Full suite on the migration branch | PASS, 78,203 checks, 0 failed |
| `npm run lint` | PASS, 0 errors, 252 warnings (unchanged) |
| `npm run i18n:check` | PASS |

Mutations, each fails a named check and none crashes:

| protection | mutation | failing check |
| --- | --- | --- |
| one owner per target | remove the second `owners.has` in `begin()` | `P12` |
| outbound id saturation | `outboundIdCapacityAvailable()` returns true | `P11: no progress` |
| synthetic trigger | drop the `reactionTriggered` test | `P8: omitted` |
| generation | ignore the socket liveness symbol | `P15` |
| readiness | ignore the runtime-ready symbol | `P15` |
| hide settings | disable the `reply_hide_progress` branch; disable the Plus branch | `P7` |
| ledger reset | skip `resetLinkedReactionSlot` | `P16` |
| watchdog | the watchdog does not end the op | `P14` |
| serialization | start a second pump while one runs | `P3: every request settles` |
| id registered before relay | the wrapper does not register the id | `P9` |
| caller phase present | remove one caller's `phase`; mistype one | `C1: group/members.cjs site 1`, `C1: weather.cjs site 1` |
| AI phase mapping | `phaseForCalls` ignores the tool; a loop drops its phase | `C2: first known tool`, `C3: aiAgent.cjs tool phase`, `C3: aiProviders.cjs answer phase` |
| clear before result | `finish` does not end the reaction first | `C4: other reaction and clear` |
| `ai_progress_text` | the helper ignores the setting | `C5: true uses legacy` |
| early-exit cleanup | remove the Gemini `finally` | `C6: unconditional final cleanup` |

## Not run

- NOT RUN: a live WhatsApp account. Reaction rendering on a phone, WhatsApp's own rate behavior for reactions, and a real group are unverified.
- NOT RUN: a device or emulator.

## Remaining risk

- A phone reaction that lands in the same instant as the bot's own clear can race the ledger reset. WhatsApp exposes no ordering token. The effect is one owner reaction treated as a repeat of the previous one.
- If a clear cannot be sent (socket gone), the reaction stays visible until the user removes it. Ownership is released, so the next command can replace it.
- A send already handed to the transport cannot be retracted after the 5 s clear deadline.
- With `ai_progress_text` on, tool text can again reach the chat. That is the operator's explicit choice.

## Addendum: the operator can choose the progress style (2026-12-11)

Requested by the owner during release preparation: a switch between the reaction and the old text line, a way to show progress in the owner's private chat, and a way to hide it.

| owner request | where it lives |
| --- | --- |
| Turn the reaction feature on or off | `progress_style` (Settings, General): `reaction` (default) or `text`. In `text` every caller shows the legacy edited line, so the old behavior is one setting away. |
| Show progress in a private chat | `progress_style` `private`: the line goes to the linked account's own chat through a default `progress` category override in `src/messaging/router.cjs`. An explicit `reply_route_overrides` entry for `progress` beats it. A reaction cannot live in another chat, so only the text styles can be private. |
| Show progress in the same chat | `reaction` (on the trigger message) or `text` (a line in the reply chat). |
| Progress that is internal and never shown | `reply_hide_progress`: no reaction and no line in any style. Results, errors and security notices still appear. |
| Reactions that say what is happening | the phase table above (🧠 🧮 🔍 🎙️ 🔄 ⬇️ 🌐 🔗 👥 🔊) |

Defect found while building the private style: a progress line routed to another chat was edited into the answer, so the answer landed in that chat. This was already true for a `progress` override in `reply_route_overrides`. The status helper now deletes the routed line when the result is ready and sends the answer to the chat that asked (`dropRouted`).

Tests: `tests/progress-style.test.mjs`, 38 checks, driven through the real command dispatcher with `!members`. Mutations, each fails a named check with no crash:

| protection | mutation | failing check |
| --- | --- | --- |
| style decides reaction mode | the style check is always true | `S3: no reaction` |
| private mapping | `withProgressStyle` never applies | `S4: the progress line goes to the owner` |
| explicit override wins | the override test is ignored | `S5: the progress line stays in the group` |
| answer goes to the source chat | the routed answer is edited in place | `S4: the result stays in the group` |
| routed line is removed | the delete is skipped | `S4b: the progress line is deleted` |
| hide applies to text | the hide branch is disabled | `S6: text sends exactly one text` |

Full suite on the release candidate: 78,264 checks, 0 failed. The Settings control was captured in four locales, light and dark, at 1280 and 375 pixels (no layout defect found; the shots are not committed). NOT RUN: a live WhatsApp account, so the private chat delivery is proven against the router and the dispatcher, not against WhatsApp.
