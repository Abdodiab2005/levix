"use strict";
// Throwaway A0 prototype of invoke, authorize and deliver. Not wired into Core.
const { randomUUID, createHash } = require("node:crypto");

class Refused extends Error {
  constructor(status, reason) {
    super(reason);
    this.status = status;
    this.reason = reason;
  }
}

function createPipeline({ gates, accountEpoch, sessionReady, entitled, audit = () => {} }) {
  const capabilities = new Map();
  const artifacts = new Map();
  const approvals = new Map();

  function register(definition) {
    if (capabilities.has(definition.id)) throw new Error(`duplicate capability ${definition.id}`);
    if (definition.schemaVersion !== 1) throw new Error("unsupported schemaVersion");
    capabilities.set(definition.id, Object.freeze({ ...definition }));
  }

  // One ordered list. The caller names the source; it cannot skip a gate.
  function authorize(definition, ctx, { effect = false } = {}) {
    if (accountEpoch() !== ctx.accountEpoch) throw new Refused("stale", "account");
    // A local artifact needs no WhatsApp session. An external effect does.
    if (effect && !sessionReady()) throw new Refused("denied", "session");
    const gate = gates(definition, ctx);
    if (gate.status !== "ready") throw new Refused(gate.status, gate.reason);
    if (definition.entitlement && !entitled(definition.entitlement))
      throw new Refused("denied", "entitlement");
  }

  async function invoke({ capabilityId, params, source, actor, chat, signal, epoch }) {
    const ctx = Object.freeze({
      id: randomUUID(),
      source,
      actor,
      chat,
      signal,
      accountEpoch: epoch ?? accountEpoch(),
    });
    try {
      const definition = capabilities.get(capabilityId);
      if (!definition) throw new Refused("denied", "unknown");
      authorize(definition, ctx);
      const input = definition.parse(params);
      const output = await definition.handler(ctx, input);
      signal?.throwIfAborted();
      // The account, the role or the switch may have changed while the job ran.
      authorize(definition, ctx);
      const ref = `artifact:${randomUUID()}`;
      artifacts.set(ref, {
        ...output,
        owner: actor.jid,
        chat,
        accountEpoch: ctx.accountEpoch,
        capabilityId,
        digest: createHash("sha256").update(output.bytes).digest("hex"),
      });
      audit({ id: ctx.id, source, status: "ok" });
      return { status: "ok", artifact: ref };
    } catch (error) {
      const result = signal?.aborted
        ? { status: "cancelled", reason: "aborted" }
        : error instanceof Refused
          ? { status: error.status, reason: error.reason }
          : { status: "failed", reason: error.code || "error" };
      audit({ id: ctx.id, source, ...result });
      return result;
    }
  }

  const operation = (artifact, ref, actor, target) =>
    createHash("sha256")
      .update(JSON.stringify([ref, artifact.digest, actor.jid, target, artifact.accountEpoch]))
      .digest("hex");

  function requestApproval({ artifact: ref, actor, target, ttlMs = 60_000, now = Date.now() }) {
    const artifact = artifacts.get(ref);
    if (!artifact || artifact.owner !== actor.jid) return { status: "denied", reason: "artifact" };
    const nonce = randomUUID();
    approvals.set(nonce, { op: operation(artifact, ref, actor, target), expires: now + ttlMs });
    return { status: "awaiting", nonce };
  }

  async function deliver({ artifact: ref, actor, chat, target, nonce, send, now = Date.now() }) {
    const artifact = artifacts.get(ref);
    if (!artifact || artifact.owner !== actor.jid) return { status: "denied", reason: "artifact" };
    // The source chat needs no approval. Any other destination does.
    if (target !== artifact.chat.jid) {
      const approval = approvals.get(nonce);
      approvals.delete(nonce);
      if (!approval) return { status: "denied", reason: "approval" };
      if (approval.expires <= now) return { status: "denied", reason: "expired" };
      if (approval.op !== operation(artifact, ref, actor, target))
        return { status: "denied", reason: "approval" };
    }
    try {
      const definition = capabilities.get(artifact.capabilityId);
      const ctx = { actor, chat, source: "delivery", accountEpoch: artifact.accountEpoch };
      authorize(definition, ctx, { effect: true });
      await send(target, artifact);
      return { status: "ok" };
    } catch (error) {
      if (error instanceof Refused) return { status: error.status, reason: error.reason };
      // The send started, so the message may have left. Never retry blindly.
      return { status: "uncertain", reason: "send" };
    }
  }

  return { register, invoke, requestApproval, deliver, artifact: (ref) => artifacts.get(ref) };
}

module.exports = { createPipeline, Refused };
