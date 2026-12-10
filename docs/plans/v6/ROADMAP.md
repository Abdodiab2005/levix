# Release roadmap

## Strategy

Ship independently useful, backward-compatible minor releases, with hotfixes on the current supported production line. Prefer narrow reviewable PRs to a rewrite. Keep one Core across Android, self-hosted Linux/desktop and future Cloud. Do not create services or abstractions merely to match architecture names.

| Release | Scope | Exit gate |
|---|---|---|
| 5.1.0 (P0) | Upstream Baileys (Phase 01); connection state contract (Phase 02) | Stable connection, safe automation, verified build matrix and real-device regression/energy evidence |
| 5.2.0 (P1) | Local-first media resolver; image/PDF conversion; video/audio/STT; requested Relay scheduling/status/channel/repeat/templates/calendar; call rejection; group/own profile pictures; reaction reliability; progress reactions; power/resource efficiency; targeted UI improvements | Secure media matching and fallback; durable jobs; permissions; cross-platform tests |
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
| 03 | Reaction pipeline | 01, 02 | Repro-based fixes, safe provenance/dedupe and diagnostics (deferred past 5.1.0, 2026-12-10) |
| 04 | Progress reactions | 03 | Shared lifecycle; no command self-trigger or text progress spam (deferred past 5.1.0, 2026-12-10) |
| 05 | Performance/power | 00 baseline, 01–04 stable | Evidence-backed resource improvements (deferred past 5.1.0, 2026-12-10) |
| 06 | UI/UX | 02–05 | Visual audit and fixes, including refresh/unlink (deferred past 5.1.0, 2026-12-10) |
| 07 | Integrated QA | 01–06 | RC candidate and release decision (deferred past 5.1.0, 2026-12-10) |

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

## Cloud readiness gate (later)

Start actual Cloud implementation after 5.2 only if the Core can run headlessly on Linux; session ownership/reconnect and job recovery are deterministic; platform-dependent media and storage access are abstracted at their real seams; per-instance data, health, resource limits and shutdown are tested. Cloud must not require Android storage or introduce a second fork. A planning/design spike is allowed now, not provisioning or production deployment. No fixed delivery dates or subscription prices without measured capacity/cost.
