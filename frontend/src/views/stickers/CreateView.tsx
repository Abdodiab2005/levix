import { Download, Plus, Share2, Upload } from "lucide-react";
import type React from "react";
import { useEffect, useRef, useState } from "react";
import { api } from "../../api/client";
import { useToast } from "../../components/Toasts";
import {
  Button,
  Callout,
  ConfirmDialog,
  checkerboard,
  EmptyState,
  FileInput,
  IconButton,
  LoadingOverlay,
  LoadingState,
  MenuItem,
  OverflowMenu,
} from "../../components/ui";
import { useI18n } from "../../context/I18nContext";
import { useLeaveGuard } from "../../hooks/useLeaveGuard";
import type { Capabilities, EditOptions, Pack, StickerJobSource, StickerUpload } from "../../types";
import { fill } from "../../utils/fill";
import { canPickHostSource, pickHostSource, uploadHostSource } from "../../utils/hostBridge";
import { saveOne, shareOne } from "../../utils/stickerDelivery";
import { jobStageMessage, stickerErrorMessage } from "../../utils/stickerErrors";
import { STICKER_NAME_MAX } from "../../utils/stickerLimits";
import { uploadBlockReason } from "../../utils/uploadCheck";
import { LAYER_COLOR_WHITE } from "./colors";
import { CreateControls, TrimControls } from "./CreateControls";
import { CreateStage } from "./CreateStage";
import { explainError } from "./errors";
import type { CreateSeed } from "./hostHandoff";
import { LayerEditor } from "./LayerEditor";
import { type OverlayLayer, overlayDataUrl } from "./overlay";
import { PackPicker } from "./PackPicker";
import { RecipientPicker } from "./RecipientPicker";
import { useStickerDelivery } from "./useStickerDelivery";
import { useStickerJob } from "./useStickerJob";

const DEFAULT_OPTIONS: EditOptions = {
  fit: "contain",
  zoom: 1,
  panX: 0,
  panY: 0,
  rotate: 0,
  background: "transparent",
  removeBackground: null,
  trim: null,
  sound: false,
};

interface CreateViewProps {
  capabilities: Capabilities | null;
  capsError: string | null;
  onRetryCaps: () => void;
  incoming: CreateSeed | null;
  onConsumedIncoming: () => void;
  isConnected: boolean;
  onGoLibrary: () => void;
  onCreated: () => void;
}

function kindLabel(
  t: (
    key: "stickerKindImage" | "stickerKindGif" | "stickerKindVideo" | "stickerKindWebp",
  ) => string,
  kind: string,
) {
  if (kind === "gif") return t("stickerKindGif");
  if (kind === "video") return t("stickerKindVideo");
  if (kind === "webp") return t("stickerKindWebp");
  return t("stickerKindImage");
}

