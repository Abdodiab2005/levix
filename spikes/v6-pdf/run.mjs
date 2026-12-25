import { createRequire } from "node:module";
import { join } from "node:path";

import { setTimeout as sleep } from "node:timers/promises";
const local = createRequire(import.meta.url);
const root = process.cwd();
const { require, useTempDataDir } = await import(join(root, "tests/harness.mjs"));
useTempDataDir("levix-pdf-spike");
const { createPipeline } = local("./pipeline.cjs");
const { definePdfMerge } = local("./pdf-merge.cjs");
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
let ready = true, plus = true;
const pipe = createPipeline({
  accountEpoch: store.accountEpoch,
  sessionReady: () => ready,
  entitled: () => plus,
  gates: (d, ctx) => evaluateCommandGates({ user: { id: BOT } }, {
    command: { name: d.permissionKey, __category: "general", chat: "all" }, isGroup: ctx.chat.isGroup, accountEpoch: store.accountEpoch(), options: { source: "text" },
    msg: { key: { id: "x", remoteJid: ctx.chat.jid, fromMe: false, ...(ctx.chat.isGroup ? { participant: ctx.actor.jid } : {}) }, message: {} },
  }, ctx.chat.isGroup ? meta : null),
});
pipe.register(definePdfMerge(toolkit));
pipe.register({ ...definePdfMerge(toolkit), id: "pdf.merge.plus", entitlement: "plus" });
const files = [await pdf(2), await pdf(3)];
const actor = { jid: U }, dm = { jid: U, isGroup: false }, grp = { jid: G, isGroup: true };
const call = (o = {}) => pipe.invoke({ capabilityId: "pdf.merge", params: { files }, source: "command", actor, chat: dm, ...o });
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
eq("owner still allowed", (await call({ actor: { jid: O }, chat: { jid: O, isGroup: false } })).status, "ok");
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
const d = (o) => pipe.deliver({ artifact: off.artifact, actor, chat: dm, target: U, send, ...o });
eq("send to the source chat", short(await d()), ["ok", undefined]);
ready = false; eq("send without a session", short(await d()), ["denied", "session"]); ready = true;
eq("other target, no approval", short(await d({ target: G })), ["denied", "approval"]);
eq("someone else's artifact", short(await d({ actor: { jid: O } })), ["denied", "artifact"]);
const ask = (o = {}) => pipe.requestApproval({ artifact: off.artifact, actor, target: G, ...o }).nonce;
{ const n = ask(); eq("approved target", (await d({ target: G, nonce: n })).status, "ok"); eq("approval works once", short(await d({ target: G, nonce: n })), ["denied", "approval"]); }
eq("approval for G used on another chat", short(await d({ target: O, nonce: ask() })), ["denied", "approval"]);
eq("expired approval", short(await d({ target: G, nonce: ask({ ttlMs: -1 }) })), ["denied", "expired"]);
eq("send that throws is not retried", short(await d({ send: async () => { throw new Error("timeout"); } })), ["uncertain", "send"]);
eq("sends that reached the socket", sent, [U, G]);
{ const p = call({ params: { files: big } }); await sleep(30); store.advanceAccountEpoch(); eq("account changed while the job runs", short(await p), ["stale", "account"]); }
eq("old artifact after account change", short(await d()), ["stale", "account"]);
console.log(`${passed + failed} checks, ${failed} failed`);
process.exit(failed ? 1 : 0);
