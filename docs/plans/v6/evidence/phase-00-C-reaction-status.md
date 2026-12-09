# Phase 00-C evidence — reaction pipeline and transient status

- Base SHA / head SHA: `009bbd9c508505b73da689b304944e62f15862b5` (`git rev-parse HEAD` and `git log -1` in this worktree, 2026-12-09). Orchestrator ground truth: branch `claude/hopeful-pascal-d0659b`, based on main `009bbd9`. Product version `5.0.4` at `package.json:3`. `.node-version:1` is `24.22.2`. Orchestrator reports the local toolchain as Node `v24.19.0` / npm `9.2.0`. This audit did not change that mismatch.
- Date / platforms / device and WA versions (redacted): 2026-12-09. Read-only source audit on the worktree. No Android device, no WhatsApp account, no network service, no `node_modules`.
- Scope and exclusions: items 4 and 5 of `docs/plans/v6/prompts/00-planning.md:10-11`, ADR-03 and ADR-04 in `docs/plans/v6/ARCHITECTURE.md:58-74`. The pack text says release `v5.1.0` and path `docs/plans/v5.1/` (`docs/plans/v6/prompts/00-planning.md:3-5`, `docs/plans/v6/ARCHITECTURE.md:1`). The directory in this repo is `docs/plans/v6/`. No source, package, lock, Android, or config file was edited. Tests were not executed.
- Confirmed root cause vs hypotheses: see Part 1.4. A bot-sent reaction that travels through `withOutboundSavers` is dropped before dispatch when the echo id equals the id recorded before relay. `fromMe` does not drop it. An unregistered `fromMe` notify echo is admitted and treated as the owner.
- Files changed and why: this report only.
- Compatibility / privacy / permissions / migration impact: none in this phase. Findings for Phase 03 and Phase 04 are below.
- Rollback procedure and proof: delete this file. No runtime change.

## Part 1 — Reaction pipeline

### 1.1 Ingress trace

Ordered stages from socket to executed action. `src/automation/manage.js` is the panel writer (`manage.js:272-324`). It is not on the socket path. `src/automation/commandEligibility.cjs:165` classifies the command inside the engine. `src/automation/rules.cjs:19` checks the emoji. `src/automation/status.cjs` records outcome codes in RAM.

| # | Stage | File:line |
|---|---|---|
| 1 | Session creates the socket and passes `isLiveSocket` bound to `#generation` | `src/core/session.js:854-869` |
| 2 | `setupEventListeners` builds `createReactionAutomation` unless a test injects one | `src/core/events.js:54-56`, `src/automation/engine.js:100` |
| 3 | Engine attaches one intake and sets `onTransition` to `submit` | `src/automation/engine.js:144-155`, `src/automation/reactions.js:607-611` |
| 4 | `connection.update` `open` calls `reactions.open()`; `close` calls `reactions.close()` | `src/core/events.js:100-105`, `src/automation/reactions.js:572-578` |
| 5 | `messages.upsert` calls `observeUpsert` synchronously, then `handleIncomingMessage` asynchronously | `src/core/events.js:87-96`, `src/core/events.js:188-190` |
| 6 | Command pipeline drops `reactionMessage` envelopes before moderation and commands | `src/handlers/message.handler.js:25-27`, `src/handlers/message.handler.js:44-56` |
| 7 | `messages.reaction` calls `observeReactions` | `src/core/events.js:193-197` |
| 8 | `messages.update` / `messages.delete` invalidate | `src/core/events.js:198-207`, `src/automation/reactions.js:432-452` |
| 9 | Upsert accepts only `notify` and `append`. `requestId` returns. Batch over `maxBatch` (100) clears the lookup | `src/automation/reactions.js:396-404`, `src/automation/reactions.js:22` |
| 10 | Provenance map records the stanza id as `notify` or `append`. Notify is never downgraded. Map cap is `maxItems` | `src/automation/reactions.js:261-274`, `src/automation/reactions.js:408` |
| 11 | Protocol revoke/edit envelopes invalidate that id. They are not stored as originals | `src/automation/reactions.js:409-415` |
| 12 | `append` does not call `remember` and does not fold embedded reactions | `src/automation/reactions.js:416-426` |
| 13 | `notify` stores a sanitized original when the chat has an enabled rule | `src/automation/reactions.js:349-395`, `src/automation/reactions.js:282` |
| 14 | Folded `msg.reactions` on a notify upsert go to `observeReactions`. The reaction id must have its own notify provenance | `src/automation/reactions.js:420-430` |
| 15 | `reaction()` builds the original key and the actor key, checks emoji, freshness, enabled chat, invalidation, and a cached original | `src/automation/reactions.js:454-487` |
| 16 | Dedupe claim writes `reaction_events` and `reaction_state` | `src/automation/reactions.js:490-525`, `src/db/store.cjs:406-433` |
| 17 | `onTransition` → `submit` | `src/automation/engine.js:145`, `src/automation/engine.js:720-781` |
| 18 | `submit` re-resolves the transition, requires `reaction:enabled`, loads candidates, applies in-flight and rate budgets | `src/automation/engine.js:720-752`, `src/db/store.cjs:565-566` |
| 19 | `execute` snapshots `accountEpoch`, refreshes group metadata, matches one rule, authorizes, preflights, claims execution, authorizes again, dispatches | `src/automation/engine.js:658-718` |
| 20 | `beforeEffect` / `deliveryGuard.assert` re-checks rule, slot, permission, and route immediately before the send | `src/automation/engine.js:459-482`, `src/automation/engine.js:538-541`, `src/handlers/command.handler.js:583-612` |
| 21 | Dispatch is `executeCommandInvocation` | `src/core/events.js:3`, `src/core/events.js:55`, `src/handlers/command.handler.js:634` |
| 22 | Outcome codes stay in RAM. Account clear resets them | `src/automation/status.cjs:36-77` |

