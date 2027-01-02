import type { ViewTab } from "../components/Sidebar";
import type { MessageKey } from "../i18n/translations";

// Places group existing routes. Their first view is the navigation target.
export const dailyPlaces = [
  { label: "overview", views: ["overview"] },
  { label: "workspace", views: ["pdf", "stickers", "todos", "debts", "notes", "warnings"] },
  { label: "automations", views: ["schedules", "reactions", "autodelete"] },
] as const satisfies readonly { label: MessageKey; views: readonly [ViewTab, ...ViewTab[]] }[];

export function placeFor(view: ViewTab) {
  return dailyPlaces.find(({ views }) => views.some((child) => child === view));
}

const manage = [
  "connection",
  "groups",
  "commands",
  "ai",
  "plus",
  "settings",
  "logs",
] as const satisfies readonly ViewTab[];

export function manageViews(plusAvailable: boolean | null) {
  return manage.filter((view) => view !== "plus" || plusAvailable === true);
}

export const AI_TABS = ["model", "behaviour", "voice"] as const;
export type AiTab = (typeof AI_TABS)[number];

export function aiTabFromHash(hash: string): AiTab {
  const parts = hash.replace(/^#\/?/, "").split("/");
  if (parts[0] === "ai" && parts[1] && (AI_TABS as readonly string[]).includes(parts[1])) {
    return parts[1] as AiTab;
  }
  return "model";
}

export function aiHash(tab: AiTab = "model"): string {
  return `ai/${tab}`;
}

/** `#settings/about` moved to the About dialog in the `?` menu. */
export function isLegacyAboutHash(hash: string): boolean {
  const parts = hash.replace(/^#\/?/, "").split("/");
  return parts[0] === "settings" && parts[1] === "about";
}
