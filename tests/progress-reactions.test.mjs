import { equal, finish, ok, require, section, useTempDataDir } from "./harness.mjs";

useTempDataDir("levix-progress-reactions");
const settings = require("./src/config/settings.cjs");
const { host } = require("./src/extensions/host.cjs");
const { createStatus } = require("./src/utils/statusMessage.cjs");
const { PHASES } = require("./src/utils/progressReaction.cjs");
const { TOOLS, TOOL_PHASE } = require("./src/services/aiTools.cjs");
const store = require("./src/db/store.cjs");
const thumbnail = require("./src/utils/thumbnail.cjs");
thumbnail.withMediaThumbnail = async (content) => content;
const { timing } = await import("../src/utils/sendBotMessage.esm.js");
timing.sleep = async () => {};
const cache = await import("../src/utils/recentMessageCache.esm.js");
const { withOutboundSavers } = await import("../src/core/socket.js");
const { createReactionAutomation } = await import("../src/automation/engine.js");
const { setupEventListeners } = await import("../src/core/events.js");
settings.set("bot_min_delay_ms", 0);
settings.set("bot_max_delay_ms", 0);
const originalHide = host.hideProgress;
const CHAT = "201111111111@s.whatsapp.net";
const BOT = "201111111112@s.whatsapp.net";
let serial = 0;
let clockEpoch = 1_800_000_000_000;
const tick = () => new Promise((resolve) => setImmediate(resolve));
async function flush() {
  for (let i = 0; i < 12; i++) await tick();
}
function clock() {
  clockEpoch += 600_001;
  let now = clockEpoch;
  let id = 0;
  const jobs = new Map();
  return {
    now: () => now,
    setTimeout(fn, ms) {
      const timer = { id: ++id, unref() {} };
      jobs.set(timer, { at: now + ms, fn });
      return timer;
    },
    clearTimeout(timer) {
      jobs.delete(timer);
    },
    async advance(ms) {
      const until = now + ms;
      for (;;) {
        await flush();
        const next = [...jobs]
          .filter(([, job]) => job.at <= until)
          .sort((a, b) => a[1].at - b[1].at)[0];
        if (!next) break;
        now = next[1].at;
        jobs.delete(next[0]);
        next[1].fn();
      }
      now = until;
      await flush();
    },
  };
}
function socket() {
  return {
    user: { id: BOT },
    sent: [],
    async sendPresenceUpdate() {},
    async sendMessage(jid, content, options) {
      this.sent.push({ jid, content, options });
      return { key: { remoteJid: jid, id: options?.messageId ?? `sent-${++serial}`, fromMe: true } };
    },
  };
}
function message(chat = CHAT, id = `target-${++serial}`) {
  return { key: { remoteJid: chat, id, fromMe: false }, message: { conversation: "command" } };
}
function opts(c, msg = message(), phase = "thinking") {
  return { replyTo: msg, phase, reactionClock: c };
}
async function terminal(promise, c) {
  await flush();
  await c.advance(1000);
  return promise;
}
// Drains the fake clock so a broken protection fails by name instead of
// leaving an unsettled await (which the runner reports as a crash).
async function finishBounded(status, c, text = "done") {
  const done = status.finish(text);
  await c.advance(6000);
  return done;
}
const reactions = (sock) =>
  sock.sent.filter((send) => send.content.react).map((send) => send.content.react.text);

