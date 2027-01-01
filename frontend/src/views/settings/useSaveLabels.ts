import { useI18n } from "../../context/I18nContext";

/** The translated labels SaveField (`field`) and FormActions (`form`) take. */
export function useSaveLabels() {
  const { t } = useI18n();
  const field = { saveLabel: t("save"), savedLabel: t("saved") };
  return {
    field,
    form: { ...field, discardLabel: t("discard"), unsavedLabel: t("unsavedChanges") },
  };
}
