// file: frontend/src/components/ui/dialog.tsx
import { X } from "lucide-react";
import { type CSSProperties, type ReactNode, useId, useRef } from "react";
import { createPortal } from "react-dom";
import { useI18n } from "../../context/I18nContext";
import { cn } from "../../utils/cn";
import { Button, IconButton } from "./button";
import { useFocusTrap } from "./focus";
import { Scrim } from "./scrim";

const dialogVariants = {
  // Bottom sheet below md, centered from md.
  default: {
    overlay:
      "items-end p-0 md:items-center md:overflow-y-auto md:p-4 md:pb-[max(1rem,env(safe-area-inset-bottom))]",
    panel:
      "max-h-[var(--dialog-max-height)] max-w-none rounded-t-dialog md:my-auto md:max-w-[var(--dialog-max-width)] md:rounded-dialog",
    header: "",
  },
  mobileFullscreen: {
    overlay:
      "items-stretch p-0 sm:items-center sm:overflow-y-auto sm:p-4 sm:pb-[max(1rem,env(safe-area-inset-bottom))]",
    panel:
      "h-dvh max-h-dvh max-w-none rounded-none sm:my-auto sm:h-auto sm:max-h-[var(--dialog-max-height)] sm:max-w-[var(--dialog-max-width)] sm:rounded-dialog",
    header: "pt-[max(1rem,env(safe-area-inset-top))] sm:pt-2 md:pt-3.5",
  },
} as const;

export type DialogVariant = keyof typeof dialogVariants;

export interface DialogProps {
  isOpen: boolean;
  onClose: () => void;
  title: ReactNode;
  children?: ReactNode;
  footer?: ReactNode;
  /** CSS length, for example "32rem". Defaults to 510px. */
  maxWidth?: string;
  description?: ReactNode;
  className?: string;
  /** Extra classes on the fixed backdrop wrapper, e.g. stacking above a loading overlay. */
  overlayClassName?: string;
  /** mobileFullscreen fills the screen below 640px. The default is a bottom sheet below md. */
  variant?: DialogVariant;
}

export function Dialog({
  isOpen,
  onClose,
  title,
  children,
  footer,
  maxWidth,
  description,
  className,
  overlayClassName,
  variant = "default",
}: DialogProps) {
  const { t } = useI18n();
  const panelRef = useRef<HTMLDivElement>(null);
  const titleId = useId();
  const descriptionId = useId();
  useFocusTrap(panelRef, isOpen, onClose);

  if (!isOpen) return null;

  // Clears the home indicator. Inline style so it applies even when a utility is overridden.
  const safeBottom = { paddingBottom: "max(1rem, env(safe-area-inset-bottom))" };
  const styles = dialogVariants[variant];

  return createPortal(
    <div className={cn("fixed inset-0 z-50 flex justify-center", styles.overlay, overlayClassName)}>
      <Scrim className="fixed" label={t("close")} onClick={onClose} />
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={description ? descriptionId : undefined}
        tabIndex={-1}
        data-overlay="dialog"
        className={cn(
          "relative z-10 flex w-full flex-col overflow-hidden border border-line bg-panel shadow-2xl outline-none",
          styles.panel,
          className,
        )}
        style={
          {
            "--dialog-max-width": maxWidth || "510px",
            "--dialog-max-height": "calc(100dvh - 1rem - max(1rem, env(safe-area-inset-bottom)))",
            animation: "modal-enter 150ms ease-out",
          } as CSSProperties
        }
      >
        <div
          className={cn(
            "flex shrink-0 items-center justify-between gap-3 border-b border-line px-4 py-2 md:px-6 md:py-3.5",
            styles.header,
          )}
        >
          <h2 id={titleId} className="min-w-0 text-xl font-bold tracking-tight text-text-main">
            {title}
          </h2>
          <IconButton label={t("close")} icon={<X size={18} />} onClick={onClose} />
        </div>
        <div
          className={cn(
            "min-h-0 flex-1 overflow-y-auto overscroll-contain p-4 md:px-6 md:py-5",
            !footer && "pb-[max(1rem,env(safe-area-inset-bottom))]",
          )}
          style={footer ? undefined : safeBottom}
        >
          {description && (
            <p id={descriptionId} className="mb-3 text-sm text-muted">
              {description}
            </p>
          )}
          {children}
        </div>
        {footer && (
          <div
            className="sticky bottom-0 flex shrink-0 flex-wrap items-center justify-end gap-2 border-t border-line bg-panel px-4 pt-3.5 pb-[max(1rem,env(safe-area-inset-bottom))] md:px-6"
            style={safeBottom}
          >
            {footer}
          </div>
        )}
      </div>
    </div>,
    document.body,
  );
}

export interface DialogActionsProps {
  cancelLabel: string;
  onCancel: () => void;
  confirmLabel: string;
  onConfirm?: () => void;
  /** Id of the form the confirm button submits. Use it in place of onConfirm. */
  form?: string;
  variant?: "danger" | "primary";
  loading?: boolean;
  disabled?: boolean;
}

/** The cancel and confirm pair for a Dialog `footer`. */
export function DialogActions({
  cancelLabel,
  onCancel,
  confirmLabel,
  onConfirm,
  form,
  variant = "primary",
  loading = false,
  disabled = false,
}: DialogActionsProps) {
  return (
    <>
      <Button variant="secondary" onClick={onCancel} disabled={loading}>
        {cancelLabel}
      </Button>
      <Button
        variant={variant}
        type={form ? "submit" : "button"}
        form={form}
        onClick={onConfirm}
        loading={loading}
        disabled={disabled}
      >
        {confirmLabel}
      </Button>
    </>
  );
}

export interface ConfirmDialogProps {
  isOpen: boolean;
  onClose: () => void;
  onConfirm: () => void;
  title: ReactNode;
  description?: ReactNode;
  confirmLabel: string;
  cancelLabel: string;
  variant?: "danger" | "primary";
  loading?: boolean;
  children?: ReactNode;
  maxWidth?: string;
  overlayClassName?: string;
}

/** Dialog plus the cancel / confirm pair. Destructive confirms use variant "danger". */
export function ConfirmDialog({
  isOpen,
  onClose,
  onConfirm,
  title,
  description,
  confirmLabel,
  cancelLabel,
  variant = "danger",
  loading = false,
  children,
  maxWidth,
  overlayClassName,
}: ConfirmDialogProps) {
  return (
    <Dialog
      isOpen={isOpen}
      onClose={onClose}
      title={title}
      description={description}
      maxWidth={maxWidth}
      overlayClassName={overlayClassName}
      footer={
        <DialogActions
          cancelLabel={cancelLabel}
          onCancel={onClose}
          confirmLabel={confirmLabel}
          onConfirm={onConfirm}
          variant={variant}
          loading={loading}
        />
      }
    >
      {children}
    </Dialog>
  );
}
