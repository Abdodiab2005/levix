// !send re-posts a replied media message. A forged message can point its
// url/directPath at any host:port, so the download boundary must refuse
// anything that is not a WhatsApp CDN endpoint before a byte leaves the bot
// (security audit F-6178f9de16), and the proxy transport path must pin the
// answers it validated on this host so the proxy cannot resolve a different
// one (security audit F-5703e4556a).

import {
  equal,
  finish,
  ok,
  require,
  section,
  throws,
  useTempDataDir,
} from "./harness.mjs";

useTempDataDir("levix-send-media-guard");

const geminiMedia = require("./src/utils/geminiMedia.cjs");
const mediaTransport = require("./src/utils/mediaTransport.cjs");
const send = require("./src/commands/send.cjs");

/** Assert an async function rejects with a message matching the pattern. */
async function rejectsAsync(label, fn, pattern) {
  try {
    await fn();
    ok(label, false, "expected it to reject, but it returned");
    return null;
  } catch (error) {
    const matched = pattern.test(String(error?.message || ""));
    ok(label, matched, `error message did not match: ${String(error?.message || "")}`);
    return error;
  }
}

section("downloadMedia refuses forged media URLs (F-6178f9de16)");

{
  let downloads = 0;
  const fakeDownload = async () => {
    downloads += 1;
    return (async function* () {
      yield Buffer.from("x");
    })();
  };

  const forged = {
    url: "https://169.254.169.254/latest/meta-data/",
    directPath: "/x",
    fileLength: 10,
  };
  await rejectsAsync(
    "a metadata-host URL throws before any download",
    () => geminiMedia.downloadMedia(fakeDownload, forged, "image"),
    /MEDIA_URL_INVALID/,
  );
  equal("no download was attempted", downloads, 0);

  const attackerHost = {
    url: "https://attacker.example/media",
    fileLength: 10,
  };
  await rejectsAsync(
    "an attacker host throws before any download",
    () => geminiMedia.downloadMedia(fakeDownload, attackerHost, "image"),
    /MEDIA_URL_INVALID/,
  );
  equal("still no download was attempted", downloads, 0);

  const loopbackPort = {
    url: "https://media.whatsapp.net.evil.example:8443/x",
    fileLength: 10,
  };
  await rejectsAsync(
    "a non-whatsapp.net host with a port throws",
    () => geminiMedia.downloadMedia(fakeDownload, loopbackPort, "image"),
    /MEDIA_URL_INVALID/,
  );

  const doubleSlash = {
    directPath: "//169.254.169.254/x",
    fileLength: 10,
  };
  await rejectsAsync(
    "a protocol-relative directPath throws",
    () => geminiMedia.downloadMedia(fakeDownload, doubleSlash, "image"),
    /MEDIA_URL_INVALID/,
  );

  const good = {
    url: "https://media.whatsapp.net/x",
    directPath: "/x/y",
    fileLength: 10,
  };
  await geminiMedia.downloadMedia(fakeDownload, good, "image");
  equal("a genuine WhatsApp CDN URL still downloads", downloads, 1);
}

section("assertWhatsAppMediaUrl is the shared gate");

ok("the helper is exported", typeof geminiMedia.assertWhatsAppMediaUrl === "function");
throws(
  "a bad URL is refused by the helper",
  () => geminiMedia.assertWhatsAppMediaUrl({ url: "http://127.0.0.1:3000/x" }),
  /MEDIA_URL_INVALID/,
);
geminiMedia.assertWhatsAppMediaUrl({
  url: "https://mmi.whatsapp.net/x",
  directPath: "/y",
});

section("the proxy media transport pins validated answers (F-5703e4556a)");

