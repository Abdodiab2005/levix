// One way to run a capability and one way to send what it made.
//
//   invoke   checks, runs the handler, checks again, keeps the file or returns data
//   deliver  checks the destination right before the send
//
// PDF merge is the first consumer (docs/plans/v6/A1-PLAN.md, step 4).

const { createHash } = require("node:crypto");
const { accountEpoch } = require("../db/store.cjs");
const logger = require("../utils/logger.cjs");
const { readLiveGroupMetadata, resolveGroupMetadata } = require("../utils/groupMetadataCache.cjs");
const { isSameActor } = require("./actors.cjs");
const artifacts = require("./artifacts.cjs");
const { authorize, isGroupJid } = require("./authorize.cjs");
const { Refused } = require("./errors.cjs");

const APPROVAL_TTL_MS = 60_000;
const RESULT_TYPES = new Set(["file", "data"]);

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
 * @param {"file"|"data"} [definition.resultType] - "file" (default) stores artifacts; "data" returns structured data
 * @param {(params: unknown) => object} definition.parse
 * @param {(ctx: object, input: object) => Promise<unknown>} definition.handler
 */
function register(definition) {
  if (definition.schemaVersion !== 1) throw new Error("unsupported schemaVersion");
  if (!definition.id || !definition.permissionKey) throw new Error("id and permissionKey needed");
  const resultType = definition.resultType ?? "file";
  if (!RESULT_TYPES.has(resultType)) throw new Error(`unsupported resultType ${resultType}`);
  if (capabilities.has(definition.id)) throw new Error(`duplicate capability ${definition.id}`);
  capabilities.set(
    definition.id,
    Object.freeze({ chat: "all", effects: [], ...definition, resultType }),
  );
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

/**
 * Before a file goes to another chat. The cache can keep a roster for an hour
 * when WhatsApp did not report a change, so ask WhatsApp again.
 */
async function readRoster(sock, chat) {
  if (!isGroupJid(chat)) return;
  if (!(await readLiveGroupMetadata(sock, chat))) throw new Refused("denied", "roster");
}

const answer = (error) => {
  if (error instanceof Refused) return { status: error.status, reason: error.reason };
  return { status: "failed", reason: error?.code || "error" };
};

function createGuard(capabilityId, ctx) {
  const definition = capabilities.get(capabilityId);
  const sourceGuard = ctx.deliveryGuard;
  return {
    async refresh() {
      await sourceGuard?.refresh?.();
      await refreshRoster(ctx.sock, ctx.chat);
    },
    assert() {
      sourceGuard?.assert?.();
      if (!definition) throw new Refused("denied", "unknown");
      check(definition, ctx, true);
    },
  };
}

// Before fetching selected media or reading a temporary result. The handler
// and its delivery still repeat the checks. Local panel work needs no socket.
async function preflight(capabilityId, ctx) {
  try {
    const definition = capabilities.get(capabilityId);
    if (!definition) throw new Refused("denied", "unknown");
    await refreshRoster(ctx.sock, ctx.chat);
    check(definition, ctx, Boolean(ctx.sock));
    return { status: "ok" };
  } catch (error) {
    return answer(error);
  }
}

/**
 * Run a capability for `actor`. Never throws.
 *
 * @returns {Promise<{status: "ok", artifact: string} | {status: "ok", artifacts: string[]} | {status: "ok", data: unknown} | {status: string, reason: string}>}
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
    if (definition.resultType === "data") {
      result = { status: "ok", data: output };
    } else if (Array.isArray(output)) {
      const stored = artifacts.putArtifacts(
        output.map((item) => ({ ...item, capabilityId, actor, chat, accountEpoch })),
      );
      result = { status: "ok", artifacts: stored };
    } else {
      const artifact = artifacts.putArtifact({
        ...output,
        capabilityId,
        actor,
        chat,
        accountEpoch,
      });
      result = { status: "ok", artifact };
    }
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
    await readRoster(sock, target);
    const definition = capabilities.get(artifact.capabilityId);
    check(definition, destination(artifact, { actor, target, sock }), true);
  } catch (error) {
    return answer(error);
  }
  if (!ownArtifact(id, actor)) return { status: "denied", reason: "artifact" };
  const expires = Math.min(artifact.expires, Date.now() + ttlMs);
  let approval;
  try {
    approval = artifacts.putApproval({
      artifact: id,
      target,
      socket: new WeakRef(sock),
      operation: operation(artifact, target),
      actor,
      accountEpoch: artifact.accountEpoch,
      expires,
    });
  } catch (error) {
    return answer(error);
  }
  return { status: "awaiting", approval, expires };
}

/** The person's separate yes. */
function approve(id, actor) {
  const approval = artifacts.getApproval(id);
  if (!approval || !isSameActor(approval.actor, actor))
    return { status: "denied", reason: "approval" };
  if (approval.accountEpoch !== accountEpoch()) return { status: "stale", reason: "account" };
  if (approval.expires <= Date.now()) return { status: "denied", reason: "expired" };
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
  deliveryGuard: sourceGuard,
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
    if (
      !approval ||
      approval.socket.deref() !== sock ||
      approval.operation !== operation(artifact, target)
    )
      throw new Refused("denied", "approval");
    if (approval.expires <= Date.now()) throw new Refused("denied", "expired");
    if (!approval.approved) throw new Refused("denied", "pending");
  }

  // core/socket.js calls this after it prepared the media, with nothing between
  // `assert` and the send. The approval is used up there, so a refused send
  // keeps it.
  const deliveryGuard = {
    async refresh() {
      await sourceGuard?.refresh?.();
      if (target === artifact.chat) await refreshRoster(sock, target);
      else await readRoster(sock, target);
    },
    assert() {
      sourceGuard?.assert();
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
    await sock.sendMessage(target, content(artifact), {
      signal,
      deliveryGuard,
      // Never let a reply routing override redirect a source-bound file.
      ...(target === artifact.chat ? { levix: { sensitivity: "secret" } } : {}),
    });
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

module.exports = {
  register,
  preflight,
  createGuard,
  invoke,
  requestApproval,
  approve,
  deliver,
  ownArtifact,
};
