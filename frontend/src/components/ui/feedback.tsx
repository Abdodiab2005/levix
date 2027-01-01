// file: frontend/src/components/ui/feedback.tsx
import type { ComponentPropsWithoutRef, ReactNode } from "react";
import { useI18n } from "../../context/I18nContext";
import { cn } from "../../utils/cn";
import { Card } from "./card";

export function Spinner({ className, label }: { className?: string; label?: string }) {
  return (
    <span
      role={label ? "status" : undefined}
      className={cn("inline-flex items-center gap-2", label && "text-muted")}
    >
      <span
        aria-hidden
        className={cn(
          "size-4 shrink-0 rounded-full border-2 border-brand-cyan border-t-transparent animate-spin",
          className,
        )}
      />
      {label && <span className="text-xs">{label}</span>}
    </span>
  );
}

export function LoadingState({ text }: { text?: string }) {
  return (
    <div className="flex flex-col items-center justify-center gap-2 py-16">
      <Spinner className="size-6" label={text} />
    </div>
  );
}

export function Skeleton({ className }: { className?: string }) {
  return <div aria-hidden className={cn("animate-pulse rounded-lg bg-panel-hover", className)} />;
}

export interface EmptyStateProps {
  /** empty: no records yet; no-results: filters matched nothing; error: load failed. */
  kind?: "empty" | "no-results" | "error";
  icon?: ReactNode;
  title?: ReactNode;
  /** Single muted line. Kept so existing call sites (`text=`) stay valid. */
  text?: ReactNode;
  description?: ReactNode;
  /** One CTA, such as Create, Clear filters, or Retry. */
  action?: ReactNode;
  className?: string;
}

export function EmptyState({
  kind,
  icon,
  title,
  text,
  description,
  action,
  className,
}: EmptyStateProps) {
  const { t } = useI18n();
  const defaultTitle =
    kind === "empty"
      ? t("emptyRecords")
      : kind === "no-results"
        ? t("emptyMatches")
        : kind === "error"
          ? t("loadError")
          : null;
  return (
    <div
      role={kind === "error" ? "alert" : undefined}
      className={cn(
        "flex flex-col items-center justify-center gap-2 rounded-2xl bg-panel-raised px-4 py-12 text-center sm:py-16",
        className,
      )}
    >
      {icon && <div className="text-brand-cyan">{icon}</div>}
      {(title || defaultTitle) && (
        <p className="text-base font-bold text-text-main">{title ?? defaultTitle}</p>
      )}
      {(text || description) && (
        <p className="max-w-md text-sm text-muted">{description ?? text}</p>
      )}
      {action}
    </div>
  );
}

/** Loading placeholder for a grid of record cards. `leading` adds the avatar block. */
export function CardGridSkeleton({ leading = false, count = 4 }) {
  const cards = Array.from({ length: count }, (_, index) => `card-${index}`);
  return (
    <div className="grid grid-cols-1 gap-3 md:grid-cols-2" aria-busy="true">
      {cards.map((id) => (
        <Card key={id} className="flex flex-col gap-3">
          <div className="flex items-center gap-3">
            {leading && <Skeleton className="size-10 rounded-xl" />}
            <div className="flex min-w-0 flex-1 flex-col gap-2">
              <Skeleton className="h-5 w-40 max-w-full" />
              <Skeleton className="h-4 w-28" />
            </div>
          </div>
          <Skeleton className="h-6 w-full" />
          <Skeleton className="h-8 w-24" />
        </Card>
      ))}
    </div>
  );
}

const STATUS_TONE = {
  danger: "text-danger",
  warn: "text-warn",
  ok: "text-ok",
  info: "text-info",
  muted: "text-muted",
} as const;

export type StatusTone = keyof typeof STATUS_TONE;

/** One line of error or status text. A boxed notice is a Callout. */
export function StatusText({
  tone = "danger",
  role,
  className,
  ...props
}: ComponentPropsWithoutRef<"p"> & { tone?: StatusTone }) {
  return (
    <p
      role={role ?? (tone === "danger" ? "alert" : "status")}
      className={cn("text-sm", STATUS_TONE[tone], className)}
      {...props}
    />
  );
}
