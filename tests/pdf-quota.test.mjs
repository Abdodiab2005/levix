// Artifact store isolation, panel priority, PDF staging quotas, and chat
// replies for expired/evicted files. Uses fakes only (no @leviro/toolkit-pdf).
import { execFileSync } from "node:child_process";
import { Readable } from "node:stream";
import { equal, finish, ok, require, section, throws, useTempDataDir } from "./harness.mjs";

useTempDataDir("levix-pdf-quota");
const settings = require("./src/config/settings.cjs");
const runtime = require("./src/config/runtime-config.cjs");
const { accountEpoch } = require("./src/db/store.cjs");
const { primePermissions } = require("./src/utils/permissions.cjs");
const perms = await import("../src/utils/permissions.esm.js");
const { actorFromMessage, actorFromPanel, isPanelActor } = require("./src/capabilities/actors.cjs");
const artifacts = require("./src/capabilities/artifacts.cjs");
const cap = require("./src/capabilities/index.cjs");
const { LIMITS, deriveLimits, getLimits } = require("./src/capabilities/pdf.cjs");
const inputs = require("./src/capabilities/pdf-inputs.cjs");
const { t } = require("./src/utils/i18n.cjs");
await primePermissions();

settings.set("bot_language", "en");
runtime.setPermission("pdf", "MEMBERS");

const MiB = 1024 * 1024;
const BOT = "201070000099@s.whatsapp.net";
const OWNER = "201070000004@s.whatsapp.net";
const S1 = "201070000011@s.whatsapp.net";
const S2 = "201070000012@s.whatsapp.net";
const S3 = "201070000013@s.whatsapp.net";
const G1 = "120363700000001@g.us";
const G2 = "120363700000002@g.us";
const G3 = "120363700000003@g.us";
const G4 = "120363700000004@g.us";
perms.grantRole(OWNER, "owner");

const sent = [];
const sock = {
  user: { id: BOT },
  async groupMetadata(id) {
    return {
      id,
      announce: false,
      participants: [BOT, OWNER, S1, S2, S3].map((jid) => ({ id: jid })),
    };
  },
  async sendMessage(chat, content, options) {
    if (options?.deliveryGuard) {
      await options.deliveryGuard.refresh();
      options.deliveryGuard.assert();
    }
    sent.push({ chat, content });
    return { key: { remoteJid: chat, id: `sent-${sent.length}` } };
  },
};

const chatActor = (jid, chat = jid) =>
  actorFromMessage(
    {
      key: {
        remoteJid: chat,
        id: "in",
        fromMe: false,
        ...(chat.endsWith("@g.us") ? { participant: jid } : {}),
      },
    },
    sock,
  );

const owner = chatActor(OWNER);
const s1 = chatActor(S1);
const s2 = chatActor(S2);
const s3 = chatActor(S3);
const panel1 = actorFromPanel("panel-session-1", sock);
const panel2 = actorFromPanel("panel-session-2", sock);

function fakePdf(sizeBytes) {
  const buf = Buffer.alloc(sizeBytes);
  buf.write("%PDF-1.4\n", 0, "ascii");
  return buf;
}

function docOf(bytes, declaredLength = bytes.length) {
  return {
    bytes,
    mimetype: "application/pdf",
    fileLength: declaredLength,
    url: "https://mmg.whatsapp.net/files",
  };
}

let downloads = 0;
async function fakeDownload(doc) {
  downloads += 1;
  return Readable.from([doc.bytes]);
}

const stageCtx = (actor, chat) => ({
  actor,
  chat,
  sock,
  accountEpoch: accountEpoch(),
  source: "command",
  download: fakeDownload,
});

