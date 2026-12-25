// One way to run a capability and one way to send what it made.
//
//   invoke   checks, runs the handler, checks again, keeps the file
//   deliver  checks the destination right before the send
//
// Nothing in Levix uses it yet (docs/plans/v6/A1-PLAN.md, step 3).

const { createHash } = require("node:crypto");
const logger = require("../utils/logger.cjs");
const { resolveGroupMetadata } = require("../utils/groupMetadataCache.cjs");
const { isSameActor } = require("./actors.cjs");
const artifacts = require("./artifacts.cjs");
const { authorize, isGroupJid } = require("./authorize.cjs");
const { Refused } = require("./errors.cjs");

const APPROVAL_TTL_MS = 60_000;

const capabilities = new Map();
const entitled = (name) => require("../extensions/entitlement/index.cjs").isActive(name);
const check = (definition, ctx, effect) => authorize(definition, ctx, { effect, entitled });

/**
 * @param {object} definition
 * @param {string} definition.id
 * @param {1} definition.schemaVersion
 * @param {string} definition.permissionKey - the command whose permission level applies
 * @param {"all"|"group"|"private"} [definition.chat]
 * @param {boolean} [definition.userAdminRequired]
 * @param {boolean} [definition.botAdminRequired]
 * @param {string} [definition.entitlement]
 * @param {string[]} [definition.effects]   - names the handler may pass to ctx.effect
 * @param {(params: unknown) => object} definition.parse
 * @param {(ctx: object, input: object) => Promise<{bytes: Buffer, mime: string, name: string}>} definition.handler
 */
function register(definition) {
  if (definition.schemaVersion !== 1) throw new Error("unsupported schemaVersion");
  if (!definition.id || !definition.permissionKey) throw new Error("id and permissionKey needed");
  if (capabilities.has(definition.id)) throw new Error(`duplicate capability ${definition.id}`);
  capabilities.set(definition.id, Object.freeze({ chat: "all", effects: [], ...definition }));
}

async function refreshRoster(sock, chat) {
  if (!isGroupJid(chat)) return;
  try {
    await resolveGroupMetadata(sock, chat, { fresh: true });
  } catch (error) {
    // The check that follows refuses a group without a current roster.
    logger.debug({ err: error?.message }, "[capabilities] roster refresh failed");
  }
}

const answer = (error) => {
  if (error instanceof Refused) return { status: error.status, reason: error.reason };
  return { status: "failed", reason: error?.code || "error" };
};

/**
 * Run a capability for `actor`. Never throws.
 *
 * @returns {Promise<{status: "ok", artifact: string} | {status: string, reason: string}>}
 */
async function invoke({ capabilityId, params, source, actor, chat, sock, accountEpoch, signal }) {
  let result;
  try {
    const definition = capabilities.get(capabilityId);
    if (!definition) throw new Refused("denied", "unknown");
    const base = { source, actor, chat, sock, accountEpoch, signal };
    const ctx = Object.freeze({
      ...base,
      // Group, block and profile changes: the same checks, then `run` at once.
      async effect(name, run) {
        if (!definition.effects.includes(name)) throw new Refused("denied", "effect");
        await refreshRoster(sock, chat);
        check(definition, base, true);
        return run();
      },
    });
    await refreshRoster(sock, chat);
    check(definition, base, false);
    const output = await definition.handler(ctx, definition.parse(params));
    // The account, the role or the switch may have changed while the job ran.
    check(definition, base, false);
    const artifact = artifacts.putArtifact({ ...output, capabilityId, actor, chat, accountEpoch });
    result = { status: "ok", artifact };
  } catch (error) {
    result = signal?.aborted ? { status: "cancelled", reason: "aborted" } : answer(error);
  }
  const { status, reason } = result;
  logger.debug({ capabilityId, source, status, reason }, "[capabilities] invoke");
  return result;
}

