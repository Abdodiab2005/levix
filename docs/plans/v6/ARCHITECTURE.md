# Architecture — v5.1.0

## Baseline findings and sources

Inspected main at `009bbd9c508505b73da689b304944e62f15862b5`, not a full audit.

- [`package.json`](https://github.com/Abdodiab2005/levix/blob/009bbd9c508505b73da689b304944e62f15862b5/package.json): Levix 5.0.4, exact `@whiskeysockets/baileys` 7.0.2; Node >=24 <25. No patch postinstall script in this manifest. Old `scripts/patch-baileys-version.mjs` not present in this tree. Other build paths must still be searched.
- [npm versions](https://www.npmjs.com/package/@whiskeysockets/baileys?activeTab=versions): latest tag observed 7.1.0 on 2026-12-06; verify registry/release provenance again at implementation time. [Upstream releases](https://github.com/WhiskeySockets/Baileys/releases), [migration guide](https://whiskey.so/migrate-latest). Latest is a candidate, not proof of compatibility.
- [`src/core/session.js`](https://github.com/Abdodiab2005/levix/blob/009bbd9c508505b73da689b304944e62f15862b5/src/core/session.js): pairing method tracked, but both QR and code paths transition to `waiting_for_qr` (around lines 871–872 and 1108–1109). Frontend branches on that state; native `HomePresentation.kt` maps it to generic pairing. This supports the reported label bug; actual sync timing requires device traces.
- `src/core/connection.js` explicitly classifies 405 and preserves pairing. Do not remove that application-level policy when removing a library patch.
- `src/automation/reactions.js`, `src/core/events.js`, `src/utils/recentMessageCache.esm.js`: provenance, PN/LID, freshness, bounded caches and outbound tracking already exist. Prior review observed 30-minute TTL/500 entries/8 MiB limits; verify at implementation. Missing original/provenance/order issues are hypotheses, not confirmed root causes.
- [`src/utils/statusMessage.cjs`](https://github.com/Abdodiab2005/levix/blob/009bbd9c508505b73da689b304944e62f15862b5/src/utils/statusMessage.cjs): start/update/finish/fail/remove API currently sends/edits a live text message; can fall back to new message. Existing progress suppression, Plus rules, sensitivity and final result/error semantics must be preserved.
- Prior source inspection of `android/.../LevixHostService.kt` showed lifetime `PARTIAL_WAKE_LOCK` and 30s heartbeat; confirm fresh tree. Causal energy impact remains unmeasured.
- `frontend/src/views/ConnectionView.tsx`: Unlink in overflow; current pairing UI uses `waiting_for_qr`. Audit actual native and web layouts.
- `AGENTS.md` is authoritative for implementation workflow, public/private boundaries, consent, supported builds, testing, release approval and translations.

## ADR-01 — Upstream dependency, no patch

Use exact vetted registry version, deterministic lockfile, official upstream artifacts and existing Node 24 policy. Review upstream changes including transport/version negotiation, ESM/CJS imports, signal/LID/PN behavior and Android packaging. Never mutate installed Baileys files during install/build/start. Remove residual patch references only after confirming they are patch-specific; retain legitimate compatibility adapters, 405 handling, logs redaction and session recovery. No unrelated dependency bumps. Failed compatibility gate blocks release; report blocker rather than silently reintroducing a patch or shipping a broken update. Rollback to last known compatible unpatched pinned artifact if verified and explicitly approved.

## ADR-02 — One authoritative session snapshot

Session controller owns state; views render it. Proposed additive contract (adapt to existing schema, preserve legacy consumers):

```ts
type LinkMethod = 'qr' | 'pairing';
type LinkStage = 'idle' | 'starting' | 'awaiting_qr' | 'requesting_code' |
  'awaiting_code' | 'linking' | 'synchronizing' | 'ready' |
  'reconnecting' | 'stopped' | 'logged_out' | 'error';
interface ConnectionPresentation {
  stage: LinkStage;
  method: LinkMethod | null;
  transportConnected: boolean;
  credentialsLinked: boolean;
  runtimeReady: boolean;
  attemptId: string; // opaque generation identifier, not a secret
}
```

Do not equate socket open with full history sync or operational readiness. Derive stage from actual upstream lifecycle and Levix initialization barriers (inspect version-specific pending-notification/connection events; no invented completion event). Distinguish linked credentials, open transport and readiness; if synchronization cannot be observed, show truthful initialization/connection status rather than invented percent or completion. Preserve old `state` and consumers through additive fields or explicit tested migration. Clear obsolete QR/code and reject stale attempt events after switching method, cancellation, restart or unlink. No secrets in telemetry or snapshots beyond existing authorized pairing display; never log QR or code. Avoid duplicated state machines in React/Kotlin.

```mermaid
stateDiagram-v2
  [*] --> Starting
  Starting --> AwaitingQR: QR method
  Starting --> RequestingCode: phone method
  RequestingCode --> AwaitingCode: code received
  AwaitingQR --> Linking: pairing accepted
  AwaitingCode --> Linking: pairing accepted
  Linking --> Initializing: observable link / transport milestones
  Initializing --> Ready: actual runtime readiness
  Ready --> Reconnecting: retryable disconnect
  Reconnecting --> Initializing: transport reopened
```

Diagram is the intended happy path; cancellation, consent, terminal errors, logged-out and 405 behavior remain explicit in controller. No full history sync introduced for this fix.

## ADR-03 — Reaction ingress stays fail-closed

Keep existing event intake and permission checks; repair measured defects in place. Normalize message keys including account, chat, sender/participant and PN/LID using existing identity helpers. Never consider `append` or history replay automatically live. Use bounded provenance, immutable eligible snapshots, dedupe claims, actor verification, current permissions and deletion/edit invalidation. Do not globally enlarge TTL, accept unauthenticated reactions, or archive all messages just to fix failures. If a target cannot be safely resolved, skip with diagnostic. Re-check permission/rule/session generation immediately before effects. Track safe reason codes without message text, media keys, phone numbers or credentials. Diagnostic retention bounded.

## ADR-04 — Shared progress lifecycle

Retain `createStatus()` public internal call contract or introduce a thin compatible adapter; migrate callers deliberately. Use Baileys native reaction to the invoking message (correct complete key and same-chat authorization). A progress phase maps to one emoji; e.g. thinking 🧠, calculating 🧮, transcribing 🎙️, converting 🔄, downloading ⬇️. These are proposed defaults, not text that WhatsApp can attach to an emoji reaction. Use semantic phase IDs, not parsing localized status strings. Repeated phase no-op; serialize/coalesce/rate-limit updates; one owner per target and generation. Only clear/replace the reaction owned by the active operation; do not accidentally clear a newer operation or user-set reaction when detected. Evaluate limitations when linked phone and bot share the same WhatsApp identity; document any race that cannot be reliably distinguished. Never silently target a quoted third-party message or another chat.

```text
start -> transient reaction (best effort)
update -> replace/coalesce (best effort)
finish -> deliver meaningful final result according to existing contract; clear transient reaction
fail -> deliver localized useful error according to existing contract; clear transient reaction
cancel/timeout -> cleanup (bounded); no fake success
```

Final text results and useful error messages are not replaced by emojis. Existing media results are not duplicated by extra generic success text; classify current callers and preserve meaningful content. Default terminal behavior: clear transient reaction, no permanent success/error emoji unless owner approves. If no valid trigger key, reaction unsupported or denied, omit transient progress (no fallback text spam); preserve result/error. Respect current hide-progress, Plus customizations, sensitivity, consent and reply policies. Outbound progress reaction events must be registered/identified before they can enter command dispatch; do not rely on `fromMe` alone (owner may legitimately react). Use precise bounded outbound identity suppression; test echoes, restarts, unknown provenance and concurrent jobs. If safe suppression cannot be proven, fail closed. No new paid restriction on progress or stability.

## ADR-05 — Reliability first, measured power optimization

Host lifecycle/Node runtime own connectivity. Instrument first, optimize avoidable UI polling, heartbeat work, duplicate timers/listeners, reconnect loops, writes, logs, thumbnail/media scans and FFmpeg concurrency before attempting changes that threaten live connectivity. A partial wake lock is not a display lock; assess actual held time and necessity. Never simply remove it, disable Doze globally or promise 24/7 operation without platform constraints. Compare screen-off delivery, scheduling, reconnect and idle energy against baseline; roll back any reliability regression. Use existing scheduler/storage; no Redis/Mongo addition. Add user power mode only when measured and needed; no speculative three-mode UI.

## ADR-06 — UI as an acceptance criterion

Keep existing design tokens and shared controls. Correct state-derived labels, explicit pairing method, clear synchronization states, useful error states, visible contextual refresh/reconnect and distinct stop vs unlink/logout. Unlink is clearly labeled and accessible without overflow, destructive confirmation retained. Avoid separate row for one refresh icon; no misleading icon-only destructive control. Test existing supported languages (ar/en/es-419/pt-BR), RTL/LTR, narrow screens and theme/accessibility. Document screenshots before and after; don't substitute code diff for visual proof.

## Later boundaries (not 5.1 work)

Media local-first resolution only with granted SAF/MediaStore, verified file identity and fallback; never read private WhatsApp DB. 5.2 adds conversion and scheduler capabilities. 5.3 history is opt-in/text-first, no media download, BYOK and honest coverage; trusted built-in/declarative extensions only. v6 managed agent reuses installation identity but separates subscription entitlement from short-lived scoped access, binds request signature to token/body/method/path/audience/time/nonce, server checks quotas/entitlement and local engine verifies actions/permissions. Privacy controls independent; no messages retained for improvement without explicit opt-in. Cloud is a separate managed hosting product; no public WhatsApp API/webhooks/campaigns anywhere. Internal runtime contracts are not a product API.
