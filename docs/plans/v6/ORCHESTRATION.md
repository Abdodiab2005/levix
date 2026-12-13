# Multi-agent execution and review

Use an orchestrator (Claude or equivalent) to coordinate Codex, AGY, OpenCode free models and other authorized agents. Follow AGENTS.md, existing delegation skill and owner approval rules. No agent changes code during planning unless a separately authorized A0 prototype is explicitly scoped. No agent claims completion based on a dispatched task.

## A0 brief

Read the entire plan, current repository and exact version tags, historical v5 evidence and existing tests. Audit actual current control flow, command catalog, permissions, group sending, AI tool auth, job/schedule persistence, media/stickers, backup/vault, Plus activation/packaging, Android bridge, UI and generated docs. Compare Toolbay and Relay source only where reuse is justified; confirm licences. Verify current official Telegram, MCP, Google OAuth, Android App Links/Play extension and review requirements using primary docs. Produce evidence with exact file/line/commit links and distinguish observed facts vs design hypotheses.

Delegate independent debate: architecture and migration (Codex); Android/SEA/package and plugin feasibility (AGY or available agent); tool engines, artefacts and docs (OpenCode); threat model/entitlement bypass and channel delivery (independent reviewer). No broad speculative rewrite. Define final contracts and owners, prove small vertical prototype, update proposed docs with decisions, and present owner a focused GO/NO-GO. Keep actual runtime tests separate from simulated tests. Do not proceed to A1 until owner approves A0 findings.

## Implementation after separate authorization

Use narrow PRs per dependency package. Orchestrator plans, assigns explicit files and tests, reviews real diffs, verifies all gates independently, integrates in dependency order. Delegated implementers follow AGENTS.md (do not independently run builds/tests where prohibited). Parallelize only disjoint work; define interface freeze and handoff. Codex handles difficult concurrency/security and independent review; AGY Android/UI/localization where available; OpenCode focused implementation/docs/tests; reassign quota-exhausted work. Use supported tool flags only, no bypassing permissions. Do not overwrite owner changes, force push main, delete base of open PR or move release tags. Never merge without explicit owner authorization.

Before each phase: baseline SHA, affected files, acceptance tests, threat/privacy impact, migration/rollback, dependencies. After: candidate SHA, test commands/counts/platform/date, negative/mutation evidence, CI status, actual behavior vs claimed, unresolved limitations, review findings and resolution, next dependency. Record in evidence/aN.md with only redacted data. Keep historical security triage append-only. No invented results or fake timings; distinguish PASS, FAIL, NOT RUN, BLOCKED and DEFERRED.

## Stop conditions

Stop for unresolved safety/data loss, missing owner credentials or signing/real-device authorization, significant scope or legal/policy decision, mandatory gate failure without safe solution, incompatible Plus contract or inability to isolate extension execution. Continue routine fixes, ordinary conflicts and agent failures when authorized. If timing slips, defer stretch items with explicit owner-visible scope, do not lower release gates. No production side effects in automated tests. Do not create new repos, publish extensions, release binaries or deploy managed AI without owner approval.

## First prompt for orchestrator

Read README, PRODUCT-SCOPE, ARCHITECTURE, TOOLS-ARTIFACTS, EXTENSIONS-MCP, CHANNELS-WORKFLOWS, AI-SECURITY-PRIVACY, UX-QUALITY-MIGRATION, ROADMAP and DECISIONS. Begin A0 only. Work on a review branch at current main; preserve v5 hotfixes and data. Delegate independent read-only investigations and architecture/security debate, validate against actual source and official specs, consolidate into ADRs, a precise capability matrix, migration/rollback and a small vertical slice proposal. Identify feasibility blockers and assumptions; do not create new product features, change dependencies, bump version, publish or merge. Return evidence-backed A0 recommendations for explicit owner approval.