section("artifact store: cross-sender protection and panel priority");
{
  equal("panel actor recognized", isPanelActor(panel1), true);
  equal("chat actor is not panel", isPanelActor(s1), false);
  equal("forged object is not panel", isPanelActor({ id: "panel" }), false);

  const mb45 = Buffer.alloc(45 * MiB);
  const mb40 = Buffer.alloc(40 * MiB);
  const mb30 = Buffer.alloc(30 * MiB);
  const mb20 = Buffer.alloc(20 * MiB);

  // Panel holds 45 MB; member merge of 45 MB must not evict panel's file.
  const panelFile = artifacts.putArtifact({ bytes: mb45, actor: panel1, chat: "panel" });
  const errMember = throws("member cannot evict panel file", () =>
    artifacts.putArtifact({ bytes: mb45, actor: s1, chat: S1 }),
  );
  equal("member gets BUSY", errMember?.code, "BUSY");
  ok("panel file survives", Boolean(artifacts.getArtifact(panelFile)));

  // Another panel login also cannot evict the first panel login's file.
  const errPanel2 = throws("second panel login cannot evict first", () =>
    artifacts.putArtifact({ bytes: mb45, actor: panel2, chat: "panel" }),
  );
  equal("second panel login gets BUSY", errPanel2?.code, "BUSY");
  ok("first panel file survives", Boolean(artifacts.getArtifact(panelFile)));

  // Same panel login can replace its own oldest file.
  const panelFile2 = artifacts.putArtifact({ bytes: mb45, actor: panel1, chat: "panel" });
  equal("own older file evicted", artifacts.getArtifact(panelFile), null);
  ok("own newer file stored", Boolean(artifacts.getArtifact(panelFile2)));

  artifacts.clear();

  // Member A holds 40 MB; Member B cannot evict Member A.
  const aFile = artifacts.putArtifact({ bytes: mb40, actor: s1, chat: S1 });
  const errB = throws("member B cannot evict member A", () =>
    artifacts.putArtifact({ bytes: mb40, actor: s2, chat: S2 }),
  );
  equal("member B gets BUSY", errB?.code, "BUSY");
  ok("member A file survives", Boolean(artifacts.getArtifact(aFile)));

  artifacts.clear();

  // Transactional check: failed admission does not drop caller's existing file.
  const p40 = artifacts.putArtifact({ bytes: mb40, actor: panel1, chat: "panel" });
  const a20 = artifacts.putArtifact({ bytes: mb20, actor: s1, chat: S1 });
  const errNoDrop = throws("member 30 MB still cannot fit next to panel 40 MB", () =>
    artifacts.putArtifact({ bytes: mb30, actor: s1, chat: S1 }),
  );
  equal("failed put returns BUSY", errNoDrop?.code, "BUSY");
  ok("caller existing 20 MB kept on BUSY", Boolean(artifacts.getArtifact(a20)));
  ok("panel 40 MB kept on BUSY", Boolean(artifacts.getArtifact(p40)));

  artifacts.clear();

  // Panel is not starved by chat users; reclaims oldest chat entries only as needed.
  const c1 = artifacts.putArtifact({ bytes: mb30, actor: s1, chat: S1 });
  const c2 = artifacts.putArtifact({ bytes: mb30, actor: s2, chat: S2 });
  const p20 = artifacts.putArtifact({ bytes: mb20, actor: panel1, chat: "panel" });
  equal("oldest chat file reclaimed for panel", artifacts.getArtifact(c1), null);
  ok("newer chat file kept when enough room", Boolean(artifacts.getArtifact(c2)));
  ok("panel 20 MB stored", Boolean(artifacts.getArtifact(p20)));

  // Panel 45 MB reclaims remaining chat file (and its own older 20 MB).
  const p45 = artifacts.putArtifact({ bytes: mb45, actor: panel1, chat: "panel" });
  equal("panel replaces own older file", artifacts.getArtifact(p20), null);
  equal("remaining chat file reclaimed for panel 45 MB", artifacts.getArtifact(c2), null);
  ok("panel 45 MB stored", Boolean(artifacts.getArtifact(p45)));

  // dropArtifact releases space immediately.
  equal("dropArtifact removes entry", artifacts.dropArtifact(p45), true);
  equal("dropped artifact is gone", artifacts.getArtifact(p45), null);
  const cAfter = artifacts.putArtifact({ bytes: mb45, actor: s1, chat: S1 });
  ok("freed space available again", Boolean(artifacts.getArtifact(cAfter)));

  artifacts.clear();

  // Approvals table enforces the same non-eviction and panel-priority rule.
  const expires = Date.now() + 60_000;
  const chatApprovals = [];
  for (let i = 0; i < artifacts.MAX_ENTRIES; i += 1) {
    chatApprovals.push(artifacts.putApproval({ actor: s1, expires }));
  }
  const errAppr = throws("second member cannot evict chat approvals", () =>
    artifacts.putApproval({ actor: s2, expires }),
  );
  equal("approval contention returns BUSY", errAppr?.code, "BUSY");
  ok("first chat approval intact", Boolean(artifacts.getApproval(chatApprovals[0])));
  const panelApproval = artifacts.putApproval({ actor: panel1, expires });
  ok("panel reclaims chat approval slot", Boolean(artifacts.getApproval(panelApproval)));
  equal("oldest chat approval evicted for panel", artifacts.getApproval(chatApprovals[0]), null);

  artifacts.clear();
}

