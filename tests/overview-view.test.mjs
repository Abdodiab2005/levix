// Static and pure-logic tests for Home. No React import.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { cleanAccountName } from "../frontend/src/utils/accountCardState.ts";
import {
  buildAttentionItems,
  buildOverviewDestinations,
  buildQuickActions,
  countActiveSchedules,
  countOpenTodos,
  filterOverviewDestinations,
  isActiveProviderKeyConfigured,
  isReactionOutcomeFailure,
  selectOpenTodos,
  selectUpcomingSchedules,
  summarizeHomeDebts,
} from "../frontend/src/views/overview/overviewData.ts";
import { equal, finish, ok, ROOT, section } from "./harness.mjs";

const overview = readFileSync(join(ROOT, "frontend/src/views/OverviewView.tsx"), "utf8");

section("OverviewView section order and design contract");
{
  const greetingIdx = overview.indexOf("<HomeGreeting");
  const shortcutsIdx = overview.indexOf('aria-label={t("shortcuts")}');
  const attentionIdx = overview.indexOf('t("overviewNeedsAttentionTitle")');
  const cardIdx = overview.indexOf("<ConnectedAccountCard");
  const upcomingIdx = overview.indexOf('t("overviewUpcomingTitle")');
  const statsIdx = overview.indexOf('data-tour="overview-stats"');

  ok("greeting precedes shortcuts", greetingIdx > 0 && shortcutsIdx > greetingIdx);
  ok("date uses the panel locale", overview.includes("toLocaleDateString(language,"));
  ok(
    "greeting owns one search field with real destination filtering",
    overview.includes('t("overviewSearchPlaceholder")') &&
      overview.includes("filterOverviewDestinations(destinations, search)"),
  );
  const visualSrc = readFileSync(
    join(ROOT, "frontend/src/components/levix/LevixVisual.tsx"),
    "utf8",
  );
  ok(
    "home greeting scene is decorative",
    overview.includes("<LevixHomeScene") && /<img[^>]*\balt=""/.test(visualSrc),
  );
  ok("attention follows shortcuts", attentionIdx > shortcutsIdx);
  ok("compact account card follows attention", cardIdx > attentionIdx);
  ok("Up next follows account card", upcomingIdx > cardIdx);
  ok("Up next has an empty state", overview.includes('t("overviewUpcomingEmpty")'));
  ok("StatTile grid follows Up next", statsIdx > upcomingIdx && overview.includes("<StatTile"));
  const statsSectionIdx = overview.indexOf('title={t("overviewStatsTitle")}');
  ok(
    "stats grid is wrapped in Section with overviewStatsTitle",
    statsSectionIdx > upcomingIdx && statsIdx > statsSectionIdx,
  );
  ok(
    "stats render hierarchically with every number tappable to its page",
    overview.includes("primaryStats") &&
      overview.includes("secondaryStats") &&
      overview.includes('onNavigate("connection")') &&
      overview.includes('onNavigate("groups")') &&
      overview.includes('onNavigate("commands")') &&
      overview.includes('onNavigate("schedules")') &&
      overview.includes('onNavigate("notes")'),
  );
  ok("old duplicate sidebar nav cards are removed", !overview.includes("quickNavCards"));
  ok("uses ListRow from ui barrel", overview.includes("<ListRow"));
}

