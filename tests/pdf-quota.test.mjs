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
const { LIMITS } = require("./src/capabilities/pdf.cjs");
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
const S4 = "201070000014@s.whatsapp.net";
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
      participants: [BOT, OWNER, S1, S2, S3, S4].map((jid) => ({ id: jid })),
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
const s4 = chatActor(S4);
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

section("pdf input staging: desktop quotas (64 MB total)");
{
  equal("desktop total staging unchanged", inputs.QUOTAS.stagingBytes, 64 * MiB);
  equal("desktop non-owner per-actor cap", inputs.QUOTAS.nonOwnerActorBytes, 32 * MiB);
  equal("desktop non-owner pool cap", inputs.QUOTAS.nonOwnerPoolBytes, 48 * MiB);
  equal("desktop owner per-actor cap", inputs.QUOTAS.ownerActorBytes, 40 * MiB);

  const mb16 = fakePdf(16 * MiB);
  const mb1 = fakePdf(1 * MiB);

  // Oversized file still returns LIMIT_EXCEEDED without downloading.
  const dlBefore = downloads;
  const tooBig = await inputs.addSelected({
    ...stageCtx(s1, S1),
    document: docOf(mb1, LIMITS.maxFileBytes + 1),
  });
  equal("file over maxFileBytes -> LIMIT_EXCEEDED", tooBig.reason, "LIMIT_EXCEEDED");
  equal("oversized metadata does not download", downloads, dlBefore);

  // One non-owner cannot exceed 32 MB (half of staging) even across DM + group.
  equal(
    "s1 stages 16 MB in DM",
    (await inputs.addSelected({ ...stageCtx(s1, S1), document: docOf(mb16) })).status,
    "ok",
  );
  equal(
    "s1 stages a second 16 MB in DM (reaches 32 MB cap)",
    (await inputs.addSelected({ ...stageCtx(s1, S1), document: docOf(mb16) })).status,
    "ok",
  );
  const s1MoreDm = await inputs.addSelected({ ...stageCtx(s1, S1), document: docOf(mb1) });
  equal("s1 blocked past 32 MB in DM", s1MoreDm.reason, "BUSY");
  const s1Group = await inputs.addSelected({
    ...stageCtx(chatActor(S1, G1), G1),
    document: docOf(mb1),
  });
  equal("s1 blocked past 32 MB in another chat", s1Group.reason, "BUSY");

  inputs.clear();

  // Two strangers fill 32 MB; a third member still fits 16 MB.
  equal(
    "s1 stages 16 MB in DM (pool phase)",
    (await inputs.addSelected({ ...stageCtx(s1, S1), document: docOf(mb16) })).status,
    "ok",
  );
  equal(
    "s2 stages 16 MB in DM",
    (await inputs.addSelected({ ...stageCtx(s2, S2), document: docOf(mb16) })).status,
    "ok",
  );
  equal(
    "s3 still fits 16 MB after two strangers",
    (await inputs.addSelected({ ...stageCtx(s3, S3), document: docOf(mb16) })).status,
    "ok",
  );

  // Non-owner pool (48 MB) is full: 4th stranger gets BUSY, owner still has 16 MB reserved.
  const s4Busy = await inputs.addSelected({ ...stageCtx(s4, S4), document: docOf(mb1) });
  equal("4th non-owner gets BUSY at 48 MB pool cap", s4Busy.reason, "BUSY");
  const ownerOk = await inputs.addSelected({ ...stageCtx(owner, OWNER), document: docOf(mb16) });
  equal("owner still stages 16 MB when non-owners saturate pool", ownerOk.status, "ok");

  // Owner cannot exceed 64 MB total while others hold 48 MB.
  const ownerFull = await inputs.addSelected({ ...stageCtx(owner, OWNER), document: docOf(mb1) });
  equal("total staging stays capped at 64 MB", ownerFull.reason, "BUSY");

  inputs.clear();

  // Idle owner can stage up to 40 MB across chats, not all 64 MB.
  const mb20 = fakePdf(20 * MiB);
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
  // Wait a microtask so firstPending enters downloadMedia and reserves 16 MB.
  await new Promise((resolve) => setImmediate(resolve));
  const parallelSecond = await inputs.addSelected({
    ...stageCtx(chatActor(S1, G1), G1),
    // Declares 13 MB: the 20 MB in-flight reservation leaves 12 MB of the 32 MB cap.
    document: docOf(tiny, 13 * MiB),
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

  // Forged small fileLength whose stream exceeds per-actor quota returns BUSY.
  // S2 already holds 16 MB, so its remaining quota (16 MB) is below the 20 MB file limit.
  equal(
    "s2 stages 16 MB before forged stream",
    (await inputs.addSelected({ ...stageCtx(s2, S2), document: docOf(mb16) })).status,
    "ok",
  );
  const mb17 = fakePdf(17 * MiB);
  const forged = await inputs.addSelected({
    ...stageCtx(s2, S2),
    document: docOf(mb17, 100),
  });
  equal("stream over per-actor quota returns BUSY", forged.reason, "BUSY");

  inputs.clear();
}

section("pdf input staging: Android quotas (24 MB total)");
{
  const script = `
    const { Readable } = require("node:stream");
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
      const S4 = "201070000014@s.whatsapp.net";
      const sock = { user: { id: BOT } };
      const mk = (jid, fromMe = false) => actorFromMessage({ key: { remoteJid: jid, id: "1", fromMe } }, sock);
      const buf = (n) => { const b = Buffer.alloc(n); b.write("%PDF-1.4\\n"); return b; };
      const add = (actor, chat, bytes) => inputs.addSelected({
        actor, chat, sock, accountEpoch: accountEpoch(), source: "command",
        document: { bytes, mimetype: "application/pdf", fileLength: bytes.length, url: "https://mmg.whatsapp.net/f" },
        download: async (d) => Readable.from([d.bytes]),
      });
      const r1 = await add(mk(S1), S1, buf(6 * MiB));
      const r2 = await add(mk(S2), S2, buf(6 * MiB));
      const r3 = await add(mk(S3), S3, buf(6 * MiB));
      const r4 = await add(mk(S4), S4, buf(1 * MiB));
      const ro = await add(mk(OWNER, true), OWNER, buf(6 * MiB));
      inputs.clear();
      const c1 = await add(mk(S1), S1, buf(6 * MiB));
      const c2 = await add(mk(S1), S1, buf(6 * MiB));
      const c3 = await add(mk(S1), S1, buf(1 * MiB));
      inputs.clear();
      console.log(JSON.stringify({
        quotas: inputs.QUOTAS,
        results: [r1.status, r2.status, r3.status, r4.reason, ro.status],
        actorResults: [c1.status, c2.status, c3.reason],
      }));
    })();
  `;
  const out = execFileSync(process.execPath, ["-e", script], {
    env: { ...process.env, LEVIX_ANDROID: "1" },
    encoding: "utf8",
  }).trim();
  const android = JSON.parse(out.split("\n").at(-1));
  equal("Android total staging unchanged", android.quotas.stagingBytes, 24 * MiB);
  equal("Android non-owner per-actor cap", android.quotas.nonOwnerActorBytes, 12 * MiB);
  equal("Android non-owner pool cap", android.quotas.nonOwnerPoolBytes, 18 * MiB);
  equal("Android owner per-actor cap", android.quotas.ownerActorBytes, 12 * MiB);
  equal(
    "Android: two strangers leave room for 3rd member and owner",
    android.results.join(","),
    "ok,ok,ok,BUSY,ok",
  );
  equal(
    "Android: one sender stops at 12 MB (actor cap equals total cap, so LIMIT_EXCEEDED)",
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
