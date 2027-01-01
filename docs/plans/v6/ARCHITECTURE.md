# Architecture — capability-oriented modular monolith

## A0 source audit

Existing seams to inspect at the pinned baseline: src/handlers/command.handler.js, src/commands/group.cjs, src/messaging/{parser,message,identity,router}.cjs, middleware permissions and group policy, src/core/{session,socket,connection,events}.js, src/automation/, scheduler.cjs, src/services/{aiTools,aiToolAuth,aiAgent,aiProviders,aiRouter,aiMedia}.cjs, src/extensions/{contract,context,host}.cjs, src/db/, src/bootstrap/, panel routes, Android bridge and frontend. The v5 extension API is Plus-specific (one optional module, capability handlers); do not assume it is an isolation boundary. Reuse current auth, readiness, identity, routing, job and progress semantics. Inventory all entry points and side effects, existing DB schema/limits and Plus capabilities before selecting actual file paths.

## Target flow

```mermaid
flowchart TD
    A[WhatsApp / Telegram / App] --> B[Channel adapter + parser]
    C[AI / Scheduler / Workflow / Plugin / MCP] --> D[Typed capability invocation]
    B --> D
    D --> E[Verified actor + scope + live session]
    E --> F[Chat policy + permissions + entitlement + quota]
    F --> G[Input validation + approval + resource reservation]
    G --> H[Job runtime + capability handler]
    H --> I[Final effect guard + result router]
    I --> J[Artifacts / messages / external effects / activity]
```

A single service-owned pipeline handles all triggers, including direct command, group moderation, reaction, scheduled send, button callback, panel, AI, extension, relay, MCP and workflow. Ingress filtering may reject earlier; no route may bypass the common side-effect gateway. Acknowledgment, progress, error, interactive, final, scheduled and automated messages obey destination policy too. In an admins-only group check both the acting user's applicable role and the linked account's live send authority. No silent fallback to a group, no cross-chat content leak. Retain v5's source-chat default and sender-scoped verified destination checks.

[Voice sessions](AI-VOICE-CALLS.md) enter through the WhatsApp adapter. Core identifies the speaker from the verified peer and binds each tool invocation to that peer and the live call. The dialer and workflow creator retain their own identities.

## Contracts (proposed names, validate A0)

- CapabilityDefinition: stable namespaced id, schemaVersion, input/output JSON Schema (provider-neutral), handler, effect classes, permission policy, entitlement/quotas, runtime/platform support, data classification, budgets, retry/cancellation policy, localization key. Registry rejects collision and unsupported version; build discovery/help/AI schemas from authorized subset. Do not pass every declared tool to every agent.
- Invocation: capabilityId, validated params, source event id, correlation/idempotency key, verified actor ref, requested resource refs. Parameters cannot grant privilege, choose arbitrary filesystem paths or invent ownership. Define structured error codes; translate at UI edge.
- ExecutionContext: installation/account identity, channel and conversation identity, verified actor, account epoch, session generation/attempt where relevant, origin (manual/AI/workflow), cancellation, deadline, budget, workspace and scoped service handles. Core mints context; immutable input is not equivalent to trusted identity. Recheck at effects, including entitlement and permissions, never trust stale role snapshots.
- ChannelAdapter: start/stop/health, readiness, normalize incoming messages/reactions/callbacks, identity resolution, capability discovery, permitted send/edit/delete/interactive/media, close. Channel-specific features remain optional. One WhatsApp session owner; no duplicate reconnect controller.
- MessageEnvelope: channel + account + chat + message + sender keys, origin/provenance, timestamp, text, media refs, quoted ref, verified mentions, interactive callback, history/live distinction. Existing WhatsApp PN/LID proofs are retained; Telegram identities are not mapped by display name or phone guess.
- Result: typed text/media/artifact/interactive/external reference or error. Delivery routed by Core and never decided from a raw model-supplied address. Exact user-authorized target is resolved before effects.
- ArtifactRef and ExternalRef: opaque ID plus authorized namespace; never use an untrusted path or URL as identity.
- Approval: immutable operation digest, actor, target, scope, expiration and one-use nonce, exact effect binding and live authorization at consumption.

## Execution and durability

Reuse SQLite and instance lock. Separate transient compute jobs from durable scheduled/workflow jobs. Persistent state machine: queued, running, awaiting approval, succeeded, failed, cancelled, expired, uncertain-effect (reconcile before retry). Persist versioned payload references and minimal progress, never credentials or arbitrary AI text in logs. Use bounded per-instance/per-chat queues, worker slots, file/memory/CPU budgets, backpressure, graceful shutdown, explicit cancellation. Heavy processing runs in a bounded worker/subprocess if supported by packaging; worker threads alone do not sandbox untrusted code. A Promise.race timeout does not cancel external work; do not free a slot or reuse mutable state before settlement/termination. Use idempotency for local writes; uncertain external sends require reconciliation, not blind retries or promises of exactly-once external delivery.

Schedules preserve timezone, DST policy, missed-run policy, next run, claim/lease and restart behavior. A durable job may resume on a new connection only with fresh context, still-valid account/target and reauthorization; never reuse an old socket generation or stale approval. Prevent replay, self-triggered automation, cross-channel relay loops and stale progress reactions. Enforce generation fencing before side effects, retaining v5 semantics.

## Data model and boundaries

Add migrations only after A0 identifies existing tables and ownership. Namespace IDs by installation/channel/account; reserve future account-scoped keys without enabling multi-account. Proposed logical stores: capabilities/catalog, channel config/authorized identities, jobs/attempts, workflows/revisions, artifacts, approvals, extension manifests/grants, MCP connections/grants, notifications/activity. Reuse actual v5 tables where safe; no speculative repository layer rewrite. Keep schema small, indexed and bounded. Secrets use existing vault or platform-backed protections; raw tokens are not exposed to UI logs, models or plugins.

## Vertical slice first

Implement one narrow PDF merge capability via command, dashboard and AI, returning a local artifact; exercise an approval-required delivery with fakes, cancel, stale session, disabled group, Free/Plus checks and import. Prove current Node/SEA/Android packaging and Plus adapter before migrating the rest. New capabilities go through the same service, not parallel legacy code. Adapt existing v5 command handlers progressively; remove bypasses only after equivalent regression tests and migration. No whole-project TypeScript/ESM conversion; use current mixed module system with explicit bridges.
