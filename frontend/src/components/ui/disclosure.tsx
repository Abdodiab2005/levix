import { ChevronDown } from "lucide-react";
import { type ReactNode, useId, useState } from "react";
import { cn } from "../../utils/cn";
import { Button } from "./button";
import { Card } from "./card";

export type DisclosureVariant = "card" | "flat";

export interface DisclosureProps {
  summary: ReactNode;
  children: ReactNode;
  /** Opens on first render. Pass a key when changing it should reset state. */
  defaultOpen?: boolean;
  /** `card` (default) wraps in a Card; use `flat` inside a Card so cards never nest. */
  variant?: DisclosureVariant;
  className?: string;
}

/** A compact expandable region that opens without moving keyboard focus. */
export function Disclosure({
  summary,
  children,
  defaultOpen = false,
  variant = "card",
  className,
}: DisclosureProps) {
  const [open, setOpen] = useState(defaultOpen);
  const id = useId();
  const flat = variant === "flat";
  const body = (
    <>
      <Button
        variant="ghost"
        className={cn(
          "h-auto w-full justify-between gap-3 text-start focus-visible:-outline-offset-3",
          flat ? "px-0 py-2.5" : "p-4",
        )}
        aria-expanded={open}
        aria-controls={id}
        id={`${id}-trigger`}
        onClick={() => setOpen((value) => !value)}
      >
        <span className="min-w-0 flex-1">{summary}</span>
        <ChevronDown
          size={18}
          aria-hidden
          className={`shrink-0 transition-transform motion-reduce:transition-none ${open ? "rotate-180" : ""}`}
        />
      </Button>
      <section
        id={id}
        aria-labelledby={`${id}-trigger`}
        aria-hidden={!open}
        inert={!open}
        className={`grid transition-[grid-template-rows] duration-200 motion-reduce:transition-none ${open ? "grid-rows-[1fr]" : "grid-rows-[0fr]"}`}
      >
        <div className="min-h-0 overflow-hidden">
          <div className={flat ? "pt-2" : "border-t border-line p-4"}>{children}</div>
        </div>
      </section>
    </>
  );

  if (flat) {
    return <div className={cn("min-w-0 border-t border-line", className)}>{body}</div>;
  }

  return (
    <Card padded={false} className={cn("min-w-0 self-start overflow-hidden", className)}>
      {body}
    </Card>
  );
}
