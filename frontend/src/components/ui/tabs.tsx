// file: frontend/src/components/ui/tabs.tsx
import { type KeyboardEvent, type ReactNode, useEffect, useRef } from "react";
import { cn } from "../../utils/cn";

export interface TabOption<T extends string = string> {
  value: T;
  label: ReactNode;
  icon?: ReactNode;
}

interface TabBarProps<T extends string> {
  value: T;
  onChange: (value: T) => void;
  options: readonly TabOption<T>[];
  "aria-label": string;
  className?: string;
  /** Give every segment an equal column width. */
  equalWidth?: boolean;
  /** Disable all segments in the control. */
  disabled?: boolean;
}

function navigateTabs(event: KeyboardEvent<HTMLDivElement>) {
  if (!(event.target instanceof HTMLButtonElement) || event.target.disabled) return;
  const tabs = Array.from(
    event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="tab"]:not(:disabled)'),
  );
  const index = tabs.indexOf(event.target);
  if (index < 0) return;
  const rtl = getComputedStyle(event.currentTarget).direction === "rtl";
  let next: number;
  switch (event.key) {
    case "ArrowRight":
      next = (index + (rtl ? -1 : 1) + tabs.length) % tabs.length;
      break;
    case "ArrowLeft":
      next = (index + (rtl ? 1 : -1) + tabs.length) % tabs.length;
      break;
    case "Home":
      next = 0;
      break;
    case "End":
      next = tabs.length - 1;
      break;
    default:
      return;
  }
  event.preventDefault();
  tabs[next].focus({ preventScroll: true });
  tabs[next].scrollIntoView?.({ block: "nearest", inline: "nearest" });
  tabs[next].click();
}

function useSelectedTab(value: string) {
  const selectedRef = useRef<HTMLButtonElement>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: Selection moves the ref to a different button that must be revealed.
  useEffect(() => {
    selectedRef.current?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
  }, [value]);
  return selectedRef;
}

export function SegmentedControl<T extends string>({
  value,
  onChange,
  options,
  "aria-label": ariaLabel,
  className,
  equalWidth = false,
  disabled = false,
}: TabBarProps<T>) {
  const selectedRef = useSelectedTab(value);
  const focusValue = options.some((option) => option.value === value) ? value : options[0]?.value;
  return (
    <div
      role="tablist"
      aria-label={ariaLabel}
      aria-disabled={disabled || undefined}
      onKeyDown={disabled ? undefined : navigateTabs}
      className={cn(
        "max-w-full rounded-xl border border-line bg-panel-raised p-1",
        equalWidth
          ? "grid w-full grid-flow-col auto-cols-fr gap-1"
          : "inline-flex flex-nowrap overflow-x-auto no-scrollbar",
        disabled && "opacity-60",
        className,
      )}
    >
      {options.map((option) => {
        const selected = option.value === value;
        return (
          <button
            key={option.value}
            ref={selected ? selectedRef : undefined}
            type="button"
            role="tab"
            disabled={disabled}
            aria-selected={selected}
            tabIndex={!disabled && option.value === focusValue ? 0 : -1}
            onClick={() => {
              if (!disabled) onChange(option.value);
            }}
            className={cn(
              "inline-flex min-h-12 min-w-12 items-center justify-center gap-1.5 rounded-lg px-3 text-xs font-semibold transition-colors md:min-h-10 md:min-w-10",
              "disabled:cursor-not-allowed disabled:opacity-50",
              equalWidth
                ? "w-full min-w-0 px-2.5 text-center leading-tight"
                : "shrink-0 whitespace-nowrap",
              selected
                ? "bg-selected font-bold text-brand-cyan"
                : "text-muted hover:text-text-main",
            )}
          >
            {option.icon && (
              <span aria-hidden className="shrink-0">
                {option.icon}
              </span>
            )}
            <span className={equalWidth ? "min-w-0 truncate" : undefined}>{option.label}</span>
          </button>
        );
      })}
    </div>
  );
}

/**
 * Separate pills in one horizontally scrollable row (Sticker Studio, Settings,
 * Feedback). Every tab keeps a visible label at every width; the selected tab
 * is scrolled into view. No icon-only compact mode and no wrapping.
 */
export function Tabs<T extends string>({
  value,
  onChange,
  options,
  "aria-label": ariaLabel,
  className,
}: TabBarProps<T>) {
  const selectedRef = useSelectedTab(value);
  const focusValue = options.some((option) => option.value === value) ? value : options[0]?.value;
  return (
    <div
      role="tablist"
      aria-label={ariaLabel}
      onKeyDown={navigateTabs}
      className={cn(
        "flex flex-nowrap items-center gap-1 overflow-x-auto no-scrollbar sm:gap-2",
        className,
      )}
    >
      {options.map((option) => {
        const selected = option.value === value;
        return (
          <button
            key={option.value}
            ref={selected ? selectedRef : undefined}
            type="button"
            role="tab"
            aria-selected={selected}
            tabIndex={option.value === focusValue ? 0 : -1}
            onClick={() => onChange(option.value)}
            className={cn(
              "inline-flex min-h-12 min-w-12 shrink-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-xl px-4 text-sm font-bold transition-colors md:min-h-10 md:min-w-10",
              selected
                ? "bg-selected text-brand-cyan"
                : "text-muted hover:bg-panel-hover hover:text-text-main",
            )}
          >
            {option.icon}
            <span>{option.label}</span>
          </button>
        );
      })}
    </div>
  );
}
