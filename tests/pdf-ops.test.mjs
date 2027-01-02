// Backend tests for pdf.split, pdf.extract, pdf.rotate, pdf.reorder.
// Uses local synthetic PDFs and fake sockets only.
import { inspectPdf } from "@leviro/toolkit-pdf";
import { equal, finish, ok, require, section, throws, useTempDataDir } from "./harness.mjs";
import { pdf } from "./pdf-fixture.mjs";

useTempDataDir("levix-pdf-ops");
const settings = require("./src/config/settings.cjs");
const runtime = require("./src/config/runtime-config.cjs");
const store = require("./src/db/store.cjs");
const { primePermissions } = require("./src/utils/permissions.cjs");
const { actorFromMessage } = require("./src/capabilities/actors.cjs");
const artifacts = require("./src/capabilities/artifacts.cjs");
const cap = require("./src/capabilities/index.cjs");
const {
  LIMITS,
  extractPdf,
  mergePdf,
  reorderPdf,
  rotatePdf,
  sendPdf,
  splitPdf,
} = require("./src/capabilities/pdf.cjs");
const { runInWorker } = require("./src/capabilities/worker.cjs");
await primePermissions();

runtime.setPermission("pdf", "MEMBERS");

const MiB = 1024 * 1024;
const BOT = "201070000099@s.whatsapp.net";
const USER = "201070000001@s.whatsapp.net";
const OTHER = "201070000002@s.whatsapp.net";
const sent = [];
const sock = {
  user: { id: BOT },
  async sendMessage(chat, content, options) {
    if (options?.deliveryGuard) {
      await options.deliveryGuard.refresh();
      options.deliveryGuard.assert();
    }
    sent.push({ chat, content });
    return { key: { remoteJid: chat, id: `sent-${sent.length}` } };
  },
};
const actorOf = (jid) =>
  actorFromMessage({ key: { remoteJid: jid, id: "in", fromMe: false } }, sock);
const user = actorOf(USER);
const other = actorOf(OTHER);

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

const fivePages = await pdf(5, 300); // widths 300, 301, 302, 303, 304
const fourPages = await pdf(4, 400); // widths 400, 401, 402, 403
const threePages = await pdf(3, 200); // widths 200, 201, 202
const snapshot = Buffer.from(fivePages);

section("pdf.split: split by page ranges into multiple artifacts");
{
  const res = await splitPdf({ ...ctx(), file: fivePages, ranges: ["1-2", "4-5", "3"] });
  equal("split succeeds", res.status, "ok");
  equal("returns three artifacts", res.artifacts?.length, 3);
  equal("caller input buffer is unchanged", fivePages.equals(snapshot), true);

  const expected = [
    ["split-1.pdf", "300,301"],
    ["split-2.pdf", "303,304"],
    ["split-3.pdf", "302"],
  ];
  for (const [index, [name, widths]] of expected.entries()) {
    const file = cap.ownArtifact(res.artifacts[index], user);
    ok(`part ${index + 1} stored`, Boolean(file));
    equal(`part ${index + 1} capabilityId`, file?.capabilityId, "pdf.split");
    equal(`part ${index + 1} mime`, file?.mime, "application/pdf");
    equal(`part ${index + 1} name`, file?.name, name);
    equal(
      `part ${index + 1} not readable by other actor`,
      cap.ownArtifact(res.artifacts[index], other),
      null,
    );
    const info = await inspectPdf(file.bytes);
    equal(`part ${index + 1} page widths`, info.pages.map((p) => p.width).join(","), widths);
  }

  // Colon syntax and overlapping ranges.
  const colon = await splitPdf({ ...ctx(), file: fivePages, ranges: ["1:2", "2:3"] });
  equal("colon and overlapping ranges succeed", colon.status, "ok");
  equal("two parts returned", colon.artifacts?.length, 2);
  equal(
    "overlap part 2 widths",
    (await inspectPdf(cap.ownArtifact(colon.artifacts[1], user).bytes)).pages
      .map((p) => p.width)
      .join(","),
    "301,302",
  );

  // Single range still returns an artifacts array.
  const single = await splitPdf({ ...ctx(), file: fivePages, ranges: ["2-4"] });
  equal("single-range split succeeds", single.status, "ok");
  equal("single-range split returns 1-item array", single.artifacts?.length, 1);
  equal("single-range name", cap.ownArtifact(single.artifacts[0], user)?.name, "split-1.pdf");

  // Delivering a split part through the shared sendPdf path.
  const delivered = await sendPdf({
    artifact: res.artifacts[0],
    actor: user,
    target: USER,
    sock,
  });
  equal("split artifact delivers via sendPdf", delivered.status, "ok");
  equal("delivered filename", sent.at(-1)?.content.fileName, "split-1.pdf");
  artifacts.clear();
}