section("pdf_merge_max_mb setting bounds, derived ceilings, and call-time updates");
{
  const desc = settings.describe().find((item) => item.key === "pdf_merge_max_mb");
  equal("desktop default is 40", settings.get("pdf_merge_max_mb"), 40);
  equal("describe min is 10", desc?.min, 10);
  equal("describe max is 200", desc?.max, 200);
  equal("describe default is 40", desc?.default, 40);

  throws("rejects below min (9)", () => settings.set("pdf_merge_max_mb", 9));
  throws("rejects above desktop max (201)", () => settings.set("pdf_merge_max_mb", 201));
  throws("rejects non-number", () => settings.set("pdf_merge_max_mb", "big"));

  // Check derived formulas at desktop min (10), default (40), mid (100), and max (200).
  for (const [mb, fileMb, outMb, artMb, heapMb, growthMb] of [
    [10, 8, 14, 64, 96, 192],
    [12, 8, 16, 64, 96, 192],
    [40, 20, 45, 64, 96, 384],
    [48, 24, 54, 77, 116, 461],
    [100, 50, 113, 160, 240, 960],
    [200, 100, 225, 320, 480, 1920],
  ]) {
    const derived = deriveLimits(mb);
    equal(`derive(${mb}) maxTotalBytes`, derived.maxTotalBytes, mb * MiB);
    equal(`derive(${mb}) maxFileBytes`, derived.maxFileBytes, fileMb * MiB);
    equal(`derive(${mb}) maxOutputBytes`, derived.maxOutputBytes, outMb * MiB);
    equal(`derive(${mb}) artifactMaxBytes`, derived.artifactMaxBytes, artMb * MiB);
    equal(`derive(${mb}) workerHeapMb`, derived.workerHeapMb, heapMb);
    equal(`derive(${mb}) workerGrowthMb`, derived.workerGrowthMb, growthMb);
  }

  // Call-time updates: raising to 60 scales limits, quotas, and artifact budget live.
  settings.set("pdf_merge_max_mb", 60);
  equal("live maxTotalBytes at 60", getLimits().maxTotalBytes, 60 * MiB);
  equal("live LIMITS getter maxFileBytes at 60", LIMITS.maxFileBytes, 30 * MiB);
  equal("live artifacts.MAX_BYTES at 60", artifacts.MAX_BYTES, 96 * MiB);
  equal("live stagingBytes at 60", inputs.QUOTAS.stagingBytes, 180 * MiB);
  equal("live nonOwnerPoolBytes at 60", inputs.QUOTAS.nonOwnerPoolBytes, 120 * MiB);
  equal("live ownerActorBytes at 60", inputs.QUOTAS.ownerActorBytes, 60 * MiB);
  equal("live nonOwnerActorBytes at 60", inputs.QUOTAS.nonOwnerActorBytes, 60 * MiB);

  const mb70 = Buffer.alloc(70 * MiB);
  const bigArt = artifacts.putArtifact({ bytes: mb70, actor: s1, chat: S1 });
  ok(
    "70 MB artifact fits when setting is 60 MB (96 MB store)",
    Boolean(artifacts.getArtifact(bigArt)),
  );
  artifacts.clear();

  const mb30 = fakePdf(30 * MiB);
  equal(
    "member stages 30 MB file at 60 MB setting",
    (await inputs.addSelected({ ...stageCtx(s1, S1), document: docOf(mb30) })).status,
    "ok",
  );
  equal(
    "member stages second 30 MB file (60 MB total)",
    (await inputs.addSelected({ ...stageCtx(s1, S1), document: docOf(mb30) })).status,
    "ok",
  );
  inputs.clear();

  // Lowering to min (10) takes effect immediately without restart.
  settings.set("pdf_merge_max_mb", 10);
  equal("min setting accepted", settings.get("pdf_merge_max_mb"), 10);
  equal("live maxFileBytes at 10", LIMITS.maxFileBytes, 8 * MiB);
  equal("live stagingBytes at 10", inputs.QUOTAS.stagingBytes, 30 * MiB);
  equal("live nonOwnerPoolBytes at 10", inputs.QUOTAS.nonOwnerPoolBytes, 20 * MiB);
  const overAt10 = await inputs.addSelected({
    ...stageCtx(s1, S1),
    document: docOf(fakePdf(9 * MiB)),
  });
  equal("9 MB file rejected at 10 MB setting", overAt10.reason, "LIMIT_EXCEEDED");

  // Desktop max (200) accepted and scales staging to 600 MB / artifact store to 320 MB.
  settings.set("pdf_merge_max_mb", 200);
  equal("max setting accepted", settings.get("pdf_merge_max_mb"), 200);
  equal("live stagingBytes at 200", inputs.QUOTAS.stagingBytes, 600 * MiB);
  equal("live nonOwnerPoolBytes at 200", inputs.QUOTAS.nonOwnerPoolBytes, 400 * MiB);
  equal("live artifacts.MAX_BYTES at 200", artifacts.MAX_BYTES, 320 * MiB);

  // Clearing returns to desktop default 40.
  settings.set("pdf_merge_max_mb", "");
  equal("clearing restores default 40", settings.get("pdf_merge_max_mb"), 40);
  equal("artifact budget back to 64 MB", artifacts.MAX_BYTES, 64 * MiB);
  throws("70 MB artifact rejected again at default 40 MB", () =>
    artifacts.putArtifact({ bytes: mb70, actor: s1, chat: S1 }),
  );
}

