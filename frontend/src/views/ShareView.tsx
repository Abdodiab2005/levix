import {
  Calendar,
  File,
  Files,
  FileText,
  Film,
  Image as ImageIcon,
  Music,
  Radio,
  Send,
  Share2,
  Sticker,
  X,
} from "lucide-react";
import type React from "react";
import { useEffect, useState } from "react";
import { api } from "../api/client";
import { type Recipient, RecipientPicker } from "../components/RecipientPicker";
import type { ViewTab } from "../components/Sidebar";
import { useToast } from "../components/Toasts";
import {
  Badge,
  Button,
  Callout,
  EmptyState,
  Field,
  IconButton,
  ListRow,
  PageHeader,
  Section,
  Textarea,
  UserText,
} from "../components/ui";
import { useI18n } from "../context/I18nContext";
import type { MessageKey } from "../i18n/translations";
import { formatByteSize } from "../utils/byteSize";
import { fill } from "../utils/fill";
import { type HostSource, uploadHostForm } from "../utils/hostBridge";
import {
  classifyShareItem,
  SHARE_MAX_FILE_BYTES,
  SHARE_PDF_DEFAULT_LIMITS,
  type ShareKind,
  visibleShareActions,
} from "../utils/shareActions";
import {
  claimPendingShare,
  clearActiveShare,
  setPdfShareDraft,
  setScheduleShareDraft,
} from "../utils/shareHandoff";
import { userErrorMessage } from "../utils/userError";
import { queueHostStickerCreate } from "./stickers/hostHandoff";

interface ShareViewProps {
  isConnected: boolean;
  consentRequired: boolean;
  sessionLoaded: boolean;
  onNavigate: (view: ViewTab) => void;
}

const KIND_LABELS: Record<ShareKind, MessageKey> = {
  image: "mediaKindImage",
  video: "mediaKindVideo",
  audio: "mediaKindAudio",
  pdf: "shareKindPdf",
  document: "mediaKindDocument",
};

function ItemLeading({ item, kind }: { item: HostSource; kind: ShareKind }) {
  if (kind === "image") {
    return (
      <img
        src={item.url}
        alt=""
        className="size-10 shrink-0 rounded-xl border border-line object-cover"
      />
    );
  }
  const Icon =
    kind === "video"
      ? Film
      : kind === "audio"
        ? Music
        : kind === "pdf"
          ? FileText
          : kind === "document"
            ? File
            : ImageIcon;
  return (
    <span
      className="flex size-10 shrink-0 items-center justify-center rounded-xl bg-bg-soft text-brand-cyan"
      aria-hidden
    >
      <Icon size={18} />
    </span>
  );
}

