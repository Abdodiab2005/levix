// file: frontend/src/components/ui/badge.tsx
import type { ComponentPropsWithoutRef, ReactNode } from "react";
import { cn } from "../../utils/cn";

export type BadgeTone = "ok" | "warn" | "danger" | "info" | "neutral";

const TONE: Record<BadgeTone, string> = {
  ok: "border-ok/30 bg-ok/10 text-ok",
  warn: "border-warn/30 bg-warn/10 text-warn",
  danger: "border-danger/30 bg-danger/10 text-danger",
  info: "border-info/30 bg-info/10 text-info",
  neutral: "border-line bg-panel-raised text-muted",
};

/** The pill shape, shared with PlusBadge. */
export const badgeClass =
  "inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-xs font-bold";

export interface BadgeProps extends ComponentPropsWithoutRef<"span"> {
  tone?: BadgeTone;
}

export function Badge({ tone = "neutral", className, children, ...props }: BadgeProps) {
  return (
    <span
      className={cn(
        badgeClass,
        TONE[tone],
        className,
      )}
      {...props}
    >
      {children}
    </span>
  );
}

export function StatusPill({
  dot = false,
  pulse = false,
  children,
  ...props
}: BadgeProps & { dot?: boolean; pulse?: boolean; children?: ReactNode }) {
  return (
    <Badge {...props}>
      {dot && (
        <span className={cn("size-2 shrink-0 rounded-full bg-current", pulse && "pulse-dot")} />
      )}
      {children}
    </Badge>
  );
}

/** A compact status indicator with the state available to assistive technology. */
export function StatusDot({
  tone = "neutral",
  label,
  pulse = false,
}: {
  tone?: BadgeTone;
  label: string;
  pulse?: boolean;
}) {
  return (
    <span
      role="status"
      title={label}
      className={cn(
        "inline-flex size-4 items-center justify-center",
        {
          ok: "text-ok",
          warn: "text-warn",
          danger: "text-danger",
          info: "text-info",
          neutral: "text-muted",
        }[tone],
      )}
    >
      <span aria-hidden className={cn("size-2.5 rounded-full bg-current", pulse && "pulse-dot")} />
      <span className="sr-only">{label}</span>
    </span>
  );
}
