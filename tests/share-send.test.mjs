// Backend send-now route (/dashboard/api/share/send): auth, validation,
// media classification, guarded delivery, account epoch, size cap and rate limit.
// Uses fake socket and isolated temp data dir only.

import httpLib from "node:http";
import {
  equal,
  finish,
  httpClient,
  listen,
  ok,
  require as harnessRequire,
  section,
  useTempDataDir,
} from "./harness.mjs";

useTempDataDir("levix-share-send");

const { withOutboundSavers } = await import("../src/core/socket.js");
const storage = harnessRequire("./src/utils/storage.cjs");
const secrets = harnessRequire("./src/config/secrets.cjs");
const { default: routes, setSession } = await import("../src/routes/dashboard.api.esm.js");

harnessRequire("./src/config/settings.cjs").set("bind_address", "127.0.0.1");
const { app, server, io, dashboardJson, requireLoginApi, noStore, installFinalHandlers } =
  harnessRequire("./app.cjs");
app.use("/dashboard/api", requireLoginApi, noStore, dashboardJson, routes);
installFinalHandlers();

const { base } = await listen(server);
const http = httpClient(base);
const unauth = httpClient(base);

const sent = [];
let beforeWireSend = null;

function makeFakeSocket() {
  return withOutboundSavers({
    user: { id: "201000000001@s.whatsapp.net" },
    async sendPresenceUpdate() {},
    async sendMessage(jid, content, opts) {
      sent.push({ jid, content, opts });
      return { key: { id: `msg-${sent.length}`, fromMe: true, remoteJid: jid }, message: {} };
    },
  });
}

let connected = false;
let liveSock = null;
setSession({
  getState: () => ({ state: connected ? "connected" : "idle", connected }),
  get socket() {
    return liveSock;
  },
  getQr: () => null,
  getPairingCode: () => null,
});

