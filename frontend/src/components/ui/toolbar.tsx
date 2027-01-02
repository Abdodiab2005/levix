// file: frontend/src/components/ui/toolbar.tsx
import { type ComponentPropsWithoutRef, forwardRef } from "react";
import { cn } from "../../utils/cn";

/** Search grows, then filter, sort, and overflow sit at the end. One row on phones. */
export const Toolbar = forwardRef<HTMLDivElement, ComponentPropsWithoutRef<"div">>(function Toolbar(
  { className, ...props },
  ref,
) {
  return (
    <div
      ref={ref}
      className={cn(
        "flex flex-nowrap items-center gap-2 md:flex-wrap max-md:[&>input]:min-w-0",
        className,
      )}
      {...props}
    />
  );
});
