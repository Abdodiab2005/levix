const { parsePageRanges } = require("@leviro/toolkit-pdf");
const { actorFromMessage } = require("../capabilities/actors.cjs");
const { Refused } = require("../capabilities/errors.cjs");
const {
  isValidPdfDocument,
  addSelected,
  clearSelected,
  mergeSelected,
  splitDocument,
  extractDocument,
  rotateDocument,
  reorderDocument,
} = require("../capabilities/pdf-inputs.cjs");
const {
  CAPABILITIES,
  getLimits,
  getChatSplitLimit,
  checkPdf,
  pdfGuard,
} = require("../capabilities/pdf.cjs");
const { accountEpoch } = require("../db/store.cjs");
const { getPrefix } = require("../config/runtime-config.cjs");
const { t } = require("../utils/i18n.cjs");
const { createStatus } = require("../utils/statusMessage.cjs");
const { convertNumerals } = require("../utils/numerals.cjs");

const ROTATE_DEGREES = new Set(["90", "180", "270"]);

// Only a captioned document or a direct reply to one. In particular do not
// unwrap view-once messages or follow a quote into a different conversation.
function selectedDocument(msg) {
  function unwrap(message) {
    for (let i = 0; i < 6; i++) {
      const wrapped = message?.ephemeralMessage || message?.documentWithCaptionMessage;
      if (!wrapped?.message) break;
      message = wrapped.message;
    }
    return message;
  }
  const message = unwrap(msg.message);
  if (message?.documentMessage) return message.documentMessage;
  const quote = message?.extendedTextMessage?.contextInfo;
  if (quote?.remoteJid && quote.remoteJid !== msg.key.remoteJid) return null;
  return unwrap(quote?.quotedMessage)?.documentMessage;
}

function normalizeNumberInput(text) {
  return convertNumerals(String(text || ""), "en").replace(/،/g, ",");
}

function validateRangeSpec(spec, limits) {
  const trimmed = spec.trim();
  if (!trimmed) return { ok: false, reason: "BAD_RANGE" };
  if (trimmed.length > limits.maxPages * 16) return { ok: false, reason: "LIMIT_EXCEEDED" };
  try {
    const indices = parsePageRanges(trimmed, {
      pageCount: limits.maxPages,
      strict: true,
      maxIndices: limits.maxPages,
    });
    return { ok: true, spec: trimmed, count: indices.length };
  } catch (error) {
    return {
      ok: false,
      reason: error?.code === "LIMIT_EXCEEDED" ? "LIMIT_EXCEEDED" : "BAD_RANGE",
    };
  }
}

function parseSplitArgs(rest, limits) {
  const joined = normalizeNumberInput(rest.join(" ")).trim();
  if (!joined) return { ok: false, reason: "BAD_RANGE" };
  let parts;
  if (joined.includes("|")) {
    parts = joined.split("|").map((part) => part.trim());
    if (parts.some((part) => !part)) return { ok: false, reason: "BAD_RANGE" };
  } else {
    parts = rest.map((arg) => normalizeNumberInput(arg).trim()).filter(Boolean);
  }
  if (!parts.length) return { ok: false, reason: "BAD_RANGE" };
  const maxFiles = getChatSplitLimit();
  if (parts.length > maxFiles) return { ok: false, reason: "SPLIT_LIMIT", max: maxFiles };
  let totalPages = 0;
  const ranges = [];
  for (const part of parts) {
    const checked = validateRangeSpec(part, limits);
    if (!checked.ok) return checked;
    totalPages += checked.count;
    if (totalPages > limits.maxPages) return { ok: false, reason: "LIMIT_EXCEEDED" };
    ranges.push(checked.spec);
  }
  return { ok: true, ranges };
}

function parseExtractArgs(rest, limits) {
  const checked = validateRangeSpec(normalizeNumberInput(rest.join(" ")), limits);
  return checked.ok ? { ok: true, ranges: checked.spec } : checked;
}

function parseRotateArgs(rest, limits) {
  if (!rest.length) return { ok: false, reason: "BAD_ROTATE" };
  const rawDeg = normalizeNumberInput(rest[0]).trim();
  if (!ROTATE_DEGREES.has(rawDeg)) return { ok: false, reason: "BAD_ROTATE" };
  const degrees = Number(rawDeg);
  const rawRanges = normalizeNumberInput(rest.slice(1).join(" ")).trim();
  if (!rawRanges) return { ok: true, degrees, ranges: undefined };
  const checked = validateRangeSpec(rawRanges, limits);
  return checked.ok ? { ok: true, degrees, ranges: checked.spec } : checked;
}

