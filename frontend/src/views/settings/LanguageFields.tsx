// Bot and AI reply language. Settings and the AI screen both offer them.
import { SaveField, Select, type useSavedValue } from "../../components/ui";
import { useI18n } from "../../context/I18nContext";
import { useSaveLabels } from "./useSaveLabels";

interface LanguageFieldProps {
  id: string;
  /** Owned by the screen, so an unsaved choice survives a tab switch. */
  field: ReturnType<typeof useSavedValue<string>>;
  persist: (key: string, value: string) => Promise<void>;
  disabled?: boolean;
}

function LanguageField({
  id,
  field,
  persist,
  disabled = false,
  settingKey,
  label,
  description,
  followBot = false,
}: LanguageFieldProps & {
  settingKey: string;
  label: string;
  description: string;
  followBot?: boolean;
}) {
  const { t } = useI18n();
  const labels = useSaveLabels();
  return (
    <SaveField
      label={label}
      description={description}
      htmlFor={id}
      dirty={field.dirty}
      saving={field.status === "saving"}
      justSaved={field.status === "saved"}
      error={field.error}
      disabled={disabled}
      onSave={() => field.save((next) => persist(settingKey, next))}
      onRevert={field.revert}
      {...labels.field}
    >
      <Select
        id={id}
        disabled={disabled}
        value={field.value}
        onChange={(e) => field.setValue(e.target.value)}
      >
        {followBot && <option value="follow_bot">{t("aiLangFollowBot")}</option>}
        <option value="auto">{t("langAuto")}</option>
        <option value="ar">{t("langAr")}</option>
        <option value="en">{t("langEn")}</option>
        <option value="pt-BR">{t("langPtBr")}</option>
        <option value="es-419">{t("langEs419")}</option>
      </Select>
    </SaveField>
  );
}

export function BotLanguageField(props: LanguageFieldProps) {
  const { t } = useI18n();
  return (
    <LanguageField
      {...props}
      settingKey="bot_language"
      label={t("botLanguage")}
      description={t("botLanguageDesc")}
    />
  );
}

export function AiReplyLanguageField(props: LanguageFieldProps) {
  const { t } = useI18n();
  return (
    <LanguageField
      {...props}
      settingKey="ai_reply_language"
      label={t("aiReplyLanguage")}
      description={t("aiReplyLanguageDesc")}
      followBot
    />
  );
}
