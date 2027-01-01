import { Merge, Package, Pencil, Plus, Trash2 } from "lucide-react";
import type React from "react";
import { useCallback, useEffect, useState } from "react";
import { api } from "../../api/client";
import { useToast } from "../../components/Toasts";
import {
  Button,
  Card,
  ConfirmDialog,
  Dialog,
  DialogActions,
  EmptyState,
  Field,
  Input,
  LoadingState,
  MenuItem,
  MenuSeparator,
  OverflowMenu,
  RadioGroup,
  Select,
  UserText,
} from "../../components/ui";
import { useI18n } from "../../context/I18nContext";
import type { Pack, Sticker } from "../../types";
import { cn } from "../../utils/cn";
import { fill } from "../../utils/fill";
import { explainError } from "./errors";
import { PACK_NAME_MAX, packNameLengthError } from "../../utils/stickerLimits";
import { PackDetail } from "./PackDetail";

// Up to four stickers in one tile, whole and uncropped. A pack of one shows it large.
const PackPreview: React.FC<{ urls: string[] }> = ({ urls }) => (
  <span
    className={cn(
      "grid size-14 shrink-0 overflow-hidden rounded-xl bg-panel-hover",
      urls.length > 1 ? "grid-cols-2 grid-rows-2 gap-px" : "grid-cols-1",
    )}
  >
    {urls.slice(0, 4).map((url) => (
      <img
        key={url}
        src={url}
        alt=""
        loading="lazy"
        draggable={false}
        className="size-full object-contain"
      />
    ))}
  </span>
);

interface PacksViewProps {
  isConnected: boolean;
  gifEnabled: boolean;
  onOpenInCreate: (sticker: Sticker) => void;
}

