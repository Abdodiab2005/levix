# Data pages in the panel

Status: proposed owner direction, added 2027-01-01. It authorizes no implementation, push, merge or release.

## Result

The operator sees what the bot stores, and adds, edits and deletes it in the panel. The home page summarizes it.

## Today

| Data | Stored as | Panel today |
|---|---|---|
| Todos | a list of strings for each user (`todos`) | read only; the home page shows 5 open tasks |
| Debts | one row for each debt, with currency and `settled` (`debts`) | read endpoint only |
| Notes | keyword and text for each group (`notes`) | read endpoint only |
| Warnings | a list for each group member (`warnings`) | read endpoint only |
| Files and artifacts | memory only, gone after 10 minutes or a restart | PDF merge result only |

## Scope

| Data | Add, edit, delete | Home page |
|---|---|---|
| Todos | yes | open tasks, as today |
| Debts | yes, and mark as settled | unsettled total for each currency, 3 latest |
| Files and artifacts | upload, rename, pin, export, delete | latest files with size and expiry |
| Notes | yes | count |
| Warnings | clear and delete only | none |

Later kinds of stored data follow the same pattern. Notes and warnings are proposed additions to the first four kinds.

## Rules

- Commands and the panel write through the same store functions, with the same limits (`MAX_TASKS`, `MAX_TASK_CHARS`, `MAX_DEBTS_PER_CHAT`, `MAX_DESCRIPTION_CHARS`). Each limit lives in one place.
- Only the signed-in operator writes. A write for a replaced account is refused (`accountEpoch`).
- A panel change sends no WhatsApp message.
- The screens show names, and ask for confirmation before a delete.
- One list, form and confirmation pattern from `components/ui` serves every kind of data.
- The home page shows only stored data, with no sample content.

## Order

1. Todos, debts, notes and warnings. The tables exist, so this needs no storage change.
2. Files and artifacts, with A2. They need the persistent workspace in [TOOLS-ARTIFACTS.md](TOOLS-ARTIFACTS.md#artifact-lifecycle).

## Open

Todos have no "done" state. Adding one changes the stored shape and needs a migration.
