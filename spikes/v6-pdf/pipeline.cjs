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

const ARTIFACT_TTL_MS = 10 * 60_000;
const ARTIFACT_BYTES = 64 * 1024 * 1024;

function createPipeline({ gates, accountEpoch, sessionReady, entitled, refresh = async () => {}, audit = () => {} }) {
  // Only Core mints an actor. A plain object with the owner's address is refused.
  const minted = new WeakSet();
  const mintActor = (jid) => {
    const actor = Object.freeze({ jid });
    minted.add(actor);
    return actor;
  };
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
    if (!minted.has(ctx.actor)) throw new Refused("denied", "actor");
    if (ctx.signal?.aborted) throw new Refused("cancelled", "aborted");
    if (accountEpoch() !== ctx.accountEpoch) throw new Refused("stale", "account");
    // A local artifact needs no WhatsApp session. An external effect does.
    if (effect && !sessionReady()) throw new Refused("denied", "session");
    const gate = gates(definition, ctx, effect);
    if (gate.status !== "ready") throw new Refused(gate.status, gate.reason);
    if (definition.entitlement && !entitled(definition.entitlement))
      throw new Refused("denied", "entitlement");
  }

  // Results live for minutes and share one byte budget.
  function prune(incoming = 0) {
    const now = Date.now();
    let total = incoming;
    for (const [ref, a] of [...artifacts].reverse()) {
      total += a.bytes.length;
      if (a.expires <= now || total > ARTIFACT_BYTES) artifacts.delete(ref);
    }
  }

  function clear() {
    artifacts.clear();
    approvals.clear();
  }

  async function invoke({ capabilityId, params, source, actor, chat, signal, epoch }) {
    const ctx = Object.freeze({
      id: randomUUID(),
      source,
      actor,
      chat,
      signal,
      accountEpoch: epoch,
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
      prune(output.bytes.length);
      const ref = `artifact:${randomUUID()}`;
      artifacts.set(ref, {
        ...output,
        owner: actor.jid,
        expires: Date.now() + ARTIFACT_TTL_MS,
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
      .update(JSON.stringify([ref, artifact.digest, actor.jid, target.jid, artifact.accountEpoch]))
      .digest("hex");

  const refusal = (error) => {
    if (error instanceof Refused) return { status: error.status, reason: error.reason };
    throw error;
  };

  // The destination is checked, never the chat that the caller names.
  const destination = (artifact, actor, target, signal) => ({
    actor,
    chat: target,
    signal,
    source: "delivery",
    accountEpoch: artifact.accountEpoch,
  });

  function requestApproval({ artifact: ref, actor, target, ttlMs = 60_000 }) {
    const artifact = artifacts.get(ref);
    if (!artifact || artifact.owner !== actor.jid) return { status: "denied", reason: "artifact" };
    try {
      authorize(capabilities.get(artifact.capabilityId), destination(artifact, actor, target), {
        effect: true,
      });
    } catch (error) {
      return refusal(error);
    }
    const id = randomUUID();
    const op = operation(artifact, ref, actor, target);
    approvals.set(id, { op, by: actor.jid, state: "pending", expires: Date.now() + ttlMs });
    return { status: "awaiting", id };
  }

  // A separate step for the person. Asking does not approve.
  function approve(id, approver) {
    const approval = approvals.get(id);
    if (!approval || !minted.has(approver) || approval.by !== approver.jid)
      return { status: "denied", reason: "approval" };
    approval.state = "approved";
    return { status: "ok" };
  }

  async function deliver({ artifact: ref, actor, target, approval: id, signal, send }) {
    const artifact = artifacts.get(ref);
    if (!artifact || artifact.owner !== actor.jid) return { status: "denied", reason: "artifact" };
    const definition = capabilities.get(artifact.capabilityId);
    // Synchronous: nothing can run between this check and the first line of send.
    const assert = () => {
      authorize(definition, destination(artifact, actor, target, signal), { effect: true });
      if (target.jid === artifact.chat.jid) return;
      const approval = approvals.get(id);
      if (!approval || approval.op !== operation(artifact, ref, actor, target))
        throw new Refused("denied", "approval");
      if (approval.expires <= Date.now()) throw new Refused("denied", "expired");
      if (approval.state !== "approved") throw new Refused("denied", "pending");
      approvals.delete(id);
    };
    let sending = false;
    try {
      await refresh(target);
      assert();
      sending = true;
      await send(target.jid, artifact);
      return { status: "ok" };
    } catch (error) {
      if (!sending) return refusal(error);
      // The send started, so the message may have left. Never retry blindly.
      return { status: "uncertain", reason: "send" };
    }
  }

  return { register, mintActor, invoke, requestApproval, approve, deliver, clear, artifact: (ref) => artifacts.get(ref) };
}

module.exports = { createPipeline, Refused };
