import type React from "react";
import {
  Button,
  Checkbox,
  ColorInput,
  Field,
  Input,
  RangeInput,
  Section,
  SegmentedControl,
  Select,
} from "../../components/ui";
import { useI18n } from "../../context/I18nContext";
import type { Capabilities, EditOptions, Pack } from "../../types";
import { STICKER_NAME_MAX } from "../../utils/stickerLimits";
import { CUSTOM_COLOR_FALLBACK, LAYER_COLOR_BLACK, LAYER_COLOR_WHITE } from "./colors";

interface CreateControlsProps {
  options: EditOptions;
  onChange: (patch: Partial<EditOptions>) => void;
  canRemoveBackground: boolean;
  name: string;
  onName: (value: string) => void;
  packId: string;
  onPack: (value: string) => void;
  packs: Pack[];
}

function choice(background: string | undefined): "transparent" | "white" | "black" | "custom" {
  if (!background || background === "transparent") return "transparent";
  if (background === LAYER_COLOR_WHITE) return "white";
  if (background === LAYER_COLOR_BLACK) return "black";
  return "custom";
}

export const CreateControls: React.FC<CreateControlsProps> = ({
  options,
  onChange,
  canRemoveBackground,
  name,
  onName,
  packId,
  onPack,
  packs,
}) => {
  const { t } = useI18n();
  const background = choice(options.background);
  const tolerance = options.removeBackground?.tolerance ?? 0.15;
  const rotate = options.rotate ?? 0;

  return (
    <div className="flex flex-col gap-3">
      <Field label={t("fit")} htmlFor="sticker-fit">
        <Select
          id="sticker-fit"
          value={options.fit || "contain"}
          onChange={(event) =>
            onChange({ fit: event.target.value === "cover" ? "cover" : "contain" })
          }
        >
          <option value="contain">{t("contain")}</option>
          <option value="cover">{t("cover")}</option>
        </Select>
      </Field>

      <RangeInput
        id="sticker-zoom"
        label={t("zoom")}
        min={1}
        max={4}
        step={0.01}
        value={options.zoom ?? 1}
        valueText={(options.zoom ?? 1).toFixed(2)}
        onValueChange={(zoom) => onChange({ zoom })}
      />
      <RangeInput
        id="sticker-pan-x"
        label={t("panX")}
        min={-1}
        max={1}
        step={0.01}
        value={options.panX ?? 0}
        valueText={(options.panX ?? 0).toFixed(2)}
        onValueChange={(panX) => onChange({ panX })}
      />
      <RangeInput
        id="sticker-pan-y"
        label={t("panY")}
        min={-1}
        max={1}
        step={0.01}
        value={options.panY ?? 0}
        valueText={(options.panY ?? 0).toFixed(2)}
        onValueChange={(panY) => onChange({ panY })}
      />

      <div className="flex flex-wrap gap-2">
        <Button onClick={() => onChange({ panX: 0, panY: 0, zoom: 1 })}>{t("resetPan")}</Button>
        <Button
          onClick={() => {
            const next = ((rotate + 90) % 360) as 0 | 90 | 180 | 270;
            onChange({ rotate: next });
          }}
        >
          {t("rotateQuarter")} ({rotate}°)
        </Button>
      </div>

      <SegmentedControl
        aria-label={t("background")}
        className="max-w-full flex-wrap"
        value={background}
        onChange={(id) => {
          if (id === "transparent") onChange({ background: "transparent" });
          else if (id === "white") onChange({ background: LAYER_COLOR_WHITE });
          else if (id === "black") onChange({ background: LAYER_COLOR_BLACK });
          else onChange({ background: CUSTOM_COLOR_FALLBACK });
        }}
        options={[
          { value: "transparent", label: t("transparent") },
          { value: "white", label: t("white") },
          { value: "black", label: t("black") },
          { value: "custom", label: t("customColor") },
        ]}
      />
      {background === "custom" && (
        <ColorInput
          label={t("customColor")}
          value={options.background}
          fallback={CUSTOM_COLOR_FALLBACK}
          onValueChange={(next) => onChange({ background: next })}
        />
      )}

      {canRemoveBackground && (
        <div className="flex flex-col gap-2">
          <Checkbox
            checked={options.removeBackground?.mode === "plain"}
            onChange={(event) =>
              onChange({
                removeBackground: event.target.checked ? { mode: "plain", tolerance: 0.15 } : null,
              })
            }
            label={t("removePlainBackground")}
            description={t("stickerRemoveHint")}
          />
          {options.removeBackground?.mode === "plain" && (
            <RangeInput
              id="sticker-tolerance"
              label={t("tolerance")}
              min={0.02}
              max={0.6}
              step={0.01}
              value={tolerance}
              valueText={tolerance.toFixed(2)}
              onValueChange={(next) =>
                onChange({
                  removeBackground: { mode: "plain", tolerance: next },
                })
              }
            />
          )}
        </div>
      )}

      <Field label={t("stickerName")} htmlFor="sticker-name">
        <Input
          id="sticker-name"
          value={name}
          maxLength={STICKER_NAME_MAX}
          dir="auto"
          onChange={(event) => onName(event.target.value)}
          placeholder={t("stickerNamePlaceholder")}
        />
      </Field>
      <Field label={t("targetPack")} htmlFor="sticker-pack">
        <Select id="sticker-pack" value={packId} onChange={(event) => onPack(event.target.value)}>
          <option value="">{t("noPack")}</option>
          {packs.map((pack) => (
            <option key={pack.id} value={pack.id}>
              {pack.name}
            </option>
          ))}
        </Select>
      </Field>
    </div>
  );
};