section("Needs Attention: only real issues appear and healthy state is empty");
{
  const healthy = buildAttentionItems({
    status: { state: "connected", connected: true, linked: true },
    settings: [
      { key: "ai_provider", value: "gemini" },
      { key: "gemini_api_key", configured: true },
    ],
    plusStatus: {
      configured: true,
      entitlement: { state: "active", until: null, reason: null },
      extension: { state: "active" },
    },
    plusAvailable: true,
    schedules: [
      {
        id: "1",
        type: "once",
        targetJid: "201234567890@s.whatsapp.net",
        message: "hi",
        when: "Tomorrow",
        status: "active",
        lastDeliveryStatus: "success",
      },
    ],
    reactions: {
      automation: { enabled: true, revision: "r1" },
      rules: [
        {
          id: "rule1",
          revision: "1",
          chatJid: "201234567890@s.whatsapp.net",
          chatName: "Owner",
          priority: 100,
          enabled: true,
          enabledAt: 1,
          valid: true,
          statuses: ["READY"],
          overlaps: [],
          definition: {
            version: 1,
            emoji: "👍",
            transitions: ["add"],
            originalTypes: ["text"],
            senders: { role: "owner", ids: [] },
            action: "ping",
            destination: { mode: "same_chat" },
          },
          runtime: { lastCode: "DELIVERED", lastAt: 10, counts: {} },
        },
      ],
    },
  });
  equal("healthy state produces zero attention items", healthy.length, 0);

  // Linked but unexpectedly disconnected + active AI provider without key + Plus expired (when offered)
  // + failed schedule + failed reaction outcome.
  // Intentional pauses (such as paused reaction automation or an idle stopped session) raise nothing.
  const issues = buildAttentionItems({
    status: { state: "disconnected", connected: false, linked: true },
    settings: [
      { key: "ai_provider", value: "anthropic" },
      { key: "gemini_api_key", configured: true },
      { key: "anthropic_api_key", configured: false },
    ],
    plusStatus: {
      configured: true,
      entitlement: { state: "billing_retry", until: null, reason: null },
      extension: { state: "inactive" },
    },
    plusAvailable: true,
    schedules: [
      {
        id: "s1",
        type: "once",
        targetJid: "201234567890@s.whatsapp.net",
        message: "failed msg",
        when: "Today",
        status: "active",
        lastDeliveryStatus: "failed",
      },
    ],
    reactions: {
      automation: { enabled: false, revision: "r1" },
      rules: [
        {
          id: "rule1",
          revision: "1",
          chatJid: "201234567890@s.whatsapp.net",
          chatName: "Owner",
          priority: 100,
          enabled: true,
          enabledAt: 1,
          valid: true,
          statuses: ["AUTOMATION_OFF"],
          overlaps: [],
          definition: {
            version: 1,
            emoji: "👍",
            transitions: ["add"],
            originalTypes: ["text"],
            senders: { role: "owner", ids: [] },
            action: "ping",
            destination: { mode: "same_chat" },
          },
          runtime: { lastCode: "ACTION_FAILED", lastAt: 10, counts: {} },
        },
      ],
    },
  });

  equal(
    "actionable faults detected while intentional pauses raise nothing",
    issues.map((item) => item.id).join(","),
    "session,ai_key,plus,schedule_failed,reactions_failed",
  );

  // Stop leaves linked session in idle -> produces zero session attention items (intentional pause)
  const idleSession = buildAttentionItems({
    status: { state: "idle", connected: false, linked: true },
  });
  equal("idle stopped session produces zero attention items", idleSession.length, 0);

  // Plus not offered on this platform -> no Plus attention item even if entitlement is expired
  const noPlusPlatform = buildAttentionItems({
    status: { state: "connected", connected: true, linked: true },
    plusStatus: {
      configured: false,
      entitlement: { state: "expired", until: null, reason: null },
      extension: { state: "absent" },
    },
    plusAvailable: false,
  });
  equal("Plus attention hidden where Plus is not offered", noPlusPlatform.length, 0);

  equal(
    "routine admission outcomes (DELIVERED, NO_MATCH, DUPLICATE, RATE_LIMIT, CAPACITY, BUSY, REACTION_CANCELLED) are not reaction failures",
    isReactionOutcomeFailure("DELIVERED") ||
      isReactionOutcomeFailure("NO_MATCH") ||
      isReactionOutcomeFailure("DUPLICATE") ||
      isReactionOutcomeFailure("RATE_LIMIT") ||
      isReactionOutcomeFailure("CAPACITY") ||
      isReactionOutcomeFailure("REACTION_CAPACITY") ||
      isReactionOutcomeFailure("BUSY") ||
      isReactionOutcomeFailure("REACTION_CANCELLED"),
    false,
  );
  equal(
    "REACTION_CANCELLED is not a failure",
    isReactionOutcomeFailure("REACTION_CANCELLED"),
    false,
  );

  const cancelledReaction = buildAttentionItems({
    status: { state: "connected", connected: true, linked: true },
    reactions: {
      automation: { enabled: false, revision: "r1" },
      rules: [
        {
          id: "r1",
          enabled: true,
          runtime: { lastCode: "REACTION_CANCELLED" },
        },
      ],
    },
  });
  equal("REACTION_CANCELLED produces zero attention items", cancelledReaction.length, 0);

  equal(
    "ACTION_FAILED is a real reaction failure",
    isReactionOutcomeFailure("ACTION_FAILED"),
    true,
  );
  equal(
    "active provider key check follows ai_provider",
    isActiveProviderKeyConfigured([
      { key: "ai_provider", value: "openai" },
      { key: "gemini_api_key", configured: true },
      { key: "openai_api_key", configured: false },
    ]),
    false,
  );
}