section("P1: phase mapping and unknown phases");
for (const [phase, emoji] of Object.entries(PHASES)) {
  const c = clock(),
    sock = socket(),
    status = await createStatus(sock, CHAT, "start", opts(c, message(), phase));
  equal(`P1: ${phase}`, reactions(sock)[0], emoji);
  await terminal(status.cancel(), c);
}
{
  const c = clock(),
    sock = socket(),
    status = await createStatus(sock, CHAT, "start", opts(c, message(), "unknown"));
  equal("P1: unknown omitted", sock.sent.length, 0);
  await status.finish("result");
  equal("P1: unknown still delivers result", sock.sent.at(-1).content.text, "result");
}
section("P2: identical phase is a no-op");
{
  const c = clock(),
    sock = socket(),
    status = await createStatus(sock, CHAT, "start", opts(c));
  await status.update("different text", { phase: "thinking" });
  equal("P2: one send", reactions(sock).length, 1);
  await terminal(status.cancel(), c);
}
section("P3: in-flight updates coalesce");
{
  const c = clock(),
    sock = socket();
  let release;
  const send = sock.sendMessage;
  sock.sendMessage = async function (...args) {
    const out = await send.apply(this, args);
    if (this.sent.length === 2)
      await new Promise((r) => {
        release = r;
      });
    return out;
  };
  const status = await createStatus(sock, CHAT, "start", opts(c));
  const a = status.update("a", { phase: "searching" });
  await c.advance(1000);
  const b = status.update("b", { phase: "calculating" });
  const d = status.update("d", { phase: "speaking" });
  release?.();
  await c.advance(1000);
  // Bounded: a broken serializer leaves a request unsettled, and that must be
  // a named failure rather than an unsettled top-level await.
  const settled = await Promise.race([
    Promise.all([a, b, d]).then(() => true),
    flush().then(() => false),
  ]);
  ok("P3: every request settles", settled);
  equal(
    "P3: first and last only",
    JSON.stringify(reactions(sock)),
    JSON.stringify(["🧠", "🔍", "🔊"]),
  );
  await terminal(status.cancel(), c);
}
section("P4: target gap and chat cap");
{
  const c = clock(),
    sock = socket(),
    chat = "201111111113@s.whatsapp.net";
  const status = await createStatus(sock, chat, "start", opts(c, message(chat)));
  const update = status.update("next", { phase: "searching" });
  await c.advance(999);
  equal("P4: no early send", reactions(sock).length, 1);
  await c.advance(1);
  await update;
  equal("P4: send at one second", reactions(sock).length, 2);
  await terminal(status.cancel(), c);
  const limited = "201111111114@s.whatsapp.net",
    handles = [];
  for (let i = 0; i < 31; i++)
    handles.push(await createStatus(sock, limited, "start", opts(c, message(limited))));
  equal(
    "P4: thirty per minute",
    sock.sent.filter((s) => s.jid === limited && s.content.react).length,
    30,
  );
  await c.advance(60001);
  for (const h of handles) await terminal(h.cancel(), c);
}
section("Slow relay time does not consume the display interval");
{
  const c = clock();
  const sock = socket();
  const send = sock.sendMessage;
  sock.sendMessage = async function (...args) {
    if (args[1]?.react?.text) await c.advance(1500);
    return send.apply(this, args);
  };
  const status = await createStatus(sock, CHAT, "start", opts(c));
  const done = status.finish("result");
  await c.advance(999);
  equal("a slow set remains visible after relay", reactions(sock).length, 1);
  await c.advance(1);
  await done;
  equal("clear follows the display interval", reactions(sock)[1], "");
}

