const { actorFromMessage } = require("../capabilities/actors.cjs");
const { Refused } = require("../capabilities/errors.cjs");
const { addSelected, clearSelected, mergeSelected } = require("../capabilities/pdf-inputs.cjs");
const { getLimits, pdfGuard } = require("../capabilities/pdf.cjs");
const { accountEpoch } = require("../db/store.cjs");
const { getPrefix } = require("../config/runtime-config.cjs");
const { t } = require("../utils/i18n.cjs");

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

function reply(result, action) {
  const prefix = getPrefix();
  if (result.status === "uncertain") return t("bot.tools.pdf.uncertain");
  if (result.status === "ok") {
    if (action === "clear") return t("bot.tools.pdf.cleared");
    if (action === "add") return t("bot.tools.pdf.added", { count: result.count, prefix });
    return null; // The document itself is the reply.
  }
  if (result.status === "denied" && (result.reason === "artifact" || result.reason === "expired"))
    return t("bot.tools.pdf.failed", { prefix });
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
    case "INVALID_INPUT":
      return t("bot.tools.pdf.usage", { prefix });
    case "DOWNLOAD_FAILED":
      return t("bot.tools.pdf.download", { prefix });
    default:
      return t("bot.tools.pdf.failed", { prefix });
  }
}

module.exports = {
  name: "pdf",
  chat: "all",
  keywords: ["add", "merge", "clear"],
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
    const action = args.length === 1 ? args[0].toLowerCase() : "";
    let result;
    if (action === "add") result = await addSelected({ ...ctx, document: selectedDocument(msg) });
    else if (action === "clear") result = await clearSelected(ctx);
    else if (action === "merge") result = await mergeSelected(ctx);
    else result = { status: "failed", reason: "INVALID_INPUT" };
    const text = reply(result, action);
    if (!text) return;
    const deliveryGuard = pdfGuard(ctx);
    try {
      await deliveryGuard.refresh();
      deliveryGuard.assert();
      await sock.sendMessage(
        chat,
        { text },
        { signal: ctx.signal, deliveryGuard, levix: { sensitivity: "secret" } },
      );
    } catch (error) {
      if (error instanceof Refused || ctx.signal?.aborted) return;
      throw error;
    }
  },
};