section("cleanAccountName rejects raw JID strings and invalid values");
{
  equal("rejects phone JID", cleanAccountName("201234567890@s.whatsapp.net"), null);
  equal("rejects LID JID", cleanAccountName("1234567890@lid"), null);
  equal("rejects group JID", cleanAccountName("12345-6789@g.us"), null);
  equal("rejects tilde", cleanAccountName("~"), null);
  equal("rejects whitespace", cleanAccountName("   "), null);
  equal("rejects null/undefined", cleanAccountName(null), null);
  equal("accepts valid display name", cleanAccountName("  Levix Owner  "), "Levix Owner");
}

section("OverviewView design contract: isolated phone labels, refresh button, and reconnect fetch");
{
  ok("overview isolates phone label in CodeText", overview.includes("<CodeText"));
  ok("overview does not re-fetch on session transitions", !overview.includes("statusRefreshKey"));
  ok(
    "overview has an explicit refresh IconButton with label",
    overview.includes("<IconButton") && overview.includes('label={t("overviewRefresh")}'),
  );
  ok(
    "refresh IconButton is passed as Section actions",
    overview.includes('title={t("overviewStatsTitle")}') &&
      overview.includes("actions=") &&
      overview.includes('label={t("overviewRefresh")}'),
  );
  ok("no standalone justify-end row holds the refresh button", !overview.includes("justify-end"));
  ok(
    "overview refetches on reconnect (when connected after not being connected)",
    overview.includes("!prevConnectedRef.current && isConnected"),
  );
}

section("OverviewView stats section header and i18n key presence in all catalogs");
{
  const catalogs = Object.fromEntries(
    ["en", "ar", "pt-BR", "es-419"].map((locale) => [
      locale,
      JSON.parse(readFileSync(join(ROOT, "i18n", locale, "dashboard.json"), "utf8")),
    ]),
  );
  for (const [locale, catalog] of Object.entries(catalogs)) {
    for (const key of [
      "overview",
      "goodMorning",
      "goodAfternoon",
      "goodEvening",
      "shortcuts",
      "overviewSearchPlaceholder",
      "overviewQuickStickers",
      "overviewQuickAutomation",
      "pdfMerge",
      "overviewQuickAddSchedule",
      "navCommands",
      "overviewUpcomingTitle",
      "overviewUpcomingEmpty",
      "overviewStatsTitle",
    ]) {
      ok(
        `${locale} has ${key}`,
        typeof catalog[key] === "string" && catalog[key].trim().length > 0,
      );
    }
  }
  equal("the overview route is named Home", catalogs.en.overview, "Home");
  equal("schedule shortcut", catalogs.en.overviewQuickAddSchedule, "New schedule");
  equal("commands shortcut", catalogs.en.navCommands, "Commands");
  equal("the agenda is named Up next", catalogs.en.overviewUpcomingTitle, "Up next");
  equal(
    "English overviewStatsTitle is 'At a glance'",
    catalogs.en.overviewStatsTitle,
    "At a glance",
  );
}

