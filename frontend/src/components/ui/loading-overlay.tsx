// file: frontend/src/components/ui/loading-overlay.tsx
import { type CSSProperties, type ReactNode, useEffect, useId, useRef } from "react";
import { createPortal } from "react-dom";
import { useI18n } from "../../context/I18nContext";
import { cn } from "../../utils/cn";
import { LevixMark } from "../levix/LevixMark";
import { Button } from "./button";
import { useFocusTrap } from "./focus";

export interface LoadingOverlayProps {
  open: boolean;
  /** Heading shown under the Levix loading mark. */
  title?: ReactNode;
  /** Current job stage label. */
  stage?: ReactNode;
  /** Progress fraction between 0 and 1. Omit to hide the bar. */
  progress?: number | null;
  /** Scroll the page to the top when the overlay opens. Defaults to true. */
  scrollToTop?: boolean;
  /** Suspend the overlay's own focus trap while a confirmation dialog sits above it. */
  paused?: boolean;
  /** Optional cancel button label; paired with `onCancel` to open a leave confirmation. */
  cancelLabel?: string;
  onCancel?: () => void;
  className?: string;
}

/**
 * Full-screen blocking overlay for a long job. Covers header, sidebar and
 * bottom navigation, runs the LevixMark loading animation (static under
 * reduced motion), and reports stage and progress.
 */
export function LoadingOverlay({
  open,
  title,
  stage,
  progress,
  scrollToTop = true,
  paused = false,
  cancelLabel,
  onCancel,
  className,
}: LoadingOverlayProps) {
  const { t } = useI18n();
  const panelRef = useRef<HTMLDivElement>(null);
  const titleId = useId();
  const stageId = useId();

  useFocusTrap(panelRef, open && !paused, onCancel);

  useEffect(() => {
    if (open && scrollToTop) window.scrollTo(0, 0);
  }, [open, scrollToTop]);

  if (!open) return null;

  const hasProgress = typeof progress === "number" && Number.isFinite(progress);
  const percent = hasProgress ? Math.max(0, Math.min(100, Math.round(progress * 100))) : null;
  const fallbackLabel = !title && !stage ? t("loading") : undefined;

  return createPortal(
    <div className="fixed inset-0 z-[60] flex items-center justify-center bg-scrim p-4 pt-[max(1rem,env(safe-area-inset-top))] pb-[max(1rem,env(safe-area-inset-bottom))] backdrop-blur-sm">
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-busy="true"
        aria-labelledby={title ? titleId : undefined}
        aria-describedby={stage ? stageId : undefined}
        aria-label={title ? undefined : t("loading")}
        tabIndex={-1}
        data-overlay="dialog"
        className={cn(
          "flex w-full max-w-sm flex-col items-center gap-4 rounded-dialog border border-line bg-panel p-6 text-center shadow-2xl outline-none",
          className,
        )}
        style={{ animation: "modal-enter 150ms ease-out" } as CSSProperties}
      >
        <LevixMark state="loading" size={72} label={fallbackLabel} />
        <div className="flex w-full min-w-0 flex-col gap-1">
          {title && (
            <h2 id={titleId} className="text-lg font-bold text-text-main break-words">
              {title}
            </h2>
          )}
          {stage && (
            <p id={stageId} role="status" aria-live="polite" className="text-sm text-muted">
              {stage}
            </p>
          )}
        </div>
        {percent !== null && (
          <div className="flex w-full flex-col gap-1.5">
            <div
              role="progressbar"
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={percent}
              aria-label={typeof title === "string" ? title : t("loading")}
              className="h-2 w-full overflow-hidden rounded-full bg-line"
            >
              <div
                className="h-full rounded-full bg-brand-blue transition-[width] duration-150 motion-reduce:transition-none"
                style={{ width: `${percent}%` }}
              />
            </div>
            <span className="text-xs font-semibold tabular-nums text-muted">{percent}%</span>
          </div>
        )}
        {onCancel && cancelLabel && (
          <Button variant="ghost" onClick={onCancel}>
            {cancelLabel}
          </Button>
        )}
      </div>
    </div>,
    document.body,
  );
}
