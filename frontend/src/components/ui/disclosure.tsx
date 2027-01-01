import { ChevronDown } from "lucide-react";
import { type ReactNode, useId, useState } from "react";
import { cn } from "../../utils/cn";
import { Button } from "./button";
import { Card } from "./card";

export interface DisclosureProps {
  summary: ReactNode;
  children: ReactNode;
  /** Opens on first render. Pass a key when changing it should reset state. */
  defaultOpen?: boolean;
  className?: string;
}

/** A compact card whose detail region opens without moving keyboard focus. */
export function Disclosure({ summary, children, defaultOpen = false, className }: DisclosureProps) {
  const [open, setOpen] = useState(defaultOpen);
  const id = useId();
  return (
    <Card padded={false} className={cn("min-w-0 self-start overflow-hidden", className)}>
      <Button
        variant="ghost"
        className="h-auto w-full justify-between gap-3 p-4 text-start focus-visible:-outline-offset-3"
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
          <div className="border-t border-line p-4">{children}</div>
        </div>
      </section>
    </Card>
  );
}