section("OverviewView summary load generation fencing");
{
  ok(
    "overview declares summary generation ref",
    overview.includes("summaryGenerationRef = useRef(0)"),
  );
  ok(
    "overview increments generation on each summary load",
    overview.includes("const generation = ++summaryGenerationRef.current"),
  );
  ok(
    "overview drops stale results when generation is not latest",
    overview.includes("if (summaryGenerationRef.current !== generation) return"),
  );
  ok(
    "overview fences loading and refreshing state to latest generation",
    overview.includes("if (summaryGenerationRef.current === generation)"),
  );
  ok(
    "latest generation clears both loading and refreshing in finally",
    overview.includes("setLoading(false)") &&
      overview.includes("setRefreshing(false)") &&
      !overview.includes("if (isRefresh) setRefreshing(false)"),
  );

  // Pure logic simulation of out-of-order async responses:
  // Request 1 starts as manual refresh (gen 1, isRefresh=true, slower mount/refresh)
  // Request 2 starts as reconnect load (gen 2, isRefresh=false, faster reconnect)
  // Request 2 completes first and sets state for Gen 2, clearing loading AND refreshing in finally
  // Request 1 completes later: its results, error toast, and flag updates are dropped
  let genCounter = 0;
  let appliedGen = null;
  let appliedTotal = null;
  let loadingState = false;
  let refreshingState = false;
  let toastError = null;

  const simulateLoad = async (gen, isRefresh, total, shouldError, delayMs) => {
    loadingState = true;
    if (isRefresh) refreshingState = true;
    try {
      await new Promise((resolve) => setTimeout(resolve, delayMs));
      if (genCounter !== gen) return; // Stale generation fenced
      if (shouldError) {
        toastError = "Failed";
      } else {
        appliedGen = gen;
        appliedTotal = total;
      }
    } finally {
      if (genCounter === gen) {
        loadingState = false;
        refreshingState = false;
      }
    }
  };

  const g1 = ++genCounter;
  const p1 = simulateLoad(g1, true, 10, true, 40); // manual refresh (isRefresh=true) that is slow
  const g2 = ++genCounter;
  const p2 = simulateLoad(g2, false, 25, false, 10); // reconnect load (isRefresh=false) superseding gen 1

  await Promise.all([p1, p2]);

  equal("applied generation is newest (gen 2)", appliedGen, 2);
  equal("applied total is from newest (gen 2)", appliedTotal, 25);
  equal("stale error from older generation was suppressed", toastError, null);
  equal("loading state is cleared after newest generation completes", loadingState, false);
  equal("refreshing state is cleared by winning latest generation", refreshingState, false);
}

section("countActiveSchedules and countOpenTodos compute full totals before bounding");
{
  const fiveSchedules = [
    { id: "1", status: "active", when: "Soon" },
    { id: "2", status: "active", when: "Later" },
    { id: "3", status: "active", when: "Tomorrow" },
    { id: "4", status: "active", when: "Next week" },
    { id: "5", status: "paused", when: "Someday" },
  ];
  equal("countActiveSchedules returns 4 active schedules", countActiveSchedules(fiveSchedules), 4);
  equal("selectUpcomingSchedules bounds to 3", selectUpcomingSchedules(fiveSchedules, 3).length, 3);

  const todoRows = [
    { tasks: ["Buy milk", "Walk dog", { text: "Done task", done: true }] },
    { tasks: ["Read book", { title: "Completed task", completed: true }, "Write code"] },
  ];
  equal("countOpenTodos counts 4 open tasks", countOpenTodos(todoRows), 4);
  const later = [...Array(10).fill({ tasks: [] }), { tasks: ["Next task"] }];
  equal("open tasks can follow ten empty rows", selectOpenTodos(later, 5)[0]?.text, "Next task");
  ok(
    "Home selects from all rows before limiting",
    overview.includes("selectOpenTodos(allTodos, 5)"),
  );
}

section("Home shortcuts are one row of four real operational routes");
{
  const actions = buildQuickActions();
  equal(
    "four ordered shortcut hashes",
    actions.map((a) => a.hash).join(","),
    "#pdf,#stickers,#schedules,#commands",
  );
  ok("shortcuts link to their action hash", overview.includes("href={action.hash}"));
  equal(
    "quick actions are the four phone destinations",
    actions.map((a) => a.id).join(","),
    "pdf,stickers,schedules,commands",
  );
  equal(
    "quick action labels stay translated",
    actions.map((a) => a.labelKey).join(","),
    "pdfMerge,overviewQuickStickers,overviewQuickAutomation,navCommands",
  );
}

section("Home search filters real destinations by translated names and aliases");
{
  const titles = {
    overview: "Home",
    pdf: "Merge PDFs",
    stickers: "Sticker Studio",
    schedules: "Scheduled Messages",
    commands: "Command Catalog",
    settings: "Settings",
  };
  const destinations = buildOverviewDestinations(titles, [
    { view: "pdf", label: "PDF" },
    { view: "stickers", label: "Stickers" },
    { view: "schedules", label: "New automation" },
    { view: "commands", label: "Commands" },
  ]);
  equal(
    "every destination points at its real hash",
    destinations.map((d) => d.hash).join(","),
    "#overview,#pdf,#stickers,#schedules,#commands,#settings",
  );
  equal("blank query returns no results", filterOverviewDestinations(destinations, "  ").length, 0);
  equal(
    "matches translated title",
    filterOverviewDestinations(destinations, "home")
      .map((d) => d.view)
      .join(","),
    "overview",
  );
  equal(
    "matches quick-action alias case-insensitively",
    filterOverviewDestinations(destinations, "AUTOMATION")
      .map((d) => d.view)
      .join(","),
    "schedules",
  );
  equal(
    "unknown query returns no results",
    filterOverviewDestinations(destinations, "zzz").length,
    0,
  );
}

