# Levix v6 — Master execution plan

Status: owner product direction agreed in the December 2026 planning discussion; this pack is proposed for review. No implementation, publication, or migration is authorized by the planning PR alone.

## Baseline and history

The planning snapshot is main at e2cbae1b8b060295fb0c063892dba9f3c79c6dce, package version 5.2.3, Baileys 7.2.1, Node >=24 <25. The latest GitHub release observed is v5.2.3; levix-plus main pins the same Core SHA. Reinspect main and both manifests before implementation; do not assume the next hotfix has not landed. v5.2.0's reported 78,264 Core checks and 390 Plus checks are historical, not a v5.2.3 or v6 result. Device/pairing, energy and paid-distribution limitations must be carried forward until actually resolved.

This pack replaces the obsolete v5/next/v5.1-v5.2 execution plans, including the old misleadingly named v6 directory. Their complete original content and evidence remain in [the immutable pre-cleanup Git snapshot](https://github.com/Abdodiab2005/levix/tree/e2cbae1b8b060295fb0c063892dba9f3c79c6dce/docs/plans). Retain current security triage at [evidence/codeql-triage.md](evidence/codeql-triage.md), and retain the legacy files required by existing CI, legal, packaging and backup contracts. Historical results are not rewritten. Public operational docs, generated AI docs, source, workflows and version metadata are not changed by this planning PR.

## Product objective

Move from WhatsApp-specific command dispatch to a local-first, cross-channel automation and AI platform with one enforceable capability contract. Build each new feature once; do not implement a v5 version and refactor it in v6. Preserve existing useful behavior, credentials and data; keep Core MIT and independently usable. Do not rewrite the entire project, replace SQLite or split into microservices.

## Read in order

| Document | Scope |
|---|---|
| [PRODUCT-SCOPE.md](PRODUCT-SCOPE.md) | Product decisions, included/deferred features, tiers |
| [ARCHITECTURE.md](ARCHITECTURE.md) | Pipeline, channel contracts, identity, jobs, state |
| [TOOLS-ARTIFACTS.md](TOOLS-ARTIFACTS.md) | Shared Toolkit, document/media capabilities, file lifecycle, deep links |
| [EXTENSIONS-MCP.md](EXTENSIONS-MCP.md) | Extension SDK, GitHub marketplace, distribution, MCP client |
| [CHANNELS-WORKFLOWS.md](CHANNELS-WORKFLOWS.md) | Telegram, interactive messages, relay, workflow graph/import/backup |
| [AI-VOICE-CALLS.md](AI-VOICE-CALLS.md) | Free voice and web search, Plus tools and workflows, optional prepaid minutes |
| [AI-SECURITY-PRIVACY.md](AI-SECURITY-PRIVACY.md) | BYOK, managed chatbot and voice, approval policy, secrets, privacy |
| [DATA-PAGES.md](DATA-PAGES.md) | Managing todos, debts, notes and files in the panel, and their home page summary |
| [UX-QUALITY-MIGRATION.md](UX-QUALITY-MIGRATION.md) | Product UI, notifications, migration, testing, release gates |
| [ROADMAP.md](ROADMAP.md) | Month target, dependency order, alpha/beta/RC scope |
| [ORCHESTRATION.md](ORCHESTRATION.md) | Agent work packages, review, evidence, stop conditions |
| [DECISIONS.md](DECISIONS.md) | Binding direction vs proposed design and feasibility gates |
| [A1-PLAN.md](A1-PLAN.md) | First phase as pull requests, with the recommended decisions |
| [evidence/a0.md](evidence/a0.md) | A0 audit, external rules, PDF prototype, work packages and owner decisions |
| [evidence/permission-matrix.md](evidence/permission-matrix.md) | Who can run each of the 71 commands today |

## Repository boundary

Exactly three Levix product repositories: public levix (Core, application, marketplace client, SDK); private levix-plus (paid capability implementations and managed Leviro.si adapter); public levix-extensions (reviewed plugins, public catalog, publisher metadata). The shared Toolkit is a small separately versionable package/module usable by Levix and Toolbay; its eventual hosting is a reuse decision, not a fourth Levix product repo. Existing Toolbay and future independent Cloud remain separate products.

## Start here

Run A0 from the roadmap: a source audit of the current Core, Plus, Toolbay and relevant Relay interfaces; independent architecture debate; current official platform-policy verification; and one thin vertical prototype. Resolve its findings before mass implementation. Record exact SHAs and test results in new evidence files. The old Phase 00–07 numbers are closed v5 history, not v6 phase numbers. Do not merge or release without the repository's owner approvals. Keep v5.2.x hotfixes independently supportable.
