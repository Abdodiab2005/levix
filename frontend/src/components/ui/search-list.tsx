// file: frontend/src/components/ui/search-list.tsx
import type { ReactNode } from "react";
import { cn } from "../../utils/cn";
import { Card } from "./card";
import { Input } from "./field";
import { Toolbar } from "./toolbar";

export type SearchListSurface = "plain" | "card" | "scroll";

export interface SearchListProps {
  query: string;
  onQueryChange: (value: string) => void;
  searchPlaceholder: string;
  searchLabel?: string;
  searchId?: string;
  searchName?: string;
  searchDescribedBy?: string;
  /** Filter, sort, and overflow controls in the same toolbar row above results. */
  controls?: ReactNode;
  /** Stable status/count row above results. Always keeps its height when provided. */
  meta?: ReactNode;
  /** Optional class override on the meta row (for example `min-h-12 md:min-h-10` when holding a button). */
  metaClassName?: string;
  /** Optional bar between meta and results (for example a bulk-action bar). */
  banner?: ReactNode;
  /**
   * Results container surface:
   * - `plain`: transparent min-height region for card grids or tile grids.
   * - `card`: bordered Card with min-height for flush lists and tables.
   * - `scroll`: fixed-height scrollable box for dialog/inline pickers.
   */
  surface?: SearchListSurface;
  /** Optional `data-tour` target placed on the toolbar row. */
  tour?: string;
  className?: string;
  resultsClassName?: string;
  children: ReactNode;
  footer?: ReactNode;
}

/**
 * Shared search-and-filter list frame:
 * - Search box and controls always sit above the results container, never inside it.
 * - The search row stays mounted and full-width; typing never shifts or resizes it.
 * - The results area reserves a steady minimum (or fixed scroll) area across loading,
 *   empty, and populated states so containers and thumbnails do not jump.
 */
export function SearchList({
  query,
  onQueryChange,
  searchPlaceholder,
  searchLabel,
  searchId,
  searchName,
  searchDescribedBy,
  controls,
  meta,
  metaClassName,
  banner,
  surface = "plain",
  tour,
  className,
  resultsClassName,
  children,
  footer,
}: SearchListProps) {
  const results =
    surface === "card" ? (
      <Card
        padded={false}
        className={cn("flex min-h-72 w-full min-w-0 flex-col overflow-hidden", resultsClassName)}
      >
        {children}
      </Card>
    ) : surface === "scroll" ? (
      <div
        className={cn(
          "flex h-64 w-full min-w-0 flex-col overflow-y-auto rounded-xl border border-line bg-panel-raised p-2",
          resultsClassName,
        )}
      >
        {children}
      </div>
    ) : (
      <div className={cn("flex min-h-72 w-full min-w-0 flex-col", resultsClassName)}>
        {children}
      </div>
    );

  return (
    <div className={cn("flex w-full min-w-0 flex-col gap-3", className)}>
      <Toolbar data-tour={tour} className="w-full min-w-0 shrink-0">
        <Input
          id={searchId}
          name={searchName}
          type="search"
          autoComplete="off"
          aria-describedby={searchDescribedBy}
          value={query}
          onChange={(event) => onQueryChange(event.target.value)}
          placeholder={searchPlaceholder}
          aria-label={searchLabel ?? searchPlaceholder}
          className="min-w-0 flex-1 sm:min-w-48"
        />
        {controls}
      </Toolbar>
      {meta !== undefined && (
        <div
          className={cn(
            "flex min-h-6 w-full min-w-0 items-center justify-between gap-2 text-xs text-muted",
            metaClassName,
          )}
        >
          {meta}
        </div>
      )}
      {banner}
      {results}
      {footer}
    </div>
  );
}
