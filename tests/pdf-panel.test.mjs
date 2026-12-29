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
const { actorFromMessage } = require("./src/capabilities/actors.cjs");
const { ownArtifact } = require("./src/capabilities/index.cjs");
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
} finally {
  artifacts.clear();
  server.close();
  server.closeAllConnections();
}
finish();