section("P5: legacy bytes");
{
  const sock = socket(),
    msg = message(),
    status = await createStatus(sock, CHAT, "start", { replyTo: msg });
  const key = status.key;
  status.lastEditAt = 0;
  await status.update("working");
  status.lastEditAt = 0;
  await status.finish("done");
  equal(
    "P5: exact sends",
    JSON.stringify(sock.sent),
    JSON.stringify([
      {
        jid: CHAT,
        content: { text: "start", linkPreview: null },
        options: { quoted: msg, levix: { category: "progress", sensitivity: "source" } },
      },
      {
        jid: CHAT,
        content: { text: "working", edit: key },
        options: { quoted: null, levix: { category: "progress", sensitivity: "source" } },
      },
      {
        jid: CHAT,
        content: { text: "done", edit: key },
        options: { quoted: null, levix: { category: "result", sensitivity: "source" } },
      },
    ]),
  );
}
section("P6: system remains text");
{
  const sock = socket(),
    status = await createStatus(sock, CHAT, "start", { ...opts(clock()), category: "system" });
  status.lastEditAt = 0;
  await status.finish("done");
  equal(
    "P6: text then edit",
    JSON.stringify(sock.sent.map((s) => s.content)),
    JSON.stringify([
      { text: "start", linkPreview: null },
      { text: "done", edit: sock.sent[1].content.edit },
    ]),
  );
}
section("P7: hide settings suppress progress only");
for (const plus of [false, true]) {
  settings.set("reply_hide_progress", !plus);
  host.hideProgress = () => plus;
  const c = clock(),
    sock = socket(),
    status = await createStatus(sock, CHAT, "start", opts(c));
  const update = status.update("more", { phase: "searching" });
  await flush();
  equal(`P7: hidden ${plus}`, sock.sent.length, 0);
  const done = status.finish("done");
  // Drains the fake clock so a broken hide check fails by name, not by hanging.
  await c.advance(3000);
  await Promise.all([update, done]);
  equal(`P7: result ${plus}`, sock.sent.at(-1).content.text, "done");
}
settings.set("reply_hide_progress", false);
host.hideProgress = originalHide;
section("P8: invalid or synthetic trigger");
for (const bad of [
  null,
  { key: { remoteJid: CHAT, fromMe: false } },
  { key: { remoteJid: CHAT, id: "bad id", fromMe: false } },
  { key: { remoteJid: CHAT, id: "no-flag" } },
  message("201111111119@s.whatsapp.net"),
  { ...message(), reactionTriggered: true },
]) {
  const c = clock(),
    sock = socket(),
    status = await createStatus(sock, CHAT, "start", opts(c, bad));
  equal("P8: omitted", sock.sent.length, 0);
  await finishBounded(status, c);
  equal("P8: result", sock.sent.at(-1).content.text, "done");
}
section("P9, P10 and P16: real intake and pre-relay registration");
{
  const group = "120363700000001@g.us",
    author = "201111111115@s.whatsapp.net";
  let now = 1_800_000_000_000,
    echoes = 0,
    heldRelease,
    calls = 0;
  const commandApi = await import("../src/handlers/command.handler.js");
  await require("./src/utils/permissions.cjs").primePermissions();
  await commandApi.loadCommands();
  for (const [id, emoji] of [
    ["progress-test-rule", "🧠"],
    ["owner-test-rule", "😀"],
  ]) {
    store.saveReactionRule({
      id,
      chatJid: group,
      priority: 0,
      definition: {
        version: 2,
        emoji,
        transitions: ["add"],
        originalTypes: ["text"],
        senders: { role: "any", ids: [] },
        command: { name: "ping", args: [] },
        destination: { mode: "same_chat" },
      },
    });
    store.setReactionRuleEnabled(id, true, 1);
  }
  store.setReactionAutomationEnabled(true);
  const raw = socket();
  raw.user.id = BOT;
  raw.groupMetadata = async () => ({ id: group, participants: [{ id: BOT }, { id: author }] });
  let intake;
  const rawSend = raw.sendMessage;
  raw.sendMessage = async function (jid, content, options) {
    if (content.react) {
      const actor = { remoteJid: group, id: options.messageId, fromMe: true, participant: BOT };
      const event = {
        key: content.react.key,
        reaction: { key: actor, text: content.react.text, senderTimestampMs: ++now },
      };
      intake.observeUpsert({
        type: "notify",
        messages: [
          {
            key: actor,
            messageTimestamp: Math.floor(now / 1000),
            message: { reactionMessage: { key: event.key, text: event.reaction.text } },
          },
        ],
      });
      echoes += intake.observeReactions([event]).length;
      ok("P9: id registered before relay", cache.isOutboundId(options.messageId));
      if (!heldRelease)
        await new Promise((resolve) => {
          heldRelease = resolve;
        });
    }
    return rawSend.call(this, jid, content, options);
  };
  const sock = withOutboundSavers(raw);
  const engine = createReactionAutomation(sock, {
    now: () => now,
    dispatch: async (_sock, invocation) => {
      if (invocation.options.preflight) return { status: "ready" };
      calls++;
      return { status: "executed" };
    },
  });
  intake = engine.intake;
  intake.open();
  now += 2000;
  const original = {
    key: { remoteJid: group, id: "original-1", fromMe: false, participant: author },
    messageTimestamp: Math.floor(now / 1000),
    message: { conversation: "command" },
  };
  intake.observeUpsert({ type: "notify", messages: [original] });
  function phone(originalMsg, emoji) {
    const key = { remoteJid: group, id: `phone-${++serial}`, fromMe: true, participant: BOT };
    const event = {
      key: originalMsg.key,
      reaction: { key, text: emoji, senderTimestampMs: ++now },
    };
    intake.observeUpsert({
      type: "notify",
      messages: [
        {
          key,
          messageTimestamp: Math.floor(now / 1000),
          message: { reactionMessage: { key: event.key, text: emoji } },
        },
      ],
    });
    return intake.observeReactions([event]).length;
  }
  equal("P16: initial owner transition", phone(original, "😀"), 1);
  await engine.settled();
  equal("P16: initial rule runs", calls, 1);
  // Without resetting reaction_state, the identical second owner emoji is discarded.
  const c = clock(),
    starting = createStatus(sock, group, "start", opts(c, original));
  await flush();
  equal("P9: echo suppressed before promise resolves", echoes, 0);
  heldRelease();
  const status = await starting;
  await engine.settled();
  equal("P9: progress rule does not run", calls, 1);
  await terminal(status.cancel(), c);
  equal("P16: same emoji is a new transition", phone(original, "😀"), 1);
  await engine.settled();
  equal("P16: rule runs again", calls, 2);
  const other = { ...original, key: { ...original.key, id: "original-2" } };
  intake.observeUpsert({ type: "notify", messages: [other] });
  equal("P10: linked phone on another message accepted", phone(other, "🧠"), 1);
  await engine.settled();
  equal("P10: linked phone rule runs", calls, 3);
  engine.close();
}
section("P11: outbound store saturation");
{
  cache.clearOutboundIds();
  cache.configureOutboundIds({ maxItems: 1 });
  cache.rememberOutboundId("full");
  const c = clock(),
    sock = socket(),
    status = await createStatus(sock, CHAT, "start", opts(c));
  equal("P11: no progress", sock.sent.length, 0);
  await finishBounded(status, c);
  equal("P11: result", sock.sent.at(-1).content.text, "done");
  cache.clearOutboundIds();
  cache.configureOutboundIds({ maxItems: 100000 });
}
section("P12: one owner per target");
{
  const c = clock(),
    sock = socket(),
    msg = message();
  const first = await createStatus(sock, CHAT, "first", opts(c, msg));
  const second = await createStatus(sock, CHAT, "second", opts(c, msg));
  await second.cancel();
  equal("P12: second cannot clear", JSON.stringify(reactions(sock)), JSON.stringify(["🧠"]));
  await terminal(first.cancel(), c);
}
{
  const c = clock(),
    sock = socket(),
    msg = message();
  const [first, second] = await Promise.all([
    createStatus(sock, CHAT, "first", opts(c, msg)),
    createStatus(sock, CHAT, "second", opts(c, msg)),
  ]);
  equal("P12: simultaneous starts have one owner", reactions(sock).length, 1);
  const secondCancel = second.cancel();
  await c.advance(1000);
  await secondCancel;
  equal("P12: simultaneous loser cannot clear", reactions(sock).length, 1);
  await terminal(first.cancel(), c);
}
section("P13: terminal methods clear and release");
for (const method of ["finish", "fail", "remove", "cancel"]) {
  const c = clock(),
    sock = socket(),
    msg = message();
  const status = await createStatus(sock, CHAT, "start", opts(c, msg));
  const call =
    method === "finish"
      ? status.finish("final")
      : method === "fail"
        ? status.fail(new Error("broken"), "lead")
        : status[method]();
  await terminal(call, c);
  equal(`P13: ${method} clears`, reactions(sock).at(-1), "");
  if (method === "finish") equal("P13: final unchanged", sock.sent.at(-1).content.text, "final");
  if (method === "fail")
    ok("P13: failure delivered", sock.sent.at(-1).content.text.includes("broken"));
  if (method === "remove" || method === "cancel")
    equal(
      `P13: ${method} sends no text`,
      sock.sent.some((s) => s.content.text),
      false,
    );
  await c.advance(1000);
  const again = await createStatus(sock, CHAT, "again", opts(c, msg));
  equal(`P13: ${method} released`, reactions(sock).at(-1), "🧠");
  await terminal(again.cancel(), c);
}
{
  const c = clock(),
    sock = socket(),
    msg = message(),
    send = sock.sendMessage;
  sock.sendMessage = async function (...args) {
    if (args[1]?.react?.text === "") return new Promise(() => {});
    return send.apply(this, args);
  };
  const status = await createStatus(sock, CHAT, "start", opts(c, msg));
  const done = status.finish("deadline result");
  await c.advance(5000);
  await done;
  equal("P13: deadline still delivers result", sock.sent.at(-1).content.text, "deadline result");
  const next = await createStatus(sock, CHAT, "again", opts(c, msg));
  ok("P13: deadline released ownership", reactions(sock).length === 2);
  const cancel = next.cancel();
  await c.advance(5000);
  await cancel;
}
section("P14: watchdog");
{
  const c = clock(),
    sock = socket(),
    msg = message();
  await createStatus(sock, CHAT, "start", opts(c, msg));
  await c.advance(300000);
  equal("P14: cleared", reactions(sock).at(-1), "");
  await c.advance(1000);
  const next = await createStatus(sock, CHAT, "again", opts(c, msg));
  equal("P14: released", reactions(sock).at(-1), "🧠");
  await terminal(next.cancel(), c);
}
section("P15: generation and readiness");
for (const symbol of [Symbol.for("levix.socketLive"), Symbol.for("levix.runtimeReady")]) {
  const c = clock(),
    sock = socket(),
    msg = message();
  const status = await createStatus(sock, CHAT, "start", opts(c, msg));
  sock[symbol] = symbol === Symbol.for("levix.socketLive") ? () => false : false;
  const update = status.update("next", { phase: "searching" });
  await c.advance(1000);
  await update;
  equal("P15: no stale send", reactions(sock).length, 1);
  sock[symbol] = symbol === Symbol.for("levix.socketLive") ? () => true : true;
  const next = await createStatus(sock, CHAT, "again", opts(c, msg));
  equal("P15: ownership dropped", reactions(sock).length, 2);
  await terminal(next.cancel(), c);
}
for (const [symbol, value] of [
  [
    Symbol.for("levix.socketLive"),
    () => {
      throw new Error("stale");
    },
  ],
  [Symbol.for("levix.runtimeReady"), false],
]) {
  const c = clock(),
    sock = socket();
  sock[symbol] = value;
  const status = await createStatus(sock, CHAT, "start", opts(c));
  equal("P15: unavailable at start sends nothing", sock.sent.length, 0);
  await finishBounded(status, c);
  equal("P15: unavailable at start delivers result", sock.sent.at(-1).content.text, "done");
}
section("P17: registry cap");
{
  const c = clock(),
    sock = socket(),
    handles = [];
  for (let i = 0; i < 257; i++) {
    const chat = `${300000000000 + (i % 9)}@s.whatsapp.net`;
    handles.push(await createStatus(sock, chat, "start", opts(c, message(chat))));
    await c.advance(1000);
  }
  equal("P17: 256 owners", reactions(sock).length, 256);
  await c.advance(1000);
  for (const status of handles) await status.cancel();
}
section("P18: failure redacts secrets");
{
  const c = clock(),
    sock = socket();
  settings.set("openai_api_key", "test-secret-123456");
  const status = await createStatus(sock, CHAT, "start", opts(c));
  await terminal(status.fail(new Error("test-secret-123456"), "lead"), c);
  const { t } = require("./src/utils/i18n.cjs");
  const expected = settings
    .redactSecrets(
      t("bot.core.statusMessage.errorCard", {
        lead: "lead",
        name: "Error",
        message: "test-secret-123456",
      }),
    )
    .slice(0, 1500);
  equal("P18: exact redacted failure", sock.sent.at(-1).content.text, expected);
  ok("P18: secret redacted", !expected.includes("test-secret-123456"));
  settings.set("openai_api_key", "");
}
section("P19: AI setting and registered tool phases");
equal("P19: defaults false", settings.get("ai_progress_text"), false);
settings.set("ai_progress_text", true);
equal("P19: round trip", settings.get("ai_progress_text"), true);
settings.set("ai_progress_text", false);
for (const name of Object.keys(TOOLS)) ok(`P19: ${name}`, Object.hasOwn(PHASES, TOOL_PHASE[name]));
equal("P19: no extra names", Object.keys(TOOL_PHASE).length, Object.keys(TOOLS).length);
host.hideProgress = originalHide;