section("pdf input staging: desktop quotas (120 MB total)");
{
  equal("desktop staging is 3x setting (120 MB)", inputs.QUOTAS.stagingBytes, 120 * MiB);
  equal(
    "desktop non-owner per-actor cap is full total (40 MB)",
    inputs.QUOTAS.nonOwnerActorBytes,
    40 * MiB,
  );
  equal(
    "desktop non-owner pool cap is 2/3 of staging (80 MB)",
    inputs.QUOTAS.nonOwnerPoolBytes,
    80 * MiB,
  );
  equal(
    "desktop owner per-actor cap is full total (40 MB)",
    inputs.QUOTAS.ownerActorBytes,
    40 * MiB,
  );

  const mb20 = fakePdf(20 * MiB);
  const mb10 = fakePdf(10 * MiB);
  const mb1 = fakePdf(1 * MiB);

  // Oversized file still returns LIMIT_EXCEEDED without downloading.
  const dlBefore = downloads;
  const tooBig = await inputs.addSelected({
    ...stageCtx(s1, S1),
    document: docOf(mb1, LIMITS.maxFileBytes + 1),
  });
  equal("file over maxFileBytes -> LIMIT_EXCEEDED", tooBig.reason, "LIMIT_EXCEEDED");
  equal("oversized metadata does not download", downloads, dlBefore);

  // A non-owner can queue the full 40 MB total in one chat (no capacity loss by default).
  equal(
    "s1 stages 20 MB in DM",
    (await inputs.addSelected({ ...stageCtx(s1, S1), document: docOf(mb20) })).status,
    "ok",
  );
  equal(
    "s1 stages a second 20 MB in DM (reaches full 40 MB total)",
    (await inputs.addSelected({ ...stageCtx(s1, S1), document: docOf(mb20) })).status,
    "ok",
  );
  const s1MoreDm = await inputs.addSelected({ ...stageCtx(s1, S1), document: docOf(mb1) });
  equal("s1 blocked past 40 MB in same chat (LIMIT_EXCEEDED)", s1MoreDm.reason, "LIMIT_EXCEEDED");
  const s1Group = await inputs.addSelected({
    ...stageCtx(chatActor(S1, G1), G1),
    document: docOf(mb1),
  });
  equal("s1 blocked past 40 MB in another chat (BUSY)", s1Group.reason, "BUSY");

  inputs.clear();

  // Two non-owners fill the 80 MB non-owner pool (2/3 of 120 MB staging);
  // a 3rd non-owner gets BUSY, and the owner still has a full 40 MB reserved.
  equal(
    "s1 stages 20 MB (pool phase)",
    (await inputs.addSelected({ ...stageCtx(s1, S1), document: docOf(mb20) })).status,
    "ok",
  );
  equal(
    "s1 stages second 20 MB (40 MB)",
    (await inputs.addSelected({ ...stageCtx(s1, S1), document: docOf(mb20) })).status,
    "ok",
  );
  equal(
    "s2 stages 20 MB",
    (await inputs.addSelected({ ...stageCtx(s2, S2), document: docOf(mb20) })).status,
    "ok",
  );
  equal(
    "s2 stages second 20 MB (non-owner pool reaches 80 MB)",
    (await inputs.addSelected({ ...stageCtx(s2, S2), document: docOf(mb20) })).status,
    "ok",
  );
  const s3Busy = await inputs.addSelected({ ...stageCtx(s3, S3), document: docOf(mb1) });
  equal("3rd non-owner gets BUSY at 80 MB pool cap", s3Busy.reason, "BUSY");

  // Owner still has a full 40 MB available and does not evict s1 or s2.
  equal(
    "owner stages first 20 MB when non-owners saturate pool",
    (await inputs.addSelected({ ...stageCtx(owner, OWNER), document: docOf(mb20) })).status,
    "ok",
  );
  equal(
    "owner stages second 20 MB (full 40 MB total, 120 MB staging full)",
    (await inputs.addSelected({ ...stageCtx(owner, OWNER), document: docOf(mb20) })).status,
    "ok",
  );
  const ownerFull = await inputs.addSelected({
    ...stageCtx(chatActor(OWNER, G1), G1),
    document: docOf(mb1),
  });
  equal("total staging stays capped at 120 MB", ownerFull.reason, "BUSY");
  // Non-eviction: s1's and s2's selections remain intact after owner queued 40 MB.
  equal(
    "s1 cannot add more because its 40 MB is still held",
    (await inputs.addSelected({ ...stageCtx(s1, S1), document: docOf(mb1) })).reason,
    "LIMIT_EXCEEDED",
  );
  equal(
    "s2 cannot add more because its 40 MB is still held",
    (await inputs.addSelected({ ...stageCtx(s2, S2), document: docOf(mb1) })).reason,
    "LIMIT_EXCEEDED",
  );

  inputs.clear();

  // Idle owner can stage up to 40 MB across chats, not all 120 MB.
  equal(
    "owner stages 20 MB in DM",
    (await inputs.addSelected({ ...stageCtx(owner, OWNER), document: docOf(mb20) })).status,
    "ok",
  );
  equal(
    "owner stages 20 MB in group",
    (await inputs.addSelected({ ...stageCtx(chatActor(OWNER, G1), G1), document: docOf(mb20) }))
      .status,
    "ok",
  );
  const ownerOver = await inputs.addSelected({
    ...stageCtx(chatActor(OWNER, G2), G2),
    document: docOf(mb1),
  });
  equal("owner cannot exceed 40 MB across chats", ownerOver.reason, "BUSY");

  inputs.clear();

  // One sender cannot exhaust selection slots across chats (max 4 chats per actor).
  const tiny = fakePdf(1024);
  for (const chat of [S1, G1, G2, G3]) {
    const res = await inputs.addSelected({
      ...stageCtx(chatActor(S1, chat), chat),
      document: docOf(tiny),
    });
    equal(`s1 selection in ${chat}`, res.status, "ok");
  }
  const fifthChat = await inputs.addSelected({
    ...stageCtx(chatActor(S1, G4), G4),
    document: docOf(tiny),
  });
  equal("5th chat for same sender returns BUSY", fifthChat.reason, "BUSY");

  inputs.clear();

  // In-flight reservation is counted across chats for the same actor.
  // S1 already holds 10 MB in DM; slow download reserves 20 MB in DM (30 MB used/reserved),
  // leaving 10 MB of the 40 MB per-actor cap.
  equal(
    "s1 stages 10 MB before parallel reservation check",
    (await inputs.addSelected({ ...stageCtx(s1, S1), document: docOf(mb10) })).status,
    "ok",
  );
  let releaseDownload;
  const slowDownload = async (doc) => {
    await new Promise((resolve) => {
      releaseDownload = resolve;
    });
    return Readable.from([doc.bytes]);
  };
  const firstPending = inputs.addSelected({
    ...stageCtx(s1, S1),
    download: slowDownload,
    document: docOf(tiny, 0),
  });
  // Wait a tick so firstPending enters downloadMedia and reserves 20 MB.
  await new Promise((resolve) => setImmediate(resolve));
  const parallelSecond = await inputs.addSelected({
    ...stageCtx(chatActor(S1, G1), G1),
    // Declares 11 MB: 10 MB held + 20 MB reserved leaves 10 MB of the 40 MB cap.
    document: docOf(tiny, 11 * MiB),
  });
  equal(
    "parallel download in 2nd chat respects in-flight actor reservation",
    parallelSecond.reason,
    "BUSY",
  );
  releaseDownload();
  equal("first download completes", (await firstPending).status, "ok");
  equal(
    "after completion unused reservation is freed",
    (await inputs.addSelected({ ...stageCtx(chatActor(S1, G1), G1), document: docOf(tiny) }))
      .status,
    "ok",
  );

  inputs.clear();

  // Forged small fileLength whose stream exceeds per-actor quota across chats returns BUSY.
  // S2 already holds 30 MB in DM, leaving 10 MB of its 40 MB actor cap (< 20 MB file limit).
  equal(
    "s2 stages 20 MB before forged stream",
    (await inputs.addSelected({ ...stageCtx(s2, S2), document: docOf(mb20) })).status,
    "ok",
  );
  equal(
    "s2 stages 10 MB before forged stream",
    (await inputs.addSelected({ ...stageCtx(s2, S2), document: docOf(mb10) })).status,
    "ok",
  );
  const mb11 = fakePdf(11 * MiB);
  const forged = await inputs.addSelected({
    ...stageCtx(chatActor(S2, G1), G1),
    document: docOf(mb11, 100),
  });
  equal("stream over per-actor quota returns BUSY", forged.reason, "BUSY");

  inputs.clear();
}

