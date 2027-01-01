// file: frontend/src/views/DiagnosticsView.tsx
import { CheckCircle2, FileText, Send, Trash2 } from "lucide-react";
import type React from "react";
import { useCallback, useEffect, useState } from "react";
import { api } from "../api/client";
import { DiagnosticsData } from "../components/DebugLogPreview";
import { useToast } from "../components/Toasts";
import {
  Badge,
  Button,
  Callout,
  Card,
  CardHeader,
  CodeText,
  ConfirmDialog,
  Disclosure,
  EmptyState,
  IconButton,
  ListRow,
  LoadingState,
  MenuItem,
  OverflowMenu,
  RelativeTime,
} from "../components/ui";
import { useI18n } from "../context/I18nContext";
import type { CrashReportItem, SentCrashReportItem } from "../types";
import { userErrorMessage } from "../utils/userError";
import { RetryError } from "./settings/RetryError";

export const DiagnosticsView: React.FC = () => {
  const { t } = useI18n();
  const { toast } = useToast();

  const [reports, setReports] = useState<CrashReportItem[]>([]);
  const [sent, setSent] = useState<SentCrashReportItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [sendingId, setSendingId] = useState<string | null>(null);
  const [reportToDelete, setReportToDelete] = useState<string | null>(null);
  const [confirmDeleteAll, setConfirmDeleteAll] = useState(false);

  const loadReports = useCallback(async () => {
    setError(null);
    try {
      const res = await api.getCrashReports();
      if (res) {
        setReports(res.reports || []);
        setSent(res.sent || []);
      }
    } catch (err: any) {
      setError(userErrorMessage(t, err, "reportsLoadError"));
    } finally {
      setLoading(false);
    }
  }, [t]);

  useEffect(() => {
    loadReports();
  }, [loadReports]);

  const handleSend = async (id: string, debugLogId?: string) => {
    setSendingId(id);
    try {
      await api.sendCrashReport(id, debugLogId);
      toast(t("reportSentSuccess"), "success");
      await loadReports();
    } catch (err: any) {
      toast(userErrorMessage(t, err, "reportSendError"), "error");
      await loadReports();
    } finally {
      setSendingId(null);
    }
  };

  const handleDelete = async (id: string) => {
    try {
      await api.deleteCrashReport(id);
      toast(t("reportDeleteSuccess"), "success");
      await loadReports();
    } catch (err: any) {
      toast(userErrorMessage(t, err, "reportDeleteError"), "error");
    } finally {
      setReportToDelete(null);
    }
  };

  const handleDeleteAll = async () => {
    try {
      await api.deleteAllCrashReports();
      toast(t("allReportsDeleted"), "success");
      await loadReports();
    } catch (err: any) {
      toast(userErrorMessage(t, err, "reportsDeleteError"), "error");
    } finally {
      setConfirmDeleteAll(false);
    }
  };

  return (
    <div className="flex flex-col gap-6">
      <Card className="flex flex-col gap-5">
        <CardHeader
          icon={<FileText size={22} />}
          title={t("diagnosticsTitle")}
          description={t("diagnosticsDesc")}
          actions={
            reports.length > 0 ? (
              <OverflowMenu label={t("more")}>
                <MenuItem
                  danger
                  icon={<Trash2 size={16} />}
                  onSelect={() => setConfirmDeleteAll(true)}
                >
                  {t("deleteAllReports")}
                </MenuItem>
              </OverflowMenu>
            ) : undefined
          }
        />

        <div className="flex flex-col gap-3">
          <h3 className="text-sm font-bold text-text-main flex items-center gap-2">
            <span>{t("pendingReports")}</span>
            {reports.length > 0 && (
              <Badge tone="info" className="tabular-nums">
                {reports.length}
              </Badge>
            )}
          </h3>

          {loading ? (
            <LoadingState text={t("loading")} />
          ) : error ? (
            <RetryError error={error} onRetry={loadReports} />
          ) : reports.length === 0 ? (
            <EmptyState
              kind="empty"
              icon={<CheckCircle2 size={32} className="text-ok" />}
              title={t("noPendingReports")}
            />
          ) : (
            <ul className="flex flex-col gap-3">
              {reports.map((report) => {
                const {
                  status: _status,
                  lastError: _lastError,
                  debugLog,
                  debugLogId,
                  ...previewObj
                } = report;
                return (
                  <ListRow
                    key={report.id}
                    as="li"
                    variant="raised"
                    title={t("errorBoundaryTitle")}
                    meta={
                      <span className="flex flex-wrap items-center gap-2">
                        <Badge tone="neutral">{report.category}</Badge>
                        <RelativeTime value={report.createdAt} className="text-xs" />
                      </span>
                    }
                    trailing={
                      <IconButton
                        label={t("deleteReport")}
                        icon={<Trash2 size={16} />}
                        variant="ghost"
                        onClick={() => setReportToDelete(report.id)}
                      />
                    }
                  >
                    <Button
                      variant="secondary"
                      size="sm"
                      className="self-start"
                      loading={sendingId === report.id}
                      disabled={sendingId !== null}
                      onClick={() => handleSend(report.id, debugLogId)}
                      icon={<Send size={14} />}
                    >
                      {sendingId === report.id ? t("sendingReport") : t("sendReport")}
                    </Button>

                    {report.lastError && (
                      <Callout tone="danger" role="status">
                        <span className="font-semibold">{t("reportLastError")}: </span>
                        <span>{userErrorMessage(t, report.lastError, "reportSendError")}</span>
                      </Callout>
                    )}

                    <div className="min-w-0">
                      <Disclosure
                        summary={
                          <span className="text-sm font-semibold">{t("crashReportPreview")}</span>
                        }
                      >
                        <DiagnosticsData data={previewObj} debugLog={debugLog} />
                      </Disclosure>
                    </div>
                  </ListRow>
                );
              })}
            </ul>
          )}
        </div>

        <div className="flex flex-col gap-3 border-t border-line pt-4">
          <h3 className="text-sm font-bold text-text-main flex items-center gap-2">
            <span>{t("sentReports")}</span>
            {sent.length > 0 && (
              <Badge tone="neutral" className="tabular-nums">
                {sent.length}
              </Badge>
            )}
          </h3>

          {sent.length === 0 ? (
            <p className="text-xs text-muted py-2">{t("noSentReports")}</p>
          ) : (
            <ul className="flex flex-col gap-2">
              {sent.map((item) => (
                <ListRow
                  key={item.id}
                  as="li"
                  variant="raised"
                  title={<CodeText className="select-all">{item.id}</CodeText>}
                  meta={
                    <span className="flex flex-wrap items-center gap-2">
                      <Badge tone="neutral">{item.category}</Badge>
                      <span>{item.type}</span>
                    </span>
                  }
                  trailing={<RelativeTime value={item.sentAt} className="text-xs text-muted" />}
                />
              ))}
            </ul>
          )}
        </div>
      </Card>

      <ConfirmDialog
        isOpen={reportToDelete !== null}
        onClose={() => setReportToDelete(null)}
        onConfirm={() => reportToDelete && handleDelete(reportToDelete)}
        title={t("confirmDeleteReport")}
        description={t("confirmDeleteReportDesc")}
        confirmLabel={t("deleteReport")}
        cancelLabel={t("cancel")}
        variant="danger"
      />

      <ConfirmDialog
        isOpen={confirmDeleteAll}
        onClose={() => setConfirmDeleteAll(false)}
        onConfirm={handleDeleteAll}
        title={t("confirmDeleteAllReports")}
        description={t("confirmDeleteAllDesc")}
        confirmLabel={t("deleteAllReports")}
        cancelLabel={t("cancel")}
        variant="danger"
      />
    </div>
  );
};
