// Regression checks for the mobile-panel feedback items:
// fixed-geometry header, per-page help, SearchList adoption, equal-width pairing,
// AI toggle & disabled inputs, Commands prefix shortcut, and Settings About redirect.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { PAGE_HELP, resolvePageHelpDetail } from "../frontend/src/utils/pageHelp.ts";
import { isLegacyAboutHash } from "../frontend/src/utils/panelNavigation.ts";
import { DEFAULT_REACTION_LIMITS } from "../frontend/src/utils/reactionRules.ts";
import { equal, finish, ok, ROOT, section } from "./harness.mjs";

const read = (rel) => readFileSync(join(ROOT, rel), "utf8");
const en = JSON.parse(read("i18n/en/dashboard.json"));

section("Item 1 & 2: Header locks LTR layout and exposes separate Page Help with one data source");
{
  const header = read("frontend/src/components/Header.tsx");
  ok(
    "header sets dir=ltr for consistent RTL/LTR button placement",
    /<header[\s\S]*?dir="ltr"/.test(header),
  );
  ok("header brand text preserves language direction", header.includes('dir="auto"'));
  ok("header has separate info page-help button", header.includes('id="btn-header-page-help"'));
  ok("header keeps the ? help menu", header.includes('id="btn-header-guide"'));
  ok("header reads page help from PAGE_HELP", header.includes("PAGE_HELP[view]"));
  ok("page help dialog offers the screen tour", header.includes("startTourFromHelp"));

  const allViews = [
    "overview",
    "connection",
    "commands",
    "ai",
    "groups",
    "autodelete",
    "reactions",
    "schedules",
    "share",
    "plus",
    "settings",
    "logs",
    "stickers",
    "pdf",
    "todos",
    "debts",
    "notes",
    "warnings",
  ];
  equal(
    "PAGE_HELP covers all 18 views",
    Object.keys(PAGE_HELP).sort().join(","),
    [...allViews].sort().join(","),
  );
  for (const view of allViews) {
    const entry = PAGE_HELP[view];
    ok(
      `PAGE_HELP.${view} summary exists in en`,
      typeof en[entry.summary] === "string" && en[entry.summary].length > 0,
    );
    ok(`PAGE_HELP.${view} has at least one detail`, entry.details.length > 0);
    for (const detail of entry.details) {
      const resolved = resolvePageHelpDetail(detail, (k) => en[k] || "");
      ok(
        `PAGE_HELP.${view} resolves non-empty detail`,
        resolved.length > 0 && !resolved.includes("{"),
      );
    }
  }
}

section("Item 3: Reaction rules page moves verbose explanations out of page body");
{
  const rx = read("frontend/src/views/reactions/ReactionRulesView.tsx");
  ok(
    "ReactionRulesView does not inline reactionAutomationHint",
    !rx.includes("reactionAutomationHint"),
  );
  ok("ReactionRulesView does not inline recoveryWindowHint", !rx.includes("recoveryWindowHint"));
  ok("ReactionRulesView does not inline reactionLimits", !rx.includes("reactionLimits"));
  ok(
    "PAGE_HELP.reactions carries reactionAutomationHint",
    PAGE_HELP.reactions.details.includes("reactionAutomationHint"),
  );
  ok(
    "PAGE_HELP.reactions carries recoveryWindowHint",
    PAGE_HELP.reactions.details.includes("recoveryWindowHint"),
  );
  const limitEntry = PAGE_HELP.reactions.details.find(
    (item) => typeof item === "object" && item.key === "reactionLimits",
  );
  ok(
    "PAGE_HELP.reactions carries reactionLimits matching DEFAULT_REACTION_LIMITS",
    Boolean(limitEntry),
  );
  if (limitEntry && typeof limitEntry === "object") {
    equal("perReactor matches", limitEntry.params.perReactor, DEFAULT_REACTION_LIMITS.perReactor);
    equal("perChat matches", limitEntry.params.perChat, DEFAULT_REACTION_LIMITS.perChat);
    equal("perRule matches", limitEntry.params.perRule, DEFAULT_REACTION_LIMITS.perRule);
    equal(
      "windowSeconds matches",
      limitEntry.params.windowSeconds,
      Math.round(DEFAULT_REACTION_LIMITS.windowMs / 1000),
    );
    equal("globalJobs matches", limitEntry.params.globalJobs, DEFAULT_REACTION_LIMITS.globalJobs);
    equal(
      "candidateLimit matches",
      limitEntry.params.candidateLimit,
      DEFAULT_REACTION_LIMITS.candidateLimit,
    );
  }
}

