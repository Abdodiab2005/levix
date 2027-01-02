# A1 execution plan: one path for every command

Status: approved by the owner on 2026-12-26 with every recommended decision. Steps 0 to 4 are merged into `v6`. The independent review of steps 3 and 4 is not done. Next: that review, then step 5. It turns the audit's work packages into pull requests and ends at v6.0.0-alpha.1. It authorizes no merge, tag or publish.

## Result

A typed command, a reaction, an AI tool, a schedule and a panel action all pass one permission check and one send function. The first new feature on that path is PDF merge.

## Rules

- Branch `v6` starts from `main` at 5.2.9 (`a7a5682`). Pull requests go to `v6`. `main` stays the v5.2.x line, and each hotfix is merged from `main` into `v6`.
- Behavior changes only where a decision below approves it. The test from step 1 shows every changed cell.
- Users see nothing new until step 4. Reverting a step's pull request restores the previous behavior.
- Each pull request reports PASS, FAIL or NOT RUN with its commit and platform.

## Steps

| # | Pull request | Done when | Needs |
|---|---|---|---|
| 0 | **Done.** Create `v6`. Run CodeQL on pull requests to `v6`: `codeql.yml` lists only `main` today, so they would get no security scan. | A pull request to `v6` shows the CodeQL check | approval of this plan |
| 1 | **Done.** Tests that record today's behavior: 71 commands, 4 roles, group and private chat, each entry point; snapshots of quoting, edits and pacing. No runtime change. | The suite passes on 5.2.9 and fails by name when one gate is removed | step 0 |
| 2 | **Done.** Toolkit on npm | Done on 2026-12-26, see below | |
| 3 | **Done.** `invoke`, `authorize`, `deliver`, `ctx.effect`, one worker slot, artifact store with cleanup on unlink. No command uses it yet. | The prototype's 42 checks run as Core tests | step 1 |
| 4 | **Done** (#278). PDF merge from a command, the panel and the AI, with an approval screen | A real file goes in and out with a fake socket. npm, Docker, SEA and Android builds run it. Plus interop passes. | step 3 |
| | **Review stop.** The owner tries PDF merge. An independent reviewer reads steps 3 and 4. The design changes here if it must. | | |
| 5 | One `authorize` for commands, `!group` and reactions | The step 1 matrix changes only in approved cells | A0-1, A0-2, A0-5, A0-6 |
| 6 | `deliver` behind the current reply proxy | Step 1 snapshots are unchanged | A0-3 |
| 7 | Move the 71 commands to `ctx`, about 15 in each pull request, text-only commands first | A test fails on any direct socket call in `src/commands/` | step 6 |
| 8 | AI tools, schedules, panel actions and Auto Reply through `invoke` | A revoked role, an account change and a closed chat are refused from every source | A0-4, A0-8 |
| 9 | Moderation, welcome and auto-delete through `deliver` and `ctx.effect` | No direct socket send outside the new path and the socket wrapper | step 8 |
| 10 | Release candidate for v6.0.0-alpha.1 | Full suite, upgrade from a 5.2.9 backup and return to it, Plus interop | owner approval to tag |

Steps 5, 6 and 7 change the same dispatcher, so they run one after the other. The command batches in step 7 touch different files and can run in parallel.

## Toolkit in Core

Core depends on `@leviro/toolkit-pdf` at an exact version, 0.3.1 today. It does not use the combined `@leviro/toolkit`. Measured on Linux x86_64, Node 24.22.2:

| | `@leviro/toolkit-pdf` | `@leviro/toolkit` |
|---|---|---|
| Installed | 6.4 MB | 45 MB |
| Bundled and minified, for the single executable | 0.50 MB | 2.35 MB |

The 42 prototype checks pass with the published package. Other Toolkit packages join in A2, one for each feature that needs it.

## Decisions

Approving the plan with these answers unblocks every step.

| ID | Recommended answer | What users notice |
|---|---|---|
| A0-1 | An admin command in a group needs a WhatsApp group admin, bot owner and bot admins included. In a private chat the owner may run it | The owner is refused in a group where they are not admin |
| A0-2 | `!group <sub>` obeys the sub-command's chat scope | A clear refusal in a private chat |
| A0-3 | Typed replies keep their current speed | Nothing |
| A0-4 | A schedule pauses when its creator loses the role | The panel shows the reason |
| A0-5 | A typed command from a non-admin is ignored in an admins-only group | Nothing in normal use |
| A0-6 | `!note` stays for admins and the owner by default, and the panel can open it to members | Nothing |
| A0-7 | npm, exact versions | Done |
| A0-8 | 50 scheduled messages for every entry point | The panel goes from 3 to 50, and `!autoschedule` gets a limit. Nobody loses a schedule. |
| A0-9 | No downloaded code in the Play build | Nothing |

## Risks

| Risk | Handling |
|---|---|
| A 36 MB PDF job adds 216 MB of memory, too much for some phones | Android gets a lower input limit, set by a device test in step 4 |
| Core's package test stops at 6 MB (raised from 5 MB for the panel redesign) | Toolkit stays an npm dependency and is not copied into the package |
| Moving 71 commands changes a reply by accident | Step 1 snapshots, and small batches |
| `main` and `v6` drift apart | Merge `main` into `v6` after every 5.2.x release |
| A live WhatsApp check needs a real account | Dedicated account and owner authorization before alpha.1. NOT RUN until then. |

## After A1

[ROADMAP.md](ROADMAP.md) keeps its order: A2 tools and files, A3 Telegram, A4 extensions and MCP, A5 workflows, A6 interface, A7 release. A3 and A4 can run in parallel once step 9 is merged. Each phase gets its own short plan first.

## Outside v6

npm ends direct publishing with granular tokens in January 2027. `release.yml` uses one, so the v5.2.x line needs trusted publishing before its next release.