section("pdf.extract: extract selected pages into one artifact");
{
  const res = await extractPdf({ ...ctx(), file: fivePages, ranges: "1,3-4" });
  equal("extract succeeds", res.status, "ok");
  const file = cap.ownArtifact(res.artifact, user);
  ok("extracted artifact stored", Boolean(file));
  equal("extract capabilityId", file?.capabilityId, "pdf.extract");
  equal("extract name", file?.name, "extracted.pdf");
  equal("extract mime", file?.mime, "application/pdf");
  equal(
    "extracted page widths",
    (await inspectPdf(file.bytes)).pages.map((p) => p.width).join(","),
    "300,302,303",
  );

  // Order preservation, duplicates, and colon range syntax.
  const dup = await extractPdf({ ...ctx(), file: fivePages, ranges: "5,2:3,2" });
  equal("extract with duplicates and colon succeeds", dup.status, "ok");
  equal(
    "extracted order and duplicates",
    (await inspectPdf(cap.ownArtifact(dup.artifact, user).bytes)).pages
      .map((p) => p.width)
      .join(","),
    "304,301,302,301",
  );
  artifacts.clear();
}

section("pdf.rotate: rotate all pages or selected page ranges");
{
  const all = await rotatePdf({ ...ctx(), file: threePages, degrees: 90 });
  equal("rotate all succeeds", all.status, "ok");
  const allFile = cap.ownArtifact(all.artifact, user);
  equal("rotate capabilityId", allFile?.capabilityId, "pdf.rotate");
  equal("rotate name", allFile?.name, "rotated.pdf");
  const allInfo = await inspectPdf(allFile.bytes);
  equal("all pages kept in order", allInfo.pages.map((p) => p.width).join(","), "200,201,202");
  equal("all pages rotated 90", allInfo.pages.map((p) => p.rotation).join(","), "90,90,90");

  // Subset rotation leaves other pages untouched.
  const subset = await rotatePdf({ ...ctx(), file: threePages, degrees: 180, ranges: "1,3" });
  equal("rotate subset succeeds", subset.status, "ok");
  const subsetBytes = cap.ownArtifact(subset.artifact, user).bytes;
  equal(
    "subset rotations",
    (await inspectPdf(subsetBytes)).pages.map((p) => p.rotation).join(","),
    "180,0,180",
  );

  // Cumulative rotation with negative angle composes on existing /Rotate.
  const composed = await rotatePdf({ ...ctx(), file: subsetBytes, degrees: -90, ranges: "1-2" });
  equal("cumulative negative rotate succeeds", composed.status, "ok");
  equal(
    "composed rotations",
    (await inspectPdf(cap.ownArtifact(composed.artifact, user).bytes)).pages
      .map((p) => p.rotation)
      .join(","),
    "90,270,180",
  );
  artifacts.clear();
}

section("pdf.reorder: reorder, drop and duplicate pages (1-based)");
{
  const reordered = await reorderPdf({ ...ctx(), file: fourPages, order: [4, 2, 1, 3] });
  equal("reorder succeeds", reordered.status, "ok");
  const file = cap.ownArtifact(reordered.artifact, user);
  equal("reorder capabilityId", file?.capabilityId, "pdf.reorder");
  equal("reorder name", file?.name, "reordered.pdf");
  equal(
    "reordered page widths",
    (await inspectPdf(file.bytes)).pages.map((p) => p.width).join(","),
    "403,401,400,402",
  );

  const dropDup = await reorderPdf({ ...ctx(), file: fourPages, order: [3, 1, 3] });
  equal("reorder drop+duplicate succeeds", dropDup.status, "ok");
  equal(
    "drop+duplicate widths",
    (await inspectPdf(cap.ownArtifact(dropDup.artifact, user).bytes)).pages
      .map((p) => p.width)
      .join(","),
    "402,400,402",
  );
  artifacts.clear();
}

