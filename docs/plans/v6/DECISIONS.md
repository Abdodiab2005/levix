# v6 decision register

This register distinguishes owner product requirements from proposed engineering implementation. A0 may refine mechanisms but must not silently change product scope, entitlements or privacy requirements. Earlier v5 ADRs remain historical constraints unless explicitly superseded; see [original archive](https://github.com/Abdodiab2005/levix/tree/e2cbae1b8b060295fb0c063892dba9f3c79c6dce/docs/plans).

| ID | Direction | State |
|---|---|---|
| V6-01 | One modular Core, SQLite, local-first, same runtime Android/npm/SEA/Docker; no rewrite or mandatory Cloud | agreed |
| V6-02 | Unified capability pipeline for all sources and final effects; typed function calls only, no AI code execution | agreed |
| V6-03 | Three Levix repos, public marketplace registry and Core client, private Plus | agreed |
| V6-04 | Leviro/trusted/local publishers, free vetted marketplace, paid custom upload and capability entitlement enforcement | agreed direction; safe platform runtime gate |
| V6-05 | Telegram personal Bot Token, owner/admin/allow/deny UI, groups, inherit/override settings, manual transfer, Relay | agreed |
| V6-06 | [Interactive buttons](CHANNELS-WORKFLOWS.md#interactive-messages) via functions, parser and permission pipeline, same policy across channels. Buttons, lists and scheduled polls are Plus (2027-01-01). | agreed; WA client feasibility gate |
| V6-07 | MCP client only; configured remote servers; no public Levix MCP/API | agreed |
| V6-08 | Official in-app chatbot uses Leviro.si only via private Plus repo; other AI BYOK except the V6-16 voice pilot; larger Plus allowance, pricing later | agreed; official Free packaging and allowance pending |
| V6-09 | Internal chatbot processing consent required; owner requests improvement access and revocation | agreed intent; secondary human-review opt-in recommended, privacy/legal decision needed before launch |
| V6-10 | Local artifacts by default, deep links, explicit export/remote connectors | agreed direction |
| V6-11 | Compact workflow builder, Free basics/Plus advanced, deny paid import for Free, share and backup | agreed; existing limits and exact paid graph matrix confirm |
| V6-12 | Native and in-app notifications, activity, approval center, compact animations/UI, review and Plus prompt audit | agreed |
| V6-13 | Shared simple reusable Toolkit selected from suitable Toolbay functions; no proprietary copy by default | agreed; license/package choice pending |
| V6-14 | Multi-account and official WhatsApp API future paid; Cloud, Pro Tools and broader AI credits deferred | agreed |
| V6-15 | One month target, architecture first, alpha/beta/RC, no duplicated v5 feature implementations | agreed direction; scope/date not guarantee |
| V6-16 | [WhatsApp AI voice calls](AI-VOICE-CALLS.md) include basic conversation, web search and provider choice on Free. Other in-call tools and call workflows require Plus. Either tier can use BYOK or buy prepaid Leviro voice credits. | agreed 2027-01-01. Test demand before considering a monthly voice plan. |
| V6-17 | [The panel manages stored data](DATA-PAGES.md): todos, debts, files and artifacts, with add, edit, delete and a home page summary | proposed 2027-01-01 |
| V6-18 | [Permissions per person and per group](PERMISSIONS.md), set in the panel, with approval requests for sends to another chat | agreed direction 2027-01-02 |

Open feasibility/approval items (not excuses to avoid planning): current Play executable download policy and compliant plugin formats; private managed assistant on official Free distribution without public artifact leak; explicit consent/retention/review policy and allowance; WhatsApp buttons on real clients; Node/Android/SEA document engine licences/size/memory; actual existing Plus limits; Relay reuse; MCP OAuth scopes and external tool permissions; exact migration/device gates. Record resolution, alternatives and evidence in A0. No irreversible implementation decision solely from examples in these docs.
