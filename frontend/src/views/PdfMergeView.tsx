import { ArrowDown, ArrowUp, Download, Files, Plus, Send, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { ApiError, api } from "../api/client";
import { RecipientPicker } from "../components/RecipientPicker";
import { useToast } from "../components/Toasts";
import {
  Button,
  Callout,
  CodeText,
  ConfirmDialog,
  EmptyState,
  Field,
  FileInput,
  IconButton,
  Input,
  ListRow,
  PageHeader,
  Section,
  UserText,
} from "../components/ui";
import { useI18n } from "../context/I18nContext";
import { intlLocale } from "../i18n/locale";
import type { MessageKey } from "../i18n/translations";
import { formatByteSize } from "../utils/byteSize";
import { fill } from "../utils/fill";
import { type HostSource, hasHostBridge, pickHostFile, uploadHostForm } from "../utils/hostBridge";
import { consumePdfShareDraft } from "../utils/shareHandoff";
import { formatPhone } from "../utils/recipientLabel";
import { deliverHost, saveBlob } from "../utils/stickerFiles";

type Document = File | HostSource;
type Pdf = { name: string; size: number };
type Result = Pdf & { artifact: string };
type Approval = Pdf & { approval: string; target: string; expires: number; label?: string };
type Action = "pick" | "merge" | "download" | "prepare" | "send";
const MiB = 1024 * 1024;
const failureKeys: Record<Action, MessageKey> = {
  pick: "attachmentError",
  merge: "pdfMergeFailed",
  download: "pdfDownloadFailed",
  prepare: "pdfPrepareFailed",
  send: "pdfSendFailed",
};

function errorKey(error: unknown, action: Action): MessageKey {
  const err = error instanceof ApiError ? error : null;
  switch (err?.data?.error ?? err?.code) {
    case "LIMIT_EXCEEDED":
    case "TOO_LARGE":
      return "pdfTooLarge";
    case "INVALID_INPUT":
      return action === "merge" ? "pdfInvalid" : failureKeys[action];
    case "UNAVAILABLE":
      return action === "prepare" || action === "send" ? "notConnectedHint" : failureKeys[action];
    case "EXPIRED":
      return "pdfExpired";
    case "DENIED":
      return "pdfDenied";
    case "BUSY":
      return "pdfBusy";
    case "UNCERTAIN":
      return "pdfUncertain";
    case "FAILED":
      return failureKeys[action];
  }
  if (err?.status === 413) return "pdfTooLarge";
  // A dropped connection after confirmation may already have delivered the document.
  return action === "send" ? "pdfUncertain" : failureKeys[action];
}

export function PdfMergeView({ isConnected }: { isConnected: boolean }) {
  const { t, language } = useI18n();
  const { toast } = useToast();
  const picker = useRef<HTMLInputElement>(null);
  const [files, setFiles] = useState<Document[]>([]);
  const [result, setResult] = useState<Result | null>(null);
  const [phone, setPhone] = useState("");
  const [choosing, setChoosing] = useState(false);
  const [approval, setApproval] = useState<Approval | null>(null);
  const [action, setAction] = useState<Action | null>(null);
  const [error, setError] = useState<MessageKey | null>(null);
  const android = hasHostBridge();
  const [limits, setLimits] = useState(() =>
    android ? { count: 8, each: 8, total: 12 } : { count: 20, each: 20, total: 40 },
  );
  const [limitsReady, setLimitsReady] = useState(false);
  const busy = action !== null;
  const hint = fill(t("pdfLimits"), limits);

  useEffect(() => {
    let active = true;
    api
      .get<{ ok?: boolean; count?: number; each?: number; total?: number }>("/pdf/limits")
      .then((res) => {
        if (!active || !res?.ok) return;
        const each = Number(res.each);
        const total = Number(res.total);
        const count = Number(res.count);
        if (Number.isFinite(each) && Number.isFinite(total) && each > 0 && total > 0) {
          setLimits((prev) => ({
            count: android ? prev.count : Number.isFinite(count) && count > 0 ? count : prev.count,
            each,
            total,
          }));
        }
      })
      .catch(() => {})
      .finally(() => {
        if (active) setLimitsReady(true);
      });
    return () => {
      active = false;
    };
  }, [android]);

  // The shared files are checked against the saved limit, so they wait for it.
  useEffect(() => {
    if (!limitsReady) return;
    const draft = consumePdfShareDraft();
    if (draft?.length) append(draft);
  }, [limitsReady]);

  useEffect(() => {
    if (!approval || action === "send") return;
    if (!isConnected) {
      setApproval(null);
      setError("notConnectedHint");
      return;
    }
    const timer = window.setTimeout(
      () => {
        setApproval(null);
        setError("pdfExpired");
      },
      Math.max(0, approval.expires - Date.now()),
    );
    return () => window.clearTimeout(timer);
  }, [approval, action, isConnected]);

  async function run(next: Action, work: () => Promise<void>) {
    if (busy) return;
    setError(null);
    setAction(next);
    try {
      await work();
    } catch (err) {
      setError(errorKey(err, next));
    } finally {
      setAction(null);
    }
  }

  function update(next: Document[]) {
    setFiles(next);
    setError(null);
    setResult(null);
    setApproval(null);
    setPhone("");
  }

  function append(selected: Document[]) {
    if (!selected.length) return;
    const next = [...files, ...selected];
    if (
      selected.some(
        (file) =>
          file.size <= 0 ||
          (!/\.pdf$/i.test(file.name) &&
            ("token" in file ? file.mime : file.type) !== "application/pdf"),
      )
    ) {
      setError("pdfInvalid");
      return;
    }
    if (
      next.length > limits.count ||
      next.some((file) => file.size > limits.each * MiB) ||
      next.reduce((sum, file) => sum + file.size, 0) > limits.total * MiB
    ) {
      setError("pdfTooLarge");
      return;
    }
    update(next);
  }

  function move(index: number, offset: number) {
    const next = [...files];
    next.splice(index + offset, 0, ...next.splice(index, 1));
    update(next);
  }

  function pick() {
    if (!android) return picker.current?.click();
    void run("pick", async () => {
      const file = await pickHostFile();
      if (file) append([file]);
    });
  }

  function merge() {
    void run("merge", async () => {
      const merged = android
        ? await uploadHostForm<Result>(
            "/dashboard/api/pdf/merge",
            {},
            files.map((file) => (file as HostSource).token).join(","),
            limits.total * MiB,
          )
        : await api.postMultipart<Result>("/pdf/merge", {}, files as File[]);
      if (!merged?.artifact) throw new Error();
      setResult(merged);
    });
  }

  function download(file: Result) {
    void run("download", async () => {
      if (android) {
        const path = `/dashboard/api/pdf/download/${encodeURIComponent(file.artifact)}`;
        await deliverHost("save", path, "GET", "", file.name, "application/pdf");
        toast(t("pdfSaved"), "success");
      } else {
        const response = await api.downloadPdf(file.artifact);
        if (response.blob.type.split(";")[0] !== "application/pdf") throw new Error();
        await saveBlob(response.blob, file.name);
        toast(t("downloaded"), "success");
      }
    });
  }

  function prepare(target: string, label?: string) {
    setChoosing(false);
    if (!result || !isConnected) return;
    const group = target.endsWith("@g.us");
    const address = group
      ? target
      : target
          .trim()
          .replace(/^\+/, "")
          .replace(/[\s()-]/g, "");
    if (!group && !/^[1-9]\d{7,14}$/.test(address)) {
      setError("invalidPhone");
      return;
    }
    void run("prepare", async () => {
      const review = await api.post<Approval>("/pdf/prepare", {
        artifact: result.artifact,
        target: address,
      });
      if (
        !review?.approval ||
        !Number.isFinite(review.expires) ||
        review.target.replace(/@s\.whatsapp\.net$/, "") !== address ||
        review.name !== result.name ||
        review.size !== result.size
      )
        throw new Error();
      setApproval({ ...review, label });
    });
  }

  function send() {
    if (!approval || busy) return;
    if (approval.expires <= Date.now() || !isConnected) {
      setApproval(null);
      setError(isConnected ? "pdfExpired" : "notConnectedHint");
      return;
    }
    void run("send", async () => {
      try {
        const response = await api.post<{ ok: boolean }>("/pdf/send", {
          approval: approval.approval,
        });
        if (!response?.ok) throw new Error();
        toast(t("pdfSent"), "success");
        setPhone("");
      } finally {
        setApproval(null);
      }
    });
  }

  const add = (
    <Button
      variant={files.length ? "secondary" : "primary"}
      icon={<Plus size={18} />}
      disabled={busy || files.length >= limits.count}
      loading={action === "pick"}
      onClick={pick}
    >
      {t("pdfAdd")}
    </Button>
  );

  return (
    <div className="flex flex-col gap-4">
      <PageHeader
        title={t("pdfMerge")}
        description={t("pdfIntro")}
        icon={<Files size={22} />}
        actions={files.length ? add : undefined}
      />
      <FileInput
        ref={picker}
        multiple
        accept=".pdf,application/pdf"
        aria-label={t("pdfAdd")}
        disabled={busy}
        onFiles={(picked) => append(picked)}
      />
      {!files.length ? (
        <EmptyState kind="empty" title={t("pdfChoose")} description={hint} action={add} />
      ) : (
        <Section title={t("pdfOrder")} description={hint} className="gap-3">
          <ol className="flex flex-col gap-2">
            {files.map((file, index) => (
              <ListRow
                key={index}
                as="li"
                leading={index + 1}
                variant="raised"
                title={<UserText>{file.name}</UserText>}
                meta={formatByteSize(file.size, t)}
                trailing={
                  <>
                    <IconButton
                      label={fill(t("pdfUp"), { name: file.name })}
                      variant="ghost"
                      disabled={busy || !index}
                      icon={<ArrowUp size={17} />}
                      onClick={() => move(index, -1)}
                    />
                    <IconButton
                      label={fill(t("pdfDown"), { name: file.name })}
                      variant="ghost"
                      disabled={busy || index === files.length - 1}
                      icon={<ArrowDown size={17} />}
                      onClick={() => move(index, 1)}
                    />
                    <IconButton
                      label={fill(t("pdfRemove"), { name: file.name })}
                      variant="ghost"
                      disabled={busy}
                      icon={<X size={17} />}
                      onClick={() => update(files.filter((_, n) => n !== index))}
                    />
                  </>
                }
              />
            ))}
          </ol>
          <div className="flex flex-wrap justify-end gap-2">
            <Button variant="ghost" disabled={busy} onClick={() => update([])}>
              {t("pdfClear")}
            </Button>
            {!result && (
              <Button
                variant="primary"
                loading={action === "merge"}
                disabled={busy || files.length < 2}
                onClick={merge}
              >
                {t("pdfMerge")}
              </Button>
            )}
          </div>
        </Section>
      )}
      {result && (
        <Section divided title={t("pdfReady")} description={t("pdfLifetime")}>
          <ListRow
            title={<UserText>{result.name}</UserText>}
            meta={formatByteSize(result.size, t)}
            trailing={
              <IconButton
                label={t("download")}
                icon={<Download size={18} />}
                loading={action === "download"}
                disabled={busy}
                onClick={() => download(result)}
              />
            }
          />
          {!isConnected ? (
            <Callout>{t("pdfOffline")}</Callout>
          ) : (
            <form
              className="flex flex-col gap-3"
              onSubmit={(event) => {
                event.preventDefault();
                prepare(phone);
              }}
            >
              <Field htmlFor="pdf-phone" label={t("pdfPhone")}>
                <Input
                  technical
                  type="tel"
                  id="pdf-phone"
                  value={phone}
                  autoComplete="off"
                  disabled={busy}
                  onChange={(event) => setPhone(event.target.value)}
                />
              </Field>
              <div className="flex flex-wrap gap-2">
                <Button disabled={busy} onClick={() => setChoosing(true)}>
                  {t("selectRecipient")}
                </Button>
                <Button
                  type="submit"
                  variant="primary"
                  disabled={busy || !phone.trim()}
                  loading={action === "prepare"}
                >
                  {t("pdfReview")}
                </Button>
              </div>
            </form>
          )}
        </Section>
      )}
      {error && <Callout tone={error === "pdfUncertain" ? "warn" : "danger"}>{t(error)}</Callout>}
      <RecipientPicker
        open={choosing && isConnected}
        onClose={() => setChoosing(false)}
        onPick={(jid, item, label) => {
          const number = jid.endsWith("@s.whatsapp.net") ? jid.split("@")[0] : item?.phone;
          prepare(item?.type === "group" ? jid : number || "", label);
        }}
      />
      {approval && (
        <ConfirmDialog
          isOpen
          variant="primary"
          loading={action === "send"}
          onConfirm={send}
          title={t("pdfConfirm")}
          onClose={() => {
            if (!busy) setApproval(null);
          }}
          confirmLabel={t("sendViaWhatsapp")}
          cancelLabel={t("cancel")}
        >
          <div className="flex flex-col gap-3">
            <ListRow
              title={<UserText>{approval.name}</UserText>}
              meta={formatByteSize(approval.size, t)}
              leading={<Files size={18} />}
            />
            <ListRow
              leading={<Send size={18} />}
              title={approval.label ? <UserText>{approval.label}</UserText> : t("recipientContact")}
              titleLines="none"
              meta={
                <CodeText>
                  {approval.target.endsWith("@g.us")
                    ? approval.target.split("@")[0]
                    : formatPhone(approval.target)}
                </CodeText>
              }
            />
            <p className="text-xs text-muted">
              {fill(t("pdfExpires"), {
                time: new Date(approval.expires).toLocaleTimeString(intlLocale(language)),
              })}
            </p>
          </div>
        </ConfirmDialog>
      )}
    </div>
  );
}
