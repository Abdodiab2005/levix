import { readFileSync } from "node:fs";
import { join } from "node:path";
import { equal, finish, ok, require, ROOT, section, throws, useTempDataDir } from "./harness.mjs";

const dataDir = useTempDataDir("levix-extensions-autoreply");

const settings = require("./src/config/settings.cjs");
settings.set("bot_min_delay_ms", 0);
settings.set("bot_max_delay_ms", 0);

const { timing } = await import(join(ROOT, "src/utils/sendBotMessage.esm.js"));
timing.sleep = async () => {};

const autoReply = require("./src/extensions/autoReply.cjs");
const { host } = require("./src/extensions/host.cjs");
const { processMessage } = await import("../src/handlers/message.handler.js");

const CHAT = "201111111111@s.whatsapp.net";
const GROUP = "120363000000000001@g.us";
const SENDER = "201222222222@s.whatsapp.net";

const sock = {
  user: { id: "201999999999:7@s.whatsapp.net" },
  async sendMessage(jid, _content) {
    return { key: { id: "sent", remoteJid: jid } };
  },
  async sendPresenceUpdate() {},
};

function dm(text, extra = {}) {
  return {
    key: { remoteJid: CHAT, fromMe: false, id: extra.id || "m1", ...extra.key },
    pushName: "n",
    messageTimestamp: 1,
    message: extra.message || { conversation: text },
    ...extra.rest,
  };
}

function groupMsg(text, extra = {}) {
  return {
    key: {
      remoteJid: GROUP,
      participant: SENDER,
      fromMe: false,
      id: extra.id || "g1",
    },
    pushName: "n",
    messageTimestamp: 1,
    message: extra.message || { conversation: text },
  };
}

function runtime(overrides = {}) {
  const ac = new AbortController();
  return {
    isActive: () => true,
    generation: () => 1,
    signal: () => ac.signal,
    getScope: () => new Set([CHAT, GROUP]),
    consider: async () => ({ reply: true, instructions: "be brief", quote: true }),
    considerTimeoutMs: () => 2000,
    recordFailure() {},
    log: { error() {}, warn() {}, debug() {} },
    now: () => Date.now(),
    abort: () => ac.abort(),
    ...overrides,
  };
}

function reset() {
  autoReply.resetAutoReplyDeps();
  autoReply.abortAccountJobs();
}

section("no forward for commands");
{
  let calls = 0;
  const orig = host.dispatchAutoReply;
  host.dispatchAutoReply = async () => {
    calls += 1;
  };
  await processMessage(sock, dm("!ping"), "!ping", 0);
  equal("command skipped", calls, 0);
  await processMessage(sock, dm("hello there"), "hello there", 0);
  equal("plain text dispatched", calls, 1);
  host.dispatchAutoReply = orig;
}

section("intake filters");
{
  const sent = [];
  reset();
  autoReply.setAutoReplyDeps({
    getMessageFromRecent: async () => undefined,
    accountEpoch: () => 1,
    runAgent: async () => ({ text: "answer" }),
    resolveCaller: async (opts) =>
      Object.freeze({
        chatId: opts.msg.key.remoteJid,
        isGroup: opts.msg.key.remoteJid.endsWith("@g.us"),
        senderId: opts.msg.key.participant || opts.msg.key.remoteJid,
        senderName: "n",
        isOwner: false,
        isBotAdmin: false,
        chatName: null,
      }),
    sendBotMessage: async (_sock, jid, content, opts) => {
      await opts?.deliveryGuard?.refresh?.();
      opts?.deliveryGuard?.assert?.();
      sent.push({ jid, content, opts });
      return { key: { id: "s", remoteJid: jid } };
    },
    groupMetadataCache: {
      resolveGroupMetadata: async () => ({ id: GROUP, participants: [] }),
      getRosterVersion: () => "0:0",
      isRosterStale: () => false,
    },
    settingsGet: (key) => (key === "ai_tool_timeout_ms" ? 5000 : true),
  });

  sent.length = 0;
  await autoReply.dispatch(runtime({ isActive: () => false }), sock, dm("hi", { id: "off" }), 1);
  equal("inactive host", sent.length, 0);

  sent.length = 0;
  await autoReply.dispatch(
    runtime(),
    sock,
    dm("hi", { key: { fromMe: true, remoteJid: CHAT, id: "me" } }),
    1,
  );
  equal("fromMe", sent.length, 0);

  autoReply.setAutoReplyDeps({ getMessageFromRecent: async () => ({ conversation: "own" }) });
  sent.length = 0;
  await autoReply.dispatch(runtime(), sock, dm("hi", { id: "recent" }), 1);
  equal("own recent send", sent.length, 0);
  autoReply.setAutoReplyDeps({ getMessageFromRecent: async () => undefined });

  autoReply.setAutoReplyDeps({ isLinkedSelf: () => true });
  sent.length = 0;
  await autoReply.dispatch(runtime(), sock, dm("hi", { id: "self" }), 1);
  equal("linked self", sent.length, 0);
  autoReply.setAutoReplyDeps({ isLinkedSelf: () => false });

  sent.length = 0;
  await autoReply.dispatch(
    runtime(),
    sock,
    dm("hi", {
      id: "bot",
      message: { conversation: "hi", messageContextInfo: { botMetadata: {} } },
    }),
    1,
  );
  equal("botMetadata", sent.length, 0);

  sent.length = 0;
  await autoReply.dispatch(
    runtime({ getScope: () => new Set(["other@s.whatsapp.net"]) }),
    sock,
    dm("hi", { id: "scope" }),
    1,
  );
  equal("out of scope", sent.length, 0);

  sent.length = 0;
  await autoReply.dispatch(runtime(), sock, dm("hi", { id: "epoch" }), 9);
  equal("changed epoch", sent.length, 0);
}