Tables. Originals are never columns here (`src/db/db.cjs:715-741`):

- `reaction_rules` — id, chat, enabled (default 0), definition; v12 adds revision, enabled_at, priority (`src/db/db.cjs:718-750`)
- `reaction_events` — hashed event key, expiry (`src/db/db.cjs:725-728`)
- `reaction_state` — slot key, timestamp, emoji, expiry (`src/db/db.cjs:730-735`)
- `reaction_invalidations` — hashed chat/id or `*`, expiry (`src/db/db.cjs:737-740`)
- `reaction_executions` and `reaction_budgets` added in v12 (`src/db/db.cjs:751-763`)

`src/utils/recentMessageCache.esm.js` is outbound identity, not the original-message lookup. Intake imports only `isOutboundId` and `outboundIdsSaturated` (`src/automation/reactions.js:6`).

### 1.2 Fail-closed guarantees

Plan pack numbers (`docs/plans/v6/ARCHITECTURE.md:11`): 30 minutes / 500 entries / 8 MiB. Those three match the reaction lookup. They do not match the outbound content cache.

| Guarantee | Verdict | Where | Actual value |
|---|---|---|---|
| Actor verification | CONFIRMED | Actor comes from the reaction transport key (`src/automation/reactions.js:464-482`). `fromMe: true` requires a linked id (`src/automation/reactions.js:149-164`). `fromMe: false` naming the linked account returns null (`src/automation/reactions.js:168-169`). Engine `fromMe` subject is `isOwner: true` (`src/automation/engine.js:210-227`). Other senders use `resolveVerifiedSender`, which throws when `fromMe !== false` (`src/middleware/permissions.middleware.js:33-35`). | — |
| Permission re-check before the effect | CONFIRMED | `authorize` at match and again before dispatch (`src/automation/engine.js:676`, `src/automation/engine.js:716`). `deliveryGuard.assert` calls `authorize` and `evaluateCommandGates` (`src/automation/engine.js:461-476`). Gates read the live permission level (`src/middleware/permissions.middleware.js:107-110`, `src/handlers/command.handler.js:594-597`). | — |
| PN/LID normalization | CONFIRMED | `canonicalJid` after a strict pattern (`src/automation/reactions.js:56-59`). Aliases from `lid_mapping`, capped (`src/db/store.cjs:338-349`, `src/automation/limits.cjs:4`). `sameIdentity` requires the alias list and `sameUser` (`src/automation/reactions.js:65-69`). Unproven LID/PN pairs return an empty expansion (`src/automation/reactions.js:97-112`). | max 4 aliases |
| Dedupe claim | CONFIRMED | Event key is sha256 of account plus actor stanza id (`src/automation/reactions.js:488-490`). Existing `event_key` returns null (`src/db/store.cjs:414`). Same emoji returns null (`src/db/store.cjs:430`). Older or equal timestamp returns null (`src/db/store.cjs:417`). Execution claim returns `DUPLICATE` (`src/db/store.cjs:574-580`). | — |
| Freshness / TTL | CONFIRMED | `ttlMs` and `futureSkewMs` (`src/automation/reactions.js:16-18`, `src/automation/reactions.js:283-286`). Linked actors also need `timestampMs >= connectionAt` (`src/automation/reactions.js:173-177`). Execute rejects when either timestamp is older than `ttlMs` (`src/automation/engine.js:177-181`). | 30 min TTL, 30 s future skew |
| Bounded cache | CONFIRMED | Reaction lookup (`src/automation/reactions.js:16-22`, `src/automation/reactions.js:380-381`). Provenance map uses the same item cap (`src/automation/reactions.js:273`). Ledger cap is separate (`src/db/store.cjs:326`, `src/db/store.cjs:418-420`). Invalidation rows cap at 500 then one global `*` (`src/db/store.cjs:354-367`). | 500 items, 8 MiB total, 64 KiB per entry, batch 100 |
| Outbound id store (different cache) | CONFIRMED | Ids only, recorded before relay (`src/utils/recentMessageCache.esm.js:40-52`, `src/utils/recentMessageCache.esm.js:131-144`, `src/core/socket.js:155-163`). Content cache is separate (`src/utils/recentMessageCache.esm.js:26-29`). | 100000 ids, 1 h TTL. Content: 500 items, 1 h, 8 MiB, 1 MiB per message |
| `append` / history replay | CONFIRMED for upsert | `append` is not an original and its embedded reactions are not folded (`src/automation/reactions.js:416-418`). `requestId` upserts return immediately (`src/automation/reactions.js:397`). A linked reaction whose provenance is not `notify` fails the enforce block (`src/automation/reactions.js:460-461`, `src/automation/reactions.js:173-177`). | — |
| Dedicated `messages.reaction` during history | HYPOTHESIS for Baileys; CONFIRMED for the code | `observeReactions` does not read an upsert type (`src/automation/reactions.js:545-551`). A non-linked actor skips the notify enforce (`src/automation/reactions.js:172-177`). If the original is already cached and the timestamp is fresh, that event can claim. No test covers a non-linked history reaction against a live original. Whether Baileys emits history on `messages.reaction` was not checked. `node_modules` is absent. | — |
| Deletion and edit invalidation | CONFIRMED | Protocol key (`src/automation/reactions.js:409-415`), `messages.update` with a `message` field (`src/automation/reactions.js:439-440`), `messages.delete` (`src/automation/reactions.js:443-451`). `resolveTransition` returns null when the entry is gone (`src/automation/reactions.js:586-596`). Outbound delete invalidates before send (`src/core/socket.js:128`). | invalidation TTL = lookup TTL + 30 s (`src/automation/reactions.js:325-328`) |
| Session-generation re-check | CONFIRMED absent inside the job | `#generation` is passed into `setupEventListeners` (`src/core/session.js:854-864`) and is not a parameter there (`src/core/events.js:42-50`). Reaction `intake()` checks `disposed` only (`src/core/events.js:89-90`). `isLive()` is not used on that path (`src/core/events.js:62-66`). Detach closes the intake (`src/core/session.js:965-966`, `src/automation/reactions.js:613-615`, `src/automation/engine.js:160-165`). `execute` and `deliveryGuard` do not read `#generation`. | — |
| Account-epoch re-check | CONFIRMED | Captured at the start of `execute` (`src/automation/engine.js:659`). Gates compare it (`src/handlers/command.handler.js:588`, `src/handlers/command.handler.js:600`, `src/handlers/command.handler.js:729`). Destructive claim compares it in the same transaction as the claim (`src/db/store.cjs:1033-1035`). Unlink advances the epoch before logout (`src/core/session.js:652-675`). Status RAM drops stale epochs (`src/automation/status.cjs:36-37`). | — |

