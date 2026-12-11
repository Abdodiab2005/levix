import { EventEmitter } from "node:events";
import { equal, finish, ok, require, section, useTempDataDir } from "./harness.mjs";

useTempDataDir("levix-phase03-intake");
const store = require("./src/db/store.cjs");
const { db } = require("./src/db/db.cjs");
const { planDelivery } = require("./src/messaging/router.cjs");
const status = require("./src/automation/status.cjs");
const { createReactionIntake, REACTION_LIMITS } = await import("../src/automation/reactions.js");
const { setupEventListeners } = await import("../src/core/events.js");
const { withOutboundSavers } = await import("../src/core/socket.js");
const ids = await import("../src/utils/recentMessageCache.esm.js");
const { reactionOutcomeKey } = await import("../frontend/src/utils/reactionRules.ts");
const group = "120363700000001@g.us", other = "120363700000002@g.us";
const author = "201070000001@s.whatsapp.net", actor = "201070000002@s.whatsapp.net", bot = "201070000099@s.whatsapp.net";
let clock = 1_800_000_000_000, seq = 0;
const sock = { user: { id: bot }, ev: new EventEmitter() };
db.prepare("INSERT INTO reaction_rules (id,chat_jid,enabled) VALUES ('test',?,1)").run(group);
function original(chat = group, id = `m${++seq}`) {
  return { key: { remoteJid: chat, id, fromMe: false, ...(chat.endsWith("@g.us") ? { participant: author } : {}) }, messageTimestamp: Math.floor(clock / 1000), message: { conversation: "fixture" } };
}
function event(msg, patch = {}) {
  return { key: { ...msg.key }, reaction: { key: { remoteJid: msg.key.remoteJid, id: `r${++seq}`, fromMe: false, ...(msg.key.remoteJid.endsWith("@g.us") ? { participant: actor } : {}) }, text: "😀", senderTimestampMs: ++clock, ...patch } };
}
function note(intake, e, type = "notify") {
  intake.observeUpsert({ type, messages: [{ key: e.reaction.key, messageTimestamp: Math.floor(clock / 1000), message: { reactionMessage: { key: e.key, text: e.reaction.text } } }] });
}
function fresh(options = {}) { const i = createReactionIntake(sock, { now: () => clock, ...options }); i.open(); return i; }
function cache(i, msg) { i.observeUpsert({ type: "notify", messages: [msg] }); }
function count() { return db.prepare("SELECT count(*) AS n FROM reaction_events").get().n; }

section("D1: non-linked provenance");
for (const provenance of ["unknown", "append", "notify"]) {
  const i = fresh(); const msg = original(); cache(i, msg); const e = event(msg);
  if (provenance !== "unknown") note(i, e, provenance);
  const before = count(); const result = i.observeReactions([e]);
  equal(`D1: ${provenance} reaction requires notify`, result.length, provenance === "notify" ? 1 : 0);
  equal(`D1: ${provenance} ledger claim`, count() - before, provenance === "notify" ? 1 : 0);
  i.close();
}

{
  let transitions = 0; const i = fresh({ onTransition: () => transitions++ });
  const msg = original(); cache(i, msg); const e = event(msg);
  e.reaction.senderTimestampMs = clock - 1000; note(i, e);
  i.observeReactions([e]); i.observeReactions([e]);
  equal("D1: live non-linked slow clock transitions once", transitions, 1);
  i.close();
}

section("D2: superseded socket ingress");
{
  const i = fresh(); let live = true, transitions = 0;
  const automation = { intake: i, cancelChat() {} };
  const dispose = setupEventListeners(sock, { isLiveSocket: () => live, automation });
  const msg = original(); cache(i, msg); const e = event(msg); note(i, e);
  const before = count(); live = false;
  sock.ev.emit("messages.reaction", [e]);
  transitions = count() - before;
  equal("D2: superseded listener does not claim", transitions, 0);
  const cachedBefore = i.stats().items;
  sock.ev.emit("messages.upsert", { type: "notify", messages: [original()] });
  equal("D2: superseded listener does not cache upserts", i.stats().items, cachedBefore);
  dispose(); i.close();
}

section("D6: identity and D7: replay");
{
  const i = fresh(); const msg = original(); cache(i, msg);
  const forged = event(msg); forged.reaction.key.participant = bot;
  note(i, forged); const before = count();
  equal("D6: fromMe false linked actor fails closed", i.observeReactions([forged]).length, 0);
  equal("D6: forged actor writes no claim", count(), before);
  const unproven = event(msg); unproven.key.participant = "201070000001@lid"; note(i, unproven);
  equal("D6: unproven original PN and LID do not match", i.observeReactions([unproven]).length, 0);
  for (let n = 1; n <= 4; n++) store.storeLidPnMapping(`${9000 + n}@lid`, actor);
  const excessive = event(msg); note(i, excessive);
  const prior = count();
  equal("D6: more than four aliases fail closed", i.observeReactions([excessive]).length, 0);
  equal("D6: excessive aliases do not claim", count(), prior);
  db.exec("DELETE FROM lid_mapping");
  const dm = actor;
  db.prepare("INSERT INTO reaction_rules (id,chat_jid,enabled) VALUES ('dm',?,1)").run(dm);
  const direct = original(dm); cache(i, direct); const wrongAlt = event(direct);
  wrongAlt.reaction.key.remoteJidAlt = author; note(i, wrongAlt);
  equal("D6: unrelated DM alt fails closed", i.observeReactions([wrongAlt]).length, 0);
  const e = event(msg); note(i, e);
  equal("D7: first notify accepted", i.observeReactions([e]).length, 1);
  equal("D7: stanza redelivery rejected", i.observeReactions([e]).length, 0);
  const repeat = event(msg); note(i, repeat);
  equal("D7: same emoji rejected", i.observeReactions([repeat]).length, 0);
  const older = event(msg, { text: "👍", senderTimestampMs: e.reaction.senderTimestampMs }); note(i, older);
  equal("D7: equal timestamp rejected", i.observeReactions([older]).length, 0);
  i.close(); const restarted = fresh(); cache(restarted, msg); note(restarted, e);
  equal("D7: restart replay rejected", restarted.observeReactions([e]).length, 0); restarted.close();
}

