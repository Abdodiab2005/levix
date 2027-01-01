# AI routing, security, approval and privacy

## AI provider policy

For the official in-app chatbot, use the Leviro.si managed inference adapter implemented inside private levix-plus repo; no private provider code, provider secrets or hardcoded credentials in public artifacts. Free and Plus official distributions should offer different allowances, subject to A0 packaging feasibility. Existing optional Plus host entitlement currently gates module activation; separate managed assistant availability from paid capability access without opening Plus hooks. Pure public MIT build remains functional with no private code; show unavailable managed assistant if no compliant private module distribution exists. A0 must prove a compliant official Free packaging path without violating public artifact scan or Play policies; do not weaken scanner or embed server secrets. Server validates installation-bound short-lived scoped signed access, request binding, quotas/rate limits and entitlement independently. The in-app allowance is separate from any optional voice credit balance. Default model/provider choices retain v5 settings where supported.

Outside the in-app chatbot and the voice pilot, AI use (WhatsApp/Telegram command, auto reply, summaries/history, AI workflow, file generation) is BYOK only for now. Paid AI Auto Reply requires Plus plus user's provider key. Build provider-neutral interface/capability selection; future credit provider may be registered without rewriting tools. Avoid fallback from BYOK to Leviro-managed provider, or cross-account/role key use. Internal chatbot can invoke approved local tools without granting general managed inference to other surfaces; content sent to Leviro.si must be limited to selected context and consent.

[AI voice calls](AI-VOICE-CALLS.md) support a user-selected provider with BYOK or an explicitly selected Leviro prepaid service. Both tiers may use either funding path. Keep managed credentials and metering on the server. Never switch to a paid balance automatically. Voice credits cannot fund unrelated workflow inference. Check the voice tier, peer permissions and destination again for each tool, independently of who pays.

Model is a planner of typed function calls; it never executes code, scripts or shell. Registry publishes only eligible tools, validates all arguments and binds verified principal, allowed destination, budget and approval at execution. Treat tool results, websites, email, documents, plugin manifests and conversation text as untrusted data. Prevent tool injection, untrusted instruction escalation and hidden exfiltration. No model-provided role/identity/entitlement. Recheck generation/account and live access before effects. Redact secrets, PII from diagnostics; do not log raw model arguments/content by default. Bound turns, tool calls, token/byte budgets, concurrency and cancellation; no runaway agent loop.

## Consent and data use

Owner requested mandatory consent for access to internal chatbot conversation data to improve experience, with opt-out. Distinguish required informed consent for processing at Leviro.si from secondary retention/human review for improvement. Recommended default: separate optional explicit opt-in for secondary use, revocable at any time; no human review or improvement retention without affirmative scope, retention and access policy. If owner insists secondary consent be mandatory to use assistant, block launch until privacy/legal and Play-policy review establishes permissible wording/choice, effects of withdrawal and data deletion obligations. Do not silently change existing privacy terms or assume this is legally approved. User can disable chatbot and revoke future processing, see data/export/delete policy; explain what withdrawal can/cannot remove from already processed records. No automatic upload of unrelated WhatsApp/Telegram conversations or local files. For BYOK and MCP disclose provider data transfer and settings; scope to selected content.

## Approval policy

| Operation | Default |
|---|---|
| Local calculation, selected file read/convert/create, authorized same-chat reply | no extra confirmation; normal auth/limits still apply |
| Local read across private scope, exporting/publishing or sending to another chat | explicit scoped authorization/approval or preapproved narrow workflow destination |
| External service read | connected account grant + selected tools; ask for new scope |
| External write/send email/calendar change/share/upload | approve exact effect unless preauthorized narrowly bounded routine |
| Delete files permanently, unlink, remove member/change role, revoke credentials, destructive external writes | explicit approval; no broad standing approval |
| Install plugin, change trust/grant, connect MCP, enable automated workflow/relay | authenticated operator confirmation |
| Paid unexpected spend | explicit cost/budget approval; no unapproved purchases |
| Read-only preview / draft | no external side effect; authorization still required |

An interactive confirmation or Approval Center entry is a pending operation, not a permission grant. Store exact canonical input digest, actor, target, account/channel, grant scope, TTL and nonce; one-time consumption atomic; revalidate on action; deny changed parameters, revoked access, stale account or expired request. Approval may come through authenticated app or verified designated chat; no model self-approval. Standing approvals limited to explicit capability, data scope, destination, max frequency/budget and expiry; revocable. Owner cannot delegate permissions they lack on channel. Audit approved/denied/expired without content. Separate confirmation from authentication/authorization, never bypass group policy.

## Data lifecycle

Local first; no mandatory cloud. Existing vault, backup encryption, Terms/Privacy version gates and credentials protections preserved. Temporary files cleaned; bounded diagnostics and job/workflow history, proposed 7-day artifact default configurable, pinned within quota. Opt-in text-only history index with visible earliest/latest coverage and sources; do not read unavailable WhatsApp history or ingest all media. Separate chat memory, index, artifacts, jobs and audit data controls. User can delete/revoke/export, including account unlink cleanup respecting existing backup policy; avoid cross-account restore of history/grants. MCP OAuth/Telegram/AI keys scoped and encrypted; exclude from workflow export and logs. Encrypt backups, verified restore, explicit inclusion of artifacts/secrets, no auto-upload to Leviro. Clear transient UI on disconnect. Notifications redacted on lock screen by default. Update actual public Privacy/Terms/Data safety only when behavior ships and reviewed; planning documents never enter AI public-doc index.

## Security acceptance

Threat model per capability: auth bypass, confused deputy, injection, replay, quota bypass via plugins/workflows, stale generation, cross-chat leakage, unsafe local processing, supply-chain compromise, data retention, SSRF and OAuth token handling. Independent review and negative tests for every security boundary. Keep historical CodeQL triage evidence; new alerts require exact source data-flow review. No UI dismissal without owner approval.