const { makeEventBuffer, WAMessageStatus } = await import("@whiskeysockets/baileys");
const { begin, request, end, observeUpdates, LIMITS } = require("./src/utils/progressReaction.cjs");
const logger = require("./src/utils/logger.cjs");
const ACK_CHAT = "201000000021@s.whatsapp.net";

function ack(id, status, code) {
  return {
    key: { remoteJid: ACK_CHAT, fromMe: true, id },
    update: { status, ...(code === undefined ? {} : { messageStubParameters: [code] }) },
  };
}

section("A3: a thrown send releases ownership and logs only error metadata");
{
  const c = clock();
  const sock = socket();
  const msg = message(ACK_CHAT, "failed-target");
  const send = sock.sendMessage;
  const outboundId = "3EB0ABCDEF123456789ABC";
  const originalWarn = logger.warn;
  const warnings = [];
  logger.warn = (...args) => warnings.push(args);
  sock.sendMessage = async () => {
    throw Object.assign(
      new Error(
        `Transport closed for ${ACK_CHAT} ${msg.key.id} ${outboundId} 654321 ${PHASES.thinking} ${"reason ".repeat(50)}`,
      ),
      { output: { statusCode: 503 }, code: "ECONNRESET" },
    );
  };
  try {
    equal(
      "failed first send returns no handle",
      await begin(sock, ACK_CHAT, msg, "thinking", c),
      null,
    );
  } finally {
    logger.warn = originalWarn;
    sock.sendMessage = send;
  }
  const warning = warnings.find(([fields]) => fields.reason === "send_failed");
  equal(
    "the warning contains only the reason, phase and validated error fields",
    JSON.stringify(warning?.[0]),
    JSON.stringify({
      reason: "send_failed",
      phase: "thinking",
      errorName: "Error",
      statusCode: 503,
      code: "ECONNRESET",
    }),
  );
  const log = JSON.stringify(warning ?? []);
  ok("log omits the exception message", !log.includes("Transport closed"));
  ok("log omits the JID and digit sequences", !log.includes(ACK_CHAT) && !/\d{6,}/.test(log));
  ok("log omits both message IDs", !log.includes(msg.key.id) && !log.includes(outboundId));
  ok("log omits the outbound reaction text", !log.includes(PHASES.thinking));
  const retry = begin(sock, ACK_CHAT, msg, "thinking", c);
  await c.advance(1000);
  const handle = await retry;
  ok("the same target can be acquired again", handle);
  await terminal(end(handle), c);
}