try {
  section("auth: operator session required");
  let res = await http.form("/setup", {
    password: "local-share-pass",
    confirm: "local-share-pass",
  });
  equal("claiming panel signs in", res.status, 303);

  res = await unauth.json("/dashboard/api/share/send", {
    targetJid: "201555555555@s.whatsapp.net",
    message: "hello",
  });
  equal("unauthenticated send is rejected with 401", res.status, 401);

  section("connection & validation");
  res = await http.json("/dashboard/api/share/send", {
    targetJid: "201555555555@s.whatsapp.net",
    message: "hello",
  });
  equal("disconnected WhatsApp returns 409", res.status, 409);
  equal("disconnected error code", (await res.json()).error, "NOT_CONNECTED");

  liveSock = makeFakeSocket();
  connected = true;

  for (const [label, targetJid] of [
    ["missing recipient", ""],
    ["status broadcast", "status@broadcast"],
    ["malformed recipient", "not-a-jid"],
    ["short phone", "123@s.whatsapp.net"],
    ["evil domain", "201555555555@evil.com"],
  ]) {
    const r = await http.json("/dashboard/api/share/send", { targetJid, message: "hi" });
    equal(`${label} rejected`, r.status, 400);
  }

  res = await http.json("/dashboard/api/share/send", {
    targetJid: "201555555555@s.whatsapp.net",
    message: "   ",
  });
  equal("empty message without file rejected", res.status, 400);

  res = await http.json("/dashboard/api/share/send", {
    targetJid: "201555555555@s.whatsapp.net",
    message: "x".repeat(16_001),
  });
  equal("message over 16000 chars rejected", res.status, 400);

  {
    const emptyForm = new FormData();
    emptyForm.set("targetJid", "201555555555@s.whatsapp.net");
    emptyForm.set("file", new Blob([], { type: "application/pdf" }), "empty.pdf");
    res = await http.call("/dashboard/api/share/send", { method: "POST", body: emptyForm });
    equal("empty file rejected", res.status, 400);
  }

  section("delivery shapes: text, image, video, audio, document & recipient resolution");
  storage.storeLidPnMapping("99887766@lid", "201777777777@s.whatsapp.net");

  res = await http.json("/dashboard/api/share/send", {
    targetJid: "99887766@lid",
    message: "Check https://example.com",
  });
  equal("text send succeeds", res.status, 200);
  equal("LID resolved to phone JID", sent[0].jid, "201777777777@s.whatsapp.net");
  equal("text payload delivered", sent[0].content.text, "Check https://example.com");
  equal("link previews stay off by default", sent[0].content.linkPreview, null);

  const sendFile = (fields, bytes, type, name) => {
    const form = new FormData();
    for (const [k, v] of Object.entries(fields)) form.set(k, v);
    form.set("file", new Blob([bytes], { type }), name);
    return http.call("/dashboard/api/share/send", { method: "POST", body: form });
  };

  const pngBytes = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
    "base64",
  );
  res = await sendFile(
    { targetJid: "+201555555555@s.whatsapp.net", message: "caption here" },
    pngBytes,
    "image/png",
    "pic.png",
  );
  equal("image send succeeds", res.status, 200);
  equal("plus prefix stripped from JID", sent[1].jid, "201555555555@s.whatsapp.net");
  ok("image goes as inline image buffer", Buffer.isBuffer(sent[1].content.image));
  equal("image caption preserved", sent[1].content.caption, "caption here");

  res = await sendFile(
    { targetJid: "120363700000001@g.us" },
    Buffer.from("fake-mp4-bytes"),
    "video/mp4",
    "clip.mp4",
  );
  equal("video send to group succeeds", res.status, 200);
  equal("group JID preserved", sent[2].jid, "120363700000001@g.us");
  ok("video goes as inline video", Buffer.isBuffer(sent[2].content.video));

  res = await sendFile(
    { targetJid: "201555555555@s.whatsapp.net", message: "listen" },
    Buffer.from("ID3 fake mp3"),
    "audio/mpeg",
    "voice.mp3",
  );
  equal("audio send succeeds", res.status, 200);
  ok("audio goes as inline audio", Buffer.isBuffer(sent[3].content.audio));
  equal("audio is not forced ptt", sent[3].content.ptt, false);
  equal("audio caption sent as follow-up text", sent[4].content.text, "listen");

  res = await sendFile(
    { targetJid: "201555555555@s.whatsapp.net" },
    Buffer.from("%PDF-1.4\n1 0 obj\n<<>>\nendobj\n"),
    "application/pdf",
    "..\\secret/report.pdf",
  );
  equal("PDF send succeeds", res.status, 200);
  ok("PDF goes as document", Buffer.isBuffer(sent[5].content.document));
  equal("PDF mimetype preserved", sent[5].content.mimetype, "application/pdf");
  equal("document filename sanitized", sent[5].content.fileName, "secret_report.pdf");

  res = await sendFile(
    { targetJid: "201555555555@s.whatsapp.net" },
    Buffer.from("<svg/>"),
    "image/svg+xml",
    "icon.svg",
  );
  equal("non-inline SVG goes as document", res.status, 200);
  ok("SVG sent as document", Buffer.isBuffer(sent[6].content.document));
  equal("SVG filename kept", sent[6].content.fileName, "icon.svg");

  section("account epoch fence & size limit");
  const currentEpoch = storage.accountEpoch();
  res = await http.json("/dashboard/api/share/send", {
    targetJid: "201555555555@s.whatsapp.net",
    message: "stale",
    accountEpoch: currentEpoch + 1,
  });
  equal("mismatched accountEpoch returns 409", res.status, 409);
  equal("accountEpoch error code", (await res.json()).error, "ACCOUNT_CHANGED");

  // Bump account epoch inside deliveryGuard.refresh() right before deliveryGuard.assert().
  const countBeforeGuard = sent.length;
  const guardedBase = {
    user: { id: "201000000001@s.whatsapp.net" },
    async sendPresenceUpdate() {},
    async sendMessage(jid, content, opts) {
      sent.push({ jid, content, opts });
      return { key: { id: "never", fromMe: true, remoteJid: jid }, message: {} };
    },
  };
  const guardedSock = withOutboundSavers(guardedBase);
  const wrappedSend = guardedSock.sendMessage;
  guardedSock.sendMessage = async (jid, content, options) => {
    const origRefresh = options?.deliveryGuard?.refresh;
    const patched = {
      ...options,
      deliveryGuard: {
        async refresh() {
          if (origRefresh) await origRefresh();
          if (beforeWireSend) beforeWireSend();
        },
        assert() {
          options.deliveryGuard.assert();
        },
      },
    };
    return wrappedSend(jid, content, patched);
  };
  liveSock = guardedSock;
  beforeWireSend = () => storage.advanceAccountEpoch();
  res = await http.json("/dashboard/api/share/send", {
    targetJid: "201555555555@s.whatsapp.net",
    message: "must not deliver",
  });
  beforeWireSend = null;
  equal("epoch change before wire send blocked with 409", res.status, 409);
  equal("epoch block code", (await res.json()).error, "ACCOUNT_CHANGED");
  equal("wire sendMessage never called on stale epoch", sent.length, countBeforeGuard);

  // Oversize multipart rejected by Content-Length cap before buffering.
  liveSock = makeFakeSocket();
  const loginRes = await http.form("/login", { password: "local-share-pass" });
  const cookieHeader = (loginRes.headers.getSetCookie?.() || [])
    .map((c) => c.split(";")[0])
    .join("; ");
  const overStatus = await new Promise((resolve, reject) => {
    const req = httpLib.request(
      `${base}/dashboard/api/share/send`,
      {
        method: "POST",
        headers: {
          cookie: cookieHeader,
          "content-type": "multipart/form-data; boundary=----oversize",
          "content-length": String(70 * 1024 * 1024),
        },
      },
      (response) => {
        response.resume();
        resolve(response.statusCode);
      },
    );
    req.on("error", reject);
    req.end();
  });
  equal("declared multipart over 64 MiB rejected with 413", overStatus, 413);

  section("rate limit & session revocation");
  let hit429 = false;
  for (let i = 0; i < 35; i++) {
    const r = await http.json("/dashboard/api/share/send", {
      targetJid: "201555555555@s.whatsapp.net",
      message: `burst-${i}`,
    });
    if (r.status === 429) {
      hit429 = true;
      break;
    }
  }
  ok("rate limit returns 429 after 30 sends/minute", hit429);

  secrets.setDashboardPassword("rotated-password-123");
  const afterRotate = await http.json("/dashboard/api/share/send", {
    targetJid: "201555555555@s.whatsapp.net",
    message: "stale session",
  });
  equal("invalidated operator session rejected with 401", afterRotate.status, 401);
} finally {
  setSession(null);
  io.close();
  server.close();
}

finish();