### 1.3 Tests and gaps

No test in this list was executed. `node_modules` is absent and installs were forbidden. Coverage below is from reading the files. Result for every file: NOT RUN.

| File | Scenarios the file names |
|---|---|
| `tests/reaction-intake.test.mjs` | Disabled-by-default capture (`:58`). Add/change/remove, ties, redelivery, restart (`:103`). Private chat and PN/LID (`:149`). Stale, unsupported, hidden, append, `requestId` (`:167-192`). Delete/edit anti-revival (`:202`). Aliases learned after capture (`:233`). Buffer folding and ordering (`:261`). Item, byte, batch, TTL, disable (`:287`). Listener wiring, no double consume, closed socket (`:321`). Outbound delete (`:358`). Sweep failure (`:372`). Ledger cap and unlink (`:391`). |
| `tests/reaction-provenance.test.mjs` | Id recorded before send resolves (`:121`). Refused guard records nothing (`:149`). Full id store fails closed (`:179`). Outbound id survives content eviction (`:202`). Append echo ignored; outbound notify ignored; inbound notify without an outbound id accepted (`:223-337`). Restart replay older than open rejected (`:378`). Saturated store rejects a linked reaction (`:422`). Saturation window (`:468`). |
| `tests/reaction-engine.test.mjs` | Source-chat delivery (`:235`). Live roster (`:255`, `:283`). Disabled defaults (`:321`). One winner (`:352`). Candidate bound (`:398`). Epochs and rule changes (`:427`). Reactor roles and live permissions (`:457`). Unauthorized storms (`:503`). LID/PN proof (`:541`). STT failures (`:594`). Duplicate claims across restart (`:636`). Budgets and concurrency (`:679`). Engine close/recreate (`:737-766`). Cancel on disable, delete, edit, disconnect (`:768`). Deadline and final authorization (`:796`). Refused delivery (`:886`). Unknown, edited, deleted, self reaction (`:911-967`). |
| `tests/reaction-commands.test.mjs` | Ping, STT, kick (`:297`, `:371`, `:426`). Owner phone reaction runs; registered Levix reaction and original do not (`:484-541`). DM requester (`:544`). No edit/delete of the original (`:567`). Silent denials (`:800`). Protected kick (`:907`). One kick across re-add (`:954`). Cancelled roster read (`:976`). Phone-jid redelivery (`:1039`). Receipt re-check (`:1106`). `!group` disable (`:1397`). Supersede and account change (`:1430`). Sender role and linked-message flag (`:1535`). Remove/re-add cancels earlier kick (`:1665`). Unsupported commands (`:1685`, `:2302`). STT re-check (`:1753`). Destination override (`:2241`). |
| `tests/reaction-execution-migration.test.mjs` | Schema 11→12, backup, claims, budgets, unlink, rollback (`:18-224`). |
| `tests/reaction-migration.test.mjs` | Schema 10 upgrade and rollback (`:11`). |
| `tests/reaction-limits.test.mjs` | Rule query bound (`:12`). |
| `tests/reaction-routing.test.mjs` | Same-chat and cross-group delivery (`:17-51`). |
| `tests/reaction-status.test.mjs` | RAM codes, cap 1000, account epoch, no message text (`:32-463`). |
| `tests/reaction-rule-issues.test.mjs` | Validator vectors and sender roles (`:114-302`). |
| `tests/reactions-api.test.mjs` | Auth, drafts, revisions, 150 rules, facade, cancel on write (`:68-974`). |
| `tests/reaction-editor-logic.test.mjs` | Draft, emoji, linked switch, destructive add-only (`:47-471`). |
| `tests/reaction-ui-logic.test.mjs` | Toggle races, sort, callout (`:112-294`). |
| `tests/reaction-ui-static.test.mjs` | i18n keys, tokens, primitives (`:26-144`). |

`tests/identity-strict.test.mjs:228`, `tests/backup-create.test.mjs:89`, `tests/v49-upgrade.test.mjs:492`, and `tests/scheduling.test.mjs:325` mention reactions. They are not reaction-pipeline suites.