section("A3: an outbound wrapper refusal yields no handle");
{
  const sock = socket();
  sock.sendMessage = async () => ({ key: null, refused: true });
  const handle = await begin(sock, ACK_CHAT, message(ACK_CHAT), "thinking", clock());
  equal("refused first send returns null", handle, null);
}

section("A3: Baileys server updates distinguish rejection from local acceptance");
{
  const c = clock();
  const sock = socket();
  const first = await begin(sock, ACK_CHAT, message(ACK_CHAT), "thinking", c);
  const rejectedId = sock.sent.at(-1)?.options.messageId;
  const second = await begin(sock, ACK_CHAT, message(ACK_CHAT), "thinking", c);
  const acceptedId = sock.sent.at(-1)?.options.messageId;
  ok("the two writes return handles before server updates", first && second);
  const error = ack(rejectedId, WAMessageStatus.ERROR, "479");
  const originalWarn = logger.warn;
  const warnings = [];
  logger.warn = (...args) => warnings.push(args);
  try {
    observeUpdates(null);
    observeUpdates([...Array(100).fill(null), error]);
    observeUpdates([{ ...error, key: { ...error.key, fromMe: false } }]);
    equal("entries past 100 and inbound updates are ignored", warnings.length, 0);
    observeUpdates([error, error, ack(acceptedId, WAMessageStatus.SERVER_ACK)]);
    observeUpdates([ack(acceptedId, WAMessageStatus.ERROR, "479")]);
  } finally {
    logger.warn = originalWarn;
  }
  equal("only the first rejection is logged", warnings.length, 1);
  equal(
    "the warning has a reason, the set action and the server code",
    JSON.stringify(warnings[0]?.[0]),
    JSON.stringify({ reason: "server_rejected", action: "set", code: "479" }),
  );
  ok("the rejection does not mutate the returned handle", !Object.hasOwn(first ?? {}, "serverRejected"));
  await terminal(end(first), c);
  await terminal(end(second), c);
}

