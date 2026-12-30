# Release roadmap — one-month target, dependency-first

Target: roughly four weeks of development, not a delivery promise. v5.2.x stable receives only fixes; do not create a v5 version of planned v6 features. Prerelease versions are candidates, not mandatory public tags or automatic version bumps. Cut stretch scope before compromising security or regression gates.

| Work package | Order | Deliverables / exit criteria |
|---|---|---|
| A0 — Planning and feasibility | Week 1 start | Source inventory Core/Plus/Toolbay/Relay at exact SHAs, architecture debate, ADRs, capability/tier matrix, policy/licence/platform feasibility, test/rollback baselines, vertical-slice plan |
| A1 — Core foundation | Week 1 | Registry, context, channel contracts, authorization/entitlement/approval gateway, jobs and storage seams, compatibility adapters; one PDF or equivalent thin vertical slice; tests prove no bypass |
| A2 — Tools and artifact verticals | Week 2 | Shared package, local media resolver, prioritized PDF/document/data/media tools, AI structured file generation, workspace and app links; packaging and malicious-input tests |
| A3 — Channels and interactivity | Week 2–3 | Telegram token/users/groups/settings, interactive callback contract + fallback, manual transfers and relay basics, end-to-end tests in both channels |
| A4 — Extensions and MCP | Week 3 | SDK v2, private Plus adapter, public registry/client, vetted install, paid local upload with safe compatible formats, remote MCP discovery/permissions; proven distribution and no quota bypass |
| A5 — Workflows and AI | Week 3–4 | compact builder, graph validation, durable schedule, sharing/import/backup, approved delivery, BYOK tasks, in-app managed chatbot only if distribution/consent/allowance gates resolved |
| A6 — Product UX & integration | Week 4 | notification/activity/approval centers, compact visual polish, review/Plus prompt, migration and full platform gates; basic opt-in knowledge/index if ready |
| A7 — Release candidate | after required gates | exact-candidate Core/Plus and device QA, signed artifacts, upgrade/rollback and GO/NO-GO; owner-approved release |

A1 depends on A0 approval, A2/A3/A4 depend on stable A1 contracts. A3 and A4 can proceed in parallel with disjoint ownership after contract freeze. A5 depends on runtime, artifact, channels and registered capabilities. UX can prototype early against fake data, integrate only after contracts. Run regression and security review continuously, not all at the end.

## 🔥 Hot Feature — Anti-Duplicate (منع تكرار الرسائل)

Prioritize group-wide duplicate detection in v6. Track the moderation rule in A3 and its per-group controls in A6. This is independent of per-sender spam limits.

- Keep the first eligible message. Automatically delete later exact copies in the same group during the configured window, even when each member posts only once. A rejected copy never extends the window.
- Give each group an on/off switch, retention window (e.g. 6 or 24 hours), minimum text length and action. Proposed defaults are off, 6 hours, 50 characters and delete only.
- Support delete only, delete and warn, or delete and kick. Warnings use the existing counter shared with banned words and spam. Apply at most one penalty per message, including on event retries.
- Exempt owners and admins. Skip short messages and emoji-only replies. Store expiring, group-scoped text fingerprints locally and purge expired entries.
- Verify that five members posting the same news simultaneously leave one original and four deletions. A changed score, a post in another group and a repost after expiry must each pass.

## Version strategy

- v6.0.0-alpha.1: A1 foundation and vertical slice, internal test candidate.
- alpha.2: A2 and channel/interactive slices.
- alpha.3: A3–A4 end-to-end integrations, subject to safe extension distribution.
- beta.1: A5–A6 feature-complete core scope, migration/test distribution.
- rc.1 (and additional RCs only as needed): no unreviewed scope, A7 exact gates.
- v6.0.0: approved stable release with explicit supported platforms/features.
- v6.1.x / later: defer advanced OCR/Office fidelity, richer workflow/relay nodes, polished knowledge index, additional MCP connectors, broad curated plugin catalog as necessary. No commitment to separate major for each.
- Outside current execution: Cloud, multi-account, official WhatsApp API, central Telegram bot/account, Toolbay Pro services, broad Leviro inference/credits.

## Cut line

Required for v6 identity: shared execution policy and compatibility, practical local tools and artifacts, usable Telegram + manual transfer, secure marketplace/SDK baseline, remote MCP client baseline, basic workflow and import/export, mobile UI + notifications/approvals. Managed assistant is in target scope but cannot ship until private distribution, provider consent and owner-defined allowance are confirmed. If a required feature cannot meet its gates, report GO/NO-GO and ask owner to explicitly reduce scope or delay; do not quietly ship unsafe behavior. Advanced extras are cut first. No arbitrary downloaded code in Play. Do not extend scope to fill a calendar week.

A0 resolves actual package choices, current public API policies, official signing/Play requirements, dependency and licences, resource budgets, schema, and exact feature/tier matrix. Until approval this is the planning proposal, not an execution authorization.
