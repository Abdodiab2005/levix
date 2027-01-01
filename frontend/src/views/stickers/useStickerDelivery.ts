import { api } from "../../api/client";
import { useToast } from "../../components/Toasts";
import { useI18n } from "../../context/I18nContext";
import { fill } from "../../utils/fill";
import { markUsed } from "../../utils/stickerDelivery";
import type { Delivered } from "../../utils/stickerFiles";
import { explainError } from "./errors";

/** Shared download/share confirmation and send-to-chat delivery for sticker screens. */
export function useStickerDelivery() {
  const { t } = useI18n();
  const { toast } = useToast();

  const announceDelivered = (result: Delivered): boolean => {
    if (!result.ok) return false;
    if (result.via === "host") toast(fill(t("stickerShareSaved"), { dir: result.dir }), "success");
    else if (result.via === "share") toast(t("shareDone"), "success");
    else toast(t("downloaded"), "success");
    return true;
  };

  const completeDelivery = async (
    result: Delivered,
    ids: string[],
    onDone?: () => void,
  ): Promise<boolean> => {
    if (!announceDelivered(result)) return false;
    await markUsed(ids);
    onDone?.();
    return true;
  };

  const deliverToUser = async (
    work: Promise<Delivered>,
    ids: string[],
    onDone?: () => void,
  ): Promise<boolean> => {
    try {
      return await completeDelivery(await work, ids, onDone);
    } catch (err) {
      toast(explainError(t, err), "error");
      return false;
    }
  };

  const sendToChat = async (
    ids: string[],
    jid: string,
    options: { plural?: boolean; onSent?: () => void } = {},
  ): Promise<boolean> => {
    try {
      const res = await api.sendStickers({ ids, jid });
      if (res.sent > 0) {
        toast(options.plural ? t("stickersSent") : t("stickerSent"), "success");
        options.onSent?.();
        return true;
      }
      toast(t("stickerErr_NOT_CONNECTED"), "error");
      return false;
    } catch (err) {
      toast(explainError(t, err), "error");
      return false;
    }
  };

  return { announceDelivered, completeDelivery, deliverToUser, sendToChat };
}
