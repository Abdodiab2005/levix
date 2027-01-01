# WhatsApp AI voice calls

## Decision and evidence

[V6-16](DECISIONS.md) separates access to features from payment for inference. These rules apply to WhatsApp voice calls only. Existing chat, panel and non-call workflow tiers stay unchanged.

An operator reported a two-minute outbound WhatsApp call with bidirectional audio in a standalone prototype. The prototype measured audio duration only. Production approval still requires tool, permission, platform and billing tests. Supported provider integrations, pack sizes, prices and release platforms remain open.

## Feature access

- **Free and Plus** support basic conversation, selection of a compatible provider and read-only public web search. Allowlist the search capability by stable ID. Keep private retrieval, arbitrary tool dispatch, agent delegation and workflow execution outside that exception.
- **Plus** enables all other eligible in-call tools, including local tools, extensions and MCP, plus incoming call triggers, dialing actions and spoken workflow requests. Core checks both the installation entitlement and the verified actor’s permissions at discovery and execution. Preserve the voice origin through nested invocations.
- **Both tiers** can supply their own provider credentials or buy Leviro voice credits. Provider charges, including any search fees, can still apply on Free. Plus alone confers no prepaid balance. Purchasing credits never unlocks Plus.

## Core responsibilities and integration

| Phase | Public Core deliverable | Integration check |
|---|---|---|
| A3 | WhatsApp call lifecycle, media bridge, interruption, consent, provider selection, BYOK and public web search | A standalone installation can place and receive authorized calls without a private module. |
| A4 | Define the paid capability boundary and optional managed session interface independently | Free can select prepaid minutes on a supported distribution without loading the Plus extension. Buying minutes never changes the tier. |
| A5 | Route typed tool requests, workflow events and results through the existing registry, permissions, approvals and delivery pipeline | The optional extension registers paid voice actions. Core enforces access on every invocation and final effect. |
| A6–A7 | Show funding, rate, allowance, call status and reasons for denied actions. Test all four tier and funding combinations. | An unavailable paid extension disables paid actions only. An unavailable managed service leaves BYOK available. |

Keep one WhatsApp session owner and one execution path. Core owns the public contracts, UI and checks. The private repository owns the optional paid runtime, purchase verification, managed provider integration and voice balance accounting. Keep private implementations out of Core.

### Optional prepaid service

Offer one-time top-ups without a monthly voice subscription or automatic renewal. Explain the funding source, rate, remaining time and separate charges before dialing or enabling automatic answering. BYOK never debits the Leviro balance. Never switch funding silently.

Proposed contract for supported clients: request a bounded session, report media activation and end it idempotently using the same opaque call ID. Display service-confirmed remaining time, warn before exhaustion and stop at the authorized limit. Charge for connected seconds only. Do not charge for ringing or unanswered calls. Require explicit reauthorization after a funding change.

## Proposed Plus call

A caller asks for a PDF assembled from two files they shared in their private chat. Levix resolves those file references in the caller's workspace, checks access, invokes `pdf.merge` and offers delivery back to the verified chat. If the caller asks to forward the PDF elsewhere, Levix checks the new destination and obtains any required approval before sending. It reports success only after delivery succeeds.

## Execution contract

1. Use the existing WhatsApp session owner. Support one-to-one outbound calls to an authorized recipient and opt-in inbound answering under explicit rules. Keep answering disabled by default. Identify the assistant and obtain consent before streaming peer audio to an external provider.
2. Bind the verified peer, installation, account epoch, session generation, call ID and cancellation signal to the call. Never infer identity from speech. Dialing a number gives the recipient no operator privileges.
3. Discover tools from the shared [registry](ARCHITECTURE.md), including eligible extension and MCP capabilities. Expose only the subset allowed for this caller, chat, platform, paid entitlement and budget. Validate typed requests through `invoke` and `authorize`. Apply `ctx.effect` and `deliver` where applicable. Recheck access before each effect, including reading a private result aloud.
4. Follow the [approval policy](AI-SECURITY-PRIVACY.md). Bind approval to the exact actor, arguments, operation and destination. A spoken yes cannot replace authenticated approval. Route files and messages through the guarded delivery path. Stop buffered playback on interruption without repeating an action.
5. On hangup, unlink or consent withdrawal, stop streaming, cancel pending call work and invalidate stale approvals. If Plus expires, cancel paid actions and their approvals. Basic conversation may continue with valid funding and consent. Preserve unused credit. Preserve the outcome of completed effects. Never retry a call or an uncertain external write blindly.

## Workflow contract for Plus actions

| Entry | Proposed behavior |
|---|---|
| Incoming, answered, missed or ended | Emit deduplicated events with scoped metadata. Exclude audio and transcripts by default. |
| Call action | A permitted workflow may call one bound recipient within its approved time and spend limits. Check permission, destination and entitlement again before dialing. |
| Spoken request | Invoke an allowed workflow with validated inputs and the peer's authority. Check each node and nested tool. |
| Follow-up | Run an independently authorized end-of-call workflow once. Require separate consent for summaries. Revalidate recipient and grants at delivery. |

Apply [portable workflow rules](CHANNELS-WORKFLOWS.md) to paid nodes, including nested imports. Prevent call loops with correlation IDs, depth limits and a call budget. Keep managed credentials and paid implementations private. Public Core must still run without private modules.

## Acceptance before rollout

- Exercise Free and Plus with BYOK and prepaid credits. Verify that web search works on both tiers and that Free cannot call a different tool by alias, nested workflow, provider-native function or plugin. Verify that a Plus downgrade blocks further paid actions even with a positive balance.
- Compare voice and chat permission results for the same verified actor. Deny an unknown peer, spoken role claims, cross-chat file access, changed approval arguments and a revoked grant mid-call.
- Exercise duplicate tool events, interruptions, delayed provider responses after unlink, failed delivery, nested paid nodes on Free and a workflow that would call itself. Verify at most one authorized effect.
- Enforce duration, concurrency and spend limits. Check service limits, interruption and duplicate end events with a fake provider. Verify BYOK never calls the prepaid service. Keep raw audio, transcripts, tool payloads and secrets out of default logs.
- Use fakes for automated checks. Gate each platform on media support, packaging, resource measurements and authorized device tests. Verify that a disabled or unavailable voice module leaves ordinary WhatsApp messaging intact.