export const CreateView: React.FC<CreateViewProps> = ({
  capabilities,
  capsError,
  onRetryCaps,
  incoming,
  onConsumedIncoming,
  isConnected,
  onGoLibrary,
  onCreated,
}) => {
  const { t } = useI18n();
  const { toast } = useToast();
  const { deliverToUser, sendToChat } = useStickerDelivery();
  const job = useStickerJob();
  const [upload, setUpload] = useState<StickerUpload | null>(null);
  const [mediaUrl, setMediaUrl] = useState<string | null>(null);
  const [source, setSource] = useState<StickerJobSource>("PANEL_UPLOAD");
  const [uploading, setUploading] = useState(false);
  const [over, setOver] = useState(false);
  const [options, setOptions] = useState<EditOptions>(DEFAULT_OPTIONS);
  const [layers, setLayers] = useState<OverlayLayer[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [packId, setPackId] = useState("");
  const [packs, setPacks] = useState<Pack[]>([]);
  const [sendOpen, setSendOpen] = useState(false);
  const [packOpen, setPackOpen] = useState(false);
  const urlRef = useRef<string | null>(null);
  const consumed = useRef<CreateSeed | null>(null);
  const beginRef = useRef<
    (
      blob: Blob,
      fileName: string,
      nextSource: StickerJobSource,
      token?: string,
      existingId?: string,
    ) => Promise<void>
  >(async () => {});

  useEffect(() => {
    api
      .getPacks()
      .then((res) => setPacks(res.packs))
      .catch(() => {});
    return () => {
      if (urlRef.current) URL.revokeObjectURL(urlRef.current);
    };
  }, []);

  const replaceUrl = (blob: Blob) => {
    if (urlRef.current) URL.revokeObjectURL(urlRef.current);
    const url = URL.createObjectURL(blob);
    urlRef.current = url;
    setMediaUrl(url);
  };

  const beginUpload = async (
    blob: Blob,
    fileName: string,
    nextSource: StickerJobSource,
    token?: string,
    existingId?: string,
  ) => {
    if (!capabilities?.webp) return;
    const file = blob instanceof File ? blob : new File([blob], fileName, { type: blob.type });
    const blocked = await uploadBlockReason(file, capabilities.limits);
    if (blocked) {
      toast(t(blocked), "error");
      return;
    }
    setUploading(true);
    setSource(nextSource);
    try {
      const result = token
        ? await uploadHostSource(token, fileName, capabilities.limits.uploadBytes)
        : existingId
          ? await api.uploadExistingStickerSource(existingId)
          : await api.uploadStickerSource(file, fileName);
      replaceUrl(file);
      setUpload(result);
      setOptions(DEFAULT_OPTIONS);
      toast(t("uploadReady"), "success");
    } catch (err) {
      toast(explainError(t, err), "error");
    } finally {
      setUploading(false);
    }
  };
  beginRef.current = beginUpload;

  useEffect(() => {
    if (!incoming || !capabilities || incoming === consumed.current) return;
    consumed.current = incoming;
    onConsumedIncoming();
    void Promise.resolve(incoming.blob)
      .then((blob) =>
        beginRef.current(blob, incoming.name, incoming.source, incoming.token, incoming.existingId),
      )
      .catch((err) => toast(explainError(t, err), "error"));
  }, [incoming, capabilities, onConsumedIncoming]);

  const reset = () => {
    job.reset();
    setUpload(null);
    setName("");
    setPackId("");
    setLayers([]);
    setSelectedId(null);
    setOptions(DEFAULT_OPTIONS);
    setSource("PANEL_UPLOAD");
    if (urlRef.current) URL.revokeObjectURL(urlRef.current);
    urlRef.current = null;
    setMediaUrl(null);
    consumed.current = null;
  };

  const creating = job.running && job.job?.state !== "done" && job.job?.state !== "failed";
  const leaveGuard = useLeaveGuard({
    active: creating,
    onLeave: async () => {
      await job.cancel({ keepalive: true });
      reset();
    },
    onUnloadLeave: () => {
      job.cancelOnUnload();
    },
  });

  const payload = () => {
    if (!upload) return null;
    const trimmed = name.trim();
    if ([...trimmed].length > STICKER_NAME_MAX) {
      toast(t("stickerNameTooLong"), "warning");
      return null;
    }
    const overlay = overlayDataUrl(layers);
    return {
      uploadId: upload.uploadId,
      options,
      ...(overlay ? { overlay } : {}),
      ...(trimmed ? { name: trimmed } : {}),
      ...(packId ? { packId } : {}),
      source,
    };
  };

  const create = () => {
    const body = payload();
    if (!body) return;
    window.scrollTo(0, 0);
    void job.start(body);
  };

  if (capsError) {
    return (
      <EmptyState
        kind="error"
        description={capsError}
        action={<Button onClick={onRetryCaps}>{t("retryLoad")}</Button>}
      />
    );
  }
  if (!capabilities) return <LoadingState text={t("loading")} />;
  if (!capabilities.webp) {
    return <Callout tone="warn">{t("stickerErr_ENCODER_MISSING")}</Callout>;
  }

  const done = job.job?.state === "done" ? job.job.sticker : null;
  if (done) {
    return (
      <div className="mx-auto flex max-w-lg flex-col gap-4">
        <div
          className={`aspect-square overflow-hidden rounded-2xl border border-line ${checkerboard.canvas}`}
        >
          <img
            src={done.url}
            alt={done.name || t("stickerPreview")}
            className="w-full h-full object-contain"
          />
        </div>
        {job.job?.created === false && <p className="text-sm text-ok">{t("alreadyInLibrary")}</p>}
        {job.job?.qualityReduced && <p className="text-sm text-warn">{t("qualityReduced")}</p>}
        {job.job?.created !== false && <p className="text-sm text-ok">{t("stickerCreated")}</p>}
        {done.hasAudio && done.audioUrl && (
          // biome-ignore lint/a11y/useMediaCaption: a sticker's sound may be a non-speech clip
          <audio
            key={done.audioUrl}
            controls
            preload="none"
            src={done.audioUrl}
            aria-label={t("stickerSound")}
            className="w-full"
          />
        )}
        <div className="flex items-center gap-2">
          <Button
            className="h-auto min-w-0 flex-1 whitespace-normal py-2"
            disabled={!isConnected}
            title={isConnected ? undefined : t("notConnectedHint")}
            onClick={() => setSendOpen(true)}
          >
            {t("sendViaWhatsapp")}
          </Button>
          <IconButton
            label={t("downloadWebp")}
            icon={<Download size={18} />}
            onClick={() => {
              void deliverToUser(saveOne(done, "webp"), [done.id], onCreated);
            }}
          />
          <IconButton
            label={t("shareSticker")}
            icon={<Share2 size={18} />}
            onClick={() => {
              void deliverToUser(shareOne(done, "webp"), [done.id], onCreated);
            }}
          />
        </div>
        {!isConnected && <p className="text-xs text-muted">{t("notConnectedHint")}</p>}
        <div className="flex items-center gap-2">
          <Button
            variant="primary"
            className="h-auto min-w-0 flex-1 whitespace-normal py-2"
            onClick={reset}
          >
            {t("createAnother")}
          </Button>
          <OverflowMenu label={t("moreActions")}>
            <MenuItem onSelect={() => setPackOpen(true)}>{t("addToPack")}</MenuItem>
            <MenuItem onSelect={onGoLibrary}>{t("goToLibrary")}</MenuItem>
            <MenuItem
              onSelect={() => {
                if (done.animated) toast(t("firstFrameHint"), "info");
                void deliverToUser(saveOne(done, "png"), [done.id], onCreated);
              }}
            >
              {t("downloadPng")}
            </MenuItem>
            {done.animated && (
              <MenuItem
                disabled={!capabilities.gif}
                title={t("gifOnlyAnimated")}
                onSelect={() => {
                  void deliverToUser(saveOne(done, "gif"), [done.id], onCreated);
                }}
              >
                {t("downloadGif")}
              </MenuItem>
            )}
          </OverflowMenu>
        </div>
        <RecipientPicker
          open={sendOpen}
          busy={false}
          onClose={() => setSendOpen(false)}
          onPick={(jid) => {
            void sendToChat([done.id], jid, {
              onSent: () => {
                setSendOpen(false);
                onCreated();
              },
            });
          }}
        />
        <PackPicker
          open={packOpen}
          title={t("addToPack")}
          packs={packs}
          onClose={() => setPackOpen(false)}
          onCreated={(pack) => setPacks((prev) => [...prev, pack])}
          onPick={(id) => {
            void api
              .bulkStickers({ action: "addToPack", ids: [done.id], packId: id })
              .then(() => {
                toast(t("addedToPack"), "success");
                setPackOpen(false);
                onCreated();
              })
              .catch((err) => toast(explainError(t, err), "error"));
          }}
        />
      </div>
    );
  }

  const failed = job.submitError || job.job?.state === "failed";

  return (
    <div className="grid grid-cols-1 lg:grid-cols-[minmax(0,1fr)_320px] gap-4">
      <div className="flex flex-col gap-3">
        {!upload && (
          <label
            className={`flex flex-col items-center justify-center gap-2 min-h-64 rounded-2xl border border-dashed ${over ? "border-brand-blue bg-brand-blue/10" : "border-line bg-panel"} p-6 cursor-pointer`}
            onClick={(event) => {
              if (!canPickHostSource()) return;
              event.preventDefault();
              void pickHostSource()
                .then(async (picked) => {
                  if (!picked) return;
                  const response = await fetch(picked.url);
                  if (!response.ok) throw new Error("source unavailable");
                  await beginUpload(
                    await response.blob(),
                    picked.name,
                    "PANEL_UPLOAD",
                    picked.token,
                  );
                })
                .catch((err) => toast(explainError(t, err), "error"));
            }}
            onDragOver={(event) => {
              event.preventDefault();
              setOver(true);
            }}
            onDragLeave={() => setOver(false)}
            onDrop={(event) => {
              event.preventDefault();
              setOver(false);
              if (canPickHostSource()) return;
              const file = event.dataTransfer.files[0];
              if (file) void beginUpload(file, file.name, "PANEL_UPLOAD");
            }}
          >
            <Upload size={28} className="text-muted" />
            <span className="text-sm font-bold text-text-main">{t("stickerDrag")}</span>
            <span className="text-xs text-muted">{t("uploadHint")}</span>
            <FileInput
              accept="image/*,video/*,.webp,.gif"
              disabled={canPickHostSource()}
              onFiles={(files) => {
                const file = files[0];
                if (file) void beginUpload(file, file.name, "PANEL_UPLOAD");
              }}
            />
          </label>
        )}
        {uploading && <LoadingState text={t("loading")} />}
        {upload && mediaUrl && (
          <>
            <p className="text-xs text-muted">
              {fill(t("stickerUploadInfo"), {
                kind: kindLabel(t, upload.kind),
                size: Math.max(1, Math.round(upload.size / 1024)),
              })}
            </p>
            <CreateStage
              mediaUrl={mediaUrl}
              kind={upload.kind}
              width={upload.width}
              height={upload.height}
              options={options}
              layers={layers}
              selectedId={selectedId}
              label={t("previewStage")}
              onPan={(panX, panY) => setOptions((prev) => ({ ...prev, panX, panY }))}
              onSelect={setSelectedId}
              onMoveLayer={(id, x, y) =>
                setLayers((prev) =>
                  prev.map((layer) => (layer.id === id ? { ...layer, x, y } : layer)),
                )
              }
            />
            <TrimControls
              options={options}
              onChange={(patch) => setOptions((prev) => ({ ...prev, ...patch }))}
              kind={upload.kind}
              durationMs={upload.durationMs}
              limits={capabilities.limits}
              animatedOk={capabilities.animated}
            />
          </>
        )}
        {failed && (
          <Callout
            tone="danger"
            action={
              <div className="flex flex-wrap gap-2">
                <Button onClick={create}>{t("tryAgain")}</Button>
                <Button variant="ghost" onClick={reset}>
                  {t("clearLbl")}
                </Button>
              </div>
            }
          >
            {job.submitError
              ? explainError(t, job.submitError)
              : stickerErrorMessage(t, job.job?.error?.code)}
          </Callout>
        )}
      </div>

      <div className="flex flex-col gap-4">
        {upload && (
          <CreateControls
            options={options}
            onChange={(patch) => setOptions((prev) => ({ ...prev, ...patch }))}
            canRemoveBackground={capabilities.backgroundRemoval.includes("plain")}
            name={name}
            onName={setName}
            packId={packId}
            onPack={setPackId}
            packs={packs}
          />
        )}
        {upload && (
          <LayerEditor
            layers={layers}
            selectedId={selectedId}
            onSelect={setSelectedId}
            onChange={(id, patch) =>
              setLayers((prev) =>
                prev.map((layer) => (layer.id === id ? { ...layer, ...patch } : layer)),
              )
            }
            onDelete={(id) => {
              setLayers((prev) => prev.filter((layer) => layer.id !== id));
              setSelectedId((current) => (current === id ? null : current));
            }}
            onAddText={() => {
              const id = crypto.randomUUID();
              setLayers((prev) => [
                ...prev,
                {
                  id,
                  text: t("textPlaceholder"),
                  x: 256,
                  y: 256,
                  fontSize: 64,
                  color: LAYER_COLOR_WHITE,
                  align: "center",
                  rotate: 0,
                  outline: true,
                  background: false,
                },
              ]);
              setSelectedId(id);
            }}
            onAddEmoji={(emoji) => {
              const id = crypto.randomUUID();
              setLayers((prev) => [
                ...prev,
                {
                  id,
                  text: emoji,
                  x: 256,
                  y: 240,
                  fontSize: 96,
                  color: LAYER_COLOR_WHITE,
                  align: "center",
                  rotate: 0,
                  outline: false,
                  background: false,
                },
              ]);
              setSelectedId(id);
            }}
          />
        )}
        <div className="flex flex-wrap gap-2">
          <Button
            variant="primary"
            disabled={!upload || job.running || uploading}
            onClick={create}
            icon={<Plus size={16} />}
          >
            {t("createBtn")}
          </Button>
          {upload && (
            <Button onClick={reset} disabled={job.running}>
              {t("clearLbl")}
            </Button>
          )}
        </div>
      </div>
      <LoadingOverlay
        open={creating}
        title={t("creatingSticker")}
        stage={jobStageMessage(t, job.job?.state === "queued" ? "queued" : job.job?.stage)}
        progress={job.job?.progress ?? 0}
        paused={leaveGuard.confirmOpen}
        cancelLabel={t("cancel")}
        onCancel={leaveGuard.requestLeave}
      />
      <ConfirmDialog
        isOpen={leaveGuard.confirmOpen}
        onClose={leaveGuard.stay}
        onConfirm={leaveGuard.confirmLeave}
        title={t("leaveJobTitle")}
        description={t("leaveJobBody")}
        cancelLabel={t("leaveJobStay")}
        confirmLabel={t("leaveJobConfirm")}
        variant="danger"
        loading={leaveGuard.leaving}
        overlayClassName="z-[65]"
      />
    </div>
  );
};