section("shared permission and registry gate");
runtime.setEnabled("pdf", false);
same(
  "disabled blocks split",
  await splitPdf({ ...ctx(), file: threePages, ranges: ["1"] }),
  "disabled",
  "disabled",
);
same(
  "disabled blocks extract",
  await extractPdf({ ...ctx(), file: threePages, ranges: "1" }),
  "disabled",
  "disabled",
);
same(
  "disabled blocks rotate",
  await rotatePdf({ ...ctx(), file: threePages, degrees: 90 }),
  "disabled",
  "disabled",
);
same(
  "disabled blocks reorder",
  await reorderPdf({ ...ctx(), file: threePages, order: [1] }),
  "disabled",
  "disabled",
);
runtime.setEnabled("pdf", true);

runtime.setPermission("pdf", "OWNER_ONLY");
same(
  "permission gate blocks split",
  await splitPdf({ ...ctx(), file: threePages, ranges: ["1"] }),
  "denied",
  "permission",
);
same(
  "permission gate blocks extract",
  await extractPdf({ ...ctx(), file: threePages, ranges: "1" }),
  "denied",
  "permission",
);
same(
  "permission gate blocks rotate",
  await rotatePdf({ ...ctx(), file: threePages, degrees: 90 }),
  "denied",
  "permission",
);
same(
  "permission gate blocks reorder",
  await reorderPdf({ ...ctx(), file: threePages, order: [1] }),
  "denied",
  "permission",
);
runtime.setPermission("pdf", "MEMBERS");

