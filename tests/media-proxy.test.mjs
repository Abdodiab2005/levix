// Incoming WhatsApp media downloads must use the live socket's proxy dispatcher
// and fail closed when a proxy is configured without a registered transport.
import { spawnSync } from "node:child_process";
import { EventEmitter } from "node:events";
import { join } from "node:path";
import { mock } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { startGenaiServer, textReply } from "./fixtures/genai-server.mjs";
import {
  equal,
  finish,
  ok,
  ROOT,
  require as harnessRequire,
  section,
  throws,
  useTempDataDir,
} from "./harness.mjs";

if (!process.execArgv.includes("--experimental-test-module-mocks")) {
  const child = spawnSync(
    process.execPath,
    ["--experimental-test-module-mocks", fileURLToPath(import.meta.url)],
    { stdio: "inherit", env: process.env, timeout: 30_000 },
  );
  if (child.error) console.error(child.error.message);
  process.exit(child.status ?? 1);
}

useTempDataDir("levix-media-proxy");

const source = (path) => pathToFileURL(join(ROOT, path)).href;

const contentCalls = [];
const messageCalls = [];
let nextStreamBytes = Buffer.from("fake-media-bytes");
let nextMessageBuffer = Buffer.from("fake-profile-pic");

const realBaileys = await import("@whiskeysockets/baileys");
const { default: _baileysDefault, ...baileysNamedExports } = realBaileys;

mock.module(harnessRequire.resolve("@whiskeysockets/baileys"), {
  exports: {
    ...baileysNamedExports,
    makeWASocket() {
      return {
        user: { id: "201999999999:7@s.whatsapp.net" },
        ev: new EventEmitter(),
        async sendMessage() {
          return { key: { id: "m0", fromMe: true } };
        },
        async end() {},
        async logout() {},
      };
    },
    async downloadContentFromMessage(media, type, opts) {
      contentCalls.push({ media, type, opts });
      const bytes = nextStreamBytes;
      return (async function* () {
        yield bytes;
      })();
    },
    async downloadMediaMessage(message, type, options, ctx) {
      messageCalls.push({ message, type, options, ctx });
      return nextMessageBuffer;
    },
  },
});

mock.module(source("src/auth/use-database-auth-state.js"), {
  exports: {
    useDatabaseAuthState: async () => ({
      state: { creds: { me: { id: "201999999999:7@s.whatsapp.net" } } },
      saveCreds() {},
      clearAll() {},
    }),
  },
});

mock.module(source("src/config/baileys.config.js"), {
  exports: {
    getBaileysConfig: () => ({}),
    setRecentMessageGetter() {},
  },
});

const settings = harnessRequire("./src/config/settings.cjs");
const permissions = harnessRequire("./src/utils/permissions.cjs");
await permissions.primePermissions();

const mediaTransport = harnessRequire("./src/utils/mediaTransport.cjs");
const { downloadMedia } = harnessRequire("./src/utils/geminiMedia.cjs");
const stickerBot = harnessRequire("./src/utils/stickerBot.cjs");
const sendCmd = harnessRequire("./src/commands/send.cjs");
const sttCmd = harnessRequire("./src/commands/stt.cjs");
const setppCmd = harnessRequire("./src/commands/group/setpp.cjs");
const geminiCmd = harnessRequire("./src/commands/gemini.cjs");
const aiTools = harnessRequire("./src/services/aiTools.cjs");
const { resolveCaller } = harnessRequire("./src/services/aiToolAuth.cjs");
const { getProvider } = harnessRequire("./src/services/aiRouter.cjs");
const { GoogleGenAI } = harnessRequire("@google/genai");
const { geminiHttpOptions } = harnessRequire("./src/utils/geminiHttpOptions.cjs");
const { timing } = await import("../src/utils/sendBotMessage.esm.js");
timing.sleep = async () => {};
settings.set("bot_min_delay_ms", 0);
settings.set("bot_max_delay_ms", 0);

