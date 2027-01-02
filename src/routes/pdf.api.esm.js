// Mounted behind the dashboard's session, same-origin and no-store middleware.
// Files are private to this login. The browser never supplies the linked identity.
import { Router } from "express";
import { actorFromPanel, isSameActor } from "../capabilities/actors.cjs";
import { dropArtifact, getApproval } from "../capabilities/artifacts.cjs";
import { Refused } from "../capabilities/errors.cjs";
import { approve, ownArtifact, requestApproval } from "../capabilities/index.cjs";
import { checkPdf, getLimits, mergePdf, sendPdf } from "../capabilities/pdf.cjs";
import { isPanelSessionValid } from "../panel/session-auth.cjs";
import { fileToBuffer, MultipartError, readMultipartForm } from "../utils/multipart.esm.js";
import { accountEpoch } from "../utils/storage.esm.js";

const codes = {
  LIMIT_EXCEEDED: 413,
  INVALID_INPUT: 400,
  UNAVAILABLE: 409,
  EXPIRED: 410,
  DENIED: 403,
  FAILED: 500,
  BUSY: 429,
  UNCERTAIN: 502,
};

function fail(res, error) {
  return res.status(codes[error]).json({ ok: false, error });
}

function failureCode({ status, reason }) {
  if (status === "uncertain") return "UNCERTAIN";
  if (reason === "session") return "UNAVAILABLE";
  if (status === "stale" || ["expired", "artifact", "approval"].includes(reason)) return "EXPIRED";
  if (status !== "failed") return "DENIED";
  if (["LIMIT_EXCEEDED", "BUSY"].includes(reason)) return reason;
  if (["INVALID_INPUT", "MALFORMED_INPUT", "ENCRYPTED_PDF", "UNSUPPORTED_FORMAT"].includes(reason))
    return "INVALID_INPUT";
  return "FAILED";
}

function destination(input) {
  if (typeof input !== "string") return null;
  if (/^[1-9]\d{5,19}(?:-\d{1,20})?@g\.us$/.test(input)) return input;
  const number = /^\+?([1-9]\d{6,14})$/.exec(input);
  return number ? `${number[1]}@s.whatsapp.net` : null;
}

function fromPanel(id, actor) {
  const file = ownArtifact(id, actor);
  if (
    file?.chat !== "panel" ||
    file.capabilityId !== "pdf.merge" ||
    file.accountEpoch !== accountEpoch()
  )
    return null;
  return file;
}

async function isLivePanelSession(req) {
  if (!req.sessionID || !isPanelSessionValid(req.session)) return false;
  if (!req.sessionStore || typeof req.sessionStore.get !== "function") return true;
  return new Promise((resolve) => {
    req.sessionStore.get(req.sessionID, (err, stored) => {
      resolve(!err && isPanelSessionValid(stored));
    });
  });
}

let uploading = false;