section("A3: the rejection code is validated and accepted IDs expire");
{
  const c = clock();
  const sock = socket();
  const first = await begin(sock, ACK_CHAT, message(ACK_CHAT), "thinking", c);
  const expiredId = sock.sent.at(-1)?.options.messageId;
  await c.advance(120000);
  const second = await begin(sock, ACK_CHAT, message(ACK_CHAT), "thinking", c);
  const currentId = sock.sent.at(-1)?.options.messageId;
  const originalWarn = logger.warn;
  const warnings = [];
  logger.warn = (...args) => warnings.push(args);
  try {
    observeUpdates([
      ack(expiredId, WAMessageStatus.ERROR, "479"),
      ack(currentId, WAMessageStatus.ERROR, ACK_CHAT),
    ]);
  } finally {
    logger.warn = originalWarn;
  }
  equal(
    "only the current ID is logged and the warning omits the invalid code",
    JSON.stringify(warnings.map(([fields]) => fields)),
    JSON.stringify([{ reason: "server_rejected", action: "set" }]),
  );
  await terminal(end(first), c);
  await terminal(end(second), c);
}

section("A3: a send accepted after an account change drops acknowledgement tracking and skips reset");
{
  const c = clock();
  const sock = socket();
  const { promise: started, resolve: markStarted } = Promise.withResolvers();
  const { promise: sent, resolve: accept } = Promise.withResolvers();
  sock.sendMessage = (_jid, _content, options) => {
    markStarted(options?.messageId);
    return sent;
  };
  const originalReset = store.resetReactionSlots;
  const originalDebug = logger.debug;
  const originalWarn = logger.warn;
  const resets = [];
  const diagnostics = [];
  const warnings = [];
  store.resetReactionSlots = (keys) => resets.push(keys);
  logger.debug = (fields) => diagnostics.push(fields);
  logger.warn = (fields) => warnings.push(fields);
  let handle;
  try {
    const pending = begin(sock, ACK_CHAT, message(ACK_CHAT), "thinking", c);
    const error = ack(await started, WAMessageStatus.ERROR, "479");
    store.advanceAccountEpoch();
    accept({ key: error.key });
    handle = await pending;
    ok("the send still returns an accepted handle", handle);
    equal("the send does not reset the slot in the new account", resets.length, 0);
    observeUpdates([error]);
    equal("the accepted ID is no longer tracked", warnings.length, 0);
    equal(
      "the stale diagnostic contains only its reason",
      JSON.stringify(diagnostics.find((fields) => fields?.reason === "stale_after_send")),
      JSON.stringify({ reason: "stale_after_send" }),
    );
  } finally {
    store.resetReactionSlots = originalReset;
    logger.debug = originalDebug;
    logger.warn = originalWarn;
    sock[Symbol.for("levix.socketLive")] = () => false;
    await end(handle);
  }
}

section("A3: an error after 120 seconds of pending relay fails the send and skips the slot reset");
{
  const c = clock();
  const sock = socket();
  const ev = makeEventBuffer({ debug() {}, trace() {}, warn() {} });
  sock.ev = ev;
  const dispose = setupEventListeners(sock);
  const send = sock.sendMessage;
  const originalReset = store.resetReactionSlots;
  const originalDebug = logger.debug;
  const originalWarn = logger.warn;
  const resets = [];
  const diagnostics = [];
  const warnings = [];
  store.resetReactionSlots = (keys) => resets.push(keys);
  logger.debug = (fields) => diagnostics.push(fields);
  logger.warn = (fields) => warnings.push(fields);
  sock.sendMessage = async function (jid, content, options) {
    const sent = await send.call(this, jid, content, options);
    await c.advance(120_001);
    const error = ack(sent.key.id, WAMessageStatus.ERROR, "479");
    ev.emit("messages.update", [error, error]);
    equal("the rejection was logged before sendMessage resolved", warnings.length, 1);
    return sent;
  };
  try {
    const handle = await begin(sock, ACK_CHAT, message(ACK_CHAT), "thinking", c);
    equal("the rejected first send returns no handle", handle, null);
    const id = sock.sent.at(-1)?.options.messageId;
    ok("send options carry a Baileys message ID", /^3EB0[0-9A-F]{18}$/.test(id ?? ""));
    ev.emit("messages.update", [ack(id, WAMessageStatus.ERROR, "479")]);
    equal(
      "the pre-registered ID is logged once",
      JSON.stringify(warnings),
      JSON.stringify([{ reason: "server_rejected", action: "set", code: "479" }]),
    );
    equal("the rejected send did not reset the slot", resets.length, 0);
    equal(
      "the skip diagnostic names the rejection and phase",
      JSON.stringify(diagnostics.find((fields) => fields?.reason === "server_rejected")),
      JSON.stringify({ reason: "server_rejected", phase: "thinking" }),
    );
    equal("ending the failed operation returns false", await terminal(end(handle), c), false);
    equal("the failed first send is followed by no clear", reactions(sock).length, 1);
  } finally {
    store.resetReactionSlots = originalReset;
    logger.debug = originalDebug;
    logger.warn = originalWarn;
    ev.emit("connection.update", { connection: "close" });
    dispose();
    ev.destroy();
  }
}