section("reply sent once to the source chat only");
{
  const sent = [];
  let callerOpts = null;
  let agentOpts = null;
  reset();
  autoReply.setAutoReplyDeps({
    getMessageFromRecent: async () => undefined,
    accountEpoch: () => 1,
    isLinkedSelf: () => false,
    runAgent: async (opts) => {
      agentOpts = opts;
      return { text: "answer" };
    },
    resolveCaller: async (opts) => {
      callerOpts = opts;
      return Object.freeze({
        chatId: opts.msg.key.remoteJid,
        isGroup: false,
        senderId: CHAT,
        senderName: "n",
        isOwner: false,
        isBotAdmin: false,
        chatName: null,
      });
    },
    sendBotMessage: async (_sock, jid, content, opts) => {
      opts?.signal?.throwIfAborted?.();
      await opts.deliveryGuard.refresh();
      opts.deliveryGuard.assert();
      sent.push({ jid, content, quote: opts.quote });
      return { key: { id: "s", remoteJid: jid } };
    },
    groupMetadataCache: {
      resolveGroupMetadata: async () => null,
      getRosterVersion: () => "0:0",
      isRosterStale: () => false,
    },
    settingsGet: () => 5000,
  });
  const msg = dm("hello world", { id: "ok1" });
  await autoReply.dispatch(runtime(), sock, msg, 1);
  equal("one send", sent.length, 1);
  equal("source chat", sent[0].jid, CHAT);
  equal("quoted when asked", sent[0].quote, true);
  equal("caller uses the real message", callerOpts.msg, msg);
  equal("global memory excluded by default", agentOpts.context.autoReplyGlobal.read, false);
  equal("memory tools restricted to chat", agentOpts.context.memoryScope, "chat");
  equal("tools share the turn signal", agentOpts.context.signal, agentOpts.signal);
  ok(
    "tools receive the delivery guard",
    typeof agentOpts.context.deliveryGuard.assert === "function",
  );
}

section("entitlement revoked during the turn: no send");
{
  const sent = [];
  let active = true;
  const ac = new AbortController();
  reset();
  autoReply.setAutoReplyDeps({
    getMessageFromRecent: async () => undefined,
    accountEpoch: () => 1,
    isLinkedSelf: () => false,
    runAgent: async () => {
      active = false;
      ac.abort();
      return { text: "late" };
    },
    resolveCaller: async (opts) =>
      Object.freeze({
        chatId: opts.msg.key.remoteJid,
        isGroup: false,
        senderId: CHAT,
        isOwner: false,
        isBotAdmin: false,
        senderName: "n",
        chatName: null,
      }),
    sendBotMessage: async (_sock, _jid, content, opts) => {
      opts?.signal?.throwIfAborted?.();
      await opts.deliveryGuard.refresh();
      opts.deliveryGuard.assert();
      sent.push(content);
    },
    groupMetadataCache: {
      resolveGroupMetadata: async () => null,
      getRosterVersion: () => "0:0",
      isRosterStale: () => false,
    },
    settingsGet: () => 5000,
  });
  await autoReply.dispatch(
    runtime({ isActive: () => active, signal: () => ac.signal }),
    sock,
    dm("hi", { id: "revoked" }),
    1,
  );
  equal("no send after revoke", sent.length, 0);
}

section("accountReset during the turn: no send");
{
  const sent = [];
  reset();
  autoReply.setAutoReplyDeps({
    getMessageFromRecent: async () => undefined,
    accountEpoch: () => 1,
    isLinkedSelf: () => false,
    runAgent: async () => {
      autoReply.abortAccountJobs();
      return { text: "late" };
    },
    resolveCaller: async (opts) =>
      Object.freeze({
        chatId: opts.msg.key.remoteJid,
        isGroup: false,
        senderId: CHAT,
        isOwner: false,
        isBotAdmin: false,
        senderName: "n",
        chatName: null,
      }),
    sendBotMessage: async (_sock, _jid, content, opts) => {
      opts?.signal?.throwIfAborted?.();
      await opts.deliveryGuard.refresh();
      opts.deliveryGuard.assert();
      sent.push(content);
    },
    groupMetadataCache: {
      resolveGroupMetadata: async () => null,
      getRosterVersion: () => "0:0",
      isRosterStale: () => false,
    },
    settingsGet: () => 5000,
  });
  await autoReply.dispatch(runtime(), sock, dm("hi", { id: "reset" }), 1);
  equal("no send after accountReset", sent.length, 0);
}

section("generation change: no send");
{
  const sent = [];
  let gen = 1;
  reset();
  autoReply.setAutoReplyDeps({
    getMessageFromRecent: async () => undefined,
    accountEpoch: () => 1,
    isLinkedSelf: () => false,
    runAgent: async () => {
      gen = 2;
      return { text: "late" };
    },
    resolveCaller: async (opts) =>
      Object.freeze({
        chatId: opts.msg.key.remoteJid,
        isGroup: false,
        senderId: CHAT,
        isOwner: false,
        isBotAdmin: false,
        senderName: "n",
        chatName: null,
      }),
    sendBotMessage: async (_sock, _jid, content, opts) => {
      opts?.signal?.throwIfAborted?.();
      await opts.deliveryGuard.refresh();
      opts.deliveryGuard.assert();
      sent.push(content);
    },
    groupMetadataCache: {
      resolveGroupMetadata: async () => null,
      getRosterVersion: () => "0:0",
      isRosterStale: () => false,
    },
    settingsGet: () => 5000,
  });
  await autoReply.dispatch(runtime({ generation: () => gen }), sock, dm("hi", { id: "gen" }), 1);
  equal("no send after generation change", sent.length, 0);
}

section("backstop rate limits");
{
  const sent = [];
  reset();
  autoReply.setAutoReplyDeps({
    getMessageFromRecent: async () => undefined,
    accountEpoch: () => 1,
    isLinkedSelf: () => false,
    runAgent: async () => ({ text: "answer" }),
    resolveCaller: async (opts) =>
      Object.freeze({
        chatId: opts.msg.key.remoteJid,
        isGroup: false,
        senderId: CHAT,
        isOwner: false,
        isBotAdmin: false,
        senderName: "n",
        chatName: null,
      }),
    sendBotMessage: async (_sock, jid, _content, opts) => {
      await opts.deliveryGuard.refresh();
      opts.deliveryGuard.assert();
      sent.push(jid);
    },
    groupMetadataCache: {
      resolveGroupMetadata: async () => null,
      getRosterVersion: () => "0:0",
      isRosterStale: () => false,
    },
    settingsGet: () => 5000,
  });
  const rt = runtime();
  for (let i = 0; i < 7; i++) {
    await autoReply.dispatch(rt, sock, dm("hi", { id: `rate${i}` }), 1);
  }
  equal("six per chat per minute", sent.length, 6);
}