section("D8: reaction relay id and owner");
{
  ids.clearOutboundIds(); let release, seen, relayEntered;
  const entered = new Promise((resolve) => { relayEntered = resolve; });
  const pendingRelay = new Promise((resolve) => { release = resolve; });
  const wrapped = withOutboundSavers({ user: { id: bot }, async sendMessage(_jid, _content, options) { seen = options.messageId; relayEntered(); await pendingRelay; return { key: { id: seen } }; } });
  const sending = wrapped.sendMessage(group, { react: { key: original().key, text: "😀" } });
  await entered;
  equal("D8: reaction id registered before relay resolves", ids.isOutboundId(seen), true);
  const i = fresh(); const msg = original(); cache(i, msg);
  const echo = event(msg); echo.reaction.key = { remoteJid: group, id: seen, fromMe: true, participant: bot }; note(i, echo);
  equal("D8: early echo suppressed", i.observeReactions([echo]).length, 0);
  release(); await sending;
  const owner = event(msg); owner.reaction.key.fromMe = true; owner.reaction.key.participant = bot; note(i, owner);
  equal("D8: unregistered owner notify accepted", i.observeReactions([owner]).length, 1);
  i.close(); ids.clearOutboundIds();
  ids.configureOutboundIds({ maxItems: 1 });
  ids.rememberOutboundId("saturated-one", clock);
  ids.rememberOutboundId("saturated-two", clock);
  const blocked = fresh(); const target = original(); cache(blocked, target);
  const linked = event(target); linked.reaction.key.fromMe = true; linked.reaction.key.participant = bot; note(blocked, linked);
  equal("D8: saturation blocks linked reaction", blocked.observeReactions([linked]).length, 0);
  blocked.close(); ids.clearOutboundIds(); ids.configureOutboundIds({ maxItems: 100000 });
}

section("D9: source chat isolation");
{
  const i = fresh(); const msg = original(); cache(i, msg);
  const wrong = event(msg); wrong.key.remoteJid = other; wrong.reaction.key.remoteJid = other; note(i, wrong);
  equal("D9: same id in another chat cannot use cached original", i.observeReactions([wrong]).length, 0);
  const request = { sourceJid: group, requestedJid: other, senderJid: actor, commandName: "ping", routeMode: "same_chat", sensitivity: "source", identity: { selfJids: [] } };
  equal("D9: foreign requested chat refused", planDelivery(request).allow, false); i.close();
}

section("D10: bounded intake");
{
  const i = fresh();
  for (let n = 0; n < 501; n++) cache(i, original());
  equal("D10: 500 originals maximum", i.stats().items, 500);
  ok("D10: byte limit", i.stats().bytes <= REACTION_LIMITS.maxBytes);
  i.observeUpsert({ type: "notify", messages: Array.from({ length: 101 }, () => original()) });
  equal("D10: oversized batch clears lookup", i.stats().items, 0); i.close();
  db.exec("DELETE FROM reaction_invalidations");
}
{
  const i = fresh(); let dispatched = 0;
  const msg = original(); cache(i, msg);
  const entries = Array.from({ length: REACTION_LIMITS.maxBatch + 1 }, () => event(msg));
  for (const e of entries) note(i, e);
  const extra = entries.at(-1);
  status.reset();
  const result = i.observeReactions(entries);
  dispatched += result.length;
  equal("D10: extra reaction is not processed", result.some((value) => value.actorKey.id === extra.reaction.key.id), false);
  equal("D10: oversized reaction batch records capacity", status.global()?.counts.REACTION_CAPACITY, 1);
  equal("D10: only one same-emoji transition", dispatched, 1);
  i.close();
}
section("D11: unavailable original is diagnosed");
{
  status.reset(); const i = fresh(); const missing = original(); const e = event(missing); note(i, e);
  i.observeReactions([e]);
  equal("D11: missing original has a diagnostic reason", status.global()?.lastCode, "REACTION_ORIGINAL_UNAVAILABLE");
  equal("D11: outcome mapping reuses existing label", reactionOutcomeKey(status.global()?.lastCode), "reactionOutcomeEventMissing");
  status.reset(); const unrelated = original(other); const unknown = event(unrelated); note(i, unknown);
  i.observeReactions([unknown]);
  equal("D11: unrelated chats do not count", status.global(), null);
  status.reset(); const history = original(); cache(i, history); const old = event(history); note(i, old, "append");
  i.observeReactions([old]);
  equal("D11: history has distinct code", status.global()?.lastCode, "REACTION_NOT_LIVE");
  const invalid = original(); cache(i, invalid); i.observeDeletes({ keys: [invalid.key] });
  const deleted = event(invalid); note(i, deleted); status.reset(); i.observeReactions([deleted]);
  equal("D11: invalidation has distinct code", status.global()?.lastCode, "REACTION_INVALIDATED");
  i.close();
}
finish();
