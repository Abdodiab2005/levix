# Release roadmap

## Strategy

Ship independently useful, backward-compatible minor releases, with hotfixes on the current supported production line. Prefer narrow reviewable PRs to a rewrite. Keep one Core across Android, self-hosted Linux/desktop and future Cloud. Do not create services or abstractions merely to match architecture names.

| Release | Scope | Exit gate |
|---|---|---|
| 5.1.0 (P0) | Upstream Baileys (Phase 01); connection state contract (Phase 02) | Stable connection, safe automation, verified build matrix and real-device regression/energy evidence |
| 5.2.0 (P1, revised 2026-12-11) | Phases 03 to 07 of the v5.1 pack: reaction pipeline, progress reactions, performance and power, UI and UX, integrated QA and release. The original proposal (kept below under "Original 5.2.0 proposal") is deferred. | Reaction invariants proven by regression and mutation tests; no self-triggering progress; measured, reliability-safe resource fixes; verified UI in four locales; integrated QA, rollback to 5.1.0 and Plus interoperability on the exact candidate |
| 5.3.0 (P2) | Trusted extensions and private extensions; opt-in history retrieval/index; BYOK summaries | No arbitrary downloaded code; privacy and authorization gates; honest history coverage |
| 6.0.0 | In-app AI agent; Leviro-managed AI inference; installation-bound short-lived signed access; server quotas and local action validation; coherent UX | Abuse resistance, privacy/consent, cost cap and end-to-end action safety |
| Cloud (independent) | Managed instances, isolation, billing, monitoring, recovery and mobile-friendly existing panel | Start planning now; implementation after 5.2 Core readiness, production only after measured private alpha and isolation/restore tests |

All releases include UI, localization, accessibility, security and regression review. No campaigns, public WhatsApp API, webhooks or Telegram integration in any release. Future features are not authorized implementation scope for 5.1.

## v5.1 work packages

| ID | Phase | Depends on | Deliverable |
|---|---|---|---|
| 00 | Audit/planning | — | Baseline and approved plan |
| 01 | Baileys upstream | 00 | Exact latest vetted pin, no local dependency mutation |
| 02 | Connection state | 01 | Truthful state contract + native/panel rendering |
| 03 | Reaction pipeline | 01, 02 | Repro-based fixes, safe provenance/dedupe and diagnostics (deferred past 5.1.0, 2026-12-10; scheduled in 5.2.0, owner decision 2026-12-11) |
| 04 | Progress reactions | 03 | Shared lifecycle; no command self-trigger or text progress spam (deferred past 5.1.0, 2026-12-10; scheduled in 5.2.0, owner decision 2026-12-11) |
| 05 | Performance/power | 00 baseline, 01–04 stable | Evidence-backed resource improvements (deferred past 5.1.0, 2026-12-10; scheduled in 5.2.0, owner decision 2026-12-11) |
| 06 | UI/UX | 02–05 | Visual audit and fixes, including refresh/unlink (deferred past 5.1.0, 2026-12-10; scheduled in 5.2.0, owner decision 2026-12-11) |
| 07 | Integrated QA | 01–06 | RC candidate and release decision (deferred past 5.1.0, 2026-12-10; scheduled in 5.2.0, owner decision 2026-12-11) |

Phase 00 records power baseline before any change. Phase 05 can prepare instrumentation earlier, but compare the final integrated build against baseline. Session UX and reaction investigations may overlap after dependency compatibility is established, but merge in dependency order. Use existing branch conventions; proposed integration branch `release/v5.1` only if repository workflow supports it. Separate PR per phase; baseline and target SHA in every report. Keep v5.0 hotfixes in sync. Do not widen scope automatically.

### Revised scope, 2026-12-10 (owner)

On 2026-12-10, the owner decided that v5.1.0 ships Phase 00, Phase 01 and Phase 02 (02a and 02b), plus the release acceptance work, and deferred Phases 03 to 07 feature work to later releases. The owner's authorization records these facts for the merged baseline:

- Phase 00 and Phase 01 are accepted and closed for development purposes.
- Pull request #205 is merged, and the verified starting point is `main` at `470670256c468403a14a7ed405d11d91f4a4d0db`.
- Phase 01 migrated to `@whiskeysockets/baileys` 7.2.0 on `libsignal` 7.0.1.
- Core suite: 72,807 checks, zero failures.
- Levix Plus interoperability: 390 of 390 tests passed against the candidate Core with `LEVIX_CORE_DIR` set.
- All seven CI jobs passed on merged `main`.
- The owner manually verified private commands, group commands and sticker conversion on the QA phone.
- The 8-hour stability gate passed.
- The 24-hour resource gate is deferred by explicit owner decision, is not a release blocker, and is not restarted for this release.

### Revised scope, 2026-12-11 (owner)

On 2026-12-11, after v5.1.0 shipped (release commit `cef96967dcdb0a3222df3a85a16363298caf69a3`), the owner authorized autonomous execution of Phases 03 to 07 as v5.2.0, the final planned stabilization release before the future v6 architecture initiative. This replaces the per-phase owner approval step for Phases 03 to 07 and for the established v5.2.0 release workflow only. Every other approval rule in `AGENTS.md` stays.

- Scope: Phase 03 (reaction pipeline), Phase 04 (progress reactions), Phase 05 (performance and power), Phase 06 (UI and UX), Phase 07 (integrated QA and release).
- Deferred to later planning: the media toolkit, PDF commands, Relay expansion, the extension ecosystem, AI platform expansion, MCP, Telegram, artifacts, workflows and Cloud features.
- Not authorized: any v6 design or implementation, Google Play production upload or rollout (artifacts and notes are prepared for owner review), dismissing a CodeQL alert in the GitHub UI, and starting another unattended 24-hour resource run.
- Authorized: the established release path (npm, GHCR, GitHub Release, SEA binaries, installer, checksums, Android APK artifacts) once every required non-deferred gate passes, and the Plus pin update to the released Core commit afterwards.
- A change that needs real-device or Doze proof to be safe is deferred, not shipped unverified. `PARTIAL_WAKE_LOCK` stays.

Historical decisions above (the 2026-12-10 deferral, ADRs, evidence) are unchanged.

**Status, 2026-12-11:** v5.2.0 is tagged (`v5.2.0`, commit `61969893f0a222c561aab7f08de3f2f4e1a33da5`). npm, the container image, the GitHub release, the three executables and the two APKs are published and checked (`evidence/release-5.2.0.md`). The public installer was deployed after the owner approved the `installer-production` environment, and the release workflow ended `success`. **v5.2.0 is complete.** The Plus pin is updated. Google Play: the owner asked for it afterwards, and build 93 is committed to production at 100% (`evidence/release-5.2.0.md`). Google Play upload was not authorized and was not done.

### Original 5.2.0 proposal (superseded 2026-12-11, kept for history)

Local-first media resolver; image/PDF conversion; video/audio/STT; requested Relay scheduling/status/channel/repeat/templates/calendar; call rejection; group/own profile pictures; reaction reliability; progress reactions; power/resource efficiency; targeted UI improvements. Exit gate: secure media matching and fallback; durable jobs; permissions; cross-platform tests.

## Cloud readiness gate (later)

Start actual Cloud implementation after 5.2 only if the Core can run headlessly on Linux; session ownership/reconnect and job recovery are deterministic; platform-dependent media and storage access are abstracted at their real seams; per-instance data, health, resource limits and shutdown are tested. Cloud must not require Android storage or introduce a second fork. A planning/design spike is allowed now, not provisioning or production deployment. No fixed delivery dates or subscription prices without measured capacity/cost.