function parseReorderArgs(rest, limits) {
  const normalized = normalizeNumberInput(rest.join(" ")).trim();
  if (!normalized || /^,|,$|,,/.test(normalized)) return { ok: false, reason: "BAD_REORDER" };
  const tokens = normalized.split(/(?:\s*,\s*|\s+)/).filter(Boolean);
  if (!tokens.length) return { ok: false, reason: "BAD_REORDER" };
  if (tokens.length > limits.maxPages) return { ok: false, reason: "LIMIT_EXCEEDED" };
  const order = [];
  const seen = new Set();
  for (const token of tokens) {
    if (!/^[1-9]\d*$/.test(token)) return { ok: false, reason: "BAD_REORDER" };
    const page = Number(token);
    if (!Number.isSafeInteger(page) || page < 1 || page > limits.maxPages || seen.has(page)) {
      return { ok: false, reason: "BAD_REORDER" };
    }
    seen.add(page);
    order.push(page);
  }
  return { ok: true, order };
}

const SINGLE_OPS = {
  split: {
    capabilityId: CAPABILITIES.split,
    parse: parseSplitArgs,
    run: (ctx, doc, parsed) => splitDocument({ ...ctx, document: doc, ranges: parsed.ranges }),
    hasRanges: () => true,
  },
  extract: {
    capabilityId: CAPABILITIES.extract,
    parse: parseExtractArgs,
    run: (ctx, doc, parsed) => extractDocument({ ...ctx, document: doc, ranges: parsed.ranges }),
    hasRanges: () => true,
  },
  rotate: {
    capabilityId: CAPABILITIES.rotate,
    parse: parseRotateArgs,
    run: (ctx, doc, parsed) =>
      rotateDocument({ ...ctx, document: doc, degrees: parsed.degrees, ranges: parsed.ranges }),
    hasRanges: (parsed) => parsed?.ranges !== undefined,
  },
  reorder: {
    capabilityId: CAPABILITIES.reorder,
    parse: parseReorderArgs,
    run: (ctx, doc, parsed) => reorderDocument({ ...ctx, document: doc, order: parsed.order }),
    hasRanges: () => false,
  },
};

function reply(result, action, { hasRanges = false } = {}) {
  const prefix = getPrefix();
  const isSingleOp = Object.hasOwn(SINGLE_OPS, action);
  if (result.status === "uncertain") return t("bot.tools.pdf.uncertain");
  if (result.status === "ok") {
    if (action === "clear") return t("bot.tools.pdf.cleared");
    if (action === "add") return t("bot.tools.pdf.added", { count: result.count, prefix });
    return null; // The document itself is the reply.
  }
  if (result.status === "denied" && (result.reason === "artifact" || result.reason === "expired"))
    return isSingleOp ? t("bot.tools.pdf.opFailed") : t("bot.tools.pdf.failed", { prefix });
  if (result.status !== "failed") return null;
  switch (result.reason) {
    case "BUSY":
      return t("bot.tools.pdf.busy");
    case "LIMIT_EXCEEDED": {
      const limits = getLimits();
      return t("bot.tools.pdf.limit", {
        files: limits.maxFiles,
        size: limits.maxFileBytes / 1024 / 1024,
        total: limits.maxTotalBytes / 1024 / 1024,
        pages: limits.maxPages,
      });
    }
    case "NO_FILE":
      return t("bot.tools.pdf.noFile");
    case "SPLIT_LIMIT":
      return t("bot.tools.pdf.splitLimit", { max: result.max ?? getChatSplitLimit() });
    case "BAD_RANGE":
      return t("bot.tools.pdf.badRanges");
    case "BAD_ROTATE":
      return t("bot.tools.pdf.badRotate", { prefix });
    case "BAD_REORDER":
      return t("bot.tools.pdf.badReorder", { prefix });
    case "MALFORMED_INPUT":
      if (isSingleOp && hasRanges) return t("bot.tools.pdf.badRanges");
      return isSingleOp ? t("bot.tools.pdf.opFailed") : t("bot.tools.pdf.failed", { prefix });
    case "INVALID_INPUT":
      if (action === "reorder") return t("bot.tools.pdf.badReorder", { prefix });
      if (isSingleOp) return t("bot.tools.pdf.badRanges");
      return t("bot.tools.pdf.usage", { prefix });
    case "DOWNLOAD_FAILED":
      return isSingleOp ? t("bot.tools.pdf.opDownload") : t("bot.tools.pdf.download", { prefix });
    default:
      return isSingleOp ? t("bot.tools.pdf.opFailed") : t("bot.tools.pdf.failed", { prefix });
  }
}

