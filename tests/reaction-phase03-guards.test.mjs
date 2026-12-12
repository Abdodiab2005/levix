import { EventEmitter } from "node:events";
import { equal, finish, require, section, useTempDataDir } from "./harness.mjs";

useTempDataDir("levix-phase03-guards");
const store = require("./src/db/store.cjs");
const { db } = require("./src/db/db.cjs");
const status = require("./src/automation/status.cjs");
const { createReactionAutomation } = await import("../src/automation/engine.js");
const { setupEventListeners } = await import("../src/core/events.js");
const group = "120363700000001@g.us", author = "201070000001@s.whatsapp.net", actor = "201070000002@s.whatsapp.net", bot = "201070000099@s.whatsapp.net";
const ready = Symbol.for("levix.runtimeReady");
let clock = 1_800_000_000_000, seq = 0;
const definition = { version: 1, emoji: "😀", transitions: ["add"], originalTypes: ["text"], senders: { role: "any", ids: [] }, action: "ping", destination: { mode: "same_chat" } };
function deferred() { let resolve; const promise = new Promise((r) => { resolve = r; }); return { promise, resolve }; }
const count = (table) => db.prepare(`SELECT count(*) AS n FROM ${table}`).get().n;
async function scenario(label, change) {
  db.exec("DELETE FROM reaction_rules; DELETE FROM reaction_events; DELETE FROM reaction_state; DELETE FROM reaction_invalidations; DELETE FROM reaction_executions; DELETE FROM reaction_budgets");
  clock += 100_000;
  const activeDefinition = change === "demotion" ? { ...definition, senders: { role: "group_admin", ids: [] } } : definition;
  store.saveReactionRule({ id: "rule", chatJid: group, priority: 0, definition: activeDefinition });
  store.setReactionRuleEnabled("rule", true, clock);
  store.setReactionAutomationEnabled(true); clock += 2000;
  let live = true, effects = 0, dispatches = 0, admin = true;
  const entered = deferred(), release = deferred();
  const sock = { ev: new EventEmitter(), user: { id: bot }, [ready]: true,
    async groupMetadata() { return { id: group, announce: false, participants: [{ id: author }, { id: actor, ...(admin ? { admin: "admin" } : {}) }, { id: bot }] }; } };
  const engine = createReactionAutomation(sock, { now: () => clock, dispatch: async (_socket, invocation) => {
    dispatches++;
    if (invocation.options.preflight) {
      if (change === "epoch-preflight") { entered.resolve(); await release.promise; }
      return { status: "ready" };
    }
    if (change !== "demotion") await invocation.options.deliveryGuard.refresh();
    entered.resolve(); await release.promise;
    if (change === "demotion") await invocation.options.deliveryGuard.refresh();
    invocation.options.deliveryGuard.assert();
    effects++; return { status: "delivered" };
  } });
  const dispose = setupEventListeners(sock, { automation: engine, isLiveSocket: () => live });
  engine.intake.open(); clock += 2000;
  const msg = { key: { remoteJid: group, participant: author, fromMe: false, id: `m${++seq}` }, messageTimestamp: Math.floor(clock / 1000), message: { conversation: "fixture" } };
  engine.intake.observeUpsert({ type: "notify", messages: [msg] });
  const e = { key: msg.key, reaction: { key: { remoteJid: group, participant: actor, fromMe: false, id: `r${++seq}` }, text: "😀", senderTimestampMs: ++clock } };
  engine.intake.observeUpsert({ type: "notify", messages: [{ key: e.reaction.key, messageTimestamp: Math.floor(clock / 1000), message: { reactionMessage: { key: msg.key, text: "😀" } } }] });
  status.reset();
  if (change === "not-ready-intake") sock[ready] = false;
  if (change === "disabled-intake") store.setReactionAutomationEnabled(false);
  const before = count("reaction_events");
  sock.ev.emit("messages.reaction", [e]);
  if (change === "disabled-intake") {
    await engine.settled();
    equal("D11: disabled intake has distinct code", status.global()?.lastCode, "REACTION_DISABLED");
    equal("D11: disabled intake does not claim", count("reaction_events") - before, 0);
  } else if (change === "not-ready-intake") {
    await engine.settled();
    equal("D11: unready intake has distinct code", status.global()?.lastCode, "REACTION_NOT_READY");
    equal(`${label}: no ledger claim`, count("reaction_events") - before, 0);
    equal(`${label}: no dispatch`, dispatches, 0);
    sock[ready] = true;
    sock.ev.emit("messages.reaction", [e]);
    await Promise.race([entered.promise, engine.settled()]);
    release.resolve(); await engine.settled();
    equal("D3: redelivery after ready executes", effects, 1);
  } else {
    // Dispatch either reaches the controlled boundary or completes with an error.
    await Promise.race([entered.promise, engine.settled()]);
    if (change === "generation") live = false;
    if (change === "readiness") sock[ready] = false;
    if (change === "epoch" || change === "epoch-preflight") store.advanceAccountEpoch();
    if (change === "rule") store.setReactionRuleEnabled("rule", false, clock);
    if (change === "edit") db.prepare("UPDATE reaction_rules SET revision='changed' WHERE id='rule'").run();
    if (change === "delete") store.deleteReactionRule("rule");
    if (change === "disabled") store.setReactionAutomationEnabled(false);
    if (change === "demotion") admin = false;
    const newEpochClaims = count("reaction_executions");
    release.resolve(); await engine.settled();
    equal(`${label}: reached controlled boundary`, dispatches, change === "epoch-preflight" ? 1 : 2);
    equal(`${label}: no effect`, effects, 0);
    if (change === "generation") equal("D11: stale generation counted globally", status.global()?.counts.REACTION_STALE_GENERATION, 1);
    if (change === "epoch" || change === "epoch-preflight") equal(`${label}: no new epoch execution claim`, count("reaction_executions"), newEpochClaims);
  }
  dispose(); engine.close(); await engine.settled();
}
section("generation, readiness, epoch and rule guards");
await scenario("D2: generation changes before send", "generation");
await scenario("D3: unready at intake", "not-ready-intake");
await scenario("D11: automation disabled at intake", "disabled-intake");
await scenario("D3: readiness lost before send", "readiness");
await scenario("D4: account changes before send", "epoch");
await scenario("D4: account changes during preflight", "epoch-preflight");
await scenario("D5: rule disabled before send", "rule");
await scenario("D5: changed revision before send", "edit");
await scenario("D5: rule deleted before send", "delete");
await scenario("D5: automation disabled before send", "disabled");
await scenario("D5: admin demoted before send", "demotion");
finish();