section("invalid inputs and invalid ranges");
{
  const notPdf = Buffer.from("plain text");
  const corruptPdf = Buffer.from("%PDF-1.4\ncorrupt");

  // Non-PDF and non-Buffer rejected before worker.
  same(
    "split non-buffer",
    await splitPdf({ ...ctx(), file: "x", ranges: ["1"] }),
    "failed",
    "INVALID_INPUT",
  );
  same(
    "split non-pdf",
    await splitPdf({ ...ctx(), file: notPdf, ranges: ["1"] }),
    "failed",
    "INVALID_INPUT",
  );
  same(
    "extract non-pdf",
    await extractPdf({ ...ctx(), file: notPdf, ranges: "1" }),
    "failed",
    "INVALID_INPUT",
  );
  same(
    "rotate non-pdf",
    await rotatePdf({ ...ctx(), file: notPdf, degrees: 90 }),
    "failed",
    "INVALID_INPUT",
  );
  same(
    "reorder non-pdf",
    await reorderPdf({ ...ctx(), file: notPdf, order: [1] }),
    "failed",
    "INVALID_INPUT",
  );

  // Corrupt PDF structure rejected by toolkit.
  same(
    "split corrupt pdf",
    await splitPdf({ ...ctx(), file: corruptPdf, ranges: ["1"] }),
    "failed",
    "MALFORMED_INPUT",
  );
  same(
    "extract corrupt pdf",
    await extractPdf({ ...ctx(), file: corruptPdf, ranges: "1" }),
    "failed",
    "MALFORMED_INPUT",
  );
  same(
    "rotate corrupt pdf",
    await rotatePdf({ ...ctx(), file: corruptPdf, degrees: 90 }),
    "failed",
    "MALFORMED_INPUT",
  );
  same(
    "reorder corrupt pdf",
    await reorderPdf({ ...ctx(), file: corruptPdf, order: [1] }),
    "failed",
    "MALFORMED_INPUT",
  );

  // Split invalid ranges.
  same(
    "split empty ranges array",
    await splitPdf({ ...ctx(), file: threePages, ranges: [] }),
    "failed",
    "INVALID_INPUT",
  );
  same(
    "split non-array ranges",
    await splitPdf({ ...ctx(), file: threePages, ranges: "1-2" }),
    "failed",
    "INVALID_INPUT",
  );
  same(
    "split blank range item",
    await splitPdf({ ...ctx(), file: threePages, ranges: ["  "] }),
    "failed",
    "INVALID_INPUT",
  );
  same(
    "split non-string range item",
    await splitPdf({ ...ctx(), file: threePages, ranges: [1] }),
    "failed",
    "INVALID_INPUT",
  );
  same(
    "split reversed range",
    await splitPdf({ ...ctx(), file: threePages, ranges: ["3-1"] }),
    "failed",
    "MALFORMED_INPUT",
  );
  same(
    "split page 0",
    await splitPdf({ ...ctx(), file: threePages, ranges: ["0"] }),
    "failed",
    "MALFORMED_INPUT",
  );
  same(
    "split out-of-bounds range",
    await splitPdf({ ...ctx(), file: threePages, ranges: ["1-2", "99"] }),
    "failed",
    "MALFORMED_INPUT",
  );
  same(
    "split syntax error",
    await splitPdf({ ...ctx(), file: threePages, ranges: ["1-2-3"] }),
    "failed",
    "MALFORMED_INPUT",
  );
  same(
    "split non-numeric range",
    await splitPdf({ ...ctx(), file: threePages, ranges: ["abc"] }),
    "failed",
    "MALFORMED_INPUT",
  );

  // Extract invalid ranges.
  same(
    "extract empty string",
    await extractPdf({ ...ctx(), file: threePages, ranges: "" }),
    "failed",
    "INVALID_INPUT",
  );
  same(
    "extract array instead of string",
    await extractPdf({ ...ctx(), file: threePages, ranges: ["1"] }),
    "failed",
    "INVALID_INPUT",
  );
  same(
    "extract reversed range",
    await extractPdf({ ...ctx(), file: threePages, ranges: "3-1" }),
    "failed",
    "MALFORMED_INPUT",
  );
  same(
    "extract out-of-bounds",
    await extractPdf({ ...ctx(), file: threePages, ranges: "4" }),
    "failed",
    "MALFORMED_INPUT",
  );
  same(
    "extract garbage",
    await extractPdf({ ...ctx(), file: threePages, ranges: "1,abc" }),
    "failed",
    "MALFORMED_INPUT",
  );

  // Rotate invalid degrees & ranges.
  same(
    "rotate 45 degrees",
    await rotatePdf({ ...ctx(), file: threePages, degrees: 45 }),
    "failed",
    "INVALID_INPUT",
  );
  same(
    "rotate string degrees",
    await rotatePdf({ ...ctx(), file: threePages, degrees: "90" }),
    "failed",
    "INVALID_INPUT",
  );
  same(
    "rotate NaN degrees",
    await rotatePdf({ ...ctx(), file: threePages, degrees: Number.NaN }),
    "failed",
    "INVALID_INPUT",
  );
  same(
    "rotate empty ranges",
    await rotatePdf({ ...ctx(), file: threePages, degrees: 90, ranges: "" }),
    "failed",
    "INVALID_INPUT",
  );
  same(
    "rotate null ranges",
    await rotatePdf({ ...ctx(), file: threePages, degrees: 90, ranges: null }),
    "failed",
    "INVALID_INPUT",
  );
  same(
    "rotate out-of-bounds ranges",
    await rotatePdf({ ...ctx(), file: threePages, degrees: 90, ranges: "5" }),
    "failed",
    "MALFORMED_INPUT",
  );
  same(
    "rotate reversed ranges",
    await rotatePdf({ ...ctx(), file: threePages, degrees: 90, ranges: "3-1" }),
    "failed",
    "MALFORMED_INPUT",
  );

  // Reorder invalid orders.
  same(
    "reorder empty order",
    await reorderPdf({ ...ctx(), file: threePages, order: [] }),
    "failed",
    "INVALID_INPUT",
  );
  same(
    "reorder non-array order",
    await reorderPdf({ ...ctx(), file: threePages, order: "1,2" }),
    "failed",
    "INVALID_INPUT",
  );
  same(
    "reorder 0-based index rejected",
    await reorderPdf({ ...ctx(), file: threePages, order: [0, 1] }),
    "failed",
    "INVALID_INPUT",
  );
  same(
    "reorder negative page",
    await reorderPdf({ ...ctx(), file: threePages, order: [-1] }),
    "failed",
    "INVALID_INPUT",
  );
  same(
    "reorder fractional page",
    await reorderPdf({ ...ctx(), file: threePages, order: [1.5] }),
    "failed",
    "INVALID_INPUT",
  );
  same(
    "reorder string element",
    await reorderPdf({ ...ctx(), file: threePages, order: ["1"] }),
    "failed",
    "INVALID_INPUT",
  );
  same(
    "reorder out-of-bounds page",
    await reorderPdf({ ...ctx(), file: threePages, order: [1, 4] }),
    "failed",
    "INVALID_INPUT",
  );
}