Reaction row of `docs/plans/v6/QUALITY-GATES.md:15`, split. A named case with a fixture file is not a gap. These named cases have no test:

| Gate phrase | Gap | Label |
|---|---|---|
| notify/append/history | No test rejects a non-linked `messages.reaction` while the original is already cached. Upsert `append` and `requestId` are tested (`tests/reaction-intake.test.mjs:188-192`). | CONFIRMED gap |
| reconnect | Fixture closes the engine object (`tests/reaction-engine.test.mjs:749-766`). No test asserts `session.js` `#generation` on the intake path. The listener does not read `#generation` (`src/core/events.js:42-50`). | CONFIRMED gap |
| session generation before the effect | ADR-03 requires it (`docs/plans/v6/ARCHITECTURE.md:60`). No re-check and no test. | CONFIRMED gap |
| real WhatsApp reconnect, duplicate echoes from the server, history sync on a device | No device test. | BLOCKED |

These named cases have fixture tests (NOT RUN here): owner vs unauthorized sender, linked account on/off, bot self-generated targets/events, aliases, duplicate/out-of-order, cache misses/expiry, deletion/edit, removal/replacement, storm bounds, rule changes, failed effects. See the file table above.

### 1.4 Loop risk for a progress reaction

CONFIRMED: a reaction Levix sends through the wrapped socket does not re-enter rule dispatch when the echo id is the id recorded before relay.

- Every production `sock.sendMessage` on a live socket is `withOutboundSavers` (`src/core/socket.js:122-179`, `src/core/socket.js:225-230`).
- The wrapper assigns `messageId` and calls `rememberOutboundId` before `await original` (`src/core/socket.js:160-164`).
- `messageKey` returns null when `isOutboundId(key.id)` (`src/automation/reactions.js:130`). That runs for the reaction stanza key (`src/automation/reactions.js:464`).
- Fixture: register the id, emit notify, `observeReactions` starts no job (`tests/reaction-commands.test.mjs:502-520`). Outbound notify reaction length 0 (`tests/reaction-provenance.test.mjs:307-318`).
- Existing senders of `{ react }` are `src/commands/schedule.cjs:78`, `src/commands/autoschedule.cjs:50`, and `src/extensions/autoReply.cjs:425`. They call `sock.sendMessage`, so the wrapper applies on the production socket.

CONFIRMED: `fromMe` alone is not a reject, and it is the wrong reject. The linked phone and the bot share one identity.

- `fromMe: true` sets the author to the linked account (`src/automation/reactions.js:149-164`).
- The engine then sets `isOwner: true` (`src/automation/engine.js:210-223`).
- An owner phone reaction with `fromMe: true` delivers (`tests/reaction-commands.test.mjs:484-500`). The test harness comments that production emits upsert before `messages.reaction`, and a linked actor is accepted only when that upsert was notify (`tests/reaction-commands.test.mjs:267-268`).
- A blanket `fromMe` drop would reject that owner reaction.

CONFIRMED: the content cache is not the filter. `wasSentByLevix` (`src/utils/recentMessageCache.esm.js:345`) is not called from `reactions.js`. A linked notify whose id is only in the content cache is retained (`tests/reaction-engine.test.mjs:956-961`, `tests/reaction-commands.test.mjs:538-541`).

CONFIRMED failure mode if the outbound id is not recorded:

- A `fromMe: true` reaction whose stanza was noted `notify` and whose id is not in `outboundIds` is accepted (`tests/reaction-provenance.test.mjs:319-337`).
- `subjectFor` treats that actor as owner (`src/automation/engine.js:210-223`).
- A rule whose emoji equals the progress emoji runs as the owner, against the command message the user sent (the cached original).
- If that command sends another unregistered progress reaction with the same emoji, the echo can match the same rule again.
- `append` echoes still fail the notify check (`tests/reaction-provenance.test.mjs:288-298`). The open path is notify, which the same test accepts.

Lines:

- Suppression that already exists: `src/automation/reactions.js:130`.
- Registration that must run before the echo: `src/core/socket.js:163`.
- Lines that admit an unregistered linked notify: `src/automation/reactions.js:460-461` and `src/automation/reactions.js:173-177`, then `src/automation/engine.js:210-223`.
- Phase 04 must send the progress reaction through `withOutboundSavers` (or call `rememberOutboundId` with the id the echo will carry) before relay. Adding a `fromMe` reject at `src/automation/reactions.js:149` is the change that breaks owner reactions.

CONFIRMED related fail-closed: a full id store refuses the new id and sets `saturatedUntil` for one outbound TTL (`src/utils/recentMessageCache.esm.js:139-141`, `src/utils/recentMessageCache.esm.js:163-164`). Linked `messageKey` then returns null (`src/automation/reactions.js:174`). Default outbound TTL is 1 hour (`src/utils/recentMessageCache.esm.js:26`, `src/utils/recentMessageCache.esm.js:50`). Reaction freshness is 30 minutes (`src/automation/reactions.js:17`). The send still proceeds (`src/core/socket.js:158-159`).

HYPOTHESIS: Baileys echoes `options.messageId` as `reaction.key.id`. The wrapper comment states that intent (`src/core/socket.js:155-159`). The provenance fixture checks text sends, not a live Baileys reaction echo (`tests/reaction-provenance.test.mjs:121-146`). Installed Baileys was not readable. `node_modules` is absent. If the echo id differs, `reactions.js:130` misses and the notify path above admits it.