/**
 * The trim timeline lives directly under the video preview, not in the
 * sidebar, so the ranges being edited sit next to the media they cut.
 */
export const TrimControls: React.FC<{
  options: EditOptions;
  onChange: (patch: Partial<EditOptions>) => void;
  kind: string;
  durationMs: number;
  limits: Capabilities["limits"];
  animatedOk: boolean;
}> = ({ options, onChange, kind, durationMs, limits, animatedOk }) => {
  const { t } = useI18n();
  const trimmable = kind === "video" || kind === "gif";
  if (!trimmable) return null;
  const mediaSeconds = durationMs > 0 ? durationMs / 1000 : limits.videoSeconds;
  const maxStart = Math.min(limits.videoSeconds, Math.max(0, mediaSeconds));
  const setTrim = (start: number, duration: number) => {
    const safeStart = Math.min(maxStart, Math.max(0, start));
    const safeDuration = Math.min(limits.stickerSeconds, Math.max(0.5, duration));
    onChange({ trim: { start: safeStart, duration: safeDuration } });
  };
  return (
    <Section divided className="gap-2 pt-3">
      {kind === "video" && (
        <div className="flex flex-col gap-1">
          <Checkbox
            checked={Boolean(options.sound)}
            onChange={(event) => onChange({ sound: event.target.checked })}
            label={<span className="font-bold">{t("soundKeep")}</span>}
          />
          <p className="text-xs text-muted">{t("soundKeepNote")}</p>
        </div>
      )}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Checkbox
          checked={Boolean(options.trim)}
          onChange={(event) => {
            if (!event.target.checked) onChange({ trim: null });
            else setTrim(0, Math.min(limits.stickerSeconds, Math.max(0.5, mediaSeconds)));
          }}
          label={<span className="font-bold">{t("trim")}</span>}
        />
        {options.trim && (
          <span className="font-mono text-xs text-muted" dir="ltr">
            {options.trim.start.toFixed(1)}s →{" "}
            {(options.trim.start + options.trim.duration).toFixed(1)}s
          </span>
        )}
      </div>
      {!animatedOk && <p className="text-xs text-warn">{t("animatedUnavailable")}</p>}
      <p className="text-xs text-muted">{kind === "gif" ? t("gifTrimNote") : t("trimApplied")}</p>
      {options.trim && (
        <div className="flex flex-col gap-3">
          <RangeInput
            id="trim-start"
            label={t("trimStart")}
            min={0}
            max={maxStart}
            step={0.1}
            value={options.trim.start}
            valueText={`${options.trim.start.toFixed(1)} ${t("trimSeconds")}`}
            onValueChange={(start) => setTrim(start, options.trim?.duration ?? 0.5)}
          />
          <RangeInput
            id="trim-duration"
            label={t("trimDuration")}
            min={0.5}
            max={limits.stickerSeconds}
            step={0.1}
            value={options.trim.duration}
            valueText={`${options.trim.duration.toFixed(1)} ${t("trimSeconds")}`}
            onValueChange={(duration) => setTrim(options.trim?.start ?? 0, duration)}
          />
        </div>
      )}
    </Section>
  );
};