section("limits reused from pdf_merge_max_mb and page/part caps");
{
  // Lower setting to 10 MB -> maxFileBytes becomes 8 MB.
  settings.set("pdf_merge_max_mb", 10);
  const nineMb = Buffer.alloc(9 * MiB);
  nineMb.write("%PDF-1.4\n", 0, "ascii");
  same(
    "split enforces live maxFileBytes",
    await splitPdf({ ...ctx(), file: nineMb, ranges: ["1"] }),
    "failed",
    "LIMIT_EXCEEDED",
  );
  same(
    "extract enforces live maxFileBytes",
    await extractPdf({ ...ctx(), file: nineMb, ranges: "1" }),
    "failed",
    "LIMIT_EXCEEDED",
  );
  same(
    "rotate enforces live maxFileBytes",
    await rotatePdf({ ...ctx(), file: nineMb, degrees: 90 }),
    "failed",
    "LIMIT_EXCEEDED",
  );
  same(
    "reorder enforces live maxFileBytes",
    await reorderPdf({ ...ctx(), file: nineMb, order: [1] }),
    "failed",
    "LIMIT_EXCEEDED",
  );
  settings.set("pdf_merge_max_mb", "");

  // Split range count cap (maxFiles = 20).
  same(
    "split over maxFiles ranges",
    await splitPdf({ ...ctx(), file: threePages, ranges: Array(LIMITS.maxFiles + 1).fill("1") }),
    "failed",
    "LIMIT_EXCEEDED",
  );

  // Page count caps (maxPages = 1000).
  const overMaxPages = await pdf(LIMITS.maxPages + 1, 100);
  same(
    "split input over maxPages",
    await splitPdf({ ...ctx(), file: overMaxPages, ranges: ["1"] }),
    "failed",
    "LIMIT_EXCEEDED",
  );
  same(
    "extract input over maxPages",
    await extractPdf({ ...ctx(), file: overMaxPages, ranges: "1" }),
    "failed",
    "LIMIT_EXCEEDED",
  );
  same(
    "rotate input over maxPages",
    await rotatePdf({ ...ctx(), file: overMaxPages, degrees: 90 }),
    "failed",
    "LIMIT_EXCEEDED",
  );
  same(
    "reorder input over maxPages",
    await reorderPdf({ ...ctx(), file: overMaxPages, order: [1] }),
    "failed",
    "LIMIT_EXCEEDED",
  );

  // Output page expansion cap across split parts and in extract/reorder.
  const sixHundred = await pdf(600, 100);
  same(
    "split cumulative pages over maxPages",
    await splitPdf({ ...ctx(), file: sixHundred, ranges: ["1-600", "1-600"] }),
    "failed",
    "LIMIT_EXCEEDED",
  );
  same(
    "extract expanded pages over maxPages",
    await extractPdf({ ...ctx(), file: sixHundred, ranges: "1-600,1-600" }),
    "failed",
    "LIMIT_EXCEEDED",
  );
  same(
    "reorder order length over maxPages",
    await reorderPdf({ ...ctx(), file: threePages, order: Array(LIMITS.maxPages + 1).fill(1) }),
    "failed",
    "LIMIT_EXCEEDED",
  );
  same(
    "extract excessively long range string",
    await extractPdf({ ...ctx(), file: threePages, ranges: `${"1,".repeat(10_000)}1` }),
    "failed",
    "LIMIT_EXCEEDED",
  );
}

section("shared busy lock and multi-artifact store atomicity");
{
  // Two concurrent PDF operations (different ops) share the single running gate.
  const both = await Promise.all([
    rotatePdf({ ...ctx(), file: fivePages, degrees: 90 }),
    mergePdf({ ...ctx(), files: [threePages, fourPages] }),
  ]);
  equal("one concurrent PDF op succeeds", both.filter((r) => r.status === "ok").length, 1);
  equal("other concurrent PDF op returns BUSY", both.filter((r) => r.reason === "BUSY").length, 1);
  artifacts.clear();

  // Atomic multi-artifact storage: cannot self-evict or partially commit on BUSY.
  const otherBig = artifacts.putArtifact({
    bytes: Buffer.alloc(45 * MiB),
    mime: "application/pdf",
    name: "other.pdf",
    actor: other,
    chat: OTHER,
  });
  const ownExisting = artifacts.putArtifact({
    bytes: Buffer.alloc(5 * MiB),
    mime: "application/pdf",
    name: "mine.pdf",
    actor: user,
    chat: USER,
  });
  // Total 24 MiB does not fit alongside other's 45 MiB inside 64 MiB budget.
  const busyErr = throws("putArtifacts refuses atomically on BUSY", () =>
    artifacts.putArtifacts([
      {
        bytes: Buffer.alloc(12 * MiB),
        mime: "application/pdf",
        name: "split-1.pdf",
        actor: user,
        chat: USER,
      },
      {
        bytes: Buffer.alloc(12 * MiB),
        mime: "application/pdf",
        name: "split-2.pdf",
        actor: user,
        chat: USER,
      },
    ]),
  );
  equal("putArtifacts returns BUSY", busyErr?.code, "BUSY");
  ok("caller existing artifact preserved on BUSY", Boolean(artifacts.getArtifact(ownExisting)));
  ok("other actor artifact preserved on BUSY", Boolean(artifacts.getArtifact(otherBig)));

  const overErr = throws("putArtifacts refuses combined size over MAX_BYTES", () =>
    artifacts.putArtifacts([
      {
        bytes: Buffer.alloc(35 * MiB),
        mime: "application/pdf",
        name: "split-1.pdf",
        actor: user,
        chat: USER,
      },
      {
        bytes: Buffer.alloc(35 * MiB),
        mime: "application/pdf",
        name: "split-2.pdf",
        actor: user,
        chat: USER,
      },
    ]),
  );
  equal("putArtifacts returns LIMIT_EXCEEDED", overErr?.code, "LIMIT_EXCEEDED");
  artifacts.clear();
}

