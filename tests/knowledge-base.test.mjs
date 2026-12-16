// Tests for Knowledge Base (RAG) CRUD, fuzzy precision search, tool authz,
// and opt-in conversational DM mode setting.
import { createRequire } from "node:module";
import { equal, finish, ok, section, useTempDataDir } from "./harness.mjs";

useTempDataDir("levix-knowledge-base");

const require = createRequire(import.meta.url);
const store = require("../src/db/store.cjs");
const settings = require("../src/config/settings.cjs");
const aiTools = require("../src/services/aiTools.cjs");
const { resolvePanelOwnerCaller } = require("../src/services/aiToolAuth.cjs");

section("opt-in conversational DM mode defaults to false");
equal("ai_dm_auto_reply defaults to false", settings.get("ai_dm_auto_reply"), false);

section("Knowledge Base CRUD and fuzzy precision search");
const id1 = store.addKnowledgeItem({
  category: "Plans",
  title: "Starter Plan",
  content: "Starter plan costs $10/month and includes email support.",
});
store.addKnowledgeItem({
  category: "Plans",
  title: "Enterprise Plan",
  content: "Enterprise plan costs $99/month with 24/7 SLA.",
});
for (let i = 1; i <= 8; i++) {
  store.addKnowledgeItem({
    category: "Add-ons",
    title: `Widget Pack ${i}`,
    content: `Widget pack tier ${i} priced at $${i * 5}.`,
  });
}

equal("getAllKnowledge returns all 10 entries", store.getAllKnowledge().length, 10);

const starter = store.searchKnowledgeBase("startr plan");
equal("Fuzzy typo matches Starter Plan only", starter.length, 1);
equal("Matched entry is Starter Plan", starter[0].title, "Starter Plan");

const widgets = store.searchKnowledgeBase("Widget Pack");
equal("Multi-tier product returns all 8 matching entries (cap 10)", widgets.length, 8);

const miss = store.searchKnowledgeBase("Quantum Teleportation");
equal("Unknown topic returns empty array", miss.length, 0);

store.updateKnowledgeItem(id1, {
  category: "Plans",
  title: "Starter Plan Updated",
  content: "Starter plan now costs $12/month.",
});
ok(
  "updateKnowledgeItem persists changes",
  store.getAllKnowledge().some((it) => it.title === "Starter Plan Updated"),
);

store.deleteKnowledgeItem(id1);
equal("deleteKnowledgeItem removes entry", store.getAllKnowledge().length, 9);

section("AI tools authorization and execution");
const searchRes = await aiTools.runTool("search_knowledge_base", { query: "Enterprise" }, {});
equal("search_knowledge_base works without privileged caller", searchRes.found, true);
equal("search_knowledge_base returns Enterprise Plan", searchRes.items[0]?.title, "Enterprise Plan");

// Unprivileged / missing caller MUST be denied write access
const deniedSave = await aiTools.runTool(
  "save_knowledge_item",
  { category: "FAQ", title: "Injected", content: "Untrusted" },
  {},
);
equal("save_knowledge_item denies untrusted caller", deniedSave.denied, true);

// Trusted panel owner caller is allowed
const ownerCaller = resolvePanelOwnerCaller();
const okSave = await aiTools.runTool(
  "save_knowledge_item",
  { category: "FAQ", title: "Refund Policy", content: "30-day money-back guarantee." },
  { caller: ownerCaller },
);
equal("save_knowledge_item succeeds for trusted panel owner", okSave.saved, true);
ok("saved entry is searchable immediately", store.searchKnowledgeBase("Refund Policy").length === 1);

finish();