section("Item 4: Shared SearchList sits above results across every searched list");
{
  const searchList = read("frontend/src/components/ui/search-list.tsx");
  ok(
    "SearchList renders Toolbar before results",
    searchList.indexOf("<Toolbar") < searchList.indexOf("{results}"),
  );
  const consumers = [
    "frontend/src/views/CommandsView.tsx",
    "frontend/src/views/GroupsView.tsx",
    "frontend/src/views/autoDelete/AutoDeleteView.tsx",
    "frontend/src/views/SchedulesView.tsx",
    "frontend/src/views/schedules/StatusFields.tsx",
    "frontend/src/views/records/DataPattern.tsx",
    "frontend/src/views/stickers/LibraryView.tsx",
    "frontend/src/views/plus/MessagesTab.tsx",
    "frontend/src/views/plus/VisibilityTab.tsx",
    "frontend/src/components/RecipientPicker.tsx",
    "frontend/src/views/reactions/ReactionRuleEditor.tsx",
  ];
  for (const rel of consumers) {
    const src = read(rel);
    ok(`${rel} uses SearchList`, src.includes("<SearchList"));
  }
}

section(
  "Item 5, 7, 8, 9: Connection pairing, AI toggle/disable, Commands prefix shortcut, Settings About removal",
);
{
  const conn = read("frontend/src/views/ConnectionView.tsx");
  ok("ConnectionView uses equalWidth on pairing SegmentedControl", conn.includes("equalWidth"));
  ok(
    "ConnectionView passes primaryAction to ConnectedAccountCard",
    conn.includes("primaryAction={cardPrimaryAction}"),
  );

  const ai = read("frontend/src/views/AIAssistantView.tsx");
  const toggleBlock = ai.slice(
    ai.indexOf('data-tour="ai-agent"'),
    ai.indexOf('data-tour="ai-agent"') + 250,
  );
  ok(
    "AI agent toggle uses aria-label with no visible label",
    toggleBlock.includes('aria-label={t("aiAgentEnabled")}') &&
      !/(?<!aria-)label=\{/.test(toggleBlock),
  );
  ok(
    "AI page shows one-line disabled hint when agent is off",
    ai.includes('t("aiAgentDisabledHint")'),
  );
  ok(
    "AI page disables provider, key, and model inputs when off",
    ai.includes("disabled={!agentOn}"),
  );

  const commands = read("frontend/src/views/CommandsView.tsx");
  ok(
    "CommandsView shows active prefix and links to Settings prefix",
    commands.includes("<CodeText>{prefix}</CodeText>") &&
      commands.includes('href="#settings/general/prefix"'),
  );
  ok(
    "CommandsView no longer embeds a duplicate SaveField prefix editor",
    !commands.includes("<SaveField"),
  );

  const settings = read("frontend/src/views/SettingsView.tsx");
  ok(
    "SettingsView removed the About Levix tab",
    !settings.includes("<AboutPanel") && !settings.includes('value: "about"'),
  );
  equal("isLegacyAboutHash matches #settings/about", isLegacyAboutHash("#settings/about"), true);
  equal(
    "isLegacyAboutHash ignores #settings/general",
    isLegacyAboutHash("#settings/general"),
    false,
  );
}

finish();