section("A3: a rejected later phase stops the pump and a rejected clear fails end");
{
  const c = clock();
  const sock = socket();
  const send = sock.sendMessage;
  sock.sendMessage = async function (jid, content, options) {
    const sent = await send.call(this, jid, content, options);
    if (content.react.text !== PHASES.thinking)
      observeUpdates([ack(sent.key.id, WAMessageStatus.ERROR, "479")]);
    return sent;
  };
  const handle = await begin(sock, ACK_CHAT, message(ACK_CHAT), "thinking", c);
  const update = request(handle, "searching");
  await c.advance(1000);
  equal("a rejected update returns false", await update, false);
  equal("the pump stopped after the rejection", handle?.running, null);
  equal("the rejected phase does not replace the installed phase", handle?.phase, "thinking");
  equal(
    "the pump sent only the two requested phases",
    reactions(sock).join(","),
    [PHASES.thinking, PHASES.searching].join(","),
  );
  const ending = end(handle);
  await c.advance(999);
  equal("a rejected attempt still counts toward the target gap", reactions(sock).length, 2);
  await c.advance(1);
  equal("end reports the rejected clear as false", await ending, false);
  equal("end attempted an empty reaction", reactions(sock).at(-1), "");
}

section("A3: the raw error is observed when Baileys folds it into an own upsert");
{
  const c = clock();
  const sock = socket();
  sock.ev = makeEventBuffer({ debug() {}, trace() {}, warn() {} });
  const { ev } = sock;
  const dispose = setupEventListeners(sock);
  const msg = message(ACK_CHAT);
  const upserts = [];
  const updates = [];
  ev.on("messages.upsert", ({ messages }) => upserts.push(...messages));
  ev.on("messages.update", (entries) => updates.push(...entries));
  ev.emit("connection.update", { connection: "open" });
  const handle = await begin(sock, ACK_CHAT, msg, "thinking", c);
  const error = ack(sock.sent.at(-1)?.options.messageId, WAMessageStatus.ERROR, "479");
  const originalWarn = logger.warn;
  const warnings = [];
  logger.warn = (fields) => warnings.push(fields);
  try {
    ev.buffer();
    ev.emit("messages.upsert", {
      type: "append",
      messages: [{
        key: error.key,
        message: { reactionMessage: { key: msg.key, text: PHASES.thinking } },
        messageTimestamp: Math.floor(c.now() / 1000),
        status: WAMessageStatus.PENDING,
      }],
    });
    ev.emit("messages.update", [error]);
    equal("the rejection is logged before Baileys flushes", JSON.stringify(warnings),
      JSON.stringify([{ reason: "server_rejected", action: "set", code: "479" }]));
    ev.flush();
    equal("Baileys folded the update into the own upsert", upserts[0]?.status, WAMessageStatus.ERROR);
    equal("the buffered listener saw no separate update", updates.length, 0);
    equal("the rejection was logged once", warnings.length, 1);
  } finally {
    logger.warn = originalWarn;
    ev.emit("connection.update", { connection: "close" });
    dispose();
    ev.destroy();
    await terminal(end(handle), c);
  }
}

section("A3: clearing a reaction sends empty text on the same target");
{
  const c = clock();
  const sock = socket();
  const msg = message(ACK_CHAT);
  const handle = await begin(sock, ACK_CHAT, msg, "thinking", c);
  const cleared = await terminal(end(handle), c);
  equal("the clear send is accepted", cleared, true);
  equal(
    "the same two target keys are used",
    JSON.stringify(sock.sent.map(({ content }) => content)),
    JSON.stringify([
      { react: { text: PHASES.thinking, key: msg.key } },
      { react: { text: "", key: msg.key } },
    ]),
  );
}

