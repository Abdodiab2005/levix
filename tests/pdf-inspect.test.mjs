// Backend tests for pdf.inspect (data result capability).
// Uses local synthetic PDFs and fake sockets only.
import { equal, finish, ok, require, section, useTempDataDir } from "./harness.mjs";
import { pdf } from "./pdf-fixture.mjs";

useTempDataDir("levix-pdf-inspect");
const settings = require("./src/config/settings.cjs");
const runtime = require("./src/config/runtime-config.cjs");
const store = require("./src/db/store.cjs");
const { primePermissions } = require("./src/utils/permissions.cjs");
const { actorFromMessage } = require("./src/capabilities/actors.cjs");
const artifacts = require("./src/capabilities/artifacts.cjs");
const { LIMITS, inspectPdf, mergePdf, rotatePdf } = require("./src/capabilities/pdf.cjs");
const { runInWorker } = require("./src/capabilities/worker.cjs");
await primePermissions();

runtime.setPermission("pdf", "MEMBERS");

const MiB = 1024 * 1024;
const BOT = "201070000099@s.whatsapp.net";
const USER = "201070000001@s.whatsapp.net";
const sock = {
  user: { id: BOT },
  async sendMessage() {
    throw new Error("pdf.inspect must not send messages");
  },
};
const user = actorFromMessage({ key: { remoteJid: USER, id: "in", fromMe: false } }, sock);

const ctx = (overrides = {}) => ({
  source: "command",
  actor: user,
  chat: USER,
  sock,
  accountEpoch: store.accountEpoch(),
  ...overrides,
});
const same = (name, result, status, reason) =>
  equal(name, `${result.status} ${result.reason}`, `${status} ${reason}`);

