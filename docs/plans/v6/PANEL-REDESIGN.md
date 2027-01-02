# Panel redesign: C · Today

Status: the owner chose concept C and asked for the full panel redesign on 2027-01-01. It starts as an MVP and will keep changing.

Done: every wave below and the Android native screens are merged into `v6` (#285) and are part of 6.0.0-beta.1.

## Result

Every panel screen uses one design system, and tests fail when a screen leaves it. Behavior, permissions, API contracts, view ids and `#hash` routes stay as they are.

## Rules

- DRY. A pattern used twice lives once, in `frontend/src/components/ui` or a pure helper. Screens compose, they do not restyle.
- Use platform and React best practices. No new dependency without owner approval.
- Show only real data. No inert tabs, no sample content.
- Each rule that a machine can check is a test, not a sentence.
- Every string stays in the four catalogs. RTL, light and dark, 320 px width and large text keep working.

## Waves

| # | Work | Files | Needs |
|---|---|---|---|
| 0 | Shell (Home, Workspace, Automations, Manage), phone bottom bar, Home | Sidebar, App, Overview | |
| 1 | Tokens, primitives, design contract and its guard test | index.css, components/ui, tests | |
| 2a | Workspace: PDF merge, Sticker Studio | views | 0, 1 |
| 2b | Automations: schedules, reactions, auto-delete | views | 0, 1 |
| 2c | Connection, groups, commands | views | 0, 1 |
| 2d | Settings, AI, logs, Plus, gateway pages | views, gateway | 0, 1 |
| 3 | Independent review, full suite, builds, screenshots in both themes and in Arabic and English | | 2 |

Wave 2 tasks run in parallel. Each one owns its own files, and shared changes go back to `components/ui` in a separate commit.

## Not in this redesign

Activity, Ask Levix and a file library need backend data that does not exist. They arrive with the A2 and later work in [ROADMAP.md](ROADMAP.md). Pages that edit stored data are planned in [DATA-PAGES.md](DATA-PAGES.md).

The Android native screens follow the same tokens. CI builds them.

## After

Continue [A1-PLAN.md](A1-PLAN.md) from step 5, then the Toolkit packages in A2. The step 4 review stop still needs its independent review of steps 3 and 4.
