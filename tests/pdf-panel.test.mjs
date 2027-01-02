// Real HTTP, the production guard and real PDF bytes. Never link an account.
import { once } from "node:events";
import { inspectPdf } from "@leviro/toolkit-pdf";
import express from "express";
import { equal, finish, ok, require, section, useTempDataDir } from "./harness.mjs";
import { pdf } from "./pdf-fixture.mjs";

useTempDataDir("levix-pdf-panel");
const { createPdfRouter } = await import("../src/routes/pdf.api.esm.js");
const { withOutboundSavers } = await import("../src/core/socket.js");
const { stampPanelSession } = require("./src/panel/session-auth.cjs");
const secrets = require("./src/config/secrets.cjs");
const runtime = require("./src/config/runtime-config.cjs");
const store = require("./src/db/store.cjs");
const artifacts = require("./src/capabilities/artifacts.cjs");
const { actorFromMessage, actorFromPanel } = require("./src/capabilities/actors.cjs");
const { ownArtifact } = require("./src/capabilities/index.cjs");
const { runInWorker } = require("./src/capabilities/worker.cjs");
const { PanelSessionStore } = require("./src/panel/session-store.cjs");
await require("./src/utils/permissions.cjs").primePermissions();
secrets.setDashboardPassword("local-test-only");
const auth = {};
stampPanelSession(auth);

const sent = [];
const BOT = "201070000099@s.whatsapp.net";
const PHONE = "201070000022";
const GROUP = "120363700000001@g.us";
let sock = null;
let uncertain = false;
let closed = false;
function socket() {
  return withOutboundSavers({
    user: { id: BOT },
    async groupMetadata(id) {
      return { id, announce: closed, participants: [{ id: BOT, admin: null }] };
    },
    async sendMessage(jid, content) {
      sent.push({ jid, content });
      if (uncertain) throw new Error("transport stopped");
      return { key: { id: "fake" } };
    },
  });
}

const app = express();
app.use(express.json(), (req, _res, next) => {
  req.sessionID = req.headers["x-test-session"];
  req.session = auth;
  next();
});
app.use(
  "/pdf",
  createPdfRouter(() => sock),
);
const server = app.listen(0, "127.0.0.1");
await once(server, "listening");
const url = `http://127.0.0.1:${server.address().port}/pdf/`;
function request(path, data, session = "one") {
  const headers = session ? { "x-test-session": session } : {};
  if (!data) return fetch(url + path, { headers });
  const form = data instanceof FormData;
  if (!form) headers["content-type"] = "application/json";
  return fetch(url + path, { method: "POST", headers, body: form ? data : JSON.stringify(data) });
}
async function post(path, body, session) {
  const res = await request(path, body, session);
  return res.json();
}
function upload(files, key = "files") {
  const form = new FormData();
  for (const bytes of files)
    form.append(key, new Blob([bytes], { type: "application/pdf" }), "ignored.pdf");
  return form;
}

