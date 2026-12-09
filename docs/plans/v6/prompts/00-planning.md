# Codex prompt — Phase 00: audit and planning (no implementation)

Work in `Abdodiab2005/levix`. Read `AGENTS.md`, `docs/plans/v5.1/{README,ROADMAP,ARCHITECTURE,QUALITY-GATES}.md` and existing v5/next plans and decisions. If this pack is not yet in the repository, use the supplied files as the proposed plan and add planning documents only on a review branch. Preserve prior plans. Report conflicting instructions rather than silently overriding them.

Goal: prepare v5.1.0 P0 and a measured implementation sequence. Do not implement features, modify dependencies, bump versions, merge or release in this phase.

1. Inspect current main SHA, worktree, pending PRs, release workflows and scripts; compare with pack baseline. Establish supported runtime/platform versions and current test status. Record exact commands/results, not inferred passes.
2. Inventory every Baileys reference, package/lock, previous patch and install/build/packaging paths (npm, Android, SEA, Docker, Plus). Current reviewed main pins 7.0.2 and lacks the old patch script; npm latest observed 7.1.0. Verify registry, tag, upstream changelog, provenance and breaking changes now. Determine whether patch removal is already complete; preserve 405 application-level recovery.
3. Trace session state from Baileys events to session snapshot, routes, panel, native home/notification and all locales. Identify precise cause of pair-code/QR mismatch; distinguish sync from actual readiness and name observable signals. Do not assume full history sync.
4. Trace reaction ingress through execution and outbound identity; inventory existing fixes/test coverage. Use synthetic reproductions or sanitized existing evidence; separate confirmed causes from hypotheses. Identify progress-reaction loop risks.
5. Inventory every createStatus and direct transient-status caller. Classify phase, trigger key, final text/media/error semantics, hide-progress and Plus rules. Identify cases requiring a migration, not string-to-emoji guesses.
6. Audit Android CPU wakelock, heartbeat, polling, reconnect, SQLite, logs, media indexing and resource limits. Set baseline measurement protocol; collect only authorized test-device evidence, otherwise mark BLOCKED/NOT RUN. Propose quantitative goals from data, not arbitrary guarantees.
7. Inventory actual screen states, UI controls and localization. Capture baseline screenshots where runtime permits, otherwise specify device QA checklist. Refresh, explicit unlink and pairing/sync UX are mandatory.
8. Produce dependency/PR order, affected files, threat model, privacy impact, tests, migration and rollback per phase, and Cloud readiness boundaries without starting Cloud work.

Deliver `PHASE-00-PLAN.md`, `DECISIONS.md` (only new decisions), and `evidence/phase-00.md` inside `docs/plans/v5.1/`, plus revised execution prompts if source changes justify them. Include baseline SHA, facts with file/line references, risks, blocking prerequisites and test evidence. Keep existing AGENTS.md policy authoritative; propose any necessary documentation update for owner review. Stop after Phase 00; request owner approval before Phase 01. Do not claim device tests or metrics you did not run.