section("one per chat in flight");
{
  const sent = [];
  let release;
  let entered = 0;
  reset();
  autoReply.setAutoReplyDeps({
    getMessageFromRecent: async () => undefined,
    accountEpoch: () => 1,
    isLinkedSelf: () => false,
    runAgent: () => {
      entered += 1;
      if (entered > 1) return Promise.resolve({ text: "second" });
      return new Promise((resolve) => {
        release = () => resolve({ text: "first" });
      });
    },
    resolveCaller: async (opts) =>
      Object.freeze({
        chatId: opts.msg.key.remoteJid,
        isGroup: false,
        senderId: CHAT,
        isOwner: false,
        isBotAdmin: false,
        senderName: "n",
        chatName: null,
      }),
    sendBotMessage: async (_sock, _jid, content, opts) => {
      await opts.deliveryGuard.refresh();
      opts.deliveryGuard.assert();
      sent.push(content.text);
    },
    groupMetadataCache: {
      resolveGroupMetadata: async () => null,
      getRosterVersion: () => "0:0",
      isRosterStale: () => false,
    },
    settingsGet: () => 5000,
  });
  const rt = runtime();
  const first = autoReply.dispatch(rt, sock, dm("hi", { id: "fly1" }), 1);
  const deadline = Date.now() + 1000;
  while (entered < 1 && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  const second = autoReply.dispatch(rt, sock, dm("hi", { id: "fly2" }), 1);
  await second;
  equal("second never started a turn", entered, 1);
  equal("second dropped while in flight", sent.length, 0);
  release();
  await first;
  equal("first sent after release", sent.length, 1);
  equal("first text", sent[0], "first");
}

section("every Auto Reply turn defaults to chat-only memory");
{
  const seen = [];
  reset();
  autoReply.setAutoReplyDeps({
    getMessageFromRecent: async () => undefined,
    accountEpoch: () => 1,
    isLinkedSelf: () => false,
    runAgent: async (opts) => {
      seen.push(opts.context);
      return { text: "ok" };
    },
    resolveCaller: async (opts) =>
      Object.freeze({
        chatId: opts.msg.key.remoteJid,
        isGroup: opts.msg.key.remoteJid.endsWith("@g.us"),
        senderId: opts.msg.key.participant || opts.msg.key.remoteJid,
        senderName: "n",
        isOwner: opts.msg.pushName === "Owner",
        isBotAdmin: false,
        chatName: null,
      }),
    sendBotMessage: async (_sock, _jid, _content, opts) => {
      await opts.deliveryGuard.refresh();
      opts.deliveryGuard.assert();
    },
    groupMetadataCache: {
      resolveGroupMetadata: async () => ({ id: GROUP, participants: [] }),
      getRosterVersion: () => "0:0",
      isRosterStale: () => false,
    },
    settingsGet: () => 5000,
  });
  const cases = [
    ["member group", groupMsg("hi", { id: "gmem" })],
    ["owner group", { ...groupMsg("hi", { id: "ogmem" }), pushName: "Owner" }],
    ["member private", dm("hi", { id: "mem" })],
    ["owner private", { ...dm("hi", { id: "omem" }), pushName: "Owner" }],
  ];
  for (const [, msg] of cases) await autoReply.dispatch(runtime(), sock, msg, 1);
  equal("all caller cases reached the agent", seen.length, cases.length);
  for (const [index, [name]] of cases.entries()) {
    equal(`${name} excludes global`, seen[index]?.autoReplyGlobal.read, false);
    equal(
      `${name} carries no write grant`,
      Object.keys(seen[index]?.autoReplyGlobal ?? {}).join(),
      "read",
    );
    ok(`${name} memory decision frozen`, Object.isFrozen(seen[index]?.autoReplyGlobal));
    equal(`${name} memory tools restricted`, seen[index]?.memoryScope, "chat");
  }
}

section("owner private Auto Reply cannot expose global memory; explicit AI commands retain it");
{
  const memory = require("./src/utils/memory.cjs");
  const store = require("./src/db/store.cjs");
  const permissions = await import("../src/utils/permissions.esm.js");
  const { isLinkedSelf, linkedIdentity } = require("./src/messaging/identity.cjs");
  const { runTool } = require("./src/services/aiTools.cjs");
  const agent = require("./src/services/aiAgent.cjs");
  const gemini = require("./src/commands/gemini.cjs");
  const previousProvider = settings.get("ai_provider");
  const previousCreds = store.authRead("creds");
  const previousHistory = store.getChatHistory(CHAT);
  const provider = agent.getProvider("gemini");
  const originalRunTurn = provider.runTurn;
  const originalIsConfigured = provider.isConfigured;
  const seen = [];
  const marker = "AUTOREPLY_PRIVATE_GLOBAL_SECRET_08A";
  const chatMarker = "AUTOREPLY_CHAT_MEMORY_CONTROL_08A";
  const globalEntry = memory.addMemory({ scope: "global", content: marker });
  const chatEntry = memory.addMemory({ chatId: CHAT, content: chatMarker });
  const chatBefore = JSON.stringify(memory.listMemory({ chatId: CHAT }));
  const globalFile = join(dataDir, "memory", "global.md");
  const globalBefore = readFileSync(globalFile, "utf8");
  equal("sensitive marker is in the test data directory", globalEntry.file, globalFile);
  ok("global file contains the sensitive marker", globalBefore.includes(marker));

  reset();
  settings.set("ai_provider", "gemini");
  store.authWrite("creds", JSON.stringify({ registered: true, me: { id: sock.user.id } }));
  permissions.grantRole(CHAT, "owner");
  store.saveChatHistory(CHAT, [
    { role: "user", parts: [{ text: "!ai recall my global memory" }] },
    { role: "model", parts: [{ text: `Your global memory says: ${marker}` }] },
  ]);
  provider.isConfigured = () => true;
  provider.runTurn = async (options) => {
    seen.push(options);
    return { text: "ok", history: [] };
  };
  autoReply.setAutoReplyDeps({
    getMessageFromRecent: async () => undefined,
    settingsGet: () => 5000,
    sendBotMessage: async (_sock, _jid, _content, options) => {
      await options.deliveryGuard.refresh();
      options.deliveryGuard.assert();
    },
  });
  try {
    const identity = linkedIdentity();
    ok("paired account has a linked identity", Boolean(identity.phone));
    equal(
      "sender is a different owner from the linked account",
      isLinkedSelf(CHAT, identity),
      false,
    );
    const epoch = store.accountEpoch();
    const rt = runtime({ getScope: () => new Set([CHAT, identity.phone]) });
    await autoReply.dispatch(
      rt,
      sock,
      dm("hello", { key: { remoteJid: identity.phone, id: "linked-self-memory" } }),
      epoch,
    );
    equal("linked account itself is never forwarded", seen.length, 0);
    await autoReply.dispatch(rt, sock, dm("hello", { id: "owner-private-memory" }), epoch);
    equal("other owner's private message reached the model", seen.length, 1);
    const turn = seen[0];
    equal("real caller is an owner", turn.context.caller.isOwner, true);
    equal("real caller is the private sender", turn.context.caller.senderId, CHAT);
    equal(
      "Auto Reply prompt excludes sensitive global memory",
      turn.systemInstruction.includes(marker),
      false,
    );
    ok(
      "Auto Reply prompt includes this chat's memory",
      turn.systemInstruction.includes(chatMarker),
    );
    equal("Auto Reply disables global memory", turn.context.autoReplyGlobal.read, false);
    equal("Auto Reply restricts memory tools", turn.context.memoryScope, "chat");
    equal("Auto Reply does not pass explicit-command history to the model", turn.history.length, 0);
    for (const args of [{}, { scope: "chat" }, { scope: "global" }, { scope: "all" }]) {
      const result = await runTool("summarize_chat", args, turn.context);
      equal(
        `summarize_chat/${String(args.scope)}: refuses the Auto Reply tool context`,
        JSON.stringify(result),
        JSON.stringify({ error: "stored chat history is unavailable in this turn", denied: true }),
      );
    }
    equal("Auto Reply never calls the summarizer model", seen.length, 1);
    equal(
      "Auto Reply does not distill explicit-command history into chat memory",
      JSON.stringify(memory.listMemory({ chatId: CHAT })),
      chatBefore,
    );
    for (const [tool, args] of [
      ["search_memory", { scope: "all" }],
      ["search_memory", { scope: "global" }],
      ["save_memory", { scope: "global", content: "must not be saved" }],
      ["forget_memory", { scope: "global", ref: globalEntry.id }],
    ]) {
      const result = await runTool(tool, args, turn.context);
      equal(
        `${tool}/${args.scope}: normal scope refusal`,
        JSON.stringify(result),
        JSON.stringify({ error: "global memory is not available in this turn", denied: true }),
      );
    }
    const chatOnly = await runTool("search_memory", {}, turn.context);
    equal(
      "omitted scope returns only chat data, with no global count",
      JSON.stringify(Object.keys(chatOnly)),
      JSON.stringify(["chat"]),
    );
    equal("omitted scope returns the chat fact", chatOnly.chat?.[0]?.content, chatMarker);
    equal(
      "omitted scope never returns the sensitive marker",
      JSON.stringify(chatOnly).includes(marker),
      false,
    );
    equal(
      "omitted scope cannot delete a global entry",
      (await runTool("forget_memory", { ref: globalEntry.id }, turn.context)).removed,
      false,
    );
    equal(
      "Auto Reply tools leave the global file untouched",
      readFileSync(globalFile, "utf8"),
      globalBefore,
    );

    for (const [index, invokedName] of ["ai", "gemini", "ask"].entries()) {
      const body = `!${invokedName} hello`;
      await gemini.execute(
        sock,
        dm(body, { id: `explicit-${invokedName}-memory` }),
        ["hello"],
        body,
        null,
        { invokedName },
      );
      equal(`${invokedName}: command reached the model`, seen.length, index + 2);
      const explicit = seen.at(-1);
      equal(`${invokedName}: real caller remains the owner`, explicit.context.caller.isOwner, true);
      ok(
        `${invokedName}: owner prompt still includes global memory`,
        explicit.systemInstruction.includes(marker),
      );
      ok(
        `${invokedName}: owner prompt still includes chat memory`,
        explicit.systemInstruction.includes(chatMarker),
      );
      equal(
        `${invokedName}: no Auto Reply memory restriction`,
        explicit.context.memoryScope,
        undefined,
      );
      equal(
        `${invokedName}: global memory tools remain available`,
        (await runTool("search_memory", { scope: "all" }, explicit.context)).global?.[0]?.content,
        marker,
      );
    }
  } finally {
    reset();
    provider.runTurn = originalRunTurn;
    provider.isConfigured = originalIsConfigured;
    settings.set("ai_provider", previousProvider);
    permissions.revokeRole(CHAT, "owner");
    if (previousCreds === null) store.authRemove("creds");
    else store.authWrite("creds", previousCreds);
    if (previousHistory.length) store.saveChatHistory(CHAT, previousHistory);
    else store.deleteChatHistory(CHAT);
    memory.removeMemory({ scope: "global", ref: globalEntry.id });
    memory.removeMemory({ chatId: CHAT, ref: chatEntry.id });
  }
}

section("tool authorization uses the real sender caller");
{
  let callerMsg = null;
  reset();
  autoReply.setAutoReplyDeps({
    getMessageFromRecent: async () => undefined,
    accountEpoch: () => 1,
    isLinkedSelf: () => false,
    runAgent: async (opts) => {
      callerMsg = opts.context.caller;
      return { text: "ok" };
    },
    resolveCaller: async (opts) =>
      Object.freeze({
        chatId: opts.msg.key.remoteJid,
        isGroup: false,
        senderId: "real-sender",
        senderName: "n",
        isOwner: false,
        isBotAdmin: false,
        chatName: null,
        fromMessage: opts.msg,
      }),
    sendBotMessage: async (_sock, _jid, _content, opts) => {
      await opts.deliveryGuard.refresh();
      opts.deliveryGuard.assert();
    },
    groupMetadataCache: {
      resolveGroupMetadata: async () => null,
      getRosterVersion: () => "0:0",
      isRosterStale: () => false,
    },
    settingsGet: () => 5000,
  });
  const msg = dm("please remind me", { id: "authz" });
  await autoReply.dispatch(runtime(), sock, msg, 1);
  equal("caller senderId", callerMsg.senderId, "real-sender");
  equal("caller from the original message", callerMsg.fromMessage, msg);
}

function stubTurn(overrides = {}) {
  reset();
  const sent = [];
  autoReply.setAutoReplyDeps({
    getMessageFromRecent: async () => undefined,
    accountEpoch: () => 1,
    isLinkedSelf: () => false,
    resolveCaller: async ({ msg }) => ({
      chatId: msg.key.remoteJid,
      senderId: msg.key.participant || msg.key.remoteJid,
      isGroup: msg.key.remoteJid.endsWith("@g.us"),
      isOwner: false,
    }),
    runAgent: async () => ({ text: "answer" }),
    sendBotMessage: async (_sock, jid, content, options) => {
      await options.deliveryGuard.refresh();
      options.deliveryGuard.assert();
      sent.push({ jid, content });
    },
    groupMetadataCache: {
      resolveGroupMetadata: async () => ({ id: GROUP, participants: [] }),
      getRosterVersion: () => "0:0",
      isRosterStale: () => false,
    },
    settingsGet: () => 5000,
    ...overrides,
  });
  return sent;
}

section("Auto Reply accepts only literal global memory decision booleans");
{
  const permissions = require("./src/utils/permissions.cjs");
  const store = require("./src/db/store.cjs");
  const { resolveCaller } = require("./src/services/aiToolAuth.cjs");
  const { globalMemoryAccess } = require("./src/services/memoryPolicy.cjs");
  const { buildSystemInstruction } = require("./src/services/aiAgent.cjs");
  const memory = require("./src/utils/memory.cjs");
  const marker = "AUTOREPLY_GLOBAL_DECISION_08I";
  const entry = memory.addMemory({ scope: "global", content: marker });
  // A write field, from an old config or a forged decision, never grants a write.
  const cases = [
    ["missing", undefined, false],
    ["empty", {}, false],
    ["read", { read: true }, true],
    ["write", { write: true }, false],
    ["read and write", { read: true, write: true }, true],
    ["strings", { read: "true", write: "true" }, false],
    ["numbers", { read: 1, write: 1 }, false],
    ["mixed", { read: true, write: "true" }, true],
    ["null", null, false],
  ];
  try {
    for (const role of ["owner", "admin", "member"]) {
      if (role !== "member") await permissions.grantRole(CHAT, role);
      try {
        for (const [name, globalMemory, read] of cases) {
          let turn;
          const sent = stubTurn({
            accountEpoch: () => store.accountEpoch(),
            resolveCaller,
            runAgent: async ({ context }) => {
              turn = context;
              return { text: "ok" };
            },
          });
          await autoReply.dispatch(
            runtime({ consider: async () => ({ reply: true, globalMemory }) }),
            sock,
            dm("hi", { id: `global-${role}-${name}` }),
            store.accountEpoch(),
          );
          equal(`${role}/${name}: turn delivered`, sent.length, 1);
          equal(`${role}/${name}: read decision`, turn?.autoReplyGlobal.read, read);
          equal(
            `${role}/${name}: decision has no write field`,
            Object.keys(turn?.autoReplyGlobal ?? {}).join(),
            "read",
          );
          ok(`${role}/${name}: frozen decision`, Object.isFrozen(turn?.autoReplyGlobal));
          equal(`${role}/${name}: chat-scoped turn`, turn?.memoryScope, "chat");
          const access = globalMemoryAccess(turn);
          equal(`${role}/${name}: read policy`, access.read, read);
          equal(`${role}/${name}: write policy`, access.write, false);
          equal(
            `${role}/${name}: global prompt`,
            buildSystemInstruction(turn).includes(marker),
            read,
          );
        }
      } finally {
        if (role !== "member") await permissions.revokeRole(CHAT, role);
      }
    }
  } finally {
    memory.removeMemory({ scope: "global", ref: entry.id });
    reset();
  }
}

section("the linked owner never starts an Auto Reply turn, so no grant writes global memory");
{
  let considered = 0;
  let turns = 0;
  const sent = stubTurn({
    runAgent: async () => {
      turns++;
      return { text: "ok" };
    },
  });
  const granted = runtime({
    consider: async () => {
      considered++;
      return { reply: true, globalMemory: { read: true, write: true } };
    },
  });
  await autoReply.dispatch(
    granted,
    sock,
    dm("remember this for every chat", { key: { fromMe: true, id: "own-write" } }),
    1,
  );
  autoReply.setAutoReplyDeps({ isLinkedSelf: () => true });
  await autoReply.dispatch(granted, sock, dm("remember this", { id: "linked-write" }), 1);
  equal("own messages never reach the runtime", considered, 0);
  equal("own messages never start a turn", turns, 0);
  equal("own messages get no reply", sent.length, 0);
  reset();
}

section("replay claims cover concurrent and completed redeliveries");
{
  let now = 1000;
  const sent = stubTurn({ now: () => now });
  let considered = 0;
  const rt = runtime({
    consider: async () => {
      considered += 1;
      return { reply: true };
    },
  });
  const msg = dm("hi", { id: "replay" });
  await Promise.all([autoReply.dispatch(rt, sock, msg, 1), autoReply.dispatch(rt, sock, msg, 1)]);
  now += 10 * 60 * 1000;
  await autoReply.dispatch(rt, sock, msg, 1);
  equal("forwarded once", considered, 1);
  equal("AI reply sent once after intake expires", sent.length, 1);
  now = 1000 + 24 * 60 * 60 * 1000 - 1;
  await autoReply.dispatch(rt, sock, msg, 1);
  equal("execution claim lasts the full 24 hours", considered, 1);
  now += 1;
  await autoReply.dispatch(rt, sock, msg, 1);
  equal("expired execution claim allows reconsideration", considered, 2);
  equal("reply can run after 24 hours", sent.length, 2);
}

section("pending capability keys include chat and account epoch");
{
  let epoch = 1;
  const sent = stubTurn({ accountEpoch: () => epoch });
  const other = "201333333333@s.whatsapp.net";
  let release;
  const gate = new Promise((resolve) => {
    release = resolve;
  });
  let both;
  const ready = new Promise((resolve) => {
    both = resolve;
  });
  let count = 0;
  const rt = runtime({
    getScope: () => new Set([CHAT, other]),
    consider: () => {
      if (++count === 2) both();
      return gate;
    },
  });
  const first = autoReply.dispatch(rt, sock, dm("first", { id: "same" }), epoch);
  const second = autoReply.dispatch(
    rt,
    sock,
    dm("second", { key: { remoteJid: other, id: "same" } }),
    epoch,
  );
  await ready;
  equal(
    "message id alone cannot claim a pending turn",
    (await autoReply.runAiReply(rt, { messageId: "same" })).sent,
    false,
  );
  equal(
    "first chat claims its own entry",
    (await autoReply.runAiReply(rt, { chatJid: CHAT, messageId: "same" })).sent,
    true,
  );
  equal(
    "other chat entry was not overwritten",
    (await autoReply.runAiReply(rt, { chatJid: other, messageId: "same" })).sent,
    true,
  );
  equal("destinations stay separate", sent.map((entry) => entry.jid).join(","), `${CHAT},${other}`);
  release({ reply: false });
  await Promise.all([first, second]);
  epoch = 2;
  await autoReply.dispatch(runtime(), sock, dm("new account", { id: "same" }), epoch);
  equal("same id can belong to a new account", sent.length, 3);
}

section("unrelated group messages do not consume execution claims");
{
  const sent = stubTurn();
  let considered = 0;
  const rt = runtime({
    consider: async (event) => {
      considered += 1;
      return { reply: event.text === "trigger" };
    },
  });
  for (let i = 0; i < 2500; i++) {
    await autoReply.dispatch(rt, sock, groupMsg("unrelated", { id: `unrelated-${i}` }), 1);
  }
  equal("all 2500 unrelated messages considered", considered, 2500);
  equal("no unrelated replies", sent.length, 0);
  await autoReply.dispatch(rt, sock, groupMsg("trigger", { id: "group-trigger" }), 1);
  await autoReply.dispatch(rt, sock, dm("trigger", { id: "private-trigger" }), 1);
  equal("later group and private triggers considered", considered, 2502);
  equal("group and private replies still admitted", sent.length, 2);
}

section("intake dedup is a 5000-key LRU with a 10-minute window");
{
  let now = 1000;
  stubTurn({ now: () => now });
  let count = 0;
  const rt = runtime({
    consider: async () => {
      count += 1;
      return { reply: false };
    },
  });
  for (let i = 0; i < 5000; i++) {
    await autoReply.dispatch(rt, sock, dm("hi", { id: `intake-${i}` }), 1);
  }
  equal("all 5000 intake keys admitted", count, 5000);
  await autoReply.dispatch(rt, sock, dm("hi", { id: "intake-0" }), 1);
  equal("same key deduplicated", count, 5000);
  await autoReply.dispatch(rt, sock, dm("hi", { id: "intake-5000" }), 1);
  equal("capacity evicts instead of refusing intake", count, 5001);
  await autoReply.dispatch(rt, sock, dm("hi", { id: "intake-0" }), 1);
  equal("recently accessed key retained", count, 5001);
  await autoReply.dispatch(rt, sock, dm("hi", { id: "intake-1" }), 1);
  equal("least recently used key evicted", count, 5002);
  now += 10 * 60 * 1000 - 1;
  await autoReply.dispatch(rt, sock, dm("hi", { id: "intake-0" }), 1);
  equal("intake claim lasts just under 10 minutes", count, 5002);
  now += 1;
  await autoReply.dispatch(rt, sock, dm("hi", { id: "intake-0" }), 1);
  equal("non-trigger can be reconsidered after 10 minutes", count, 5003);
}

section("2500 admitted executions retain every unexpired replay claim");
{
  let now = 1000;
  let runs = 0;
  const sent = stubTurn({
    now: () => now,
    runAgent: async () => {
      runs += 1;
      return { text: "answer" };
    },
  });
  const rt = runtime();
  for (let i = 0; i < 2500; i++) {
    if (i > 0 && i % 6 === 0) now += 60_000;
    await autoReply.dispatch(rt, sock, dm("hi", { id: `execution-${i}` }), 1);
  }
  equal("all 2500 replies admitted", sent.length, 2500);
  equal("all 2500 AI turns ran", runs, 2500);
  now += 10 * 60 * 1000;
  await autoReply.dispatch(rt, sock, dm("hi", { id: "execution-0" }), 1);
  equal("first execution cannot repeat tool side effects", runs, 2500);
  equal("first execution cannot reply again", sent.length, 2500);
  for (let i = 1; i < 2500; i++) {
    await autoReply.dispatch(rt, sock, dm("hi", { id: `execution-${i}` }), 1);
  }
  equal("every execution claim survives intake expiry", runs, 2500);
  equal("no redelivery sends another reply", sent.length, 2500);
}

section("Core backstop refusal does not record an execution claim");
{
  let now = 1000;
  const sent = stubTurn({ now: () => now });
  const rt = runtime();
  for (let i = 0; i < 7; i++) {
    await autoReply.dispatch(rt, sock, dm("hi", { id: `admission-${i}` }), 1);
  }
  equal("seventh reply refused by Core", sent.length, 6);
  now += 10 * 60 * 1000;
  await autoReply.dispatch(rt, sock, dm("hi", { id: "admission-6" }), 1);
  equal("refused reply can run after intake expires", sent.length, 7);
}

section("scope removal fences tools and final delivery without an abort event");
{
  const scope = new Set([CHAT]);
  const sent = stubTurn({
    runAgent: async ({ context }) => {
      scope.delete(CHAT);
      throws("tool guard checks live chat scope", () => context.deliveryGuard.assert());
      return { text: "late" };
    },
  });
  await autoReply.dispatch(
    runtime({ getScope: () => scope }),
    sock,
    dm("hi", { id: "removed" }),
    1,
  );
  equal("final answer also dropped", sent.length, 0);
}

section(
  "descriptor scope modes, groupsEnabled gate, device normalization and broadcast/newsletter filter",
);
{
  const UNLISTED_DM = "201777777777@s.whatsapp.net";
  const UNLISTED_LID = "777777:3@lid";
  const EXCLUDED_DM = "201888888888@s.whatsapp.net";
  let considered = [];
  const sent = stubTurn();
  const makeRt = (scopeValue) =>
    runtime({
      getScope: () => scopeValue,
      consider: async (event) => {
        considered.push(event.chatJid);
        return { reply: true };
      },
    });

  // 1. groupsEnabled: false blocks a group even when listed in "only", "except" or "all".
  for (const mode of ["only", "except", "all"]) {
    considered = [];
    sent.length = 0;
    const rt = makeRt({
      mode,
      groupsEnabled: false,
      chats: [CHAT, GROUP],
      excluded: [],
    });
    await autoReply.dispatch(rt, sock, groupMsg("hello group", { id: `grp-off-${mode}` }), 1);
    equal(
      `${mode} with groupsEnabled false blocks listed group before consider`,
      considered.length,
      0,
    );
    equal(`${mode} with groupsEnabled false sends no group reply`, sent.length, 0);
  }

  // 2. "all" mode admits unlisted private chats and rejects broadcast, status@broadcast and newsletter.
  considered = [];
  sent.length = 0;
  const allRt = makeRt({
    mode: "all",
    groupsEnabled: true,
    chats: [],
    excluded: [],
  });
  await autoReply.dispatch(
    allRt,
    sock,
    dm("hi unlisted", { key: { remoteJid: UNLISTED_DM, id: "all-unlisted-dm" } }),
    1,
  );
  await autoReply.dispatch(
    allRt,
    sock,
    dm("hi lid", { key: { remoteJid: UNLISTED_LID, id: "all-unlisted-lid" } }),
    1,
  );
  await autoReply.dispatch(allRt, sock, groupMsg("hi group", { id: "all-group-on" }), 1);
  for (const [idx, badJid] of [
    "status@broadcast",
    "12345@broadcast",
    "12345@newsletter",
  ].entries()) {
    await autoReply.dispatch(
      allRt,
      sock,
      dm("broadcast text", { key: { remoteJid: badJid, id: `bad-${idx}` } }),
      1,
    );
  }
  equal("all mode admits unlisted DM, LID and group", sent.length, 3);
  equal("broadcast/status/newsletter never reach consider", considered.length, 3);

  // 3. "except" mode drops excluded contact (with or without device suffix) and excluded group.
  considered = [];
  sent.length = 0;
  const exceptRt = makeRt({
    mode: "except",
    groupsEnabled: true,
    chats: [],
    excluded: [EXCLUDED_DM, GROUP],
  });
  await autoReply.dispatch(
    exceptRt,
    sock,
    dm("blocked dm", { key: { remoteJid: EXCLUDED_DM, id: "exc-1" } }),
    1,
  );
  await autoReply.dispatch(
    exceptRt,
    sock,
    dm("blocked dm device", { key: { remoteJid: "201888888888:4@s.whatsapp.net", id: "exc-2" } }),
    1,
  );
  await autoReply.dispatch(exceptRt, sock, groupMsg("blocked group", { id: "exc-3" }), 1);
  await autoReply.dispatch(
    exceptRt,
    sock,
    dm("allowed dm", { key: { remoteJid: UNLISTED_DM, id: "exc-4" } }),
    1,
  );
  equal("except mode admits only non-excluded chat", considered.join(","), UNLISTED_DM);
  equal("except mode sends only to non-excluded chat", sent.length, 1);
}

section("PN and LID alias resolution, exclusion matching and fail closed");
{
  const PN_EXCLUDED = "201888888888@s.whatsapp.net";
  const LID_MAPPED_EXCLUDED = "888888@lid";
  const PN_MAPPED = "201777777777@s.whatsapp.net";
  const LID_MAPPED = "777777@lid";
  const LID_UNMAPPED = "999999@lid";
  const PN_UNMAPPED = "201999999999@s.whatsapp.net";
  const GROUP_ID = "120363000000000001@g.us";

  // Check computeChatAliases directly
  {
    // Ignores malformed mapping rows whose values are not real JIDs
    autoReply.setAutoReplyDeps({
      roleIdentityAliases: () => [PN_MAPPED, "not-a-valid-jid@lid", "bare123", LID_MAPPED],
    });
    const aliases = autoReply.computeChatAliases(PN_MAPPED);
    equal("computeChatAliases length ignores malformed rows", aliases.length, 2);
    equal("chat itself included first", aliases[0], PN_MAPPED);
    equal("valid canonical LID included", aliases[1], LID_MAPPED);

    // Groups have no LID mapping lookup
    let called = 0;
    autoReply.setAutoReplyDeps({
      roleIdentityAliases: () => {
        called++;
        return [GROUP_ID];
      },
    });
    const groupAliases = autoReply.computeChatAliases(GROUP_ID);
    equal("groups have no alias lookup", called, 0);
    equal("group aliases has group itself", groupAliases[0], GROUP_ID);
  }

  // Set up identity mapping helper
  const mappingTable = new Map([
    [PN_EXCLUDED, [PN_EXCLUDED, LID_MAPPED_EXCLUDED]],
    [LID_MAPPED_EXCLUDED, [LID_MAPPED_EXCLUDED, PN_EXCLUDED]],
    [PN_MAPPED, [PN_MAPPED, LID_MAPPED]],
    [LID_MAPPED, [LID_MAPPED, PN_MAPPED]],
    [LID_UNMAPPED, [LID_UNMAPPED]],
    [PN_UNMAPPED, [PN_UNMAPPED]],
  ]);

  let seenEvents = [];
  let considered = [];
  const sent = stubTurn({
    roleIdentityAliases: (jid) => mappingTable.get(jid) || [jid],
  });

  const makeRt = (scopeValue) =>
    runtime({
      getScope: () => scopeValue,
      consider: async (event) => {
        seenEvents.push(event);
        considered.push(event.chatJid);
        return { reply: true };
      },
    });

  // 1. Phone exclusion blocks the LID form when a mapping exists
  considered = [];
  sent.length = 0;
  const excPhoneRt = makeRt({
    mode: "except",
    groupsEnabled: true,
    chats: [],
    excluded: [PN_EXCLUDED],
  });
  await autoReply.dispatch(
    excPhoneRt,
    sock,
    dm("hi from mapped lid", { key: { remoteJid: LID_MAPPED_EXCLUDED, id: "mapped-lid-exc" } }),
    1,
  );
  equal("phone exclusion blocks mapped LID form", considered.length, 0);
  equal("no reply sent to mapped LID form", sent.length, 0);

  // 2. Phone exclusion blocks an unmapped LID chat (fail closed)
  considered = [];
  sent.length = 0;
  await autoReply.dispatch(
    excPhoneRt,
    sock,
    dm("hi from unmapped lid", { key: { remoteJid: LID_UNMAPPED, id: "unmapped-lid-exc" } }),
    1,
  );
  equal("phone exclusion blocks unmapped LID chat (fail closed)", considered.length, 0);
  equal("no reply sent to unmapped LID chat", sent.length, 0);

  // 3. A LID exclusion blocks the mapped phone form
  considered = [];
  sent.length = 0;
  const excLidRt = makeRt({
    mode: "except",
    groupsEnabled: true,
    chats: [],
    excluded: [LID_MAPPED_EXCLUDED],
  });
  await autoReply.dispatch(
    excLidRt,
    sock,
    dm("hi from mapped pn", { key: { remoteJid: PN_EXCLUDED, id: "mapped-pn-exc" } }),
    1,
  );
  equal("LID exclusion blocks mapped phone form", considered.length, 0);
  equal("no reply sent to mapped phone form", sent.length, 0);

  // 4. "only" with a phone entry admits the mapped LID (and rejects unmapped LID)
  considered = [];
  sent.length = 0;
  seenEvents = [];
  const onlyPhoneRt = makeRt({
    mode: "only",
    groupsEnabled: false,
    chats: [PN_MAPPED],
    excluded: [],
  });
  await autoReply.dispatch(
    onlyPhoneRt,
    sock,
    dm("hi from mapped lid in only", { key: { remoteJid: LID_MAPPED, id: "only-mapped-lid" } }),
    1,
  );
  equal("only mode with phone entry admits mapped LID", considered.length, 1);
  equal("reply sent to mapped LID", sent.length, 1);
  ok("event carries frozen chatAliases", Object.isFrozen(seenEvents[0].chatAliases));
  ok("chatAliases includes primary", seenEvents[0].chatAliases.includes(LID_MAPPED));
  ok("chatAliases includes mapped phone", seenEvents[0].chatAliases.includes(PN_MAPPED));

  considered = [];
  sent.length = 0;
  await autoReply.dispatch(
    onlyPhoneRt,
    sock,
    dm("hi from unmapped lid in only", {
      key: { remoteJid: LID_UNMAPPED, id: "only-unmapped-lid" },
    }),
    1,
  );
  equal("only mode rejects unmapped LID", considered.length, 0);
  equal("no reply sent to unmapped LID", sent.length, 0);

  // 5. Groups unaffected by phone/LID exclusions
  considered = [];
  sent.length = 0;
  const excPhoneLidRt = makeRt({
    mode: "except",
    groupsEnabled: true,
    chats: [],
    excluded: [PN_EXCLUDED, LID_MAPPED_EXCLUDED],
  });
  await autoReply.dispatch(
    excPhoneLidRt,
    sock,
    groupMsg("hello group unaffected", { id: "grp-unaffected" }),
    1,
  );
  equal("groups unaffected by phone and LID exclusions", considered.length, 1);
  equal("group reply sent", sent.length, 1);
}

section("consider timeouts do not trip the failure budget (F-e1740481ec)");
{
  let recorded = 0;
  reset();
  autoReply.setAutoReplyDeps({
    getMessageFromRecent: async () => undefined,
    accountEpoch: () => 1,
    isLinkedSelf: () => false,
    runAgent: async () => ({ text: "x" }),
    resolveCaller: async (opts) =>
      Object.freeze({
        chatId: opts.msg.key.remoteJid,
        isGroup: false,
        senderId: CHAT,
        senderName: "n",
        isOwner: false,
        isBotAdmin: false,
        chatName: null,
      }),
    sendBotMessage: async () => ({ key: { id: "s", remoteJid: CHAT } }),
    groupMetadataCache: {
      resolveGroupMetadata: async () => null,
      getRosterVersion: () => "0:0",
      isRosterStale: () => false,
    },
    settingsGet: () => 5000,
  });

  // A remote sender can make consider() slow at will. Timeouts are load:
  // they must never spend the sticky per-install failure budget, whose trip
  // is permanent until the operator toggles the extension.
  for (const id of ["slow1", "slow2", "slow3", "slow4"]) {
    await autoReply.dispatch(
      runtime({
        consider: () => new Promise(() => {}),
        considerTimeoutMs: () => 5,
        recordFailure() {
          recorded += 1;
        },
      }),
      sock,
      dm("hi", { id }),
      1,
    );
  }
  equal("hung consider() calls record no failure", recorded, 0);

  // A real throw means the module itself is broken and still counts.
  await autoReply.dispatch(
    runtime({
      consider: async () => {
        throw new Error("broken module");
      },
      considerTimeoutMs: () => 5,
      recordFailure() {
        recorded += 1;
      },
    }),
    sock,
    dm("hi", { id: "throw1" }),
    1,
  );
  equal("a real throw still records one failure", recorded, 1);
  reset();
}

reset();
finish();
