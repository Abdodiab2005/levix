import { Download, Send, Share2, Star, X } from "lucide-react";
import type React from "react";
import { useEffect, useState } from "react";
import {
  Button,
  checkerboard,
  Dialog,
  Field,
  IconButton,
  Input,
  MenuItem,
  MenuSeparator,
  OverflowMenu,
  Select,
  UserText,
} from "../../components/ui";
import { useI18n } from "../../context/I18nContext";
import type { Pack, Sticker } from "../../types";
import { STICKER_NAME_MAX } from "../../utils/stickerLimits";

interface StickerDetailProps {
  sticker: Sticker | null;
  packs: Pack[];
  isConnected: boolean;
  gifEnabled: boolean;
  onClose: () => void;
  onRename: (name: string) => void;
  onFavorite: (favorite: boolean) => void;
  onAddToPack: (packId: string) => void;
  onRemoveFromPack: (packId: string) => void;
  onDownload: (format: "webp" | "png" | "gif") => void;
  onShare: () => void;
  onSound: (share: boolean) => void;
  onSend: () => void;
  onDelete: () => void;
  onOpenInCreate: () => void;
}

export const StickerDetail: React.FC<StickerDetailProps> = ({
  sticker,
  packs,
  isConnected,
  gifEnabled,
  onClose,
  onRename,
  onFavorite,
  onAddToPack,
  onRemoveFromPack,
  onDownload,
  onShare,
  onSound,
  onSend,
  onDelete,
  onOpenInCreate,
}) => {
  const { t } = useI18n();
  const [name, setName] = useState("");
  const [packId, setPackId] = useState("");

  useEffect(() => {
    setName(sticker?.name || "");
    setPackId("");
  }, [sticker]);

  if (!sticker) return null;
  const member = packs.filter((pack) => sticker.packIds.includes(pack.id));
  const available = packs.filter((pack) => !sticker.packIds.includes(pack.id));
  const primaryFormat = sticker.animated && gifEnabled ? "gif" : "webp";

  return (
    <Dialog
      isOpen={!!sticker}
      onClose={onClose}
      title={<UserText>{sticker.name || t("stickerPreview")}</UserText>}
      maxWidth="38rem"
      variant="mobileFullscreen"
      footer={<Button onClick={onClose}>{t("close")}</Button>}
    >
      <div className="flex flex-col gap-4 min-w-0">
        <div
          className={`relative mx-auto aspect-square w-full max-w-[240px] sm:max-w-[280px] max-h-[min(40vh,280px)] overflow-hidden rounded-2xl border border-line ${checkerboard.preview}`}
        >
          <img
            src={sticker.url}
            alt={sticker.name || t("stickerPreview")}
            className="h-full w-full object-contain"
          />
          <div className="absolute end-2 top-2 flex gap-1">
            <IconButton
              label={primaryFormat === "gif" ? t("downloadGif") : t("downloadWebp")}
              icon={<Download size={16} />}
              onClick={() => onDownload(primaryFormat)}
            />
            <IconButton label={t("shareSticker")} icon={<Share2 size={16} />} onClick={onShare} />
          </div>
        </div>

        {sticker.hasAudio && sticker.audioUrl && (
          // biome-ignore lint/a11y/useMediaCaption: a sticker's sound is a short clip with no speech to caption
          <audio
            key={sticker.audioUrl}
            controls
            preload="none"
            src={sticker.audioUrl}
            aria-label={t("stickerSound")}
            className="w-full"
          />
        )}

        <div className="flex min-w-0 items-center gap-2">
          <Button
            variant="primary"
            size="sm"
            className="h-auto min-w-0 flex-1 py-2"
            onClick={onSend}
            disabled={!isConnected}
            title={isConnected ? undefined : t("notConnectedHint")}
            icon={<Send size={16} className="rtl:-scale-x-100" />}
          >
            <span className="min-w-0 break-words">{t("sendViaWhatsapp")}</span>
          </Button>
          <IconButton
            label={sticker.favorite ? t("unfavorite") : t("favorite")}
            aria-pressed={sticker.favorite}
            onClick={() => onFavorite(!sticker.favorite)}
            icon={
              <Star size={16} className={sticker.favorite ? "fill-warn text-warn" : undefined} />
            }
          />
          <span className="shrink-0">
            <OverflowMenu label={t("moreActions")} align="end">
              <MenuItem onSelect={() => onDownload("webp")}>{t("downloadWebp")}</MenuItem>
              <MenuItem
                title={sticker.animated ? t("firstFrameHint") : undefined}
                onSelect={() => onDownload("png")}
              >
                {t("downloadPng")}
              </MenuItem>
              {sticker.animated && (
                <MenuItem
                  disabled={!gifEnabled}
                  title={t("gifOnlyAnimated")}
                  onSelect={() => onDownload("gif")}
                >
                  {t("downloadGif")}
                </MenuItem>
              )}
              {sticker.hasAudio && (
                <MenuItem onSelect={() => onSound(false)}>{t("downloadSound")}</MenuItem>
              )}
              {sticker.hasAudio && (
                <MenuItem onSelect={() => onSound(true)}>{t("shareSound")}</MenuItem>
              )}
              <MenuItem onSelect={onOpenInCreate}>{t("openInCreate")}</MenuItem>
              <MenuSeparator />
              <MenuItem danger onSelect={onDelete}>
                {t("delete")}
              </MenuItem>
            </OverflowMenu>
          </span>
        </div>
        {sticker.animated && <p className="text-xs text-muted">{t("firstFrameHint")}</p>}
        {!isConnected && <p className="text-xs text-muted">{t("notConnectedHint")}</p>}

        <div className="flex items-end gap-2 min-w-0">
          <Field label={t("stickerName")} htmlFor="sticker-detail-name" className="min-w-0 flex-1">
            <Input
              id="sticker-detail-name"
              value={name}
              onChange={(event) => setName(event.target.value)}
              maxLength={STICKER_NAME_MAX}
              dir="auto"
              placeholder={t("stickerNamePlaceholder")}
            />
          </Field>
          <Button variant="secondary" onClick={() => onRename(name.trim())} className="shrink-0">
            {t("rename")}
          </Button>
        </div>

        <div>
          <p className="mb-1.5 text-xs font-bold text-text-main">{t("inUsePacksLabel")}</p>
          {member.length === 0 ? (
            <p className="text-xs text-muted">{t("notInPack")}</p>
          ) : (
            <ul className="flex flex-col gap-1.5">
              {member.map((pack) => (
                <li key={pack.id} className="flex items-center justify-between gap-2">
                  <UserText className="flex-1 text-sm">{pack.name}</UserText>
                  <IconButton
                    label={t("removeFromPack")}
                    variant="ghost"
                    icon={<X size={16} />}
                    onClick={() => onRemoveFromPack(pack.id)}
                  />
                </li>
              ))}
            </ul>
          )}
          {available.length > 0 && (
            <div className="mt-2 flex items-end gap-2">
              <Field label={t("addToPack")} htmlFor="sticker-add-pack" className="min-w-0 flex-1">
                <Select
                  id="sticker-add-pack"
                  value={packId}
                  onChange={(event) => setPackId(event.target.value)}
                >
                  <option value="">{t("selectPack")}</option>
                  {available.map((pack) => (
                    <option key={pack.id} value={pack.id}>
                      {pack.name}
                    </option>
                  ))}
                </Select>
              </Field>
              <Button
                variant="secondary"
                className="shrink-0"
                disabled={!packId}
                onClick={() => packId && onAddToPack(packId)}
              >
                {t("addToPack")}
              </Button>
            </div>
          )}
        </div>
      </div>
    </Dialog>
  );
};