section("A3: status results use the same routing with or without a progress reaction");
equal("default reply route", settings.get("reply_route"), "same_chat");
equal("no reply route overrides configured", settings.get("reply_route_overrides"), "");
for (const [method, category] of [
  ["finish", "result"],
  ["fail", "error"],
]) {
  const complete = (status) =>
    method === "finish" ? status.finish("done") : status.fail(new Error("broken"));
  const c = clock();
  const sock = socket();
  const send = sock.sendMessage;
  const originalDebug = logger.debug;
  const debug = [];
  logger.debug = (...args) => debug.push(args);
  sock.sendMessage = async function (jid, content, options) {
    if (content.react) throw new Error("Transport closed");
    return send.call(this, jid, content, options);
  };
  try {
    const status = await createStatus(sock, ACK_CHAT, "starting", opts(c, message(ACK_CHAT)));
    equal(`${method}: no progress handle`, status.reaction, null);
    equal(
      `${method}: later progress is a no-op`,
      await status.update("more", { phase: "searching" }),
      false,
    );
    ok(`${method}: final output was delivered`, await complete(status));
  } finally {
    logger.debug = originalDebug;
  }
  equal(`${method}: only one normal message was sent`, sock.sent.length, 1);
  const final = sock.sent[0];
  equal(`${method}: default route delivers to the command chat`, final?.jid, ACK_CHAT);
  ok(`${method}: plain text`, final?.content.text && !final.content.edit && !final.content.react);
  if (method === "finish") equal("finish text", final?.content.text, "done");
  else ok("fail text", final?.content.text.includes("broken"));
  const fallback = debug.filter(
    ([message]) => message === "[status] initial progress reaction unavailable",
  );
  equal(
    `${method}: one fallback diagnostic with no chat data`,
    JSON.stringify(fallback),
    JSON.stringify([["[status] initial progress reaction unavailable"]]),
  );

  const successClock = clock();
  const successSock = socket();
  const status = await createStatus(
    successSock,
    ACK_CHAT,
    "starting",
    opts(successClock, message(ACK_CHAT)),
  );
  ok(`${method}: the comparison status started a reaction`, status.reaction);
  ok(
    `${method}: the comparison status delivered its final text`,
    await terminal(complete(status), successClock),
  );
  const success = successSock.sent.at(-1);
  equal(`${method}: comparison status category`, success?.options?.levix?.category, category);
  equal(
    `${method}: the failed start uses the same Levix routing metadata`,
    JSON.stringify(final?.options?.levix),
    JSON.stringify(success?.options?.levix),
  );
}

section("A3: a full pending acknowledgement table blocks a new phase");
{
  const c = clock();
  const sock = socket();
  const send = sock.sendMessage;
  const { promise: held, resolve: release } = Promise.withResolvers();
  sock.sendMessage = async function (jid, content, options) {
    const sent = await send.call(this, jid, content, options);
    return content.react.text === PHASES.thinking ? held : sent;
  };
  const pending = [];
  const originalDebug = logger.debug;
  const diagnostics = [];
  const thinkingSkipCount = () => diagnostics.filter(({ phase }) => phase === "thinking").length;
  logger.debug = (fields) => {
    if (fields?.reason === "ack_capacity") diagnostics.push(fields);
  };
  let probe;
  try {
    // Watchdogs release ownership after their deadline while relay stays pending.
    // Four waves fill the ack table without exceeding the live target limit.
    const waves = 4;
    const capacity = LIMITS.targets * waves;
    let skipsBeforeLastWave = 0;
    for (let wave = 0; wave < waves; wave++) {
      if (wave === waves - 1) skipsBeforeLastWave = thinkingSkipCount();
      for (let i = 0; i < LIMITS.targets; i++) {
        const chat = `${201222000000 + i}@s.whatsapp.net`;
        pending.push(begin(sock, chat, message(chat), "thinking", c));
      }
      await c.advance(LIMITS.watchdog + LIMITS.deadline);
    }
    const sentBeforeProbe = sock.sent.length;
    const thinkingSkips = thinkingSkipCount();
    equal("each fill attempt sent or hit ack capacity", sentBeforeProbe + thinkingSkips, capacity);
    ok(
      "the last wave hit ack capacity or filled the table exactly",
      thinkingSkips > skipsBeforeLastWave || sentBeforeProbe === capacity,
    );

    const diagnosticsBeforeProbe = diagnostics.length;
    probe = await begin(sock, ACK_CHAT, message(ACK_CHAT), "searching", c);
    equal("the new phase returned no handle", probe, null);
    equal("the new phase sent nothing", sock.sent.length, sentBeforeProbe);
    equal(
      "the probe adds exactly one acknowledgement capacity skip for searching",
      JSON.stringify(diagnostics.slice(diagnosticsBeforeProbe)),
      JSON.stringify([{ reason: "ack_capacity", phase: "searching" }]),
    );
  } finally {
    logger.debug = originalDebug;
    release({ refused: true });
    await Promise.all(pending);
    if (probe) await terminal(end(probe), c);
  }
}

finish();
