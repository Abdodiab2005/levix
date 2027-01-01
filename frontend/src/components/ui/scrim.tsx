import type { ComponentPropsWithoutRef } from "react";
import { cn } from "../../utils/cn";

/** The backdrop behind a dialog, sheet or drawer. Pressing it closes the layer. */
export function Scrim({
  label,
  className,
  ...props
}: Omit<ComponentPropsWithoutRef<"button">, "aria-label" | "type"> & { label: string }) {
  return (
    <button
      type="button"
      aria-label={label}
      className={cn("inset-0 cursor-default border-0 bg-scrim p-0", className)}
      {...props}
    />
  );
}
