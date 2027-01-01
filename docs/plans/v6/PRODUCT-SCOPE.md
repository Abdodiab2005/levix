# Product scope and packaging

## Stable direction

One personal Levix instance; WhatsApp remains fully supported, Telegram joins as a user-owned Bot Token channel, and the panel/app is a first-class surface. No mandatory cloud. Core uses the same runtime across Android, Linux, Windows, macOS, npm, SEA and Docker; feature availability must be explicit per platform. Preserve existing v5 commands, language settings, stickers (including sound), schedules, reactions, consent, data controls and reconnect fixes.

| v6.0 feature | Initial scope |
|---|---|
| Unified capabilities | One registry, typed input/result, authorization, entitlements, job lifecycle, final effect guard |
| Shared Toolkit | Selected local text/data/document/media operations; not all Toolbay tools |
| Documents | PDF merge/split/extract/reorder/rotate/images; text extraction; DOCX/XLSX/MD/CSV/JSON/TXT generation; PDF report generation |
| Media | Local-first resolver with verified identity; safe fallback; image/audio/video conversion and compression; existing sticker/STT/TTS reuse |
| Artifacts | Local workspace, preview/export/share/delete/pin, revisions, safe app links |
| Telegram | Bot Token setup, known user allow/deny/owner/admin selection, group policy, inherited settings and overrides, commands/AI/tools |
| Interactive messages | Typed functions, validated buttons, selection and confirmation, text fallback |
| Relay | Explicit chat/channel links, manual transfer both directions, bounded automatic rules, filters and loop prevention |
| Workflows | Compact mobile node list; trigger/condition/action selection, basic schedule, execution history, portable import/export/share/backup |
| Extensions | Free Marketplace, reviewed install/update/uninstall, publisher trust categories, paid local upload, restricted SDK |
| MCP | Client only; owner-configured remote servers, selective tools, authorization and confirmation |
| AI | BYOK by default. The official in-app assistant and optional prepaid voice service have separate usage policies. |
| History/knowledge | Opt-in text-first index and scoped retrieval; honest coverage; BYOK summaries |
| App UX | Compact, accessible, animated but cheap UI; Android + in-app notifications, activity and approval centers, improved review/Plus prompts |

MVP for each item is the smallest end-to-end secure slice. Rich PPTX, OCR, document translation, advanced graph nodes, polished knowledge indexing and extensive integration packs are stretch work: include only when their gates pass; they are not grounds for delaying a safe release. Do not silently market unsupported capabilities.

## Free / Plus / usage

| Capability | Free | Plus |
|---|---|---|
| WhatsApp, Telegram personal bot, local tools outside calls | yes | yes |
| Marketplace and vetted public plugins | yes | yes |
| Custom local plugin upload | no | yes (compatible safe format only) |
| BYOK AI commands, document generation and summaries | yes | yes |
| AI automatic replies | no | yes; BYOK inference |
| [WhatsApp AI voice calls](AI-VOICE-CALLS.md), supported provider selection and in-call web search | yes | yes |
| Other tools invoked by voice, including MCP and extensions | no | yes, subject to grants |
| Call triggers, call actions and workflows invoked by voice | no | yes, subject to grants |
| Voice inference | BYOK or optional prepaid Leviro minutes | BYOK or optional prepaid Leviro minutes |
| [Buttons, lists and scheduled polls](CHANNELS-WORKFLOWS.md#plus) | text forms and numbered replies | yes |
| Basic schedule | existing Free allowance; do not invent a number | expanded/unlimited according to actual existing product contract |
| Basic sequential workflow, basic triggers/conditions | yes | yes |
| Advanced branching, bounded loops, advanced scheduling, advanced history | no | yes |
| Workflow sharing, export, backup | yes | yes |
| Import a workflow containing any paid capability | denied in Free; show required capabilities | allowed if all requirements satisfied |
| Manual Telegram/WhatsApp transfer | yes | yes |
| Basic relay rule | proposed Free with bounded scope; confirm actual contract in A0 | yes |
| Advanced relay filters/automation | no | yes |
| Custom remote MCP | yes | yes |
| Local artifact manager, links, security and approval | yes | yes |
| In-app managed assistant | smaller allowance on supported official distribution | larger allowance |
| Existing Plus features | preserve as shipped | preserve as shipped |

Do not gate core reliability, permission enforcement, backup recovery, security or accessibility. Entitlements attach to capability IDs and resource limits, never to entry-point names. A free plugin or workflow cannot bypass a paid capability by changing its name or caller. A self-hosted MIT fork can alter its own code; do not promise DRM against forks. Paid proprietary implementation remains private. Server-side managed inference enforces its own entitlement/allowance independently.

The voice pilot offers one-time prepaid credits without a recurring voice charge. Keep voice balances independent of Plus and the managed assistant. Pricing and pack sizes remain open. No assumptions about subscriptions already sold; audit existing Free/Plus schedule limits and entitlement behavior before changing them.

## Explicitly excluded now

Multi-account and official WhatsApp API (possible future paid scope); Levix Cloud provisioning/hosting; Toolbay Pro remote processing; general managed inference/credit purchases beyond the in-app assistant and prepaid voice pilot; MCP server exposing Levix; public WhatsApp API; campaigns; public webhooks; Telegram personal MTProto account; central public Telegram bot; arbitrary AI-generated executable code; automatic external code installation in Play builds. Telegram integration is now explicitly in scope, superseding the historic exclusion for v5.

## Acceptance

Each capability must have an explicit tier, platform capability, data movement rule, permission, localized description, error behavior, tests and rollback. Catalog reflects actually shipped and supported behavior, never planning promises. Major version justified by deliberate internal/SDK contract migration, not feature count alone.