async function sendGuardedText(ctx, capabilityId, text) {
  if (!text) return;
  const deliveryGuard = pdfGuard(ctx, capabilityId);
  try {
    await deliveryGuard.refresh();
    deliveryGuard.assert();
    await ctx.sock.sendMessage(
      ctx.chat,
      { text },
      { signal: ctx.signal, deliveryGuard, levix: { sensitivity: "secret" } },
    );
  } catch (error) {
    if (error instanceof Refused || ctx.signal?.aborted) return;
    throw error;
  }
}

async function finishGuardedStatus(ctx, capabilityId, status, text) {
  const deliveryGuard = pdfGuard(ctx, capabilityId);
  try {
    await deliveryGuard.refresh();
    deliveryGuard.assert();
  } catch (error) {
    await status.remove().catch(() => {});
    if (error instanceof Refused || ctx.signal?.aborted) return;
    throw error;
  }
  await status.finish(text, { sensitivity: "secret" });
}

module.exports = {
  name: "pdf",
  chat: "all",
  keywords: ["add", "merge", "clear", "split", "extract", "rotate", "reorder"],
  async execute(sock, msg, args = [], _body, _group, invocation = {}) {
    if (msg.reactionTriggered || invocation.source === "reaction") return;
    const chat = msg.key.remoteJid;
    const ctx = {
      chat,
      sock,
      actor: actorFromMessage(msg, sock),
      accountEpoch: invocation.accountEpoch ?? accountEpoch(),
      signal: invocation.signal,
      deliveryGuard: invocation.deliveryGuard,
      source: "command",
    };

    const sub = typeof args[0] === "string" ? args[0].toLowerCase() : "";
    if (Object.hasOwn(SINGLE_OPS, sub)) {
      const op = SINGLE_OPS[sub];
      const gate = await checkPdf(ctx, op.capabilityId);
      if (gate.status !== "ok") return;
      const limits = getLimits();
      const parsed = op.parse(args.slice(1), limits);
      if (!parsed.ok) {
        const text = reply({ status: "failed", reason: parsed.reason, max: parsed.max }, sub);
        return sendGuardedText(ctx, op.capabilityId, text);
      }
      const doc = selectedDocument(msg);
      if (!isValidPdfDocument(doc)) {
        return sendGuardedText(
          ctx,
          op.capabilityId,
          reply({ status: "failed", reason: "NO_FILE" }, sub),
        );
      }
      if (Number(doc.fileLength || 0) > limits.maxFileBytes) {
        return sendGuardedText(
          ctx,
          op.capabilityId,
          reply({ status: "failed", reason: "LIMIT_EXCEEDED" }, sub),
        );
      }

      let status;
      try {
        status = await createStatus(sock, chat, t("bot.tools.pdf.processing"), {
          replyTo: msg,
          phase: "converting",
        });
        const result = await op.run(ctx, doc, parsed);
        if (result.status === "ok") {
          await status.remove();
          return;
        }
        const text = reply(result, sub, { hasRanges: op.hasRanges(parsed) });
        if (!text) {
          await status.remove();
          return;
        }
        await finishGuardedStatus(ctx, op.capabilityId, status, text);
      } catch (error) {
        if (status) await status.remove().catch(() => {});
        if (error instanceof Refused || ctx.signal?.aborted) return;
        throw error;
      }
      return;
    }

    const action = args.length === 1 ? sub : "";
    let result;
    if (action === "add") result = await addSelected({ ...ctx, document: selectedDocument(msg) });
    else if (action === "clear") result = await clearSelected(ctx);
    else if (action === "merge") result = await mergeSelected(ctx);
    else result = { status: "failed", reason: "INVALID_INPUT" };
    await sendGuardedText(ctx, CAPABILITIES.merge, reply(result, action));
  },
};
