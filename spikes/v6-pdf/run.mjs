import { createRequire } from "node:module";
import { join } from "node:path";

import { setTimeout as sleep } from "node:timers/promises";
const local = createRequire(import.meta.url);
const root = process.cwd();
const { require, useTempDataDir } = await import(join(root, "tests/harness.mjs"));
useTempDataDir("levix-pdf-spike");
const { createPipeline } = local("./pipeline.cjs");
const { definePdfMerge, peakWorkers } = local("./pdf-merge.cjs");
const { PDFDocument } = local(process.env.PDFLIB);
const toolkit = process.env.TOOLKIT;
require("./src/config/settings.cjs").set("bot_language", "en");
const { evaluateCommandGates } = await import(join(root, "src/handlers/command.handler.js"));
const perms = await import(join(root, "src/utils/permissions.esm.js"));
await require("./src/utils/permissions.cjs").primePermissions();
const config = require("./src/config/runtime-config.cjs");
const store = require("./src/db/store.cjs");
let failed = 0, passed = 0;
const eq = (name, got, want) => {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  ok ? passed++ : failed++;
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${ok ? "" : ` got ${JSON.stringify(got)} want ${JSON.stringify(want)}`}`);
};
const pdf = async (pages, blob = 0) => {
  const d = await PDFDocument.create();
  for (let i = 0; i < pages; i++) d.addPage([300, 300]).drawText(`p${i}`);
  if (blob) await d.attach(new Uint8Array(blob).map((_, i) => (i * 2654435761) >>> 24), "x.bin");
  return Buffer.from(await d.save());
};
const G = "120363000000000001@g.us", BOT = "100@s.whatsapp.net", U = "204@s.whatsapp.net", O = "201@s.whatsapp.net";
perms.grantRole(O, "owner");
config.setPermission("pdf", "MEMBERS");
const meta = { id: G, announce: false, participants: [{ id: BOT, admin: "admin" }, { id: U, admin: null }, { id: O, admin: null }] };
let ready = true, plus = true, onRefresh = () => {};
const pipe = createPipeline({
  accountEpoch: store.accountEpoch,
  sessionReady: () => ready,
  entitled: () => plus,
  refresh: async () => onRefresh(),
  gates: (d, ctx, effect) => (effect && ctx.chat.isGroup && (ctx.chat.jid !== G || (meta.announce && ctx.actor.jid !== O))) ? { status: "denied", reason: "destination" } : evaluateCommandGates({ user: { id: BOT } }, {
    command: { name: d.permissionKey, __category: "general", chat: "all" }, isGroup: ctx.chat.isGroup, accountEpoch: store.accountEpoch(), options: { source: "text" },
    msg: { key: { id: "x", remoteJid: ctx.chat.jid, fromMe: false, ...(ctx.chat.isGroup ? { participant: ctx.actor.jid } : {}) }, message: {} },
  }, ctx.chat.isGroup ? meta : null),
});
pipe.register(definePdfMerge(toolkit));
pipe.register({ ...definePdfMerge(toolkit), id: "pdf.merge.plus", entitlement: "plus" });
const files = [await pdf(2), await pdf(3)];
const actor = pipe.mintActor(U), owner = pipe.mintActor(O), dm = { jid: U, isGroup: false }, grp = { jid: G, isGroup: true };
const call = (o = {}) => pipe.invoke({ capabilityId: "pdf.merge", params: { files }, source: "command", actor, chat: dm, epoch: store.accountEpoch(), ...o });
const short = (r) => [r.status, r.reason];
let last;
for (const source of ["command", "dashboard", "ai"]) { last = await call({ source }); eq(`${source} returns an artifact`, last.status, "ok"); }
eq("merged file has 5 pages", (await PDFDocument.load(pipe.artifact(last.artifact).bytes)).getPageCount(), 5);
eq("group member is allowed", (await call({ chat: grp })).status, "ok");
eq("unknown capability", short(await call({ capabilityId: "pdf.x" })), ["denied", "unknown"]);
eq("not a PDF", short(await call({ params: { files: [Buffer.from("hello"), files[0]] } })), ["failed", "INVALID_INPUT"]);
eq("one file only", short(await call({ params: { files: [files[0]] } })), ["failed", "INVALID_INPUT"]);
eq("21 files", short(await call({ params: { files: Array(21).fill(files[0]) } })), ["failed", "LIMIT_EXCEEDED"]);
eq("broken PDF fails cleanly", (await call({ params: { files: [Buffer.from("%PDF-1.7\n%%EOF"), files[0]] } })).status, "failed");
config.setPermission("pdf", "OWNER_ONLY");
eq("level change applies", short(await call()), ["denied", "permission"]);
eq("AI gets no wider right", short(await call({ source: "ai" })), ["denied", "permission"]);
eq("owner still allowed", (await call({ actor: owner, chat: { jid: O, isGroup: false } })).status, "ok");
config.setPermission("pdf", "MEMBERS");
config.setEnabled("pdf", false);
eq("disabled command", short(await call()), ["disabled", "disabled"]);
config.setEnabled("pdf", true);
plus = false; eq("Plus only, Free install", short(await call({ capabilityId: "pdf.merge.plus" })), ["denied", "entitlement"]);
plus = true; eq("Plus only, active", (await call({ capabilityId: "pdf.merge.plus" })).status, "ok");
const big = [await pdf(400), await pdf(400)];
{ const p = call({ params: { files: big } }); await sleep(30); config.setPermission("pdf", "OWNER_ONLY"); eq("role removed while the job runs", short(await p), ["denied", "permission"]); config.setPermission("pdf", "MEMBERS"); }
{ const c = new AbortController(); const p = call({ params: { files: big }, signal: c.signal }); await sleep(60); const t = performance.now(); c.abort(); eq("cancel", short(await p), ["cancelled", "aborted"]); console.log(`     thread ended ${(performance.now() - t).toFixed(0)} ms after cancel`); }
ready = false; const off = await call(); eq("local result without a session", off.status, "ok"); ready = true;
const sent = []; const send = async (to) => sent.push(to);
const d = (o) => pipe.deliver({ artifact: off.artifact, actor, target: dm, send, ...o });
eq("send to the source chat", short(await d()), ["ok", undefined]);
ready = false; eq("send without a session", short(await d()), ["denied", "session"]); ready = true;
eq("other target, no approval", short(await d({ target: grp })), ["denied", "approval"]);
eq("someone else's artifact", short(await d({ actor: owner })), ["denied", "artifact"]);
eq("forged actor object", short(await call({ actor: { jid: O }, chat: { jid: O, isGroup: false } })), ["denied", "actor"]);
eq("missing account epoch", short(await call({ epoch: undefined })), ["stale", "account"]);
const ask = (o = {}) => pipe.requestApproval({ artifact: off.artifact, actor, target: grp, ...o });
const yes = (o) => { const { id } = ask(o); pipe.approve(id, actor); return id; };
eq("asking is not approving", short(await d({ target: grp, approval: ask().id })), ["denied", "pending"]);
eq("another person cannot approve", pipe.approve(ask().id, owner).status, "denied");
eq("group the person is not in", short(ask({ target: { jid: "120363000000000009@g.us", isGroup: true } })), ["denied", "destination"]);
{ const id = yes(); meta.announce = true; eq("group closed after approval", short(await d({ target: grp, approval: id })), ["denied", "destination"]); meta.announce = false;
  eq("a refused send keeps the approval", (await d({ target: grp, approval: id })).status, "ok"); eq("approval works once", short(await d({ target: grp, approval: id })), ["denied", "approval"]); }
{ const id = yes(); const two = await Promise.all([d({ target: grp, approval: id }), d({ target: grp, approval: id })]); eq("two sends, one approval", two.map((r) => r.status).sort(), ["denied", "ok"]); }
eq("approval used on another chat", short(await d({ target: { jid: O, isGroup: false }, approval: yes() })), ["denied", "approval"]);
eq("expired approval", short(await d({ target: grp, approval: yes({ ttlMs: -1 }) })), ["denied", "expired"]);
{ onRefresh = () => config.setPermission("pdf", "OWNER_ONLY"); eq("role removed while the send is prepared", short(await d()), ["denied", "permission"]); onRefresh = () => {}; config.setPermission("pdf", "MEMBERS"); }
{ const c = new AbortController(); onRefresh = () => c.abort(); eq("cancel while the send is prepared", short(await d({ signal: c.signal })), ["cancelled", "aborted"]); onRefresh = () => {}; }
eq("send that throws is not retried", short(await d({ send: async () => { throw new Error("timeout"); } })), ["uncertain", "send"]);
eq("sends that reached the socket", sent, [U, G, G]);
await Promise.all([call(), call(), call()]); eq("three jobs, one worker at a time", peakWorkers(), 1);
{ const p = call({ params: { files: big } }); await sleep(30); store.advanceAccountEpoch(); eq("account changed while the job runs", short(await p), ["stale", "account"]); }
eq("old artifact after account change", short(await d()), ["stale", "account"]);
pipe.clear(); eq("unlink removes artifacts", short(await d()), ["denied", "artifact"]);
console.log(`${passed + failed} checks, ${failed} failed`);
process.exit(failed ? 1 : 0);