section("pdf input staging & setting bounds: Android (36 MB total, range 10..48)");
{
  const script = `
    const { Readable } = require("node:stream");
    const settings = require("./src/config/settings.cjs");
    const artifacts = require("./src/capabilities/artifacts.cjs");
    const pdf = require("./src/capabilities/pdf.cjs");
    const inputs = require("./src/capabilities/pdf-inputs.cjs");
    const { actorFromMessage } = require("./src/capabilities/actors.cjs");
    const { accountEpoch } = require("./src/db/store.cjs");
    const perms = require("./src/utils/permissions.cjs");
    const runtime = require("./src/config/runtime-config.cjs");
    (async () => {
      await perms.primePermissions();
      runtime.setPermission("pdf", "MEMBERS");
      const MiB = 1024 * 1024;
      const BOT = "201070000099@s.whatsapp.net";
      const OWNER = "201070000004@s.whatsapp.net";
      const S1 = "201070000011@s.whatsapp.net";
      const S2 = "201070000012@s.whatsapp.net";
      const S3 = "201070000013@s.whatsapp.net";
      const sock = { user: { id: BOT } };
      const mk = (jid, fromMe = false) => actorFromMessage({ key: { remoteJid: jid, id: "1", fromMe } }, sock);
      const buf = (n) => { const b = Buffer.alloc(n); b.write("%PDF-1.4\\n"); return b; };
      const add = (actor, chat, bytes) => inputs.addSelected({
        actor, chat, sock, accountEpoch: accountEpoch(), source: "command",
        document: { bytes, mimetype: "application/pdf", fileLength: bytes.length, url: "https://mmg.whatsapp.net/f" },
        download: async (d) => Readable.from([d.bytes]),
      });

      const desc = settings.describe().find((s) => s.key === "pdf_merge_max_mb");
      const defaultVal = settings.get("pdf_merge_max_mb");
      const defaultLimits = pdf.getLimits();
      const defaultQuotas = inputs.getQuotas();
      const defaultArtMax = artifacts.MAX_BYTES;

      let lowRejected = false;
      try { settings.set("pdf_merge_max_mb", 9); } catch { lowRejected = true; }
      let highRejected = false;
      try { settings.set("pdf_merge_max_mb", 49); } catch { highRejected = true; }

      settings.set("pdf_merge_max_mb", 48);
      const maxLimits = pdf.getLimits();
      const maxQuotas = inputs.getQuotas();
      const maxArtMax = artifacts.MAX_BYTES;
      settings.set("pdf_merge_max_mb", "");

      // Two non-owners fill 24 MB (2/3 of 36 MB staging); 3rd gets BUSY; owner still has full 12 MB.
      const r1a = await add(mk(S1), S1, buf(6 * MiB));
      const r1b = await add(mk(S1), S1, buf(6 * MiB));
      const r2a = await add(mk(S2), S2, buf(6 * MiB));
      const r2b = await add(mk(S2), S2, buf(6 * MiB));
      const r3 = await add(mk(S3), S3, buf(1 * MiB));
      const ro1 = await add(mk(OWNER, true), OWNER, buf(6 * MiB));
      const ro2 = await add(mk(OWNER, true), OWNER, buf(6 * MiB));
      inputs.clear();
      const c1 = await add(mk(S1), S1, buf(6 * MiB));
      const c2 = await add(mk(S1), S1, buf(6 * MiB));
      const c3 = await add(mk(S1), S1, buf(1 * MiB));
      inputs.clear();
      console.log("ANDROID_RESULT:" + JSON.stringify({
        desc: { min: desc.min, max: desc.max, default: desc.default },
        defaultVal,
        lowRejected,
        highRejected,
        defaultLimits,
        defaultQuotas,
        defaultArtMax,
        maxLimits,
        maxQuotas,
        maxArtMax,
        results: [r1a.status, r1b.status, r2a.status, r2b.status, r3.reason, ro1.status, ro2.status],
        actorResults: [c1.status, c2.status, c3.reason],
      }));
    })();
  `;
  const out = execFileSync(process.execPath, ["-e", script], {
    env: { ...process.env, LEVIX_ANDROID: "1" },
    encoding: "utf8",
  }).trim();
  const line = out.split("\n").find((l) => l.startsWith("ANDROID_RESULT:"));
  const android = JSON.parse(line.slice("ANDROID_RESULT:".length));
  equal("Android default setting is 12", android.defaultVal, 12);
  equal("Android describe min is 10", android.desc.min, 10);
  equal("Android describe max is 48", android.desc.max, 48);
  equal("Android describe default is 12", android.desc.default, 12);
  equal("Android rejects below 10", android.lowRejected, true);
  equal("Android rejects above 48", android.highRejected, true);
  equal("Android default maxFileBytes is 8 MB", android.defaultLimits.maxFileBytes, 8 * MiB);
  equal("Android default maxOutputBytes is 16 MB", android.defaultLimits.maxOutputBytes, 16 * MiB);
  equal("Android default artifactMaxBytes is 64 MB", android.defaultArtMax, 64 * MiB);
  equal("Android default workerHeapMb is 96", android.defaultLimits.workerHeapMb, 96);
  equal("Android default workerGrowthMb is 192", android.defaultLimits.workerGrowthMb, 192);
  equal("Android default staging is 36 MB", android.defaultQuotas.stagingBytes, 36 * MiB);
  equal(
    "Android default non-owner actor cap is 12 MB",
    android.defaultQuotas.nonOwnerActorBytes,
    12 * MiB,
  );
  equal(
    "Android default non-owner pool cap is 24 MB",
    android.defaultQuotas.nonOwnerPoolBytes,
    24 * MiB,
  );
  equal(
    "Android default owner actor cap is 12 MB",
    android.defaultQuotas.ownerActorBytes,
    12 * MiB,
  );
  equal("Android max (48) maxFileBytes is 24 MB", android.maxLimits.maxFileBytes, 24 * MiB);
  equal("Android max (48) maxOutputBytes is 54 MB", android.maxLimits.maxOutputBytes, 54 * MiB);
  equal("Android max (48) artifactMaxBytes is 77 MB", android.maxArtMax, 77 * MiB);
  equal("Android max (48) workerHeapMb is 116", android.maxLimits.workerHeapMb, 116);
  equal("Android max (48) workerGrowthMb is 461", android.maxLimits.workerGrowthMb, 461);
  equal("Android max (48) staging is 144 MB", android.maxQuotas.stagingBytes, 144 * MiB);
  equal("Android max (48) non-owner pool is 96 MB", android.maxQuotas.nonOwnerPoolBytes, 96 * MiB);
  equal(
    "Android: two non-owners saturate 24 MB pool, 3rd gets BUSY, owner keeps full 12 MB",
    android.results.join(","),
    "ok,ok,ok,ok,BUSY,ok,ok",
  );
  equal(
    "Android: one sender stops at 12 MB (LIMIT_EXCEEDED)",
    android.actorResults.join(","),
    "ok,ok,LIMIT_EXCEEDED",
  );
}

