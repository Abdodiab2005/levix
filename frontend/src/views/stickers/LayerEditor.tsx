import { Trash2 } from "lucide-react";
import type React from "react";
import {
  Button,
  Checkbox,
  ColorInput,
  Field,
  IconButton,
  Input,
  RangeInput,
  SegmentedControl,
} from "../../components/ui";
import { useI18n } from "../../context/I18nContext";
import { cn } from "../../utils/cn";
import { LAYER_COLOR_WHITE } from "./colors";
import { EMOJI_PALETTE, type OverlayLayer } from "./overlay";

interface LayerEditorProps {
  layers: OverlayLayer[];
  selectedId: string | null;
  onSelect: (id: string | null) => void;
  onChange: (id: string, patch: Partial<OverlayLayer>) => void;
  onDelete: (id: string) => void;
  onAddText: () => void;
  onAddEmoji: (emoji: string) => void;
}

export const LayerEditor: React.FC<LayerEditorProps> = ({
  layers,
  selectedId,
  onSelect,
  onChange,
  onDelete,
  onAddText,
  onAddEmoji,
}) => {
  const { t } = useI18n();
  const selected = layers.find((layer) => layer.id === selectedId) || null;

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap gap-2">
        <Button onClick={onAddText}>{t("addText")}</Button>
        <Button onClick={() => onAddEmoji("😀")}>{t("addEmoji")}</Button>
      </div>
      <div className="flex flex-col gap-2">
        <p className="text-sm font-bold text-text-main">{t("emojiPaletteLabel")}</p>
        <div className="flex flex-wrap gap-1">
          {EMOJI_PALETTE.map((emoji) => (
            <IconButton
              key={emoji}
              label={emoji}
              variant="secondary"
              onClick={() => onAddEmoji(emoji)}
            >
              <span className="text-lg leading-none">{emoji}</span>
            </IconButton>
          ))}
        </div>
        <Field label={t("customEmoji")} htmlFor="emoji-free">
          <Input
            id="emoji-free"
            placeholder={t("emojiInputLabel")}
            onKeyDown={(event) => {
              if (event.key === "Enter") {
                const value = event.currentTarget.value.trim();
                if (value) {
                  onAddEmoji(value);
                  event.currentTarget.value = "";
                }
              }
            }}
          />
        </Field>
      </div>
      {layers.length === 0 && <p className="text-xs text-muted">{t("noLayers")}</p>}
      {layers.length > 0 && (
        <div className="flex flex-col gap-1">
          {layers.map((layer) => {
            const active = layer.id === selectedId;
            return (
              <Button
                key={layer.id}
                variant={active ? "secondary" : "ghost"}
                aria-pressed={active}
                onClick={() => onSelect(layer.id)}
                className={cn(
                  "h-auto w-full justify-start",
                  active && "border-brand-cyan bg-selected",
                )}
              >
                <span dir="auto" className="min-w-0 truncate">
                  {layer.text || t("textPlaceholder")}
                </span>
              </Button>
            );
          })}
        </div>
      )}
      {selected && (
        <div className="flex flex-col gap-3 rounded-xl border border-line p-3">
          <p className="text-sm font-bold text-text-main">{t("layerSelected")}</p>
          <Field label={t("textContent")} htmlFor="layer-text">
            <Input
              id="layer-text"
              value={selected.text}
              dir="auto"
              onChange={(event) => onChange(selected.id, { text: event.target.value })}
            />
          </Field>
          <RangeInput
            id="layer-size"
            label={t("textSize")}
            min={16}
            max={200}
            value={selected.fontSize}
            onValueChange={(fontSize) => onChange(selected.id, { fontSize })}
          />
          <ColorInput
            id="layer-color"
            label={t("textColor")}
            value={selected.color}
            fallback={LAYER_COLOR_WHITE}
            onValueChange={(color) => onChange(selected.id, { color })}
          />
          <SegmentedControl
            aria-label={t("textAlignment")}
            value={selected.align}
            onChange={(align) => onChange(selected.id, { align })}
            options={[
              { value: "start", label: t("stickerAlignmentStart") },
              { value: "center", label: t("stickerAlignmentCenter") },
              { value: "end", label: t("stickerAlignmentEnd") },
            ]}
          />
          <RangeInput
            id="layer-rotate"
            label={t("layerRotation")}
            min={-180}
            max={180}
            value={selected.rotate}
            onValueChange={(rotate) => onChange(selected.id, { rotate })}
          />
          <Checkbox
            checked={selected.outline}
            onChange={(event) => onChange(selected.id, { outline: event.target.checked })}
            label={t("textOutline")}
          />
          <Checkbox
            checked={selected.background}
            onChange={(event) => onChange(selected.id, { background: event.target.checked })}
            label={t("textBackground")}
          />
          <Button
            variant="secondary"
            className="self-start"
            onClick={() => onDelete(selected.id)}
            icon={<Trash2 size={16} />}
          >
            {t("deleteLayer")}
          </Button>
        </div>
      )}
    </div>
  );
};
