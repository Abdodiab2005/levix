// Controls the Auto Reply policy form and the per-chat editor both use.
import { useState } from "react";
import { ChipInput, type ChipRejectReason, Field, Input } from "../../components/ui";
import { useI18n } from "../../context/I18nContext";
import { fill } from "../../utils/fill";
import { type AutoReplyTrigger, PLUS_LIMITS } from "./types";

export const TRIGGERS: AutoReplyTrigger[] = ["all", "mention", "keywords"];

export function useTriggerLabel() {
  const { t } = useI18n();
  return (value: AutoReplyTrigger) =>
    value === "mention"
      ? t("plusTriggerMention")
      : value === "keywords"
        ? t("plusTriggerKeywords")
        : t("plusTriggerAll");
}

export function KeywordsField({
  id,
  value,
  onChange,
  disabled,
}: {
  id: string;
  value: string[];
  onChange: (value: string[]) => void;
  disabled?: boolean;
}) {
  const { t } = useI18n();
  const [error, setError] = useState<string | null>(null);

  function reject(reason: ChipRejectReason | null) {
    if (reason === "long") setError(t("plusAutoReplyKeywordTooLong"));
    else if (reason === "max") setError(t("plusAutoReplyKeywordMax"));
    else if (reason === "duplicate") setError(t("plusAutoReplyKeywordDuplicate"));
    else setError(null);
  }

  return (
    <Field
      label={t("plusAutoReplyKeywords")}
      description={t("plusAutoReplyKeywordsHint")}
      htmlFor={id}
      error={error}
    >
      <ChipInput
        id={id}
        value={value}
        disabled={disabled}
        onChange={onChange}
        max={PLUS_LIMITS.keywords}
        maxLength={PLUS_LIMITS.keywordChars}
        onReject={reject}
        removeLabel={(word) => fill(t("removeKeyword"), { word })}
        countLabel={fill(t("plusAutoReplyKeywordCount"), {
          n: value.length,
          max: PLUS_LIMITS.keywords,
        })}
        placeholder={t("keywordsPlaceholder")}
        aria-label={t("plusAutoReplyKeywords")}
        aria-describedby={`${id}-message`}
        aria-invalid={error ? true : undefined}
      />
    </Field>
  );
}

/** A whole-number limit with its range error tied to the input. */
export function LimitField({
  id,
  label,
  error,
  limits,
  value,
  disabled,
  onChange,
}: {
  id: string;
  label: string;
  error: string | null;
  limits: { min: number; max: number };
  value: number | string;
  disabled?: boolean;
  onChange: (raw: string) => void;
}) {
  return (
    <Field label={label} htmlFor={id} error={error}>
      <Input
        id={id}
        type="number"
        inputMode="numeric"
        disabled={disabled}
        min={limits.min}
        max={limits.max}
        value={String(value)}
        aria-invalid={error ? true : undefined}
        aria-describedby={error ? `${id}-message` : undefined}
        onChange={(event) => onChange(event.target.value)}
      />
    </Field>
  );
}