try {
  section("Offline, ordered PDF merge and private download");
  const files = [await pdf(2, 410), await pdf(1, 200)];
  equal("login required", (await request("merge", upload(files), "")).status, 403);
  equal("not multipart", (await post("merge", {})).error, "INVALID_INPUT");
  equal("one file", (await post("merge", upload(files.slice(1)))).error, "INVALID_INPUT");
  equal("unexpected field", (await post("merge", upload(files, "path"))).error, "INVALID_INPUT");
  equal(
    "count cap",
    (await post("merge", upload(Array(21).fill(files[0])))).error,
    "LIMIT_EXCEEDED",
  );
  equal(
    "not a PDF",
    (await post("merge", upload([files[0], Buffer.from("data")]))).error,
    "INVALID_INPUT",
  );
  const broken = await post("merge", upload([files[0], Buffer.from("%PDF-1.4\nbad")]));
  equal("bad PDF structure", broken.ok, false);
  equal(
    "page cap",
    (await post("merge", upload([await pdf(1000), files[0]]))).error,
    "LIMIT_EXCEEDED",
  );
  const m = await post("merge", upload(files));
  equal("merges without WhatsApp", m.ok, true);
  equal("fixed output filename", m.name, "merged.pdf");
  const download = `download/${encodeURIComponent(m.artifact)}`;
  const bytes = await request(download);
  equal("download MIME", bytes.headers.get("content-type"), "application/pdf");
  ok("download is an attachment", bytes.headers.get("content-disposition")?.includes("merged.pdf"));
  const body = Buffer.from(await bytes.arrayBuffer());
  equal("matches reported size", body.length, m.size);
  equal("page order", (await inspectPdf(body)).pages.map((p) => p.width).join(","), "410,411,200");
  equal("other login cannot download", (await request(download, null, "two")).status, 410);
  const prepare = (target = PHONE, session) =>
    post("prepare", { artifact: m.artifact, target }, session);
  const send = (approval, session) => post("send", { approval }, session);
  equal("offline send refused", (await prepare()).error, "UNAVAILABLE");
  sock = socket();
  const linked = actorFromMessage({ key: { fromMe: true, remoteJid: BOT } }, sock);
  equal("linked chat is distinct from login", ownArtifact(m.artifact, linked), null);
  equal("second login cannot prepare", (await prepare(PHONE, "two")).error, "EXPIRED");
  equal("reject broadcast", (await prepare("status@broadcast")).error, "INVALID_INPUT");
  equal("reject unknown object", (await prepare({ id: BOT })).error, "INVALID_INPUT");
  runtime.setEnabled("pdf", false);
  equal("disabled on download", (await request(download)).status, 403);
  equal("disabled on upload", (await request("merge", upload(files))).status, 403);
  equal("disabled on prepare", (await prepare()).error, "DENIED");
  runtime.setEnabled("pdf", true);

  section("Confirmation binds login, session generation, destination, file and account");
  const review = await prepare();
  equal("normalized destination", review.target, `${PHONE}@s.whatsapp.net`);
  equal("approval shows exact size", review.size, body.length);
  ok("short lifetime", review.expires > Date.now() && review.expires <= Date.now() + 60_000);
  equal("asking does not send", sent.length, 0);
  equal(
    "cannot change recipient",
    (await post("send", { approval: review.approval, target: GROUP })).error,
    "INVALID_INPUT",
  );
  equal("second login cannot confirm", (await send(review.approval, "two")).error, "EXPIRED");
  equal("no accidental send", sent.length, 0);
  const both = await Promise.all([send(review.approval), send(review.approval)]);
  equal("concurrent confirmation succeeds once", both.filter((x) => x.ok).length, 1);
  equal("delivered once", sent.length, 1);
  equal("sent bytes are the downloaded file", sent[0]?.content.document.equals(body), true);
  equal("only approved target", sent[0]?.jid, review.target);
  equal("cannot replay", (await send(review.approval)).error, "EXPIRED");
  const pending = await prepare();
  sock = socket();
  equal("new socket needs a new review", (await send(pending.approval)).error, "EXPIRED");
  const group = await prepare(GROUP);
  equal("participant can prepare", group.ok, true);
  closed = true;
  equal("closed group checked again", (await send(group.approval)).error, "DENIED");
  closed = false;
  const revoked = await prepare();
  runtime.setEnabled("pdf", false);
  equal("permission checked at send", (await send(revoked.approval)).error, "DENIED");
  runtime.setEnabled("pdf", true);
  equal("still one send", sent.length, 1);
  const expired = await prepare();
  const now = Date.now;
  try {
    Date.now = () => now() + 61_000;
    equal("expired review", (await send(expired.approval)).error, "EXPIRED");
  } finally {
    Date.now = now;
  }
  const last = await prepare();
  uncertain = true;
  equal("lost acknowledgement", (await send(last.approval)).error, "UNCERTAIN");
  equal("no replay after uncertainty", (await send(last.approval)).error, "EXPIRED");
  equal("no duplicate", sent.length, 2);
  const stale = await prepare();
  store.advanceAccountEpoch();
  equal("new account cannot send", (await send(stale.approval)).error, "EXPIRED");
  equal("new account cannot download", (await request(download)).status, 410);
  secrets.setDashboardPassword("another-test-password");
  equal("old session rejected", (await request(download)).status, 403);

  section("Panel logout, password change, and invalidation during merge drop artifacts");
  {
    artifacts.clear();
    const MiB = 1024 * 1024;
    const mb45 = Buffer.alloc(45 * MiB);
    const sessionStore = new PanelSessionStore({
      ttlMs: 60_000,
      onEnd: artifacts.dropPanelSession,
    });
    const setStored = (sid, sess) =>
      new Promise((resolve, reject) =>
        sessionStore.set(sid, sess, (e) => (e ? reject(e) : resolve())),
      );
    const destroyStored = (sid) =>
      new Promise((resolve, reject) =>
        sessionStore.destroy(sid, (e) => (e ? reject(e) : resolve())),
      );

    // 1. Panel logout frees its 45 MB artifact immediately so a new login never gets BUSY.
    const p1 = actorFromPanel("logout-s1");
    const pOther = actorFromPanel("other-live");
    const art1 = artifacts.putArtifact({ bytes: mb45, actor: p1, chat: "panel" });
    const artOther = artifacts.putArtifact({
      bytes: Buffer.alloc(1 * MiB),
      actor: pOther,
      chat: "panel",
    });
    await setStored("logout-s1", {
      loggedIn: true,
      passwordUpdatedAt: secrets.getPasswordUpdatedAt(),
    });
    await destroyStored("logout-s1");
    equal("logout drops that panel session's artifact", artifacts.getArtifact(art1), null);
    ok("logout keeps other panel session's artifact", Boolean(artifacts.getArtifact(artOther)));
    const p2 = actorFromPanel("login-s2");
    const art2 = artifacts.putArtifact({ bytes: mb45, actor: p2, chat: "panel" });
    ok("new login after logout does not get BUSY", Boolean(artifacts.getArtifact(art2)));

    // 2. Password change drops old-epoch panel artifacts immediately so a new login never gets BUSY.
    secrets.setDashboardPassword("rotated-password-1");
    equal("password change makes old panel artifact unreadable", artifacts.getArtifact(art2), null);
    const p3 = actorFromPanel("login-s3");
    const art3 = artifacts.putArtifact({ bytes: mb45, actor: p3, chat: "panel" });
    ok("new login after password change does not get BUSY", Boolean(artifacts.getArtifact(art3)));
    artifacts.clear();

    // 3. In-flight POST /merge drops its result if session logs out or password changes mid-merge.
    let onStoreGet = null;
    const origGet = sessionStore.get.bind(sessionStore);
    sessionStore.get = (sid, cb) => {
      onStoreGet?.(sid);
      return origGet(sid, cb);
    };
    const liveApp = express();
    liveApp.use(express.json(), (req, _res, next) => {
      req.sessionID = req.headers["x-test-session"];
      req.sessionStore = sessionStore;
      sessionStore.get(req.sessionID, (_err, stored) => {
        req.session = stored || {};
        next();
      });
    });
    liveApp.use(
      "/pdf",
      createPdfRouter(() => sock),
    );
    const liveServer = liveApp.listen(0, "127.0.0.1");
    await once(liveServer, "listening");
    const liveUrl = `http://127.0.0.1:${liveServer.address().port}/pdf/merge`;
    try {
      const runInvalidatedMerge = async (sid, invalidate) => {
        const sess = {};
        stampPanelSession(sess);
        await setStored(sid, sess);
        const sab = new SharedArrayBuffer(4);
        const gate = new Int32Array(sab);
        const hold = runInWorker({
          source: `
            const { parentPort, workerData } = require("node:worker_threads");
            Atomics.wait(new Int32Array(workerData), 0, 0, 5000);
            parentPort.postMessage({ ok: true, result: 1 });`,
          data: sab,
        });
        let gets = 0;
        let preMergeChecked;
        const enteredMerge = new Promise((resolve) => {
          preMergeChecked = resolve;
        });
        onStoreGet = (readSid) => {
          if (readSid === sid) {
            gets += 1;
            // 1st get is request middleware, 2nd get is pre-merge isLivePanelSession.
            if (gets === 2) preMergeChecked();
          }
        };
        const resPromise = fetch(liveUrl, {
          method: "POST",
          headers: { "x-test-session": sid },
          body: upload(files),
        });
        await enteredMerge;
        onStoreGet = null;
        await invalidate();
        Atomics.store(gate, 0, 1);
        Atomics.notify(gate, 0);
        await hold;
        const res = await resPromise;
        return { status: res.status, body: await res.json() };
      };

      const afterLogout = await runInvalidatedMerge("mid-logout", () =>
        destroyStored("mid-logout"),
      );
      equal("logout during merge returns 403", afterLogout.status, 403);
      equal("logout during merge returns DENIED", afterLogout.body.error, "DENIED");
      const fullBudgetAfterLogout = artifacts.putArtifact({
        bytes: Buffer.alloc(artifacts.MAX_BYTES),
        actor: actorFromPanel("after-logout"),
        chat: "panel",
      });
      ok(
        "logout during merge left zero bytes in artifact store",
        Boolean(artifacts.getArtifact(fullBudgetAfterLogout)),
      );
      artifacts.clear();

      const afterRotate = await runInvalidatedMerge("mid-password", () =>
        secrets.setDashboardPassword("rotated-during-merge"),
      );
      equal("password change during merge returns 403", afterRotate.status, 403);
      equal("password change during merge returns DENIED", afterRotate.body.error, "DENIED");
      const fullBudgetAfterRotate = artifacts.putArtifact({
        bytes: Buffer.alloc(artifacts.MAX_BYTES),
        actor: actorFromPanel("after-rotate"),
        chat: "panel",
      });
      ok(
        "password change during merge left zero bytes in artifact store",
        Boolean(artifacts.getArtifact(fullBudgetAfterRotate)),
      );
      artifacts.clear();
    } finally {
      liveServer.close();
      liveServer.closeAllConnections();
    }
  }
} finally {
  artifacts.clear();
  server.close();
  server.closeAllConnections();
}
finish();
