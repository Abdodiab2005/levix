# Levix — v5.1.0 execution pack

**Status:** Phase 00 and Phase 01 accepted and closed; Phase 02 (02a and 02b) authorized for v5.1.0; Phases 03 to 07 deferred past 5.1.0 (owner decision, 2026-12-10) and scheduled as v5.2.0 with autonomous execution (owner decision, 2026-12-11; see `ROADMAP.md`).  
**Source baseline inspected:** `Abdodiab2005/levix@009bbd9c508505b73da689b304944e62f15862b5` (main, 2026-12-06). Rebase/re-audit against current main before any work.  
**Scope:** P0 stability, compatibility, performance and usability. No code changes or runtime tests have been performed by the author of this pack.

## Start here

1. Copy this directory to `docs/plans/v5.1/` in `Abdodiab2005/levix` (do not overwrite historical v5 or next plans).
2. Give Codex `prompts/00-planning.md` first, together with `ARCHITECTURE.md`, `ROADMAP.md` and `QUALITY-GATES.md`.
3. Review Phase 00 output and approve each subsequent phase separately. Do not send all implementation prompts to independent agents at once.
4. For each phase, use `prompts/NN-*.md`, record evidence under `evidence/`, and merge only after owner approval. Respect repository `AGENTS.md`.

| File | Purpose |
|---|---|
| ROADMAP.md | Release strategy, scope and dependency order |
| ARCHITECTURE.md | Component contracts, invariants and decisions |
| QUALITY-GATES.md | Test matrix, evidence, performance and release gates |
| prompts/00-planning.md | Baseline audit and implementation planning |
| prompts/01-baileys.md | Latest upstream Baileys and patch-free builds |
| prompts/02-session.md | QR/pairing/synchronization state repair |
| prompts/03-reaction.md | Reaction pipeline correctness |
| prompts/04-progress.md | Replace transient status messages with reactions |
| prompts/05-performance.md | Android power and resource profiling/optimization |
| prompts/06-uiux.md | Actual visual audit and targeted UI/UX repairs |
| prompts/07-release.md | Integrated QA, migration and release candidate |
| evidence/TEMPLATE.md | Evidence report template |

## Owner constraints

No campaigns, no public WhatsApp API, no webhooks, no WhatsApp–Telegram integration. Keep the existing independent WhatsApp API product outside this project entirely. Summarization in later releases uses customer-provided AI credentials. In-app AI in v6 uses Leviro-managed inference, scoped installation-bound access tokens and locally validated actions. No execution of externally downloaded plugin code. Core remains free, MIT, self-hosted and usable without Cloud or Plus. Do not publish, merge, tag or deploy without explicit approval.
