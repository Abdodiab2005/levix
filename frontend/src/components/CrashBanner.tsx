// file: frontend/src/components/CrashBanner.tsx
import { Trash2, Wrench } from "lucide-react";
import type React from "react";
import { useEffect, useState } from "react";
import { api } from "../api/client";
import { useI18n } from "../context/I18nContext";
import { userErrorMessage } from "../utils/userError";
import { useToast } from "./Toasts";
import { Button, Callout, ConfirmDialog, IconButton } from "./ui";

let hasCheckedThisPageLoad = false;

export const CrashBanner: React.FC = () => {
  const { t } = useI18n();
  const { toast } = useToast();
  const [visible, setVisible] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);

  useEffect(() => {
    if (typeof window === "undefined") return;
    // Inside Android app (window.LevixHost), do not show banner; the native app prompts.
    if ((window as unknown as { LevixHost?: unknown }).LevixHost) return;
    if (hasCheckedThisPageLoad) return;
    hasCheckedThisPageLoad = true;

    api
      .getCrashReports()
      .then((res) => {
        if (res?.reports && res.reports.length > 0) {
          setVisible(true);
        }
      })
      .catch(() => {
        // ignore
      });
  }, []);

  if (!visible) return null;

  const handleReview = () => {
    setVisible(false);
    window.location.hash = "settings/diagnostics";
  };

  const handleDeleteAll = async () => {
    setDeleting(true);
    try {
      await api.deleteAllCrashReports();
      toast(t("allReportsDeleted"), "success");
      setVisible(false);
    } catch (err: any) {
      toast(userErrorMessage(t, err, "reportsDeleteError"), "error");
    } finally {
      setDeleting(false);
      setConfirmDelete(false);
    }
  };

  return (
    <>
      <Callout tone="warn" className="mb-4" title={t("crashBannerTitle")}>
        <p>{t("crashBannerDesc")}</p>
        <div className="mt-2 flex flex-wrap items-center gap-2">
          <Button variant="primary" size="sm" onClick={handleReview} icon={<Wrench size={14} />}>
            {t("crashBannerReview")}
          </Button>
          <Button variant="ghost" size="sm" onClick={() => setVisible(false)}>
            {t("crashBannerNotNow")}
          </Button>
          <IconButton
            variant="ghost"
            className="ms-auto"
            label={t("crashBannerDelete")}
            onClick={() => setConfirmDelete(true)}
            icon={<Trash2 size={16} />}
          />
        </div>
      </Callout>

      <ConfirmDialog
        isOpen={confirmDelete}
        onClose={() => setConfirmDelete(false)}
        onConfirm={handleDeleteAll}
        loading={deleting}
        title={t("confirmDeleteAllReports")}
        description={t("confirmDeleteAllDesc")}
        confirmLabel={t("deleteAllReports")}
        cancelLabel={t("cancel")}
        variant="danger"
      />
    </>
  );
};
