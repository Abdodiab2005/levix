// file: frontend/src/views/schedules/MediaTools.tsx
// The media tools of the schedule form: which ones a file type has, the fields
// they send, and their controls. The backend does the conversion.

import { Checkbox, Disclosure, Field, Input, Select } from "../../components/ui";
import { useI18n } from "../../context/I18nContext";
import type { MessageKey } from "../../i18n/translations";

export type MediaToolType = "image" | "video" | "audio";

export interface MediaToolValues {
  start: string;
  length: string;
  mute: boolean;
  compress: boolean;
  voiceNote: boolean;
  crop: string;
  rotate: string;
  size: string;
}

export const EMPTY_MEDIA_TOOLS: MediaToolValues = {
  start: "",
  length: "",
  mute: false,
  compress: false,
  voiceNote: false,
  crop: "",
  rotate: "",
  size: "",
};

/** The tools a file has. A GIF is left out: editing it would drop the animation. */
export function mediaToolType(mime: string): MediaToolType | null {
  if (["image/jpeg", "image/png", "image/webp"].includes(mime)) return "image";
  const type = mime.split("/")[0];
  return type === "video" || type === "audio" ? type : null;
}

/** The request fields of the chosen tools only. Empty when none is chosen. */
export function mediaToolFields(
  values: MediaToolValues,
  type: MediaToolType | null,
  toStatus: boolean,
): Record<string, string> {
  const fields: Record<string, string> = {};
  if (type === "video" || type === "audio") {
    if (values.start) fields.trimStart = values.start;
    if (values.length) fields.trimDuration = values.length;
  }
  if (type === "video") {
    if (values.mute) fields.mute = "true";
    if (values.compress) fields.compress = "true";
  }
  if (type === "audio" && !toStatus && values.voiceNote) fields.voiceNote = "true";
  if (type === "image") {
    if (values.crop) fields.crop = values.crop;
    if (values.rotate) fields.rotate = values.rotate;
    if (values.size) fields.imageSize = values.size;
  }
  return fields;
}

const ROTATIONS: [string, MessageKey][] = [
  ["90", "mediaRotateRight"],
  ["180", "mediaRotateHalf"],
  ["270", "mediaRotateLeft"],
];
const SIZES: [string, MessageKey][] = [
  ["large", "mediaSizeLarge"],
  ["medium", "mediaSizeMedium"],
  ["small", "mediaSizeSmall"],
];

export function MediaTools({
  type,
  toStatus,
  values,
  onChange,
}: {
  type: MediaToolType;
  toStatus: boolean;
  values: MediaToolValues;
  onChange: (values: MediaToolValues) => void;
}) {
  const { t } = useI18n();
  const set = (patch: Partial<MediaToolValues>) => onChange({ ...values, ...patch });

  const trim = type !== "image" && (
    <div className="space-y-1.5">
      <div className="grid grid-cols-2 gap-3">
        <Field label={t("statusTrimStart")} htmlFor="media-trim-start">
          <Input
            id="media-trim-start"
            type="number"
            min={0}
            step="any"
            inputMode="decimal"
            value={values.start}
            onChange={(e) => set({ start: e.target.value })}
            dir="ltr"
          />
        </Field>
        <Field label={t("statusTrimLength")} htmlFor="media-trim-length">
          <Input
            id="media-trim-length"
            type="number"
            min={1}
            max={toStatus ? 90 : undefined}
            step="any"
            inputMode="decimal"
            value={values.length}
            onChange={(e) => set({ length: e.target.value })}
            dir="ltr"
          />
        </Field>
      </div>
      <p className="text-xs text-muted">{t(toStatus ? "statusTrimHint" : "mediaTrimHint")}</p>
    </div>
  );

  const picker = (
    id: string,
    label: MessageKey,
    value: string,
    options: [string, string][],
    key: "crop" | "rotate" | "size",
  ) => (
    <Field label={t(label)} htmlFor={id}>
      <Select id={id} value={value} onChange={(e) => set({ [key]: e.target.value })}>
        <option value="">{t("mediaToolNone")}</option>
        {options.map(([option, text]) => (
          <option key={option} value={option}>
            {text}
          </option>
        ))}
      </Select>
    </Field>
  );

  // A voice status has no tool beyond the trim.
  const extras = !(toStatus && type === "audio");

  return (
    <div className="space-y-2">
      {/* Status keeps the trim in view: its 90 second rule asks for it. */}
      {toStatus && trim}
      {extras && (
        <Disclosure variant="flat" summary={t("mediaToolsTitle")}>
          <div className="space-y-3">
            {!toStatus && trim}
            {type === "video" && (
              <div>
                <Checkbox
                  checked={values.mute}
                  onChange={(e) => set({ mute: e.target.checked })}
                  label={t("mediaMute")}
                />
                <Checkbox
                  checked={values.compress}
                  onChange={(e) => set({ compress: e.target.checked })}
                  label={t("mediaCompress")}
                />
              </div>
            )}
            {type === "audio" && (
              <Checkbox
                checked={values.voiceNote}
                onChange={(e) => set({ voiceNote: e.target.checked })}
                label={t("mediaVoiceNote")}
              />
            )}
            {type === "image" && (
              <>
                {picker(
                  "media-crop",
                  "mediaCrop",
                  values.crop,
                  ["1:1", "4:5", "9:16", "16:9"].map((ratio) => [ratio, ratio]),
                  "crop",
                )}
                {picker(
                  "media-rotate",
                  "mediaRotate",
                  values.rotate,
                  ROTATIONS.map(([value, label]) => [value, t(label)]),
                  "rotate",
                )}
                {picker(
                  "media-size",
                  "mediaResize",
                  values.size,
                  SIZES.map(([value, label]) => [value, t(label)]),
                  "size",
                )}
                <p className="text-xs text-muted">{t("mediaImageHint")}</p>
              </>
            )}
          </div>
        </Disclosure>
      )}
    </div>
  );
}