## Part 2 — Transient status

### 2.1 Contract

`src/utils/statusMessage.cjs` exports `createStatus`, `nullStatus`, and `StatusMessage` (`src/utils/statusMessage.cjs:239`).

`StatusMessage` fields (`src/utils/statusMessage.cjs:31-47`): `sock`, `jid`, `replyTo`, `quote` (default true), `category` (default `"progress"`), `sensitivity` (default `"source"`), `mentions`, `command` (default `currentCommand()`), `key`, `text`, `lastEditAt`, `closed`, `suppressed`, `plusSuppressed`.

| Export | Lines | Parameters | Return |
|---|---|---|---|
| `createStatus` | `src/utils/statusMessage.cjs:212-214` | `(sock, jid, text, options={})`. Options used: `replyTo`, `quote`, `category`, `sensitivity`, `mentions`, `command` (`src/utils/statusMessage.cjs:32-40`). | `Promise<StatusMessage>` after `start(text)`. |
| `start` | `src/utils/statusMessage.cjs:49-85` | `(text)` | `this`. Progress category consults Plus `hideProgress` (`src/utils/statusMessage.cjs:52-59`, `src/extensions/host.cjs:368-371`) and `reply_hide_progress` (`src/utils/statusMessage.cjs:61-64`, `src/config/settings.cjs:135-140`). Either one skips the send and sets `suppressed`. Otherwise `sendBotMessage` and `adopt`. |
| `update` | `src/utils/statusMessage.cjs:101-137` | `(text, { force, mentions, category, sensitivity })` | `Promise<boolean>`. Empty or unchanged text returns false. No `key` sends fresh (`src/utils/statusMessage.cjs:113-114`). Edit gap 600 ms (`src/utils/statusMessage.cjs:24`, `src/utils/statusMessage.cjs:116-117`). Edit failure sends fresh. |
| `finish` | `src/utils/statusMessage.cjs:161-169` | `(text, options={})` | `Promise<boolean>`. Forces `update` with category `options.category \|\| "result"`, then `closed = true`. |
| `fail` | `src/utils/statusMessage.cjs:175-184` | `(err, lead=t("bot.core.statusMessage.defaultLead"))` | `finish` of a redacted card, category `"error"`, sliced to 1500. The card interpolates `err.name` and `err.message`. |
| `remove` | `src/utils/statusMessage.cjs:187-198` | `()` | `Promise<boolean>`. Sets `closed`. Deletes `this.key`. No key returns false. |
| `nullStatus` | `src/utils/statusMessage.cjs:220-237` | `()` | Object whose `update` / `finish` / `fail` / `remove` return false. Production `src/` has no caller. One test builds it (`tests/memory-policy.test.mjs:1174`). |
| `_sendFresh` | `src/utils/statusMessage.cjs:139-158` | private | A fresh progress send is stamped category `"result"` (`src/utils/statusMessage.cjs:147`). |

`reply_hide_progress` and Plus hide apply only while `category === "progress"` (`src/utils/statusMessage.cjs:61-69`, `src/utils/statusMessage.cjs:110`). A later `update` that sets category `result`, `error`, or `security` is sent (`src/utils/statusMessage.cjs:51`). No production caller passes `category: "security"`.

Pack list in `AGENTS.md` (wired commands): `!gemini`, `!weather`, `!shortlink`, `!stt`, `!tts`, `!translate`, `!prayer`, `!members`, `!add`, `!setpp`, `!restart`, `!stopbot`. All 12 call `createStatus`. Four more production commands also call it: `!sticker`, `!toimage`, `!pack`, `!send`. `!gemini` has two sites (chat and image). Production `createStatus` sites: 17. Production `status.update` sites outside those commands: 4, all on the gemini status handle.

`!calc` returns the result in one send (`src/commands/calc.cjs:362-386`). It has no progress line. The calculating phase exists only as an AI tool description (`src/services/aiTools.cjs:866-867`).

`!schedule` and `!autoschedule` send a confirmation reaction (`src/commands/schedule.cjs:78`, `src/commands/autoschedule.cjs:50`). That is the result, not a `createStatus` line.

No production command posts a transient progress bubble except through `createStatus`.