function syntheticPdf({
  pages = [{ width: 300, height: 500, rotation: 0 }],
  metadata = false,
  text = null,
  encrypted = false,
} = {}) {
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Count " +
      pages.length +
      " /Kids [" +
      pages.map((_, i) => `${i + 3} 0 R`).join(" ") +
      "] >>",
  ];
  const contentId = text ? 3 + pages.length : null;
  const fontId = text ? 4 + pages.length : null;
  for (const page of pages) {
    const rot = page.rotation ? ` /Rotate ${page.rotation}` : "";
    const content = text
      ? ` /Contents ${contentId} 0 R /Resources << /Font << /F1 ${fontId} 0 R >> >>`
      : " /Resources << >>";
    objects.push(
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${page.width} ${page.height}]${rot}${content} >>`,
    );
  }
  if (text) {
    const stream = `BT /F1 12 Tf 10 10 Td (${text}) Tj ET`;
    objects.push(`<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`);
    objects.push("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>");
  }
  let infoRef = "";
  if (metadata) {
    const infoId = objects.length + 1;
    objects.push(
      "<< /Title (Secret Title) /Author (Secret Author) /Subject (Secret Subject) /Keywords (Secret Keywords) /Creator (Secret Creator) /Producer (Secret Producer) >>",
    );
    infoRef = ` /Info ${infoId} 0 R`;
  }
  let encryptRef = "";
  if (encrypted) {
    const encId = objects.length + 1;
    objects.push(
      "<< /Filter /Standard /V 1 /R 2 /O (12345678901234567890123456789012) /U (12345678901234567890123456789012) /P -4 >>",
    );
    encryptRef = ` /Encrypt ${encId} 0 R`;
  }
  let data = "%PDF-1.4\n";
  const offsets = [];
  for (const [index, object] of objects.entries()) {
    offsets.push(`${String(data.length).padStart(10, "0")} 00000 n \n`);
    data += `${index + 1} 0 obj\n${object}\nendobj\n`;
  }
  const start = data.length;
  const count = objects.length + 1;
  data += `xref\n0 ${count}\n0000000000 65535 f \n${offsets.join("")}`;
  data += `trailer\n<< /Size ${count} /Root 1 0 R${infoRef}${encryptRef} >>\nstartxref\n${start}\n%%EOF\n`;
  return Buffer.from(data);
}

const sample = syntheticPdf({
  pages: [
    { width: 612, height: 792, rotation: 0 },
    { width: 595, height: 842, rotation: 90 },
    { width: 400, height: 300, rotation: 270 },
  ],
  metadata: true,
  text: "Top Secret Body Text",
});
const encryptedSample = syntheticPdf({ encrypted: true });
const zeroPageSample = syntheticPdf({ pages: [] });
const snapshot = Buffer.from(sample);

section("pdf.inspect: page count, per-page geometry, no artifact, no text or metadata");
{
  // Pre-fill sender artifact slots to verify pdf.inspect stores and evicts nothing.
  const kept = [];
  for (let i = 0; i < artifacts.MAX_FILES_PER_ACTOR; i += 1) {
    kept.push(
      artifacts.putArtifact({
        bytes: Buffer.from(`keep-${i}`),
        mime: "application/pdf",
        name: `keep-${i}.pdf`,
        actor: user,
        chat: USER,
      }),
    );
  }

  const res = await inspectPdf({ ...ctx(), file: sample });
  equal("inspect succeeds", res.status, "ok");
  equal("no artifact returned", res.artifact, undefined);
  equal("no artifacts returned", res.artifacts, undefined);
  equal("caller buffer unchanged", sample.equals(snapshot), true);
  equal(
    "existing sender artifacts untouched",
    kept.filter((id) => artifacts.getArtifact(id)).length,
    artifacts.MAX_FILES_PER_ACTOR,
  );

  equal(
    "top-level data keys are strictly pageCount and pages",
    Object.keys(res.data).join(","),
    "pageCount,pages",
  );
  equal("pageCount matches", res.data.pageCount, 3);
  equal("pages length matches", res.data.pages.length, 3);
  equal(
    "page keys are strictly width, height, rotation",
    res.data.pages.map((p) => Object.keys(p).join(",")).join(";"),
    "width,height,rotation;width,height,rotation;width,height,rotation",
  );
  equal("page widths", res.data.pages.map((p) => p.width).join(","), "612,595,400");
  equal("page heights", res.data.pages.map((p) => p.height).join(","), "792,842,300");
  equal("page rotations", res.data.pages.map((p) => p.rotation).join(","), "0,90,270");

  const serialized = JSON.stringify(res.data);
  ok("metadata title not leaked", !serialized.includes("Secret Title"));
  ok("metadata author not leaked", !serialized.includes("Secret Author"));
  ok("metadata subject not leaked", !serialized.includes("Secret Subject"));
  ok("metadata creator not leaked", !serialized.includes("Secret Creator"));
  ok("metadata producer not leaked", !serialized.includes("Secret Producer"));
  ok("page text not leaked", !serialized.includes("Top Secret Body Text"));

  const empty = await inspectPdf({ ...ctx(), file: zeroPageSample });
  equal("zero-page PDF succeeds", empty.status, "ok");
  equal("zero-page count", empty.data.pageCount, 0);
  equal("zero-page array empty", empty.data.pages.length, 0);
  artifacts.clear();
}

section("pdf.inspect: encrypted PDF fails consistently with other PDF ops");
same(
  "inspect encrypted PDF fails with ENCRYPTED_INPUT",
  await inspectPdf({ ...ctx(), file: encryptedSample }),
  "failed",
  "ENCRYPTED_INPUT",
);
same(
  "rotate encrypted PDF fails with ENCRYPTED_INPUT",
  await rotatePdf({ ...ctx(), file: encryptedSample, degrees: 90 }),
  "failed",
  "ENCRYPTED_INPUT",
);
same(
  "merge encrypted PDF fails with ENCRYPTED_INPUT",
  await mergePdf({ ...ctx(), files: [encryptedSample, sample] }),
  "failed",
  "ENCRYPTED_INPUT",
);

section("pdf.inspect: shared permission gate, inputs, limits, and maxPages");
{
  runtime.setEnabled("pdf", false);
  same(
    "disabled blocks inspect",
    await inspectPdf({ ...ctx(), file: sample }),
    "disabled",
    "disabled",
  );
  runtime.setEnabled("pdf", true);

  runtime.setPermission("pdf", "OWNER_ONLY");
  same(
    "permission gate blocks inspect",
    await inspectPdf({ ...ctx(), file: sample }),
    "denied",
    "permission",
  );
  runtime.setPermission("pdf", "MEMBERS");

  same(
    "forged actor denied",
    await inspectPdf({ ...ctx(), actor: { id: USER }, file: sample }),
    "denied",
    "actor",
  );
  same(
    "stale account epoch refused",
    await inspectPdf({ ...ctx(), accountEpoch: store.accountEpoch() - 1, file: sample }),
    "stale",
    "account",
  );

  same("missing file", await inspectPdf({ ...ctx() }), "failed", "INVALID_INPUT");
  same("non-buffer file", await inspectPdf({ ...ctx(), file: "x" }), "failed", "INVALID_INPUT");
  same(
    "non-pdf buffer",
    await inspectPdf({ ...ctx(), file: Buffer.from("plain text") }),
    "failed",
    "INVALID_INPUT",
  );
  same(
    "corrupt pdf",
    await inspectPdf({ ...ctx(), file: Buffer.from("%PDF-1.4\ncorrupt") }),
    "failed",
    "MALFORMED_INPUT",
  );

  // Live maxFileBytes from pdf_merge_max_mb (10 MB -> 8 MB per file).
  settings.set("pdf_merge_max_mb", 10);
  const nineMb = Buffer.alloc(9 * MiB);
  nineMb.write("%PDF-1.4\n", 0, "ascii");
  same(
    "inspect enforces live maxFileBytes",
    await inspectPdf({ ...ctx(), file: nineMb }),
    "failed",
    "LIMIT_EXCEEDED",
  );
  settings.set("pdf_merge_max_mb", "");

  // Page count cap (maxPages = 1000).
  const atMaxPages = await pdf(LIMITS.maxPages, 100);
  const okAtMax = await inspectPdf({ ...ctx(), file: atMaxPages });
  equal("inspect at maxPages succeeds", okAtMax.status, "ok");
  equal("inspect at maxPages pageCount", okAtMax.data.pageCount, LIMITS.maxPages);
  equal("inspect at maxPages pages length", okAtMax.data.pages.length, LIMITS.maxPages);

  const overMaxPages = await pdf(LIMITS.maxPages + 1, 100);
  same(
    "inspect over maxPages fails with LIMIT_EXCEEDED",
    await inspectPdf({ ...ctx(), file: overMaxPages }),
    "failed",
    "LIMIT_EXCEEDED",
  );
}

section("pdf.inspect: shared busy lock, cancellation, and mid-flight revocation");
{
  const both = await Promise.all([
    inspectPdf({ ...ctx(), file: sample }),
    rotatePdf({ ...ctx(), file: sample, degrees: 90 }),
  ]);
  equal("one concurrent PDF op succeeds", both.filter((r) => r.status === "ok").length, 1);
  equal("other concurrent PDF op returns BUSY", both.filter((r) => r.reason === "BUSY").length, 1);
  artifacts.clear();

  same(
    "pre-aborted inspect",
    await inspectPdf({ ...ctx(), file: sample, signal: AbortSignal.abort() }),
    "cancelled",
    "aborted",
  );

  // Hold the shared worker slot so queued inspect can be aborted or revoked mid-flight.
  const sab = new SharedArrayBuffer(4);
  const gate = new Int32Array(sab);
  const hold = runInWorker({
    source: `
      const { parentPort, workerData } = require("node:worker_threads");
      Atomics.wait(new Int32Array(workerData), 0, 0, 5000);
      parentPort.postMessage({ ok: true, result: 1 });`,
    data: sab,
  });

  const controller = new AbortController();
  const pendingAbort = inspectPdf({ ...ctx(), file: sample, signal: controller.signal });
  await new Promise((resolve) => setTimeout(resolve, 30));
  controller.abort();
  same("in-flight queued inspect cancels cleanly", await pendingAbort, "cancelled", "aborted");

  const pendingRevoke = inspectPdf({ ...ctx(), file: sample });
  await new Promise((resolve) => setTimeout(resolve, 30));
  runtime.setPermission("pdf", "OWNER_ONLY");
  Atomics.store(gate, 0, 1);
  Atomics.notify(gate, 0);
  await hold;
  const revoked = await pendingRevoke;
  same("permission revocation during inspect denies result", revoked, "denied", "permission");
  equal("revoked inspect has no data", revoked.data, undefined);
  runtime.setPermission("pdf", "MEMBERS");

  const after = await inspectPdf({ ...ctx(), file: sample });
  equal("next inspect succeeds after cancel and revocation", after.status, "ok");
}

finish();
