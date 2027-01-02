// آلة حاسبة — !calc
//
// Expression evaluation delegates to @leviro/toolkit-utils (`evaluateExpression`),
// a self-contained tokenizer/parser that never uses `eval()`. This command maps
// ToolkitError reasons to Levix's localized i18n keys and formats the output.

const { evaluateExpression, isToolkitError } = require("@leviro/toolkit-utils");
const { sendBotMessage } = require("../utils/sendBotMessage.cjs");
const { t } = require("../utils/i18n.cjs");

class CalcError extends Error {}

function translateCalcError(error) {
  const details = error?.details || {};
  switch (details.reason) {
    case "empty_expression":
      return t("bot.tools.calc.typeExpression");
    case "expression_too_long":
      return t("bot.tools.calc.expressionTooLong");
    case "invalid_number":
      return t("bot.tools.calc.invalidNumber", { raw: details.raw });
    case "unknown_symbol":
      return t("bot.tools.calc.unknownSymbol", { char: details.char });
    case "division_by_zero":
      return t("bot.tools.calc.divisionByZero");
    case "modulo_by_zero":
      return t("bot.tools.calc.moduloByZero");
    case "factorial_non_integer":
      return t("bot.tools.calc.factorialWholeNumbers");
    case "factorial_negative":
      return t("bot.tools.calc.factorialNegative");
    case "unexpected_end":
      return t("bot.tools.calc.emptyExpression");
    case "unclosed_parenthesis":
      return t("bot.tools.calc.unclosedBracket");
    case "missing_function_parentheses":
      return t("bot.tools.calc.needsBrackets", { name: details.name });
    case "unclosed_function_parenthesis":
      return t("bot.tools.calc.unfinishedBracket", { name: details.name });
    case "function_arity":
      return t("bot.tools.calc.functionArity", {
        name: details.name,
        count: details.expected,
      });
    case "function_no_arguments":
      return t("bot.tools.calc.functionNoValues", { name: details.name });
    case "unknown_identifier":
      return t("bot.tools.calc.unknownName", { name: details.name });
    case "unexpected_token":
      return t("bot.tools.calc.wrongTokenPlace", { symbol: details.symbol });
    case "trailing_tokens":
      return t("bot.tools.calc.trailingContent");
    case "invalid_result":
      return t("bot.tools.calc.invalidResult");
    default:
      return t("bot.tools.calc.unclearExpression");
  }
}

function evaluate(expression) {
  try {
    // An expression is at most 300 characters, so it cannot nest deeper.
    return evaluateExpression(String(expression || ""), { maxDepth: 300 });
  } catch (error) {
    if (isToolkitError(error)) {
      throw new CalcError(translateCalcError(error));
    }
    throw error;
  }
}

// ---------------------------------------------------------------------------
// formatting
// ---------------------------------------------------------------------------

function formatNumber(value) {
  if (!Number.isFinite(value)) return value > 0 ? "∞" : "-∞";
  if (Number.isInteger(value) && Math.abs(value) < 1e15) {
    return value.toLocaleString("en-US");
  }
  const absolute = Math.abs(value);
  if (absolute !== 0 && (absolute >= 1e15 || absolute < 1e-7)) {
    return value.toExponential(6).replace(/e([+-])(\d)$/, "e$10$2");
  }
  // 0.1 + 0.2 should read 0.3, not 0.30000000000000004
  const cleaned = Number(value.toPrecision(12));
  const [whole, fraction] = String(cleaned).split(".");
  const grouped = Number(whole).toLocaleString("en-US");
  return fraction ? `${grouped}.${fraction}` : grouped;
}

const helpText = () => t("bot.tools.calc.help");

module.exports = {
  name: "calc",
  aliases: ["calculate", "حساب", "احسب", "="],
  chat: "all",

  async execute(sock, msg, args) {
    const chatId = msg.key.remoteJid;

    // Fall back to the quoted message so «رد على الرقم واكتب !calc» works.
    const quoted = msg.message?.extendedTextMessage?.contextInfo?.quotedMessage;
    const quotedText = quoted?.conversation || quoted?.extendedTextMessage?.text || "";

    const expression = args.join(" ").trim() || quotedText.trim();

    if (!expression) {
      return sendBotMessage(sock, chatId, { text: helpText() }, { replyTo: msg });
    }

    try {
      const { normalized, value } = evaluate(expression);
      return sendBotMessage(
        sock,
        chatId,
        {
          text: `🧮 \`${normalized}\`\n` + `*=* ${formatNumber(value)}`,
        },
        { replyTo: msg },
      );
    } catch (error) {
      const reason =
        error instanceof CalcError
          ? error.message
          : t("bot.tools.calc.unclearExpression");
      return sendBotMessage(
        sock,
        chatId,
        {
          text: t("bot.tools.calc.errorWithHint", { reason }),
        },
        { replyTo: msg },
      );
    }
  },

  // exported for reuse / quick sanity checks
  _evaluate: evaluate,
  _format: formatNumber,
};
