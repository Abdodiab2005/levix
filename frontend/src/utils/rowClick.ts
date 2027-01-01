import type { MouseEvent } from "react";

const INTERACTIVE = "a, button, input, select, textarea, label, [role]";

/**
 * True when a click on a row should open that row's details: not on a control
 * inside it, not from a portal (menus bubble through React), not after the
 * reader selected text. Keyboard users have the row's own details button.
 */
export function isRowClick(event: MouseEvent<HTMLElement>): boolean {
  const target = event.target as HTMLElement;
  if (!event.currentTarget.contains(target) || target.closest(INTERACTIVE)) return false;
  return !window.getSelection()?.toString();
}