export const ShareView: React.FC<ShareViewProps> = ({
  isConnected,
  consentRequired,
  sessionLoaded,
  onNavigate,
}) => {
  const { t } = useI18n();
  const { toast } = useToast();
  const [items, setItems] = useState<HostSource[]>([]);
  const [text, setText] = useState("");
  const [pickingRecipient, setPickingRecipient] = useState(false);
  const [sending, setSending] = useState(false);
  const [pdfLimits, setPdfLimits] = useState(SHARE_PDF_DEFAULT_LIMITS);

  useEffect(() => {
    if (!sessionLoaded || consentRequired) return;
    let active = true;
    api
      .get<{ ok?: boolean; each?: number; total?: number }>("/pdf/limits")
      .then((res) => {
        const each = Number(res?.each);
        const total = Number(res?.total);
        if (active && res?.ok && each > 0 && total > 0) {
          setPdfLimits({ ...SHARE_PDF_DEFAULT_LIMITS, each, total });
        }
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [sessionLoaded, consentRequired]);

  useEffect(() => {
    if (!sessionLoaded || consentRequired) return;
    const apply = () => {
      const pending = claimPendingShare();
      if (!pending) return;
      setItems(pending.items);
      setText(pending.text || "");
    };
    apply();
    const onVisible = () => {
      if (document.visibilityState === "visible") apply();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => document.removeEventListener("visibilitychange", onVisible);
  }, [sessionLoaded, consentRequired]);

  const trimmedText = text.trim();
  const actions = visibleShareActions(items, trimmedText, pdfLimits);
  const hasPayload = items.length > 0 || trimmedText.length > 0;

  const handleClear = () => {
    clearActiveShare();
    setItems([]);
    setText("");
  };

  const removeItem = (index: number) => {
    const next = items.filter((_, idx) => idx !== index);
    setItems(next);
    if (next.length === 0 && !trimmedText) clearActiveShare();
  };

  const handleSendToRecipient = async (jid: string, recipient?: Recipient) => {
    if (sending || !isConnected || !hasPayload) return;
    setSending(true);
    const targetName =
      recipient?.type === "contact"
        ? recipient.savedName || (recipient.nameSource === "push" ? recipient.pushName : null)
        : null;
    try {
      if (items.length === 0) {
        await api.post("/share/send", {
          targetJid: jid,
          message: trimmedText,
          ...(targetName ? { targetName } : {}),
        });
      } else {
        for (let i = 0; i < items.length; i++) {
          const payload: Record<string, string> = { targetJid: jid };
          if (i === 0 && trimmedText) payload.message = trimmedText;
          if (targetName) payload.targetName = targetName;
          try {
            await uploadHostForm(
              "/dashboard/api/share/send",
              payload,
              items[i].token,
              SHARE_MAX_FILE_BYTES + 1024 * 1024,
            );
          } catch (err) {
            // Keep unsent items in place so the operator can retry without duplicating sent ones.
            setItems(items.slice(i));
            throw err;
          }
        }
      }
      setPickingRecipient(false);
      handleClear();
      toast(t("shareSentSuccess"), "success");
    } catch (err) {
      toast(userErrorMessage(t, err, "shareSendFailed"), "error");
    } finally {
      setSending(false);
    }
  };

  const handleSchedule = () => {
    setScheduleShareDraft({
      file: items.length === 1 ? items[0] : null,
      text: trimmedText,
      toStatus: false,
    });
    handleClear();
    onNavigate("schedules");
  };

  const handlePostStatus = () => {
    if (items.length !== 1) return;
    const single = items[0];
    setScheduleShareDraft({
      file: single,
      text: single.mime.startsWith("audio/") ? "" : trimmedText,
      toStatus: true,
    });
    handleClear();
    onNavigate("schedules");
  };

  const handleMakeSticker = () => {
    if (items.length !== 1) return;
    queueHostStickerCreate(items[0]);
    handleClear();
    onNavigate("stickers");
  };

  const handleMergePdfs = () => {
    if (items.length < 2) return;
    setPdfShareDraft(items);
    handleClear();
    onNavigate("pdf");
  };

  if (!hasPayload) {
    return (
      <div className="flex flex-col gap-4">
        <PageHeader
          icon={<Share2 size={22} />}
          title={t("shareTitle")}
          description={t("shareIntro")}
        />
        <EmptyState
          kind="empty"
          title={t("shareEmptyTitle")}
          description={t("shareEmptyBody")}
          action={
            <Button variant="secondary" onClick={() => onNavigate("overview")}>
              {t("overview")}
            </Button>
          }
        />
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-5">
      <PageHeader
        icon={<Share2 size={22} />}
        title={t("shareTitle")}
        description={t("shareIntro")}
        actions={
          <Button variant="ghost" disabled={sending} onClick={handleClear}>
            {t("shareClear")}
          </Button>
        }
      />

      {!isConnected && (
        <Callout
          tone="warn"
          title={t("schedulesDisconnectedTitle")}
          action={
            <Button variant="secondary" size="sm" onClick={() => onNavigate("connection")}>
              {t("schedulesGoToConnection")}
            </Button>
          }
        >
          {t("shareDisconnectedBody")}
        </Callout>
      )}

      <Section title={t("shareItemsHeading")}>
        {items.length > 0 && (
          <ul className="m-0 flex list-none flex-col gap-2 p-0">
            {items.map((item, index) => {
              const kind = classifyShareItem(item.mime, item.name);
              return (
                <ListRow
                  key={item.token}
                  as="li"
                  variant="raised"
                  leading={<ItemLeading item={item} kind={kind} />}
                  title={<UserText lines={2}>{item.name}</UserText>}
                  meta={
                    <span className="inline-flex flex-wrap items-center gap-2">
                      <Badge tone="info">{t(KIND_LABELS[kind])}</Badge>
                      <span>{formatByteSize(item.size, t)}</span>
                    </span>
                  }
                  trailing={
                    items.length > 1 ? (
                      <IconButton
                        label={fill(t("shareRemoveItem"), { name: item.name })}
                        variant="ghost"
                        disabled={sending}
                        icon={<X size={16} />}
                        onClick={() => removeItem(index)}
                      />
                    ) : undefined
                  }
                />
              );
            })}
          </ul>
        )}

        {(items.length === 0 || text.length > 0) && (
          <Field
            label={items.length > 0 ? t("shareCaptionLabel") : t("shareTextLabel")}
            htmlFor="share-text-input"
          >
            <Textarea
              id="share-text-input"
              rows={items.length > 0 ? 2 : 4}
              value={text}
              disabled={sending}
              onChange={(event) => setText(event.target.value)}
            />
          </Field>
        )}
      </Section>

      <Section divided title={t("shareActionsHeading")}>
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
          {actions.includes("sendNow") && (
            <Button
              variant="primary"
              icon={<Send size={18} />}
              disabled={sending || !isConnected}
              loading={sending}
              onClick={() => setPickingRecipient(true)}
            >
              {t("shareActionSendNow")}
            </Button>
          )}
          {actions.includes("schedule") && (
            <Button
              variant="secondary"
              icon={<Calendar size={18} />}
              disabled={sending}
              onClick={handleSchedule}
            >
              {t("shareActionSchedule")}
            </Button>
          )}
          {actions.includes("postStatus") && (
            <Button
              variant="secondary"
              icon={<Radio size={18} />}
              disabled={sending}
              onClick={handlePostStatus}
            >
              {t("shareActionPostStatus")}
            </Button>
          )}
          {actions.includes("makeSticker") && (
            <Button
              variant="secondary"
              icon={<Sticker size={18} />}
              disabled={sending}
              onClick={handleMakeSticker}
            >
              {t("shareActionMakeSticker")}
            </Button>
          )}
          {actions.includes("mergePdfs") && (
            <Button
              variant="secondary"
              icon={<Files size={18} />}
              disabled={sending}
              onClick={handleMergePdfs}
            >
              {t("shareActionMergePdfs")}
            </Button>
          )}
        </div>
      </Section>

      <RecipientPicker
        open={pickingRecipient && isConnected}
        busy={sending}
        title={t("shareSendNowTitle")}
        onClose={() => {
          if (!sending) setPickingRecipient(false);
        }}
        onPick={(jid, item) => {
          void handleSendToRecipient(jid, item);
        }}
      />
    </div>
  );
};