export function createPdfRouter(currentSocket) {
  const router = Router();
  router.use((req, res, next) => {
    if (!req.sessionID || !isPanelSessionValid(req.session)) return fail(res, "DENIED");
    const controller = new AbortController();
    res.once("close", () => {
      if (!res.writableFinished) controller.abort();
    });
    res.locals.pdf = {
      actor: actorFromPanel(req.sessionID, undefined, req.session.passwordUpdatedAt),
      chat: "panel",
      source: "panel",
      accountEpoch: accountEpoch(),
      signal: controller.signal,
    };
    next();
  });

  router.get("/limits", (_req, res) => {
    const limits = getLimits();
    return res.json({
      ok: true,
      count: limits.maxFiles,
      each: limits.maxFileBytes / (1024 * 1024),
      total: limits.maxTotalBytes / (1024 * 1024),
      pages: limits.maxPages,
    });
  });

  // One bounded upload at a time, including chunked Android requests. Do
  // not buffer the multipart body until the command switch has been checked.
  router.post("/merge", async (req, res) => {
    const ctx = res.locals.pdf;
    const gate = await checkPdf(ctx);
    if (gate.status !== "ok") return fail(res, failureCode(gate));
    if (uploading) return fail(res, "BUSY");
    uploading = true;
    try {
      const limits = getLimits();
      const form = await readMultipartForm(req, {
        fileField: "files",
        maxFiles: limits.maxFiles,
        maxFileSize: limits.maxFileBytes,
        maxTotalSize: limits.maxTotalBytes + 128 * 1024,
      });
      if (!form || form.files.length < 2) return fail(res, "INVALID_INPUT");
      if (form.files.reduce((sum, file) => sum + file.size, 0) > limits.maxTotalBytes)
        return fail(res, "LIMIT_EXCEEDED");
      const files = await Promise.all(form.files.map(fileToBuffer));
      if (!(await isLivePanelSession(req))) return fail(res, "DENIED");
      const result = await mergePdf({ ...ctx, files });
      if (result.status !== "ok") return fail(res, failureCode(result));
      if (!(await isLivePanelSession(req))) {
        dropArtifact(result.artifact);
        return fail(res, "DENIED");
      }
      const file = fromPanel(result.artifact, ctx.actor);
      if (!file) {
        dropArtifact(result.artifact);
        return fail(res, "EXPIRED");
      }
      return res.json({ ok: true, artifact: file.id, name: file.name, size: file.bytes.length });
    } catch (error) {
      if (!(error instanceof MultipartError)) return fail(res, "FAILED");
      return fail(
        res,
        /too large|too many/i.test(error.message) ? "LIMIT_EXCEEDED" : "INVALID_INPUT",
      );
    } finally {
      uploading = false;
    }
  });

  router.get("/download/:artifact", async (req, res) => {
    const ctx = res.locals.pdf;
    const gate = await checkPdf(ctx);
    if (gate.status !== "ok") return fail(res, failureCode(gate));
    const file = fromPanel(req.params.artifact, ctx.actor);
    if (!file) return fail(res, "EXPIRED");
    res.set("X-Content-Type-Options", "nosniff");
    return res.attachment(file.name).type(file.mime).send(file.bytes);
  });

  router.post("/prepare", async (req, res) => {
    const target = destination(req.body?.target);
    if (!target) return fail(res, "INVALID_INPUT");
    const sock = currentSocket();
    if (!sock?.user?.id) return fail(res, "UNAVAILABLE");
    const actor = actorFromPanel(req.sessionID, sock, req.session.passwordUpdatedAt);
    const file = fromPanel(req.body?.artifact, actor);
    if (!file) return fail(res, "EXPIRED");
    const result = await requestApproval({ artifact: file.id, actor, target, sock });
    if (result.status !== "awaiting") return fail(res, failureCode(result));
    return res.json({
      ok: true,
      approval: result.approval,
      target,
      name: file.name,
      size: file.bytes.length,
      expires: result.expires,
    });
  });

  router.post("/send", async (req, res) => {
    // All effect parameters come from the stored proposal, never the confirmation.
    const id = req.body?.approval;
    if (typeof id !== "string" || Object.keys(req.body).length !== 1)
      return fail(res, "INVALID_INPUT");
    const sock = currentSocket();
    if (!sock?.user?.id) return fail(res, "UNAVAILABLE");
    const actor = actorFromPanel(req.sessionID, sock, req.session.passwordUpdatedAt);
    const proposal = getApproval(id);
    if (
      !proposal ||
      !isSameActor(proposal.actor, actor) ||
      proposal.expires <= Date.now() ||
      proposal.socket.deref() !== sock ||
      !fromPanel(proposal.artifact, actor)
    )
      return fail(res, "EXPIRED");
    if (approve(id, actor).status !== "ok") return fail(res, "DENIED");
    const result = await sendPdf({
      actor,
      sock,
      target: proposal.target,
      artifact: proposal.artifact,
      approval: id,
      signal: res.locals.pdf.signal,
      deliveryGuard: {
        async refresh() {
          if (!(await isLivePanelSession(req))) throw new Refused("denied", "session");
        },
        assert() {
          if (currentSocket() !== sock || !isPanelSessionValid(req.session))
            throw new Refused("denied", "session");
        },
      },
    });
    if (result.status !== "ok") return fail(res, failureCode(result));
    return res.json({ ok: true });
  });
  return router;
}