section("Upcoming schedules and open todos cap at 3 and 5 and omit raw JIDs");
{
  const schedules = [
    {
      id: "paused-1",
      type: "once",
      targetJid: "201234567890@s.whatsapp.net",
      message: "Paused",
      when: "Soon",
      status: "paused",
      scheduledTime: 100,
    },
    {
      id: "s-later",
      type: "once",
      targetJid: "201234567890@s.whatsapp.net",
      message: "Later",
      when: "Later",
      status: "active",
      scheduledTime: 300,
    },
    {
      id: "s-sooner",
      type: "once",
      targetJid: "201234567890@s.whatsapp.net",
      message: "Sooner",
      when: "Sooner",
      status: "active",
      scheduledTime: 200,
    },
    {
      id: "s-rec-1",
      type: "recurring",
      targetJid: "201234567890@s.whatsapp.net",
      message: "Daily 1",
      when: "Daily",
      status: "active",
      createdAt: 10,
    },
    {
      id: "s-rec-2",
      type: "recurring",
      targetJid: "201234567890@s.whatsapp.net",
      message: "Daily 2",
      when: "Daily",
      status: "active",
      createdAt: 20,
    },
  ];
  const nextThree = selectUpcomingSchedules(schedules, 3);
  equal(
    "selects top 3 active schedules ordered by next time",
    nextThree.map((s) => s.id).join(","),
    "s-sooner,s-later,s-rec-1",
  );

  const todos = selectOpenTodos(
    [
      {
        user_id: "201234567890@s.whatsapp.net",
        tasks: ["Task 1", "Task 2", { text: "Done task", done: true }, "Task 3"],
      },
      {
        user_id: "987654321098765@lid",
        tasks: ["Task 4", "Task 5", "Task 6"],
      },
    ],
    5,
  );
  equal("caps open todos at 5 and skips completed items", todos.length, 5);
  equal(
    "open todo texts match",
    todos.map((item) => item.text).join(","),
    "Task 1,Task 2,Task 3,Task 4,Task 5",
  );
  ok(
    "selected todos do not expose user_id JIDs",
    todos.every((item) => !("user_id" in item) && !item.text.includes("@")),
  );
}

section("Home debts summary shows unsettled totals per currency, 3 latest, and notes count");
{
  const summary = summarizeHomeDebts(
    [
      {
        id: 1,
        amount: 100,
        currency: "USD",
        description: "Old",
        created_at: 10,
        settled: false,
        debtorName: "Alice",
      },
      {
        id: 2,
        amount: 50,
        currency: "USD",
        description: "Settled",
        created_at: 20,
        settled: true,
        debtorName: "Bob",
      },
      {
        id: 3,
        amount: 250,
        currency: "EGP",
        description: "Rent",
        created_at: 30,
        settled: false,
        debtorName: "201111111111@s.whatsapp.net",
      },
      {
        id: 4,
        amount: 25,
        currency: "USD",
        description: "Coffee",
        created_at: 40,
        settled: false,
        debtorName: "Carol",
      },
      {
        id: 5,
        amount: 15,
        currency: "EUR",
        description: "Lunch",
        created_at: 50,
        settled: false,
        debtorName: "Dave",
      },
    ],
    null,
    3,
  );
  equal("groups unsettled totals by currency", summary.totals.length, 3);
  equal("EGP total excludes nothing", summary.totals.find((t) => t.currency === "EGP")?.total, 250);
  equal(
    "USD total excludes settled debt",
    summary.totals.find((t) => t.currency === "USD")?.total,
    125,
  );
  equal("caps latest unsettled debts at 3", summary.latest.length, 3);
  equal("orders latest newest first", summary.latest.map((d) => d.id).join(","), "5,4,3");
  equal("strips raw JID from debtorName", summary.latest[2].debtorName, null);
  ok("OverviewView renders debts summary section", overview.includes('t("overviewDebtsTitle")'));
  ok("OverviewView renders notes count from stats", overview.includes("stats?.totalNotes"));
}

finish();