section("chat reply when an artifact is evicted or expired");
{
  // End-to-end delivery refusal when panel reclaims a chat artifact before send.
  const cArt = artifacts.putArtifact({
    bytes: Buffer.alloc(45 * MiB),
    mime: "application/pdf",
    name: "merged.pdf",
    capabilityId: "pdf.merge",
    actor: s1,
    chat: S1,
    accountEpoch: accountEpoch(),
  });
  artifacts.putArtifact({
    bytes: Buffer.alloc(45 * MiB),
    mime: "application/pdf",
    name: "merged.pdf",
    capabilityId: "pdf.merge",
    actor: panel1,
    chat: "panel",
    accountEpoch: accountEpoch(),
  });
  const delivered = await cap.deliver({
    artifact: cArt,
    actor: s1,
    target: S1,
    sock,
    content: ({ bytes, mime, name }) => ({ document: bytes, mimetype: mime, fileName: name }),
  });
  equal(
    "deliver reports denied/artifact after eviction",
    `${delivered.status} ${delivered.reason}`,
    "denied artifact",
  );
  artifacts.clear();

  // Command layer replies in chat for denied/artifact, denied/expired, and BUSY,
  // while remaining silent on permission denials.
  let nextResult = null;
  const origMerge = inputs.mergeSelected;
  inputs.mergeSelected = async () => nextResult;
  const pdfCommand = require("./src/commands/pdf.cjs");
  inputs.mergeSelected = origMerge;

  const msg = {
    key: { remoteJid: S1, id: "cmd-1", fromMe: false },
    message: { conversation: "!pdf merge" },
  };
  const prefix = runtime.getPrefix();

  sent.length = 0;
  nextResult = { status: "denied", reason: "artifact" };
  await pdfCommand.execute(sock, msg, ["merge"]);
  equal(
    "evicted/missing artifact produces a chat reply",
    sent.at(-1)?.content.text,
    t("bot.tools.pdf.failed", { prefix }),
  );

  sent.length = 0;
  nextResult = { status: "denied", reason: "expired" };
  await pdfCommand.execute(sock, msg, ["merge"]);
  equal(
    "expired artifact produces a chat reply",
    sent.at(-1)?.content.text,
    t("bot.tools.pdf.failed", { prefix }),
  );

  sent.length = 0;
  nextResult = { status: "failed", reason: "BUSY" };
  await pdfCommand.execute(sock, msg, ["merge"]);
  equal("BUSY produces the busy reply", sent.at(-1)?.content.text, t("bot.tools.pdf.busy"));

  sent.length = 0;
  nextResult = { status: "denied", reason: "permission" };
  await pdfCommand.execute(sock, msg, ["merge"]);
  equal("permission denial stays silent", sent.length, 0);
}

finish();