{
  const dns = require("node:dns").promises;
  const originalLookup = dns.lookup;
  // This sandbox has no DNS: stand in one answer for the CDN host so the
  // pin path can be exercised deterministically.
  dns.lookup = async (hostname) => {
    if (hostname === "mmg.whatsapp.net") {
      return [{ address: "31.13.72.1", family: 4 }];
    }
    throw new Error("ENOTFOUND");
  };
  try {
    const sock = { fake: true };
    const dispatcher = { fakeDispatcher: true };
    mediaTransport.setMediaTransport(sock, dispatcher);

    // A real CDN host: validated on this host, answers pinned into options.
    const pinned = await mediaTransport.prepareMediaDownloadOptions(
      "https://mmg.whatsapp.net/abc",
      { signal: "s" },
    );
    equal("the dispatcher is untouched by pinning", pinned.dispatcher, undefined);
    equal("the signal survives pinning", pinned.signal, "s");
    ok("a lookup is pinned for the validated host", typeof pinned.lookup === "function");
    let sawHost = null;
    await new Promise((resolve) => {
      pinned.lookup("mmg.whatsapp.net", {}, (error, address, family) => {
        sawHost = { error, address, family };
        resolve();
      });
    });
    equal("the pinned lookup accepts the validated host", sawHost.error || null, null);
    equal("the pinned lookup returns the validated address", sawHost.address, "31.13.72.1");
    await new Promise((resolve) => {
      pinned.lookup("attacker.example", {}, (error) => {
        ok("the pinned lookup refuses any other host", Boolean(error));
        resolve();
      });
    });

    // A forged host is refused before the proxy ever resolves it.
    await rejectsAsync(
      "a forged URL is refused before the proxy resolves it",
      () => mediaTransport.prepareMediaDownloadOptions("https://attacker.example/x"),
      /MEDIA_URL_INVALID/,
    );
    await rejectsAsync(
      "a loopback URL is refused before the proxy resolves it",
      () => mediaTransport.prepareMediaDownloadOptions("https://127.0.0.1:8443/x"),
      /MEDIA_URL_INVALID/,
    );
    // A host that resolves to a private address is refused too.
    dns.lookup = async () => [{ address: "127.0.0.1", family: 4 }];
    await rejectsAsync(
      "a host resolving to loopback is refused",
      () => mediaTransport.prepareMediaDownloadOptions("https://evil.whatsapp.net/x"),
      /MEDIA_URL_INVALID/,
    );

    // Without a registered transport the pin is a no-op: the direct path keeps
    // its own boundary checks.
    mediaTransport.clearMediaTransport(sock);
    const plain = await mediaTransport.prepareMediaDownloadOptions("https://attacker.example/x");
    equal("no pin without a transport", plain.lookup, undefined);
  } finally {
    dns.lookup = originalLookup;
  }
}

section("!send refuses a forged media URL without fetching (F-6178f9de16)");

{
  const sent = [];
  const sock = {
    async sendMessage(_jid, payload) {
      sent.push(payload);
      return { key: { id: `s-${sent.length}` } };
    },
  };
  const msg = {
    key: { remoteJid: "120363-send-guard@g.us", fromMe: false },
    message: { conversation: "!send" },
  };
  const quotedImage = {
    key: { remoteJid: "120363-send-guard@g.us", fromMe: false, id: "q1" },
    message: {
      imageMessage: {
        url: "https://attacker.example/forged",
        directPath: "/forged",
        mimetype: "image/jpeg",
        fileLength: 100,
      },
    },
  };
  // The forged quote travels inside an extendedTextMessage context, exactly
  // like a real reply.
  msg.message = {
    extendedTextMessage: {
      text: "!send",
      contextInfo: { quotedMessage: quotedImage },
    },
  };
  await send.execute(sock, msg);
  ok(
    "the forged re-send fails with the generic error, never a fetch",
    sent.some((payload) => typeof payload.text === "string" && /send|resend|failed|⚠|❌/i.test(payload.text)),
  );
  equal("nothing was re-posted", sent.filter((payload) => payload.image).length, 0);
}

section("the sticker download path shares the same gate (X-a6dc8641d1)");

{
  // The sticker command fetches replied/forwarded media through the same
  // geminiMedia.downloadMedia as !send, so the URL gate covers it too — a
  // forged sticker proto pointing at loopback never leaves the helper.
  const stickerBot = require("./src/utils/stickerBot.cjs");
  await rejectsAsync(
    "a forged sticker URL is refused before any fetch",
    () =>
      stickerBot.downloadTarget({
        media: {
          mimetype: "image/jpeg",
          url: "http://127.0.0.1:3000/secret",
          directPath: "/x",
        },
        type: "image",
      }),
    /MEDIA_URL_INVALID/,
  );
  await rejectsAsync(
    "a forged sticker directPath is refused too",
    () =>
      stickerBot.downloadTarget({
        media: { mimetype: "image/jpeg", url: "https://mmg.whatsapp.net/v/t/x", directPath: "//evil.example" },
        type: "image",
      }),
    /MEDIA_URL_INVALID/,
  );
}

finish();