export const PacksView: React.FC<PacksViewProps> = ({
  isConnected,
  gifEnabled,
  onOpenInCreate,
}) => {
  const { t } = useI18n();
  const { toast } = useToast();
  const [packs, setPacks] = useState<Pack[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [nameError, setNameError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [openId, setOpenId] = useState<string | null>(null);
  const [renameTarget, setRenameTarget] = useState<Pack | null>(null);
  const [renameValue, setRenameValue] = useState("");
  const [deleteTarget, setDeleteTarget] = useState<Pack | null>(null);
  const [deleteStickers, setDeleteStickers] = useState(false);
  const [mergeTarget, setMergeTarget] = useState<Pack | null>(null);
  const [intoPackId, setIntoPackId] = useState("");

  const load = useCallback(() => {
    setError(null);
    api
      .getPacks()
      .then((res) => setPacks(res.packs))
      .catch((err) => setError(explainError(t, err, "loadError")))
      .finally(() => setLoading(false));
  }, [t]);

  useEffect(() => {
    load();
  }, [load]);

  const create = async () => {
    if (packNameLengthError(name)) {
      setNameError(t("packNameLength"));
      return;
    }
    setBusy(true);
    setNameError(null);
    try {
      await api.createPack(name.trim());
      setName("");
      toast(t("packCreated"), "success");
      load();
    } catch (err) {
      toast(explainError(t, err, "failedToCreatePack"), "error");
    } finally {
      setBusy(false);
    }
  };

  const rename = async () => {
    if (!renameTarget) return;
    if (packNameLengthError(renameValue)) {
      toast(t("packNameLength"), "warning");
      return;
    }
    setBusy(true);
    try {
      await api.updatePack(renameTarget.id, renameValue.trim());
      toast(t("packRenamed"), "success");
      setRenameTarget(null);
      load();
    } catch (err) {
      toast(explainError(t, err, "failedToRenamePack"), "error");
    } finally {
      setBusy(false);
    }
  };

  const remove = async () => {
    if (!deleteTarget) return;
    setBusy(true);
    try {
      await api.deletePack(deleteTarget.id, deleteStickers);
      toast(t("packDeleted"), "success");
      setDeleteTarget(null);
      setDeleteStickers(false);
      load();
    } catch (err) {
      toast(explainError(t, err, "failedToDeletePack"), "error");
    } finally {
      setBusy(false);
    }
  };

  const merge = async () => {
    if (!mergeTarget) return;
    if (!intoPackId) {
      toast(t("noDestinationPack"), "warning");
      return;
    }
    setBusy(true);
    try {
      await api.mergePack(mergeTarget.id, intoPackId);
      toast(t("packsMerged"), "success");
      setMergeTarget(null);
      setIntoPackId("");
      load();
    } catch (err) {
      toast(explainError(t, err, "failedToMerge"), "error");
    } finally {
      setBusy(false);
    }
  };

  if (openId) {
    return (
      <PackDetail
        packId={openId}
        isConnected={isConnected}
        gifEnabled={gifEnabled}
        onOpenInCreate={onOpenInCreate}
        onBack={() => {
          setOpenId(null);
          load();
        }}
      />
    );
  }

  return (
    <div className="flex flex-col gap-4">
      <div className="flex items-end gap-2">
        <Field
          label={t("packName")}
          htmlFor="new-pack-name"
          error={nameError}
          className="min-w-0 flex-1"
        >
          <Input
            id="new-pack-name"
            value={name}
            onChange={(event) => {
              const next = event.target.value;
              setName(next);
              if (nameError) setNameError(packNameLengthError(next) ? t("packNameLength") : null);
            }}
            onKeyDown={(event) => {
              if (event.key === "Enter") {
                event.preventDefault();
                void create();
              }
            }}
            placeholder={t("newPackPlaceholder")}
            aria-describedby={nameError ? "new-pack-name-message" : undefined}
            dir="auto"
            maxLength={PACK_NAME_MAX + 20}
            className="min-w-0"
          />
        </Field>
        <Button
          variant="primary"
          onClick={() => void create()}
          disabled={busy}
          icon={<Plus size={16} />}
          className="shrink-0 whitespace-nowrap"
        >
          <span className="sm:hidden">{t("create")}</span>
          <span className="hidden sm:inline">{t("createPack")}</span>
        </Button>
      </div>

      {loading && <LoadingState text={t("loading")} />}
      {error && !loading && (
        <EmptyState
          kind="error"
          description={error}
          action={<Button onClick={load}>{t("retryLoad")}</Button>}
        />
      )}
      {!loading && !error && packs.length === 0 && (
        <EmptyState
          kind="empty"
          icon={<Package size={28} className="text-muted" />}
          description={t("noPacks")}
        />
      )}

      <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
        {packs.map((pack) => (
          <Card key={pack.id} className="flex items-center gap-3">
            <Button
              variant="ghost"
              onClick={() => setOpenId(pack.id)}
              className="h-auto min-w-0 flex-1 justify-start gap-3 px-1"
              aria-label={t("openPack")}
            >
              {pack.previewUrls && pack.previewUrls.length > 0 ? (
                <PackPreview urls={pack.previewUrls} />
              ) : (
                <span className="w-14 h-14 rounded-xl bg-panel-hover text-muted flex items-center justify-center shrink-0">
                  <Package size={20} />
                </span>
              )}
              <span className="min-w-0 flex-1">
                <UserText lines={2} className="font-bold text-text-main text-start">
                  {pack.name}
                </UserText>
                <span className="block text-xs text-muted">
                  {fill(t("stickerCount"), { n: pack.count })}
                </span>
              </span>
            </Button>
            <OverflowMenu label={t("moreActions")}>
              <MenuItem
                icon={<Pencil size={16} />}
                onSelect={() => {
                  setRenameTarget(pack);
                  setRenameValue(pack.name);
                }}
              >
                {t("renamePack")}
              </MenuItem>
              <MenuItem
                icon={<Merge size={16} />}
                onSelect={() => {
                  setMergeTarget(pack);
                  setIntoPackId("");
                }}
              >
                {t("merge")}
              </MenuItem>
              <MenuSeparator />
              <MenuItem
                danger
                icon={<Trash2 size={16} />}
                onSelect={() => {
                  setDeleteTarget(pack);
                  setDeleteStickers(false);
                }}
              >
                {t("deletePack")}
              </MenuItem>
            </OverflowMenu>
          </Card>
        ))}
      </div>

      <Dialog
        isOpen={renameTarget !== null}
        onClose={() => setRenameTarget(null)}
        title={t("renamePack")}
        footer={
          <DialogActions
            cancelLabel={t("cancel")}
            onCancel={() => setRenameTarget(null)}
            confirmLabel={t("save")}
            onConfirm={() => void rename()}
            loading={busy}
          />
        }
      >
        <Field label={t("packName")} htmlFor="rename-pack-name">
          <Input
            id="rename-pack-name"
            value={renameValue}
            onChange={(event) => setRenameValue(event.target.value)}
            dir="auto"
          />
        </Field>
      </Dialog>

      <ConfirmDialog
        isOpen={deleteTarget !== null}
        onClose={() => setDeleteTarget(null)}
        onConfirm={() => void remove()}
        title={t("deletePackTitle")}
        confirmLabel={t("delete")}
        cancelLabel={t("cancel")}
        variant="danger"
        loading={busy}
      >
        <RadioGroup
          name="delete-pack-mode"
          value={deleteStickers ? "stickers" : "keep"}
          onChange={(value) => setDeleteStickers(value === "stickers")}
          options={[
            { value: "keep", label: t("deleteKeepStickers") },
            { value: "stickers", label: t("deletePackAndStickers") },
          ]}
        />
      </ConfirmDialog>

      <Dialog
        isOpen={mergeTarget !== null}
        onClose={() => setMergeTarget(null)}
        title={t("mergeTitle")}
        footer={
          <DialogActions
            cancelLabel={t("cancel")}
            onCancel={() => setMergeTarget(null)}
            confirmLabel={t("confirmMerge")}
            onConfirm={() => void merge()}
            loading={busy}
            disabled={!intoPackId}
          />
        }
      >
        <div className="flex flex-col gap-3">
          <p className="text-sm text-text-main">{t("mergeConfirmBody")}</p>
          <Field label={t("mergeInto")} htmlFor="merge-into">
            <Select
              id="merge-into"
              value={intoPackId}
              onChange={(event) => setIntoPackId(event.target.value)}
            >
              <option value="">{t("selectPack")}</option>
              {packs
                .filter((pack) => pack.id !== mergeTarget?.id)
                .map((pack) => (
                  <option key={pack.id} value={pack.id}>
                    {pack.name}
                  </option>
                ))}
            </Select>
          </Field>
        </div>
      </Dialog>
    </div>
  );
};
