# Phase 03 evidence: Reaction Pipeline

Date: 2026-12-11. Branch `phase-03/reaction-pipeline`. Base `68d4d25` (main at the start of the phase).
Platform: Linux x64, Node v24.19.0 (workstation), offline.

## Method

1. Reproduce first. Step A wrote failing tests only (`tests/reaction-phase03-intake.test.mjs`, `tests/reaction-phase03-guards.test.mjs`) and ran them on unmodified source: 31 checks, 8 FAIL.
2. Fix second. Step B changed the source until those checks passed.
3. Update fixtures. Five existing test files built reactions with no `notify` provenance, which is the defect D1 fixed. Their fixtures now send the `notify` upsert that production sends first. No assertion was loosened, deleted or skipped. Four files changed (`reaction-engine`, `reaction-intake`, `reaction-status`, `reactions-api`); `reaction-commands` needed no fixture change.
4. Mutate. Ten one-line mutations of the protections were applied one at a time and the named test had to fail (a crash or hang does not count).

## Defects

| id | defect on unmodified source | status |
| --- | --- | --- |
| D1 | A reaction with unknown or `append` provenance was accepted for any actor that was not the linked account (4 ledger and claim cases failed). | FIXED. `notify` is required for every actor. The connection-time check stays limited to the linked account, because another sender's clock is not ours. |
| D2 | A superseded listener still claimed ledger slots, and a generation change between preflight and send still sent. | FIXED. Intake is fenced by the socket generation, and the engine checks it before dispatch and at the effect guard. |
| D3 | A reaction received while the session was not ready claimed a ledger slot it could not use. | FIXED. Readiness is checked before the claim. |
| D11 | A reaction whose original was missing left no diagnostic. | FIXED. Bounded RAM reason code `REACTION_ORIGINAL_UNAVAILABLE`, mapped to the existing outcome label. |
| D10 | `observeReactions` sliced to `maxBatch` without a trace. | FIXED. `REACTION_CAPACITY` is recorded for an enabled-rule chat. |

Already correct on unmodified source, now pinned by tests: D4 account-epoch stop (partial), D5 rule revision (partial), D6 identity, D7 replay, D8 outbound-id registration before relay and the owner-phone `fromMe` path, D9 source-chat isolation.

New reason codes (RAM only, global entry, bounded by the fixed code set): `REACTION_ORIGINAL_UNAVAILABLE`, `REACTION_INVALIDATED`, `REACTION_NOT_LIVE`, `REACTION_STALE_GENERATION`, `REACTION_NOT_READY`, `REACTION_DISABLED`. They carry no event, chat or sender data. No migration, no new table, no new setting.

Behavior change an operator may notice: a reaction that arrives while Levix is offline or unready no longer triggers a rule. A redelivered one that arrives live after readiness still does. One outcome code is kept: an account change during preflight still reports `REACTION_STALE`.

## Requirement coverage

| requirement | where it is pinned |
| --- | --- |
| provenance and actor identity | `reaction-phase03-intake` D1, D6; `reaction-provenance` (61) |
| historical reaction rejection | D1 (append and unknown), `reaction-intake` |
| session-generation fencing | `reaction-phase03-intake` D2; `reaction-phase03-guards` |
| runtime readiness | D3; `reaction-phase03-guards` |
| account-epoch isolation | `reaction-phase03-guards` D4 |
| authorization before side effects | `reaction-engine` "real reactor roles and live command permissions" |
| dedupe and replay | D7; `reaction-engine` "duplicate events and durable claims across restart" |
| outbound id registered before relay | D8 (`socket.js` `withOutboundSavers`) |
| owner-phone reaction preserved | D8 "unregistered owner notify accepted" |
| cross-chat isolation | D9; `reaction-engine` forged cross-chat case |
| storm, cache and ledger limits | D10; `reaction-engine` "unmatched storms do no remote work"; `reaction-intake` "persistent ledger cap never evicts live claims" |
| bounded diagnostics | D11 and the code set above; `reaction-status` |
| group permission change mid-execution | `reaction-engine` live permission section (existing) |

Not changed on purpose: no blanket `fromMe` filter, no schema migration, no persistent storage.

## Mutation verification

Each row: one change, run `node tests/run.mjs reaction-phase03`, the named check must fail and nothing may crash.

| protection | mutation | check that failed | result |
| --- | --- | --- | --- |
| notify required | `reactions.js` `if (enforce && enforce.inbound !== true) return null;` becomes `if (false) ...` | D1: unknown reaction requires notify (5 FAIL) | KILLED |
| owner phone | `reactions.js` early `return null` for `fromMe` | D8: unregistered owner notify accepted | KILLED |
| intake liveness | `events.js` `if (!isLive()) {` becomes `if (false) {` | D2: superseded listener does not claim | KILLED |
| effect liveness | `engine.js` `if (!isLiveSocket()) {` becomes `if (false) {` | D2: generation changes before send: no effect | KILLED |
| intake readiness | `engine.js` delete the `REACTION_NOT_READY` return | D3: unready at intake: no ledger claim | KILLED |
| code mapping | `reactionRules.ts` delete the `REACTION_ORIGINAL_UNAVAILABLE` case | D11: outcome mapping reuses existing label | KILLED |
| account epoch | `engine.js` delete the `accountEpoch` guard | D4: account changes during preflight | KILLED |
| rule revision | `engine.js` `current.revision !== job.rule.revision` becomes `false` | D5: changed revision before send | KILLED |
| outbound id | `socket.js` delete `rememberOutboundId(wireOptions.messageId);` | D8: reaction id registered before relay resolves | KILLED |
| id saturation | `reactions.js` delete the `outboundIdsSaturated` line | D8: saturation blocks linked reaction | KILLED |

10 of 10 killed, 0 crashed. The files were restored after each run (`git status` clean).

## Results

| check | result |
| --- | --- |
| `node tests/run.mjs reaction` (after fixture update) | PASS, 4998 checks, 0 failed, 0 crashed |
| new Phase 03 files | PASS, 27 + 37 checks |
| full `npm test`, first run | FAIL, 73426 checks, 2 failed, both in `session.test.mjs`: "reaction before readiness" expected `REACTION_CANCELLED` from the engine. That expectation pinned the old claim-then-cancel path D3 removed. It now asserts no engine job and the `REACTION_NOT_READY` diagnostic; the check that no command ran and no reply was sent is unchanged |
| `node tests/run.mjs session` after that edit | PASS, 908 checks, 0 failed |
| full `npm test`, second run | see the PR (CI runs the whole suite) |
| CI | see the PR |
| live WhatsApp reaction QA | NOT RUN (no test account, none authorized) |

Baileys facts the fix depends on (from the installed 7.2.0 source): offline stanzas are labelled `append` (`messages-recv.js:1875`); the upsert is emitted before processing (`chats.js:892`); `messages.reaction` is emitted during processing (`process-message.js:548`).

## Remaining risk

- Automated tests use fake sockets. Real Baileys ordering of upsert and reaction events is asserted from source reading, not from a live capture.
- A reaction sent from the owner's phone while Levix is reconnecting is dropped until the next live one. This is the intended fail-closed result.