| Command | File:line | Semantic phase | Trigger key | Final deliverable | Error path localized | `reply_hide_progress` | Plus |
|---|---|---|---|---|---|---|---|
| `!gemini` chat | `src/commands/gemini.cjs:707` | thinking | yes, `replyTo: msg` | text (`:790`) | `fail` card (`:793`); lead is `t()`, body includes `err.message` | yes, default category | yes, via `start` |
| `!gemini` image | `src/commands/gemini.cjs:373` | converting (image) | yes | media, status `remove` (`:388`); caption is separate (`:394`) | `fail` (`:409`) | yes | yes |
| gemini tools | `src/services/aiAgent.cjs:1019-1021` | per tool, see 2.3 | same handle | text stays on `finish` | same `fail` | yes while category stays progress | yes while progress |
| gemini writing | `src/services/aiAgent.cjs:1054` | thinking | same handle | text | same | yes | yes |
| openai/anthropic tools | `src/services/aiProviders.cjs:906-908` | per tool | same handle | text | same | yes | yes |
| openai/anthropic writing | `src/services/aiProviders.cjs:946` | thinking | same handle | text | same | yes | yes |
| `!weather` | `src/commands/weather.cjs:56-59` | searching | yes | text forecast (`:86`) | `finish` `t()` (`:91`, `:95`) or `fail` (`:99`) | yes | yes |
| `!shortlink` | `src/commands/shortlink.cjs:254` | other (shortening) | yes | text URLs (`:260`) | `fail` (`:263`) | yes | yes |
| `!stt` | `src/commands/stt.cjs:358` | transcribing | yes | text transcript (`:376`) | `finish` `t()` (`:371`, `:382`), not `fail` | yes | yes |
| `!tts` | `src/commands/tts.cjs:186` | converting (speech) | yes | media, `remove` (`:221`) | `fail` (`:225`) | yes | yes |
| `!translate` | `src/commands/translate.cjs:536-541` | other (translating or detecting) | yes | text (`:556`, `:565`) | `finish` `t()` (`:560`, `:569`) or `fail` (`:574`) | yes | yes |
| `!prayer` | `src/commands/prayer.cjs:68` | searching | yes | text times (`:88`) | `finish` `t()` with city (`:92`), not `fail` | yes | yes |
| `!members` | `src/commands/group/members.cjs:16` | searching | yes | text plus mentions (`:49`); header includes count (`:27`) | `finish` `t()` (`:53`) | yes | yes |
| `!add` | `src/commands/group/add.cjs:77-80` | other (membership) | yes, plus mentions | text (`:92`, `:94`, `:99`) | `finish` `t()` (`:104`); `failedStatus` includes `{status}` (`:99`) | yes | yes |
| `!setpp` | `src/commands/group/setpp.cjs:24` | converting | yes | text done (`:42`) | `finish` `t()` category error (`:45`) | yes | yes |
| `!sticker` | `src/commands/sticker.cjs:55` | converting | yes | media, `remove` (`:76`) | `finish(errorText)` (`:79`); `errorText` is `t()` (`src/utils/stickerBot.cjs:73-74`) | yes | yes |
| `!toimage` | `src/commands/toimage.cjs:33` | converting | yes | media, `remove` (`:65`); document name `sticker.png` is on the media (`:55`) | `finish(errorText)` (`:68`) | yes | yes |
| `!pack` | `src/commands/pack.cjs:121` | converting | yes | text with pack name (`:149`) | `finish(errorText)` (`:153`) | yes | yes |
| `!send` | `src/commands/send.cjs:38` | downloading | yes | media, `remove` (`:76`) | `fail` (`:79`) | yes | yes |
| `!restart` | `src/commands/restart.cjs:29-31` | other (system) | yes | text (`:48`); initial category `system` | `finish` `t()`, includes `state.status` (`:42-46`) | no; category is `system` (`src/utils/statusMessage.cjs:61`) | no, same reason |
| `!stopbot` | `src/commands/stopbot.cjs:38-40` | other (system) | yes | the start line is the result; success has no `finish` | `finish` `t()` (`:49`) | no; category is `system` | no |

`!restart` and `!stopbot` comments say the line is the result (`src/commands/restart.cjs:27-28`, `src/commands/stopbot.cjs:35-37`).

### 2.2 Lines an emoji cannot carry

Transient lines whose text holds a value the user needs, plus the two system lines that are the result. Generic lines (`Thinking...`, `Transcribing...`, `Creating sticker...`, `Sending...`) are omitted here. No transient line contains a filename, a byte size, or a security notice. No caller sets category `security`.

| File:line | What the text carries | Why an emoji cannot carry it | Handling |
|---|---|---|---|
| `src/commands/weather.cjs:59` | city name (`i18n/en/bot/tools.json` key `weather.looking`) | one emoji has no city | emoji for the wait; city stays in `finish` (`src/commands/weather.cjs:86`) |
| `src/commands/group/add.cjs:80` | phone number | one emoji has no number | emoji for the wait; number stays in `finish` (`src/commands/group/add.cjs:87-99`) |
| `src/services/aiAgent.cjs:1021` and `src/services/aiProviders.cjs:908` | tool text from `describe` | one emoji has no query, URL, expression, memory text, role target, reminder, poll question, or speech preview | keep those lines as text behind a setting; a phase emoji only for describes with no parameter |
| `src/services/aiTools.cjs:449` | search query, 50 chars | same | keep text behind a setting |
| `src/services/aiTools.cjs:489` | Wikipedia query | same | keep text behind a setting |
| `src/services/aiTools.cjs:518` | news query | same | keep text behind a setting |
| `src/services/aiTools.cjs:546` | URL | same | keep text behind a setting |
| `src/services/aiTools.cjs:574-580` | memory scope and content | same | keep text behind a setting |
| `src/services/aiTools.cjs:665` | forget ref | same | keep text behind a setting |
| `src/services/aiTools.cjs:714-717` | role target and role | same | keep text behind a setting |
| `src/services/aiTools.cjs:757` | revoke target | same | keep text behind a setting |
| `src/services/aiTools.cjs:866-867` | math expression | same | keep text behind a setting |
| `src/services/aiTools.cjs:907` | reminder message | same | keep text behind a setting |
| `src/services/aiTools.cjs:992` | reminder id | same | keep text behind a setting |
| `src/services/aiTools.cjs:1035` | speech preview | same | keep text behind a setting |
| `src/services/aiTools.cjs:1256` | poll question | same | keep text behind a setting |
| `src/commands/restart.cjs:29` | reconnect explanation; category `system` | the line is the result (`src/commands/restart.cjs:27-28`); `finish` also includes connection status (`:42-46`) | keep text |
| `src/commands/stopbot.cjs:38` | pause explanation, panel stays up; category `system`; no success `finish` | the line is the only success message (`src/commands/stopbot.cjs:35-37`) | keep text |
| `src/utils/statusMessage.cjs:175-183` | `err.name` and `err.message` inside a localized card | an emoji drops the error | keep text on every `fail` |