/** The person's own file, or null. */
function ownArtifact(id, actor) {
  const artifact = artifacts.getArtifact(id);
  return artifact && isSameActor(artifact.actor, actor) ? artifact : null;
}

const operation = (artifact, target) =>
  createHash("sha256")
    .update(JSON.stringify([artifact.id, artifact.digest, target, artifact.accountEpoch]))
    .digest("hex");

const destination = (artifact, { actor, target, sock, signal }) => ({
  actor,
  chat: target,
  sourceChat: artifact.chat,
  sock,
  signal,
  accountEpoch: artifact.accountEpoch,
});

/** Ask to send a file to another chat. Asking does not approve. */
async function requestApproval({ artifact: id, actor, target, sock, ttlMs = APPROVAL_TTL_MS }) {
  const artifact = ownArtifact(id, actor);
  if (!artifact) return { status: "denied", reason: "artifact" };
  try {
    await refreshRoster(sock, target);
    const definition = capabilities.get(artifact.capabilityId);
    check(definition, destination(artifact, { actor, target, sock }), true);
  } catch (error) {
    return answer(error);
  }
  const approval = artifacts.putApproval({
    operation: operation(artifact, target),
    actor,
    expires: Date.now() + ttlMs,
  });
  return { status: "awaiting", approval };
}

/** The person's separate yes. */
function approve(id, actor) {
  const approval = artifacts.getApproval(id);
  if (!approval || !isSameActor(approval.actor, actor))
    return { status: "denied", reason: "approval" };
  approval.approved = true;
  return { status: "ok" };
}

/**
 * Send a file. The source chat needs no approval. Any other chat needs one.
 *
 * `content` turns the file into a WhatsApp message.
 */
async function deliver({
  artifact: id,
  actor,
  target,
  sock,
  approval: approvalId,
  signal,
  content,
}) {
  const artifact = ownArtifact(id, actor);
  if (!artifact) return { status: "denied", reason: "artifact" };
  const definition = capabilities.get(artifact.capabilityId);
  const ctx = destination(artifact, { actor, target, sock, signal });
  let cleared = false;

  function assertAllowed() {
    check(definition, ctx, true);
    // The file may have been cleared or replaced while the send was prepared.
    if (!ownArtifact(id, actor)) throw new Refused("denied", "artifact");
    if (target === artifact.chat || cleared) return;
    const approval = artifacts.getApproval(approvalId);
    if (!approval || approval.operation !== operation(artifact, target))
      throw new Refused("denied", "approval");
    if (approval.expires <= Date.now()) throw new Refused("denied", "expired");
    if (!approval.approved) throw new Refused("denied", "pending");
  }

  // core/socket.js calls this after it prepared the media, with nothing between
  // `assert` and the send. The approval is used up there, so a refused send
  // keeps it.
  const deliveryGuard = {
    refresh: () => refreshRoster(sock, target),
    assert() {
      assertAllowed();
      cleared = true;
      artifacts.dropApproval(approvalId);
    },
  };

  try {
    await deliveryGuard.refresh();
    assertAllowed();
  } catch (error) {
    return answer(error);
  }
  try {
    await sock.sendMessage(target, content(artifact), { signal, deliveryGuard });
    if (cleared) return { status: "ok" };
    // Sent by a socket without the wrapper of core/socket.js: a bug in Levix.
    artifacts.dropApproval(approvalId);
    logger.error("[capabilities] the socket did not run the delivery guard");
    return { status: "uncertain", reason: "guard" };
  } catch (error) {
    if (!cleared && error instanceof Refused) return answer(error);
    if (!cleared && signal?.aborted) return { status: "cancelled", reason: "aborted" };
    logger.warn({ err: error?.message }, "[capabilities] delivery failed");
    // Past the guard, the message may have left. It is never sent again blindly.
    return cleared ? { status: "uncertain", reason: "send" } : answer(error);
  }
}

module.exports = { register, invoke, requestApproval, approve, deliver, ownArtifact };
