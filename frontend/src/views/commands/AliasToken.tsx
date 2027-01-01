// file: frontend/src/views/commands/AliasToken.tsx

import { Chip, CodeText } from "../../components/ui";
import { useI18n } from "../../context/I18nContext";
import { ARABIC_SCRIPT } from "./shared";

/**
 * One alias, prefixed, as a chip. The token is a technical identifier, so it
 * reads LTR even when the alias is Arabic (`!حساب`), and a marker names the
 * script when it is not the panel's own, so it never reads as untranslated UI.
 */
export function AliasToken({
  alias,
  prefix,
  onRemove,
  removeLabel,
}: {
  alias: string;
  prefix: string;
  onRemove?: () => void;
  removeLabel?: string;
}) {
  const { t, language } = useI18n();
  const isArabic = ARABIC_SCRIPT.test(alias);
  const otherScript = isArabic !== (language === "ar");
  return (
    <Chip
      dir="ltr"
      className="text-muted"
      removeLabel={removeLabel ?? t("delete")}
      onRemove={onRemove}
    >
      <CodeText>{`${prefix}${alias}`}</CodeText>
      {otherScript && (
        <span className="ms-1.5 font-sans font-bold text-brand-cyan">{isArabic ? "AR" : "EN"}</span>
      )}
    </Chip>
  );
}