const { createWhatsAppSocket } = await import(source("src/core/socket.js"));
const { WhatsAppSession } = await import(source("src/core/session.js"));
const { createProxyAgents, readProxyConfig } = await import(source("src/core/proxy.js"));

function saveProxy(enabled, { protocol = "http", host = "127.0.0.1", port = 8080 } = {}) {
  settings.set("whatsapp_proxy_enabled", enabled);
  settings.set("whatsapp_proxy_protocol", protocol);
  settings.set("whatsapp_proxy_host", host);
  settings.set("whatsapp_proxy_port", port);
  settings.set("whatsapp_proxy_username", "");
  settings.set("whatsapp_proxy_password", "");
}

function makeFakeSock() {
  const sent = [];
  const profileUpdates = [];
  return {
    sent,
    profileUpdates,
    user: { id: "201999999999:7@s.whatsapp.net" },
    async sendMessage(jid, content, opts) {
      sent.push({ jid, content, opts });
      return { key: { id: `m${sent.length}`, remoteJid: jid, fromMe: true } };
    },
    async updateProfilePicture(jid, buffer) {
      profileUpdates.push({ jid, buffer });
    },
    async sendPresenceUpdate() {},
    async presenceSubscribe() {},
  };
}

async function rejects(label, run) {
  try {
    await run();
    ok(label, false, "expected rejection");
    return null;
  } catch (error) {
    ok(label, true);
    return error;
  }
}

