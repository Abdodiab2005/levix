// Keep v5.2.1 single-chat addresses intact in backups. Both new encodings are
// disjoint from valid JIDs, so an older engine cannot match them accidentally.
const { exactJid } = require("./rules.cjs");

function encodeScope(input) {
  const hasSingle = Object.hasOwn(input, "chatJid");
  const hasList = Object.hasOwn(input, "chatJids");
  if (!Object.hasOwn(input, "scope") && !hasList) return exactJid(input.chatJid);
  if (!hasSingle && !hasList && input.scope === "all") return "*";
  const ids = input.chatJids;
  if (
    hasSingle ||
    input.scope !== "selected" ||
    !Array.isArray(ids) ||
    !ids.length ||
    ids.length > 100 ||
    new Set(ids).size !== ids.length
  )
    throw new Error("REACTION_RULE_INVALID");
  for (const id of ids) exactJid(id);
  return ids.length === 1 ? ids[0] : JSON.stringify(ids);
}

function decodeScope(value) {
  if (value === "*") return { scope: "all" };
  if (!value?.startsWith("[")) return { chatJid: exactJid(value) };
  const result = { scope: "selected", chatJids: JSON.parse(value) };
  encodeScope(result);
  return result;
}

module.exports = { encodeScope, decodeScope };
