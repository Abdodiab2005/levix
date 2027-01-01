import { Check, Star, Volume2 } from "lucide-react";
import type React from "react";
import { Badge, Button, checkerboard, IconButton } from "../../components/ui";
import { useI18n } from "../../context/I18nContext";
import type { Sticker } from "../../types";
import { cn } from "../../utils/cn";

interface StickerTileProps {
  sticker: Sticker;
  selected: boolean;
  onToggle: (shift: boolean) => void;
  onOpen: () => void;
  onFavorite: () => void;
}

export const StickerTile: React.FC<StickerTileProps> = ({
  sticker,
  selected,
  onToggle,
  onOpen,
  onFavorite,
}) => {
  const { t } = useI18n();
  const label = sticker.name || t("stickerPreview");

  return (
    <div
      className={cn(
        "relative aspect-square overflow-hidden rounded-xl border bg-panel",
        selected ? "border-brand-cyan" : "border-line",
      )}
    >
      <Button
        variant="ghost"
        onClick={() => onOpen()}
        aria-label={t("stickerOpen")}
        className="absolute inset-0 h-auto w-full rounded-none p-0 hover:bg-transparent"
      >
        <img
          src={sticker.thumbUrl}
          alt=""
          loading="lazy"
          draggable={false}
          className={cn("h-full w-full object-contain", checkerboard.tile)}
        />
      </Button>
      <IconButton
        label={selected ? t("deselectSticker") : t("stickerSelect")}
        pressed={selected}
        variant="secondary"
        className="absolute top-0.5 start-0.5 z-10"
        onClick={(event) => onToggle(event.shiftKey)}
        icon={<Check size={16} strokeWidth={selected ? 3 : 2.5} />}
      />
      {sticker.animated && (
        <Badge
          tone="neutral"
          className="pointer-events-none absolute bottom-1 start-1 z-10 px-1.5 py-0.5"
        >
          {t("gifBadge")}
        </Badge>
      )}
      {sticker.hasAudio && (
        <Badge
          tone="neutral"
          className="pointer-events-none absolute bottom-1 end-1 z-10 px-1.5 py-0.5"
          title={t("soundBadge")}
        >
          <Volume2 size={12} aria-hidden="true" />
          <span className="sr-only">{t("soundBadge")}</span>
        </Badge>
      )}
      <IconButton
        label={sticker.favorite ? t("unfavorite") : t("favorite")}
        aria-pressed={sticker.favorite}
        variant="secondary"
        className="absolute top-0.5 end-0.5 z-10"
        onClick={onFavorite}
        icon={
          <Star
            size={16}
            className={sticker.favorite ? "fill-warn text-warn" : "text-muted"}
          />
        }
      />
      <span className="sr-only">{label}</span>
    </div>
  );
};