`finish` payloads that are the product (transcript, forecast, member list with count, translation, short URL, pack name, prayer times, add status code) stay text under ADR-04 (`docs/plans/v6/ARCHITECTURE.md:74`). They are not progress-phase candidates.

Call sites that cannot become emoji-only: 6. The two system starts (`restart`, `stopbot`), the two parameterized starts (`weather`, `add`), and the two tool-update sites (`aiAgent.cjs:1021`, `aiProviders.cjs:908`). The `describe` rows are the contents of those two update sites. `fail` stays text inside the helper, so each `fail` caller can keep its call.

### 2.3 Phase id to emoji

Ids are semantic. They are not parsed out of localized strings. Pack defaults are in `docs/plans/v6/ARCHITECTURE.md:64`: thinking 🧠, calculating 🧮, transcribing 🎙️, converting 🔄, downloading ⬇️.

| Phase id | Emoji | Real caller | Pack |
|---|---|---|---|
| `thinking` | 🧠 | `gemini.thinking` (`src/commands/gemini.cjs:707`); writing-answer updates (`src/services/aiAgent.cjs:1054`, `src/services/aiProviders.cjs:946`); summarize and docs tools (`src/services/aiTools.cjs:1206`, `:1228`, `:1306`) | pack has 🧠 |
| `calculating` | 🧮 | only `calculate` describe (`src/services/aiTools.cjs:866`). `!calc` has no status line | pack has 🧮; no standalone command phase |
| `transcribing` | 🎙️ | `!stt` (`src/commands/stt.cjs:358`); `transcribe_audio` (`src/services/aiTools.cjs:1148`) | pack has 🎙️ |
| `converting` | 🔄 | `!sticker` (`src/commands/sticker.cjs:55`), `!toimage` (`src/commands/toimage.cjs:33`), `!pack` (`src/commands/pack.cjs:121`), `!setpp` (`src/commands/group/setpp.cjs:24`), `!tts` (`src/commands/tts.cjs:186`), `generate_image` (`src/services/aiTools.cjs:1103`, `src/commands/gemini.cjs:373`) | pack has 🔄. Image generation and TTS are this id only by grouping |
| `downloading` | ⬇️ | `!send` (`src/commands/send.cjs:38`) is the only line whose work is fetch-then-resend. Sticker, STT, and setpp download inside a converting or transcribing line | pack has ⬇️; one real phase |
| `searching` | none in the pack | `!weather`, `!prayer`, `!members`; web, Wikipedia, news, memory, URL tools | pack has no emoji |
| `translating` | none | `src/commands/translate.cjs:536-539` | pack has no emoji |
| `shortening` | none | `src/commands/shortlink.cjs:254` | pack has no emoji |
| `membership` | none | `src/commands/group/add.cjs:80` | pack has no emoji |
| `speaking` | none separate from converting | `!tts` and `speak` describe | pack folded this into 🎙️ or 🔄; pick one id, do not parse the string |
| `system` | none | `!restart`, `!stopbot` | keep text; no emoji |

`list_roles` and `datetime` describes (`src/services/aiTools.cjs:798`, `:831`) carry no parameter. They can use `searching` once that emoji exists. Until then they stay text.

### 2.4 Migration shape

The method names can stay: `createStatus`, `update`, `finish`, `fail`, `remove`. ADR-04 allows that (`docs/plans/v6/ARCHITECTURE.md:64`). The arguments cannot stay as localized text alone. A reaction implementation that reads only `text` would parse catalog strings. ADR-04 forbids that (`docs/plans/v6/ARCHITECTURE.md:64`).

| Bucket | Count | Sites | Why |
|---|---|---|---|
| Must gain a phase id on the call | 19 | 15 progress `createStatus` sites (17 minus `restart` and `stopbot`) plus 4 `update` sites (`aiAgent.cjs:1021`, `aiAgent.cjs:1054`, `aiProviders.cjs:908`, `aiProviders.cjs:946`) | the emoji is chosen from the id |
| Must stay a text message | 2 | `src/commands/restart.cjs:29`, `src/commands/stopbot.cjs:38` | category `system`; the line is the result |
| Terminal calls keep a text argument | 40 | every production `finish`, `fail`, and `remove` listed in 2.1 | ADR-04 keeps the result and the error as text and clears the reaction (`docs/plans/v6/ARCHITECTURE.md:69-74`) |

`finish` / `fail` / `remove` implementations inside `StatusMessage` must clear the reaction this operation owns. Callers of those three methods do not need a new argument if the handle remembers the phase and the target key.

`createStatus` already receives `replyTo: msg` at every production site, so `msg.key` is available. The class stores `replyTo` and does not read `replyTo.key` (`src/utils/statusMessage.cjs:35`). The reaction target is that key, in the same chat (`docs/plans/v6/ARCHITECTURE.md:64`). A missing key omits the reaction and still delivers `finish` / `fail` text.

Parameterized tool updates (`aiAgent.cjs:1021`, `aiProviders.cjs:908`) need both a phase id and a decision to keep the parameter text (section 2.2). A phase id alone drops the query.

Hide-progress and Plus stay in `start` (`src/utils/statusMessage.cjs:52-69`). A hidden progress reaction is omitted. `finish` and `fail` still send text. `!restart` and `!stopbot` stay outside that hide.

Outbound progress reactions use the same id registration as Part 1.4. `fromMe` is not the suppression key.

