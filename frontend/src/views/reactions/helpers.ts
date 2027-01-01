// file: frontend/src/views/reactions/helpers.ts
import type { ReactionSenderMode } from "../../types";
import { reactionApiCode } from "../../utils/reactionRules";
import { userErrorMessage } from "../../utils/userError";

export type ReactionTFn = (key: string) => string;

export function reactionErrorMessage(t: ReactionTFn, err: unknown, fallbackKey: string): string {
  const code = reactionApiCode(err);
  if (code === "REACTION_RULE_INVALID") return t("reactionErrorRuleInvalid");
  if (code === "REACTION_RULE_MISSING") return t("reactionErrorRuleMissing");
  if (code === "REACTION_RULE_CHANGED") return t("reactionErrorRuleChanged");
  if (code === "REACTION_SWITCH_INVALID") return t("reactionErrorSwitchInvalid");
  if (code === "INTERNAL") return t("reactionErrorInternal");
  return userErrorMessage(t, err, fallbackKey);
}

export function senderModeLabel(t: ReactionTFn, mode: ReactionSenderMode): string {
  switch (mode) {
    case "any":
      return t("reactionRoleEveryone");
    case "owner_group_admin":
      return t("reactionRoleOwnerGroupAdmin");
    case "owner":
      return t("reactionRoleOwnerOnly");
    case "group_admin":
      return t("reactionRoleGroupAdminOnly");
    case "selected":
      return t("reactionRoleSelected");
    case "custom":
      return t("reactionRoleCustom");
  }
}

export function fallbackChatLabel(t: ReactionTFn, chatJid: string): string {
  return chatJid.endsWith("@g.us") ? t("recipientUnnamedGroup") : t("recipientUnknownContact");
}