section("cancellation and mid-flight revocation");
{
  const aborted = AbortSignal.abort();
  same(
    "pre-aborted split",
    await splitPdf({ ...ctx(), file: threePages, ranges: ["1"], signal: aborted }),
    "cancelled",
    "aborted",
  );
  same(
    "pre-aborted extract",
    await extractPdf({ ...ctx(), file: threePages, ranges: "1", signal: aborted }),
    "cancelled",
    "aborted",
  );
  same(
    "pre-aborted rotate",
    await rotatePdf({ ...ctx(), file: threePages, degrees: 90, signal: aborted }),
    "cancelled",
    "aborted",
  );
  same(
    "pre-aborted reorder",
    await reorderPdf({ ...ctx(), file: threePages, order: [1], signal: aborted }),
    "cancelled",
    "aborted",
  );

  // Hold the shared worker slot so a queued PDF op can be aborted mid-flight.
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
  const pendingSplit = splitPdf({
    ...ctx(),
    file: fivePages,
    ranges: ["1-2", "3-5"],
    signal: controller.signal,
  });
  await new Promise((resolve) => setTimeout(resolve, 30));
  controller.abort();
  same("in-flight queued split cancels cleanly", await pendingSplit, "cancelled", "aborted");

  // Revoking permission while another op waits behind the worker blocks artifact storage.
  const pendingRotate = rotatePdf({ ...ctx(), file: threePages, degrees: 90 });
  await new Promise((resolve) => setTimeout(resolve, 30));
  runtime.setPermission("pdf", "OWNER_ONLY");
  Atomics.store(gate, 0, 1);
  Atomics.notify(gate, 0);
  await hold;
  same(
    "permission revocation during op denies result",
    await pendingRotate,
    "denied",
    "permission",
  );
  runtime.setPermission("pdf", "MEMBERS");

  // Shared running gate is released after cancellation and revocation.
  const after = await extractPdf({ ...ctx(), file: threePages, ranges: "2" });
  equal("next PDF op succeeds after cancel and revocation", after.status, "ok");
  artifacts.clear();
}

section("one sender keeps a bounded number of result files");
{
  artifacts.clear();
  const file = (name, actor) => ({
    bytes: Buffer.from(name),
    mime: "application/pdf",
    name,
    actor,
    chat: USER,
  });
  const theirs = artifacts.putArtifact(file("theirs", other));
  const mine = [];
  for (let i = 0; i <= artifacts.MAX_FILES_PER_ACTOR; i += 1) {
    mine.push(artifacts.putArtifact(file(`mine-${i}`, user)));
  }
  const kept = () => mine.filter((id) => artifacts.getArtifact(id)).length;
  equal("the cap is ten", kept(), 10);
  equal("the oldest own file goes first", artifacts.getArtifact(mine[0]), null);
  ok("another sender keeps theirs", Boolean(artifacts.getArtifact(theirs)));

  const parts = artifacts.putArtifacts(
    Array.from({ length: 15 }, (_, i) => file(`part-${i}`, user)),
  );
  equal("a larger single job is kept whole", parts.filter(artifacts.getArtifact).length, 15);
  equal("and replaces the older files", kept(), 0);
  artifacts.clear();
}

finish();