## Gate tables

Tests were not executed. Prerequisite for every fixture row: `node_modules` is absent; `npm ci` / `npm test` were forbidden. Device rows also need an authorized WhatsApp account.

### Reaction row (`docs/plans/v6/QUALITY-GATES.md:15`)

| Gate | Command or manual scenario | Result | Evidence / counts / artifact |
|---|---|---|---|
| owner vs unauthorized sender | `node tests/run.mjs` filter `reaction-engine`, `reaction-commands` | NOT RUN | fixtures exist; `node_modules` absent |
| linked account on/off | same, `reaction-commands` linked section | NOT RUN | fixture exists; not executed |
| bot self-generated targets/events | `reaction-commands`, `reaction-provenance`, `reaction-engine` | NOT RUN | fixture exists; not executed |
| aliases | `reaction-intake`, `reaction-engine` | NOT RUN | fixture exists; not executed |
| duplicate/out-of-order | `reaction-intake`, `reaction-engine` | NOT RUN | fixture exists; not executed |
| notify/append/history | `reaction-intake`, `reaction-provenance` | NOT RUN | upsert fixtures exist; dedicated history event for a non-linked actor has no fixture (Part 1.3) |
| cache misses/expiry | `reaction-intake`, `reaction-engine` | NOT RUN | fixture exists; not executed |
| deletion/edit | `reaction-intake`, `reaction-engine` | NOT RUN | fixture exists; not executed |
| removal/replacement | `reaction-intake` add/change/remove | NOT RUN | fixture exists; not executed |
| reconnect | engine close fixture; session `#generation` | NOT RUN | engine fixture not executed; session-generation re-check has no test |
| storm bounds | `reaction-limits`, `reaction-intake`, `reaction-engine` | NOT RUN | fixture exists; not executed |
| rule changes and failed effects | `reaction-engine`, `reaction-commands`, `reactions-api` | NOT RUN | fixture exists; not executed |
| real device reaction / reconnect | authorized handset and WhatsApp account | BLOCKED | no device, no account, no Baileys install in this worktree |

### Progress row (`docs/plans/v6/QUALITY-GATES.md:16`)

| Gate | Command or manual scenario | Result | Evidence / counts / artifact |
|---|---|---|---|
| thinking/calc/STT/conversion | no progress-reaction implementation | NOT RUN | inventory only; Phase 04 not started |
| correct trigger key | same | NOT RUN | keys exist on current text helper; reaction send not implemented |
| no text progress by default | same | NOT RUN | current default sends text (`src/utils/statusMessage.cjs:71-78`) |
| hide-progress/Plus rules | `tests/extensions-progress.test.mjs` | NOT RUN | text-status fixture exists; not executed; reaction behavior absent |
| final text/media/error preserved | same | NOT RUN | current contract read; not executed |
| cleanup on timeout/cancel | no reaction owner/generation | NOT RUN | not implemented |
| same target concurrency | no per-target reaction owner | NOT RUN | not implemented |
| reaction echo before send resolves | `tests/reaction-provenance.test.mjs:121` covers text id registration | NOT RUN | not executed; progress emoji echo not implemented |
| reconnect | progress reaction across socket replace | NOT RUN | not implemented |
| no unintended command invocation | progress emoji vs reaction rules | NOT RUN | not implemented; Part 1.4 is the code path |
| device progress echo | authorized handset | BLOCKED | no device, no account |

## Metrics

| Metric | Baseline | Candidate | Conditions | Interpretation |
|---|---|---|---|---|
| reaction lookup TTL | 30 min (`src/automation/reactions.js:17`) | — | source read | matches the pack |
| reaction lookup items | 500 (`src/automation/reactions.js:19`) | — | source read | matches the pack |
| reaction lookup bytes | 8 MiB (`src/automation/reactions.js:20`) | — | source read | matches the pack |
| reaction entry bytes | 64 KiB (`src/automation/reactions.js:21`) | — | source read | pack text omitted this cap |
| production `createStatus` sites | 17 | — | grep of `src/` | pack named 12 commands; 4 more commands exist |
| sites that cannot be emoji-only | 6 | — | Part 2.2 | 2 system, 2 parameterized starts, 2 tool updates |

No latency, battery, or test-count metric was measured.

## Visual evidence

None. No UI change. No screenshot.

## Remaining risks / blockers

- CONFIRMED: an unregistered `fromMe` notify reaction is the owner (`tests/reaction-provenance.test.mjs:319-337`, `src/automation/engine.js:210-223`). Phase 04 progress reactions must register the echo id before relay (`src/core/socket.js:163`).
- HYPOTHESIS: Baileys may echo a reaction id other than `options.messageId`. Unverified. `node_modules` absent.
- CONFIRMED: session `#generation` is not re-checked before a reaction effect (`src/core/events.js:42-50`, `src/automation/engine.js:658-718`).
- CONFIRMED: a non-linked `messages.reaction` is not classified as history (`src/automation/reactions.js:545-551`).
- BLOCKED: device reconnect, real reaction delivery, real progress echo.
- Local Node `v24.19.0` vs `.node-version:1` `24.22.2` (orchestrator). Not changed.

## Next phase recommendation (do not start without owner approval)

Phase 03 can repair measured reaction gaps in place (ADR-03). The progress-loop registration is a Phase 04 dependency and should land with the outbound id, not with a `fromMe` filter. Phase 04 should add a phase id to the 19 progress call sites, leave `restart` and `stopbot` as text, and keep `finish` / `fail` text. Do not start either phase from this audit.
