// file: frontend/src/components/ui/list-row.tsx
import { Check } from "lucide-react";
import type { ReactNode } from "react";
import { cn } from "../../utils/cn";

const listRowVariants = {
  // Flat row with a separator. raised is a tinted group, card is a bordered surface, ghost has neither.
  default: "border-b border-line px-1 last:border-b-0",
  raised: "rounded-xl bg-panel-raised px-3",
  card: "rounded-2xl border border-line bg-panel px-3",
  ghost: "px-1",
} as const;

const titleLineClasses = {
  1: "line-clamp-1",
  2: "line-clamp-2",
  3: "line-clamp-3",
  none: "",
} as const;

export type ListRowVariant = keyof typeof listRowVariants;
export type ListRowTitleLines = keyof typeof titleLineClasses;

export interface ListRowProps {
  leading?: ReactNode;
  title: ReactNode;
  /** Maximum lines for the title before clamping. Defaults to 2; "none" shows the full text. */
  titleLines?: ListRowTitleLines;
  meta?: ReactNode;
  /** Actions at the end of the row. They stay outside the clickable area. */
  trailing?: ReactNode;
  /** Makes the leading, title and meta area one button. */
  onClick?: () => void;
  /** Makes the row a choice: tint, check mark and aria-pressed. Needs onClick. */
  selected?: boolean;
  /** Disables the onClick button. */
  disabled?: boolean;
  /** Makes the leading, title and meta area one link. Ignored when onClick is set. */
  href?: string;
  variant?: ListRowVariant;
  as?: "div" | "li";
  className?: string;
  children?: ReactNode;
}

export function ListRow({
  leading,
  title,
  titleLines = 2,
  meta,
  trailing,
  onClick,
  selected,
  disabled,
  href,
  variant = "default",
  as: Component = "div",
  className,
  children,
}: ListRowProps) {
  const body = (
    <>
      {leading && (
        <span className="flex shrink-0 items-center justify-center" aria-hidden="true">
          {leading}
        </span>
      )}
      <span className="flex min-w-0 flex-1 flex-col">
        {/* Two lines by default so a long name stays readable; "none" expands in full. */}
        <span
          className={cn(
            "break-words text-sm font-bold text-text-main",
            titleLineClasses[titleLines],
          )}
        >
          {title}
        </span>
        {meta && <span className="mt-0.5 line-clamp-2 break-words text-sm text-muted">{meta}</span>}
      </span>
    </>
  );

  const areaClass = "flex min-h-12 min-w-0 flex-1 items-center gap-3 text-start";
  // A row with its own surface tints and clicks as a whole: the button's overlay
  // covers the row, also when a grid stretches it past its content. The focus
  // ring follows the overlay. Trailing actions and children sit above it.
  const surface = (variant === "raised" || variant === "card") && Boolean(onClick || href);
  const interactiveClass = surface
    ? cn(
        "after:absolute after:inset-0 focus-visible:outline-none focus-visible:after:outline-3 focus-visible:after:outline-brand-cyan focus-visible:after:-outline-offset-3",
        variant === "card" ? "after:rounded-2xl" : "after:rounded-xl",
      )
    : "-m-1 rounded-lg p-1 transition-colors hover:bg-panel-hover";

  let area: ReactNode;
  if (onClick) {
    area = (
      <button
        type="button"
        data-row-area=""
        onClick={onClick}
        aria-pressed={selected}
        disabled={disabled}
        className={cn(
          areaClass,
          interactiveClass,
          "disabled:cursor-not-allowed disabled:opacity-50",
        )}
      >
        {body}
        {selected && <Check size={18} className="shrink-0 text-brand-cyan" aria-hidden="true" />}
      </button>
    );
  } else if (href) {
    area = (
      <a href={href} data-row-area="" className={cn(areaClass, interactiveClass)}>
        {body}
      </a>
    );
  } else {
    area = <div className={areaClass}>{body}</div>;
  }

  return (
    <Component
      className={cn(
        "flex flex-col gap-2 py-2.5",
        listRowVariants[variant],
        surface && "relative [&>*:not(:first-child)]:relative [&>*:not(:first-child)]:z-10",
        surface &&
          !disabled &&
          "transition-colors has-[[data-row-area]:hover]:bg-panel-hover",
        selected && "bg-selected",
        className,
      )}
    >
      <div className="flex items-center justify-between gap-3">
        {area}
        {trailing && (
          <div className={cn("flex shrink-0 items-center gap-1", surface && "relative z-10")}>
            {trailing}
          </div>
        )}
      </div>
      {children}
    </Component>
  );
}
