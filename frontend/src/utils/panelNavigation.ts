import type { ViewTab } from "../components/Sidebar";
import type { MessageKey } from "../i18n/translations";

// Places group existing routes. Their first view is the navigation target.
export const dailyPlaces = [
  { label: "overview", views: ["overview"] },
  { label: "workspace", views: ["pdf", "stickers"] },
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
