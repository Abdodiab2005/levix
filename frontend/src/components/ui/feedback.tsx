// file: frontend/src/components/ui/feedback.tsx
import type { ComponentPropsWithoutRef, ReactNode } from "react";
import { useI18n } from "../../context/I18nContext";
import { cn } from "../../utils/cn";
import { LevixMark, type LevixMarkState } from "../levix/LevixMark";
import { LevixVisual, type LevixVisualName } from "../levix/LevixVisual";
import { Card } from "./card";

const LARGE_SPINNER_RE = /\bsize-(?:[6-9]|[1-9]\d)\b/;

export function Spinner({
  className,
  label,
  size = "sm",
}: {
  className?: string;
  label?: string;
  size?: "sm" | "lg";
}) {
  const isLarge = size === "lg" || Boolean(className && LARGE_SPINNER_RE.test(className));
  return (
    <span
      role={label ? "status" : undefined}
      className={cn("inline-flex items-center gap-2", label && "text-muted")}
    >
      {isLarge ? (
        <LevixMark state="loading" size={28} className={className} />
      ) : (
        <span
          aria-hidden
          className={cn(
            "size-4 shrink-0 rounded-full border-2 border-brand-cyan border-t-transparent animate-spin",
            className,
          )}
        />
      )}
      {label && <span className="text-xs">{label}</span>}
    </span>
  );
}

export function LoadingState({ text, className }: { text?: string; className?: string }) {
  const { t } = useI18n();
  return (
    <div
      role="status"
      className={cn("flex flex-col items-center justify-center gap-3 py-16", className)}
    >
      <LevixMark state="loading" size={56} label={text ? undefined : t("loading")} />
      {text && <span className="text-sm text-muted">{text}</span>}
    </div>
  );
}

export function Skeleton({ className }: { className?: string }) {
  return <div aria-hidden className={cn("animate-pulse rounded-lg bg-panel-hover", className)} />;
}

export interface EmptyStateProps {
  /** empty: no records yet; no-results: filters matched nothing; error: load failed; success: completed state. */
  kind?: "empty" | "no-results" | "error" | "success";
  /** Decorative Levix illustration for screens with a matching picture. */
  visual?: LevixVisualName;
  /** Override the LevixMark animation state when no visual is supplied. */
  markState?: LevixMarkState;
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
  visual,
  markState,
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

  const media = visual ? (
    <LevixVisual name={visual} className="w-48 max-w-full" />
  ) : markState ? (
    <LevixMark state={markState} size={56} />
  ) : kind === "error" ? (
    <LevixMark state="error" size={56} />
  ) : kind === "success" ? (
    <LevixMark state="success" size={56} />
  ) : icon ? (
    <div className="text-brand-cyan">{icon}</div>
  ) : (
    <LevixMark state="idle" size={52} />
  );

  return (
    <div
      role={kind === "error" ? "alert" : undefined}
      className={cn(
        "flex flex-col items-center justify-center gap-2 rounded-2xl bg-panel-raised px-4 py-12 text-center sm:py-16",
        className,
      )}
    >
      {media}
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
