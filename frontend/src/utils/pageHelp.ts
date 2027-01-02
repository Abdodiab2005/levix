// file: frontend/src/utils/pageHelp.ts
// Single data source for the header "Page help" dialog across every view.
import type { ViewTab } from "../components/Sidebar";
import type { MessageKey } from "../i18n/translations";

export type PageHelpDetail =
  | MessageKey
  | { key: MessageKey; params: Record<string, string | number> };

export interface PageHelpEntry {
  /** One-sentence purpose of the current screen. */
  summary: MessageKey;
  /** Details moved out of the page body into the help dialog. */
  details: readonly PageHelpDetail[];
}

// Mirrors DEFAULT_REACTION_LIMITS in utils/reactionRules.ts (verified in tests/panel-phone-feedback.test.mjs).
const REACTION_LIMIT_PARAMS = {
  perReactor: 3,
  perChat: 10,
  perRule: 5,
  windowSeconds: 60,
  globalJobs: 2,
  candidateLimit: 100,
} as const;

export const PAGE_HELP: Record<ViewTab, PageHelpEntry> = {
  overview: {
    summary: "pageHelpOverviewSummary",
    details: ["pageHelpOverviewDetail1", "pageHelpOverviewDetail2"],
  },
  connection: {
    summary: "pageHelpConnectionSummary",
    details: ["pageHelpConnectionDetail1", "pageHelpConnectionDetail2"],
  },
  commands: {
    summary: "pageHelpCommandsSummary",
    details: ["pageHelpCommandsDetail1", "pageHelpCommandsDetail2"],
  },
  ai: {
    summary: "pageHelpAiSummary",
    details: ["pageHelpAiDetail1", "pageHelpAiDetail2"],
  },
  groups: {
    summary: "pageHelpGroupsSummary",
    details: ["pageHelpGroupsDetail1", "pageHelpGroupsDetail2"],
  },
  autodelete: {
    summary: "pageHelpAutoDeleteSummary",
    details: ["pageHelpAutoDeleteDetail1", "pageHelpAutoDeleteDetail2"],
  },
  reactions: {
    summary: "pageHelpReactionsSummary",
    details: [
      "reactionAutomationHint",
      "recoveryWindowHint",
      {
        key: "reactionLimits",
        params: REACTION_LIMIT_PARAMS,
      },
    ],
  },
  schedules: {
    summary: "pageHelpSchedulesSummary",
    details: ["pageHelpSchedulesDetail1", "pageHelpSchedulesDetail2"],
  },
  share: {
    summary: "pageHelpShareSummary",
    details: ["pageHelpShareDetail1"],
  },
  plus: {
    summary: "pageHelpPlusSummary",
    details: ["pageHelpPlusDetail1"],
  },
  settings: {
    summary: "pageHelpSettingsSummary",
    details: ["pageHelpSettingsDetail1", "pageHelpSettingsDetail2", "pageHelpSettingsDetail3"],
  },
  logs: {
    summary: "pageHelpLogsSummary",
    details: ["pageHelpLogsDetail1"],
  },
  stickers: {
    summary: "pageHelpStickersSummary",
    details: ["pageHelpStickersDetail1", "pageHelpStickersDetail2"],
  },
  pdf: {
    summary: "pageHelpPdfSummary",
    details: ["pageHelpPdfDetail1", "pageHelpPdfDetail2"],
  },
  todos: {
    summary: "pageHelpTodosSummary",
    details: ["pageHelpRecordsLocalDetail"],
  },
  debts: {
    summary: "pageHelpDebtsSummary",
    details: ["pageHelpRecordsLocalDetail"],
  },
  notes: {
    summary: "pageHelpNotesSummary",
    details: ["pageHelpRecordsLocalDetail"],
  },
  warnings: {
    summary: "pageHelpWarningsSummary",
    details: ["pageHelpRecordsLocalDetail"],
  },
};

export function resolvePageHelpDetail(
  detail: PageHelpDetail,
  t: (key: MessageKey) => string,
): string {
  if (typeof detail === "string") return t(detail);
  return t(detail.key).replace(/\{(\w+)\}/g, (token, name) =>
    Object.hasOwn(detail.params, name) ? String(detail.params[name]) : token,
  );
}
