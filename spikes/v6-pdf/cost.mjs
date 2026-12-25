import { createRequire } from "node:module";
import { randomFillSync } from "node:crypto";
import { monitorEventLoopDelay } from "node:perf_hooks";
import { setTimeout as sleep } from "node:timers/promises";
const require = createRequire(import.meta.url);
const { mergeInWorker } = require("./pdf-merge.cjs");
const { PDFDocument } = require(process.env.PDFLIB);
const toolkit = process.env.TOOLKIT;
const [mode, n, mbEach, pages] = [process.argv[2], ...process.argv.slice(3).map(Number)];
const mb = (x) => Math.round(x / 1048576);
if (mode === "bomb") {
  // A tiny file whose compressed object stream grows on parse.
  const { deflateSync } = require("node:zlib");
  const count = 400000;
  let head = "", body = "";
  for (let i = 0; i < count; i++) { head += `${i + 10} ${body.length} `; body += "<</A[1 2 3]>> "; }
  const z = deflateSync(Buffer.from(head + body));
  const bomb = Buffer.concat([Buffer.from(`%PDF-1.5\n1 0 obj\n<</Type/ObjStm/N ${count}/First ${head.length}/Filter/FlateDecode/Length ${z.length}>>\nstream\n`), z, Buffer.from("\nendstream\nendobj\ntrailer<</Root 2 0 R>>\n%%EOF")]);
  for (const heapMb of [256, 96]) {
    const t = performance.now(), r0 = process.memoryUsage().rss; let peak = r0; const timer = setInterval(() => (peak = Math.max(peak, process.memoryUsage().rss)), 5);
    const out = await mergeInWorker([bomb, bomb], { toolkit, heapMb, timeoutMs: 20000 }).then(() => "ok", (e) => e.code);
    clearInterval(timer); console.log(`BOMB file ${Math.round(bomb.length / 1024)} KB, heap cap ${heapMb} MB: ${out} in ${(performance.now() - t).toFixed(0)} ms, rss +${mb(peak - r0)} MB, process alive`);
  }
  process.exit(0);
}
const files = [];
for (let i = 0; i < n; i++) { const d = await PDFDocument.create(); for (let p = 0; p < pages; p++) d.addPage([300, 300]).drawText(`p${p}`); const b = Buffer.allocUnsafe(mbEach * 1048576); randomFillSync(b);
  const page = d.getPage(0); const s = d.context.register(d.context.stream(b)); page.node.set(require(process.env.PDFLIB).PDFName.of("X"), s); files.push(Buffer.from(await d.save())); }
globalThis.gc?.();
await sleep(200);
const r0 = process.memoryUsage().rss; let peak = r0; const h = monitorEventLoopDelay({ resolution: 2 }); h.enable(); await sleep(50); h.reset();
const timer = setInterval(() => (peak = Math.max(peak, process.memoryUsage().rss)), 5);
const t = performance.now();
const out = mode === "worker" ? (await mergeInWorker(files, { toolkit })).bytes : await require(toolkit).mergePdf(files.map((b) => new Uint8Array(b)));
const ms = performance.now() - t; peak = Math.max(peak, process.memoryUsage().rss); await sleep(20); clearInterval(timer);
console.log(`${mode} in ${mb(files.reduce((a, f) => a + f.length, 0))} MB, ${n * pages} pages, out ${mb(out.length)} MB: ${ms.toFixed(0)} ms, longest stall ${(h.max / 1e6).toFixed(0)} ms, rss +${mb(peak - r0)} MB`);
process.exit(0);
