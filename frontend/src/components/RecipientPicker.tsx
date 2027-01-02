import { User, Users } from "lucide-react";
import type React from "react";
import { useEffect, useMemo, useState } from "react";
import { ApiError, api } from "../api/client";
import { useI18n } from "../context/I18nContext";
import type { MessageKey } from "../i18n/translations";
import type { DashboardRecipient } from "../types";
import { fill } from "../utils/fill";
import {
  bidiRuns,
  labelRecipients,
  type RecipientParts,
  recipientMatches,
} from "../utils/recipientLabel";
import { explainError, stickerErrorKey } from "../utils/stickerErrors";
import { userErrorMessage } from "../utils/userError";
import {
  Button,
  Dialog,
  EmptyState,
  Input,
  ListRow,
  LoadingState,
  StatusText,
  UserText,
} from "./ui";

export type Recipient = DashboardRecipient;

interface RecipientPickerProps {
  open: boolean;
  busy?: boolean;
  onClose: () => void;
  onPick: (jid: string, item?: Recipient, displayTitle?: string) => void;
  /** Defaults to the sticker "send via WhatsApp" title. */
  title?: string;
  /** Stickers offer groups. Auto-delete passes false and keeps contacts only. */
  includeGroups?: boolean;
  /** Notes pass false to keep groups only. */
  includeContacts?: boolean;
  /** Already chosen ids stay visible and are not offered again unless multiSelect is true. */
  selectedIds?: readonly string[];
  /** When true, selected items stay clickable so the operator can toggle them off. */
  multiSelect?: boolean;
  onToggle?: (jid: string, item?: Recipient, displayTitle?: string) => void;
  emptyText?: string;
}

export function BidiText({ text, className }: { text: string; className?: string }) {
  const runs = bidiRuns(text);
  return (
    <span dir="auto" className={className}>
      {runs.map((run) =>
        run.ltr ? (
          <bdi key={`ltr:${run.text}`} dir="ltr">
            {run.text}
          </bdi>
        ) : (
          <span key={`txt:${run.text}`}>{run.text}</span>
        ),
      )}
    </span>
  );
}

function KindIcon({ kind }: { kind: RecipientParts["kind"] }) {
  const Icon = kind === "group" ? Users : User;
  const tone = kind === "group" ? "bg-brand-blue/10 text-brand-cyan" : "bg-ok/10 text-ok";
  return (
    <span
      className={`flex size-10 shrink-0 items-center justify-center rounded-xl ${tone}`}
      aria-hidden
    >
      <Icon size={18} />
    </span>
  );
}

export const RecipientPicker: React.FC<RecipientPickerProps> = ({
  open,
  busy = false,
  onClose,
  onPick,
  title,
  includeGroups = true,
  includeContacts = true,
  selectedIds,
  multiSelect = false,
  onToggle,
  emptyText,
}) => {
  const { t, language } = useI18n();
  const [items, setItems] = useState<Recipient[]>([]);
  const [query, setQuery] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    setLoading(true);
    setError(null);
    api
      .getRecipients()
      .then((res) => {
        if (!cancelled) setItems(res.recipients);
      })
      .catch((err) => {
        if (cancelled) return;
        if (err instanceof ApiError && stickerErrorKey(err.code)) {
          setError(explainError(t, err));
        } else {
          setError(userErrorMessage(t, err, "recipientsLoadFailed"));
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [open, t]);

  const shown = useMemo(() => {
    const pool = items.filter((item) => {
      if (!includeGroups && item.type === "group") return false;
      if (!includeContacts && item.type === "contact") return false;
      return true;
    });
    const needle = query.trim();
    if (!needle) return pool;
    return pool.filter((item) => recipientMatches(item, needle));
  }, [includeGroups, includeContacts, items, query]);

  const parts = useMemo(
    () => labelRecipients(shown, (key) => t(key as MessageKey), language),
    [shown, language, t],
  );

  return (
    <Dialog
      isOpen={open}
      onClose={onClose}
      title={title ?? t("sendViaWhatsapp")}
      footer={
        <Button onClick={onClose} disabled={busy}>
          {t("cancel")}
        </Button>
      }
    >
      <div className="flex flex-col gap-3">
        <Input
          type="search"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder={t("searchRecipients")}
          aria-label={t("searchRecipients")}
        />
        {loading && <LoadingState text={t("loading")} />}
        {error && <StatusText>{error}</StatusText>}
        {!loading && !error && shown.length === 0 && (
          <EmptyState text={emptyText ?? t("noRecipients")} />
        )}
        {!loading && !error && shown.length > 0 && (
          <p className="text-xs text-muted" aria-live="polite">
            {fill(t("recipientResultCount"), { count: shown.length })}
          </p>
        )}
        <ul className="m-0 flex max-h-72 list-none flex-col overflow-y-auto p-1">
          {shown.map((item, index) => {
            const row = parts[index];
            const selected = selectedIds?.includes(item.id) ?? false;
            return (
              <ListRow
                as="li"
                key={item.id}
                leading={<KindIcon kind={row.kind} />}
                titleLines={1}
                title={
                  <>
                    <UserText lines={1} className="block">
                      {row.title}
                    </UserText>
                    {selected && <span className="sr-only">{t("contactAdded")}</span>}
                  </>
                }
                meta={
                  row.subtitle ? (
                    <BidiText text={row.subtitle} className="block truncate text-xs" />
                  ) : undefined
                }
                selected={selected}
                disabled={busy || (selected && !multiSelect)}
                onClick={() => {
                  if (selected && multiSelect && onToggle) {
                    onToggle(item.id, item, row.title);
                    return;
                  }
                  onPick(item.id, item, row.title);
                }}
              />
            );
          })}
        </ul>
        {busy && <p className="text-xs text-muted">{t("sending")}</p>}
      </div>
    </Dialog>
  );
};