try {
  // -------------------------------------------------------------------------
  section("no proxy configured: options carry no dispatcher");

  saveProxy(false);
  mediaTransport.clearMediaTransport(null);
  {
    const signal = new AbortController().signal;
    const opts = mediaTransport.mediaDownloadOptions({ signal });
    equal("signal is preserved", opts.signal, signal);
    ok("dispatcher key is absent", !Object.hasOwn(opts, "dispatcher"));

    const calls = [];
    const bytes = Buffer.from("direct-ok");
    const result = await downloadMedia(
      async (media, type, dlOpts) => {
        calls.push({ media, type, dlOpts });
        return (async function* () {
          yield bytes;
        })();
      },
      { mimetype: "image/jpeg" },
      "image",
      { signal },
    );
    ok("downloaded bytes returned", result.equals(bytes));
    equal("injected downloader received signal", calls[0]?.dlOpts?.options?.signal, signal);
    ok(
      "injected downloader received no dispatcher key",
      !Object.hasOwn(calls[0]?.dlOpts?.options || {}, "dispatcher"),
    );
  }

  // -------------------------------------------------------------------------
  section("registered fake dispatcher reaches downloadMedia with signal");

  const sockA = { id: "sockA" };
  const sockB = { id: "sockB" };
  const dispatcherA = { id: "dispatcherA" };
  const dispatcherB = { id: "dispatcherB" };
  mediaTransport.setMediaTransport(sockA, dispatcherA);

  {
    const signal = new AbortController().signal;
    const calls = [];
    const bytes = Buffer.from("proxied-ok");
    const result = await downloadMedia(
      async (media, type, dlOpts) => {
        calls.push({ media, type, dlOpts });
        return (async function* () {
          yield bytes;
        })();
      },
      { mimetype: "image/jpeg" },
      "image",
      { signal },
    );
    ok("proxied bytes returned", result.equals(bytes));
    equal("options.dispatcher matches registered dispatcher", calls[0]?.dlOpts?.options?.dispatcher, dispatcherA);
    equal("options.signal survives alongside dispatcher", calls[0]?.dlOpts?.options?.signal, signal);
  }

  // -------------------------------------------------------------------------
  section("every listed call path passes the registered dispatcher");

  const fakeGemini = await startGenaiServer(
    [textReply("transcript"), textReply("vision answer")],
    { filesApi: false },
  );
  try {
    settings.set("ai_provider", "gemini");
    settings.set("ai_stt_provider", "gemini");
    settings.set("gemini_api_key", "test-key");
    settings.set("gemini_base_url", fakeGemini.baseUrl);
    settings.set("ai_vision_enabled", true);
    settings.set("ai_stt_enabled", true);
    settings.set("openai_api_key", "test-openai-key");
    settings.set("anthropic_api_key", "test-anthropic-key");

    // 1. stickerBot.downloadTarget
    contentCalls.length = 0;
    nextStreamBytes = Buffer.from("sticker-bytes");
    await stickerBot.downloadTarget({ media: { mimetype: "image/jpeg" }, type: "image" });
    equal("sticker downloadTarget reaches downloadContentFromMessage", contentCalls.length, 1);
    equal(
      "sticker downloadTarget passes dispatcher",
      contentCalls[0]?.opts?.options?.dispatcher,
      dispatcherA,
    );

    // 2. stickerBot.downloadSound
    contentCalls.length = 0;
    nextStreamBytes = Buffer.from("sound-bytes");
    const soundBuf = await stickerBot.downloadSound({
      type: "sticker",
      media: { audioMessage: { mimetype: "audio/ogg" } },
    });
    ok("sticker downloadSound returned audio bytes", Buffer.isBuffer(soundBuf));
    equal("sticker downloadSound reaches downloadContentFromMessage", contentCalls.length, 1);
    equal(
      "sticker downloadSound passes dispatcher",
      contentCalls[0]?.opts?.options?.dispatcher,
      dispatcherA,
    );

    // 3. send command
    contentCalls.length = 0;
    nextStreamBytes = Buffer.from("send-bytes");
    const sendSock = makeFakeSock();
    await sendCmd.execute(sendSock, {
      key: { remoteJid: "201000000001@s.whatsapp.net", id: "s1" },
      message: { imageMessage: { mimetype: "image/jpeg" } },
    });
    equal("send command reaches downloadContentFromMessage", contentCalls.length, 1);
    equal(
      "send command passes dispatcher",
      contentCalls[0]?.opts?.options?.dispatcher,
      dispatcherA,
    );

    // 4a. stt command (typed !stt)
    contentCalls.length = 0;
    nextStreamBytes = Buffer.from("OggS-typed-stt");
    const sttSock = makeFakeSock();
    await sttCmd.execute(sttSock, {
      key: { remoteJid: "201000000002@s.whatsapp.net", id: "stt1" },
      message: { audioMessage: { mimetype: "audio/ogg; codecs=opus", ptt: true } },
    });
    equal("stt execute reaches downloadContentFromMessage", contentCalls.length, 1);
    equal(
      "stt execute passes dispatcher",
      contentCalls[0]?.opts?.options?.dispatcher,
      dispatcherA,
    );

    // 4b. stt command (reaction path)
    contentCalls.length = 0;
    nextStreamBytes = Buffer.from("OggS-reaction-stt");
    const reactSock = makeFakeSock();
    const reactSignal = new AbortController().signal;
    await sttCmd.execute(
      reactSock,
      {
        key: { remoteJid: "201000000003@s.whatsapp.net", id: "stt2" },
        message: {
          extendedTextMessage: {
            contextInfo: {
              quotedMessage: {
                audioMessage: {
                  url: "https://mmg.whatsapp.net/v/t/voice",
                  mimetype: "audio/ogg; codecs=opus",
                  ptt: true,
                  fileLength: 32,
                },
              },
            },
          },
        },
      },
      [],
      "",
      null,
      { source: "reaction", signal: reactSignal },
    );
    equal("stt reaction reaches downloadContentFromMessage", contentCalls.length, 1);
    equal(
      "stt reaction passes dispatcher",
      contentCalls[0]?.opts?.options?.dispatcher,
      dispatcherA,
    );
    equal("stt reaction preserves signal", contentCalls[0]?.opts?.options?.signal, reactSignal);

    // 5a. AI tool (transcribe_audio)
    contentCalls.length = 0;
    nextStreamBytes = Buffer.from("OggS-tool-stt");
    const audioMsg = {
      url: "https://mmg.whatsapp.net/v/t/voice",
      mimetype: "audio/ogg; codecs=opus",
      ptt: true,
      fileLength: 32,
    };
    const caller = await resolveCaller({
      msg: {
        key: { remoteJid: "201999999999@s.whatsapp.net", fromMe: true, id: "t1" },
        message: { audioMessage: audioMsg },
      },
      sock: makeFakeSock(),
      text: "transcribe",
    });
    const origTranscribe = sttCmd.transcribe;
    sttCmd.transcribe = async () => "tool transcript";
    try {
      const toolOut = await aiTools.TOOLS.transcribe_audio.run({}, { caller });
      equal("aiTools transcribe_audio succeeded", toolOut.transcript, "tool transcript");
      equal("aiTools transcribe_audio reaches downloadContentFromMessage", contentCalls.length, 1);
      equal(
        "aiTools transcribe_audio passes dispatcher",
        contentCalls[0]?.opts?.options?.dispatcher,
        dispatcherA,
      );
      ok(
        "aiTools transcribe_audio passes AbortSignal",
        contentCalls[0]?.opts?.options?.signal instanceof AbortSignal,
      );
    } finally {
      sttCmd.transcribe = origTranscribe;
    }

    // 5b. AI providers prepareMedia (Gemini, OpenAI, Anthropic) + gemini command
    const genAI = new GoogleGenAI({
      apiKey: "test-key",
      apiVersion: "v1beta",
      httpOptions: geminiHttpOptions(fakeGemini.baseUrl),
    });
    for (const providerId of ["gemini", "openai", "anthropic"]) {
      const providerCalls = [];
      const parts = [];
      await getProvider(providerId).prepareMedia(
        parts,
        { mimetype: "image/jpeg" },
        null,
        {
          downloadContentFromMessage: async (media, type, opts) => {
            providerCalls.push({ media, type, opts });
            return (async function* () {
              yield Buffer.from("provider-img");
            })();
          },
          genAI,
          downloadType: "image",
        },
      );
      equal(`${providerId} prepareMedia reaches downloader`, providerCalls.length, 1);
      equal(
        `${providerId} prepareMedia passes dispatcher`,
        providerCalls[0]?.opts?.options?.dispatcher,
        dispatcherA,
      );
    }

    contentCalls.length = 0;
    nextStreamBytes = Buffer.from("gemini-cmd-img");
    const geminiSock = makeFakeSock();
    await geminiCmd.execute(
      geminiSock,
      {
        key: { remoteJid: "201999999999@s.whatsapp.net", fromMe: true, id: "g1" },
        pushName: "Owner",
        message: {
          extendedTextMessage: {
            text: "!gemini describe",
            contextInfo: {
              stanzaId: "img1",
              participant: "201999999999@s.whatsapp.net",
              quotedMessage: { imageMessage: { mimetype: "image/jpeg" } },
            },
          },
        },
      },
      ["describe"],
      "!gemini describe",
      null,
      { invokedName: "gemini" },
    );
    equal("gemini command reaches downloadContentFromMessage", contentCalls.length, 1);
    equal(
      "gemini command passes dispatcher",
      contentCalls[0]?.opts?.options?.dispatcher,
      dispatcherA,
    );

    // 6. setpp command
    messageCalls.length = 0;
    nextMessageBuffer = Buffer.from("group-pp-bytes");
    const setppSock = makeFakeSock();
    await setppCmd.execute(setppSock, {
      key: { remoteJid: "120363000000000000@g.us", id: "p1" },
      message: {
        extendedTextMessage: {
          contextInfo: {
            stanzaId: "q1",
            participant: "201000000004@s.whatsapp.net",
            quotedMessage: { imageMessage: { mimetype: "image/jpeg" } },
          },
        },
      },
    });
    equal("setpp command reaches downloadMediaMessage", messageCalls.length, 1);
    equal(
      "setpp command passes dispatcher in options.options",
      messageCalls[0]?.options?.options?.dispatcher,
      dispatcherA,
    );
    equal("setpp command updated group picture", setppSock.profileUpdates.length, 1);
  } finally {
    settings.set("gemini_base_url", "");
    await fakeGemini.stop();
  }

  // -------------------------------------------------------------------------
  section("stale socket cannot clear a newer socket registration");

  mediaTransport.setMediaTransport(sockA, dispatcherA);
  mediaTransport.setMediaTransport(sockB, dispatcherB);
  mediaTransport.clearMediaTransport(sockA);
  equal(
    "clearing stale sockA keeps sockB dispatcher",
    mediaTransport.mediaDownloadOptions().dispatcher,
    dispatcherB,
  );
  mediaTransport.clearMediaTransport(sockB);
  saveProxy(false);
  ok(
    "clearing active sockB removes dispatcher",
    !Object.hasOwn(mediaTransport.mediaDownloadOptions(), "dispatcher"),
  );

  // -------------------------------------------------------------------------
  section("proxy configured without dispatcher fails closed before calling Baileys");

  saveProxy(true, { protocol: "http", host: "127.0.0.1", port: 8080 });
  throws("mediaDownloadOptions throws when proxy is enabled without dispatcher", () =>
    mediaTransport.mediaDownloadOptions(),
  );

  {
    let called = false;
    await rejects("downloadMedia rejects when proxy is enabled without dispatcher", () =>
      downloadMedia(
        async () => {
          called = true;
          return (async function* () {})();
        },
        { mimetype: "image/jpeg" },
        "image",
      ),
    );
    equal("injected download function is never called", called, false);
  }

  contentCalls.length = 0;
  messageCalls.length = 0;
  await rejects("sticker downloadTarget refuses without dispatcher", () =>
    stickerBot.downloadTarget({ media: { mimetype: "image/jpeg" }, type: "image" }),
  );
  equal(
    "sticker downloadSound returns null without calling Baileys",
    await stickerBot.downloadSound({
      type: "sticker",
      media: { audioMessage: { mimetype: "audio/ogg" } },
    }),
    null,
  );
  await sendCmd.execute(makeFakeSock(), {
    key: { remoteJid: "201000000001@s.whatsapp.net", id: "s2" },
    message: { imageMessage: { mimetype: "image/jpeg" } },
  });
  await sttCmd.execute(makeFakeSock(), {
    key: { remoteJid: "201000000002@s.whatsapp.net", id: "stt3" },
    message: { audioMessage: { mimetype: "audio/ogg; codecs=opus", ptt: true } },
  });
  await setppCmd.execute(makeFakeSock(), {
    key: { remoteJid: "120363000000000000@g.us", id: "p2" },
    message: {
      extendedTextMessage: {
        contextInfo: {
          stanzaId: "q2",
          participant: "201000000004@s.whatsapp.net",
          quotedMessage: { imageMessage: { mimetype: "image/jpeg" } },
        },
      },
    },
  });
  equal("downloadContentFromMessage was never called without dispatcher", contentCalls.length, 0);
  equal("downloadMediaMessage was never called without dispatcher", messageCalls.length, 0);

  // -------------------------------------------------------------------------
  section("socket.js registers and session.js clears on teardown");

  saveProxy(true, { protocol: "http", host: "127.0.0.1", port: 8080 });
  const silent = { info() {}, warn() {}, error() {}, debug() {}, trace() {}, debugOnly: { warn() {} } };
  const session = new WhatsAppSession({
    createSocket: createWhatsAppSocket,
    attachListeners: () => () => {},
    onOpen: async () => {},
    checkConsent: () => ({ ok: true }),
    loadProxy: readProxyConfig,
    buildProxyAgents: createProxyAgents,
    isLinked: () => true,
    log: silent,
    debugLog: silent.debugOnly,
  });

  await session.start();
  const activeDispatcher = mediaTransport.mediaDownloadOptions().dispatcher;
  ok("session.start registers the proxy dispatcher", typeof activeDispatcher?.dispatch === "function");

  await session.stop();
  throws("session.stop clears the dispatcher and fails closed again", () =>
    mediaTransport.mediaDownloadOptions(),
  );
} catch (error) {
  ok("media proxy checks executed without uncaught errors", false, error?.stack || String(error));
} finally {
  saveProxy(false);
  mediaTransport.clearMediaTransport(null);
  finish();
}
