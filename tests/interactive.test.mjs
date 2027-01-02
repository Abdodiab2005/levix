import { readdirSync, readFileSync } from "node:fs";
import { join, relative, sep } from "node:path";
import {
  equal,
  finish,
  require as harnessRequire,
  ok,
  ROOT,
  section,
  throws,
  useTempDataDir,
} from "./harness.mjs";

// The shared interactive builder and reader. Fake messages only: nothing here
// connects or sends.

useTempDataDir("levix-interactive");
const interactive = harnessRequire("./src/messaging/interactive.cjs");
const store = harnessRequire("./src/db/store.cjs");
const { primePermissions } = harnessRequire("./src/utils/permissions.cjs");
await primePermissions();

const { buildInteractive, sendInteractive, register, read, clear, LIMITS, MAX_PENDING } =
  interactive;
const groupMetadataCache = harnessRequire("./src/utils/groupMetadataCache.cjs");
const { withOutboundSavers } = await import("../src/core/socket.js");
const { timing: sendTiming } = await import("../src/utils/sendBotMessage.esm.js");

const CHAT = "120363000000000000@g.us";
const OTHER_CHAT = "120363999999999999@g.us";
const ALICE = "201000000001@s.whatsapp.net";
const BOB = "201000000002@s.whatsapp.net";

const typed = (text, contextInfo) => ({
  message: contextInfo ? { extendedTextMessage: { text, contextInfo } } : { conversation: text },
});
const nativeTap = (id, contextInfo) => ({
  message: {
    interactiveResponseMessage: {
      nativeFlowResponseMessage: { name: "quick_reply", paramsJson: JSON.stringify({ id }) },
      contextInfo,
    },
  },
});
const listTap = (id) => ({
  message: { listResponseMessage: { singleSelectReply: { selectedRowId: id } } },
});
const buttonTap = (id) => ({
  message: { buttonsResponseMessage: { selectedButtonId: id } },
});
const templateTap = (id) => ({
  message: { templateButtonReplyMessage: { selectedId: id } },
});

const buttonsOf = (built) => built.content.interactive.nativeFlow.buttons;
const idsOf = (built) =>
  buttonsOf(built)[0].type === "single_select"
    ? buttonsOf(built)[0].sections[0].rows.map((row) => row.id)
    : buttonsOf(built).map((button) => button.id);

const confirm = (extra) =>
  buildInteractive({
    type: "confirm",
    body: "Delete the data?",
    confirmLabel: "Delete",
    cancelLabel: "Keep",
    ...extra,
  });
const select = (count = 3) =>
  buildInteractive({
    type: "select",
    body: "Pick one",
    title: "Open list",
    options: Array.from({ length: count }, (_, i) => ({ label: `Task ${i + 1}` })),
  });

const wait = (built, extra) =>
  register(built, {
    actor: ALICE,
    chat: CHAT,
    actions: idsOf(built).map((_, i) => ({ choice: i })),
    ttlMs: 60_000,
    accountEpoch: store.accountEpoch(),
    now: 1000,
    ...extra,
  });
const from = (extra) => ({ actor: ALICE, chat: CHAT, now: 2000, ...extra });
const reasonOf = (result) => (result.ok ? `ok:${result.action.choice}` : result.reason);

section("confirm");

let built = confirm({ footer: "Cannot be undone" });
equal(
  "body numbers the choices",
  built.content.interactive.body,
  "Delete the data?\n\n1. Delete\n2. Keep",
);
equal("footer is on the message", built.content.interactive.footer, "Cannot be undone");
equal(
  "text keeps the footer",
  built.text,
  "Delete the data?\n\n1. Delete\n2. Keep\n\nCannot be undone",
);
equal(
  "two quick replies",
  buttonsOf(built)
    .map((b) => b.type)
    .join(),
  "quick_reply,quick_reply",
);
const [yes, no] = idsOf(built);
ok("ids are random and distinct", yes !== no && /^lvx_[0-9a-f]{32}$/.test(yes));
ok("a second build has other ids", idsOf(confirm())[0] !== yes);
equal("the message has content and text only", Object.keys(built).sort().join(), "content,text");

section("select");

built = buildInteractive({
  type: "select",
  body: "Pick one",
  title: "Open list",
  options: [{ label: "Milk", description: "2 litres" }, { label: "Bread" }],
});
equal(
  "body numbers the options",
  built.content.interactive.body,
  "Pick one\n\n1. Milk (2 litres)\n2. Bread",
);
equal("one single_select", buttonsOf(built)[0].type, "single_select");
equal("rows carry ids", idsOf(built).length, 2);

section("buttons");

built = buildInteractive({
  type: "buttons",
  body: "Choose",
  buttons: [
    { kind: "reply", label: "Yes" },
    { kind: "reply", label: "No" },
  ],
});
equal("reply fallback is numbered", built.text, "Choose\n\n1. Yes\n2. No");

built = buildInteractive({
  type: "buttons",
  body: "Contact",
  buttons: [
    { kind: "url", label: "Site", url: "https://example.com/a" },
    { kind: "call", label: "Call", phone: "+201000000000" },
    { kind: "copy", label: "Copy", code: "ABC123" },
  ],
});
equal(
  "link, number and code are readable without buttons",
  built.text,
  "Contact\n\nSite: https://example.com/a\nCall: +201000000000\nCopy: ABC123",
);
equal(
  "action button types",
  buttonsOf(built)
    .map((b) => b.type)
    .join(),
  "cta_url,cta_call,cta_copy",
);
throws("action buttons have nothing to register", () => wait(built, { actions: [1, 2, 3] }));

built = buildInteractive({
  type: "buttons",
  body: "Your code: *123456*.",
  buttons: [{ kind: "copy", label: "Copy code", code: "123456" }],
});
equal("a value the body shows is not repeated", built.text, "Your code: *123456*.");

const { generateWAMessageContent } = await import("@whiskeysockets/baileys");
for (const [label, sample, names] of [
  ["confirm", confirm(), "quick_reply,quick_reply"],
  ["select", select(), "single_select"],
]) {
  const wire = await generateWAMessageContent(sample.content, {});
  equal(
    `Baileys builds ${label}`,
    wire.interactiveMessage.nativeFlowMessage.buttons.map((b) => b.name).join(),
    names,
  );
}

section("limits and refused input");

const reply = (label) => ({ kind: "reply", label });
const buttons = (list, extra) =>
  buildInteractive({ type: "buttons", body: "b", buttons: list, ...extra });
const link = (url) => buttons([{ kind: "url", label: "Go", url }]);

throws("unknown type", () => buildInteractive({ type: "poll", body: "b" }));
throws("prototype name as type", () => buildInteractive({ type: "constructor", body: "b" }));
throws("unknown request field", () => confirm({ messageParamsJson: "{}" }));
throws("unknown button field", () => buttons([{ kind: "reply", label: "a", id: "mine" }]));
throws("unknown button kind", () => buttons([{ kind: "send_location", label: "a" }]));
throws("empty body", () => confirm({ body: " " }));
throws("body over the limit", () => confirm({ body: "x".repeat(LIMITS.body) }));
throws("footer over the limit", () => confirm({ footer: "x".repeat(LIMITS.footer + 1) }));
throws("button label over 20", () => confirm({ confirmLabel: "x".repeat(21) }));
throws("label with a newline", () => confirm({ confirmLabel: "a\n3. b" }));
throws("repeated labels", () => confirm({ cancelLabel: "Delete" }));
throws("no buttons", () => buttons([]));
throws("four reply buttons", () => buttons(["a", "b", "c", "d"].map(reply)));
throws("reply and link together", () =>
  buttons([reply("a"), { kind: "url", label: "Go", url: "https://example.com" }]),
);
throws("no options", () => select(0));
throws("eleven options", () => select(11));
ok("ten options are allowed", idsOf(select(10)).length === 10);
throws("row title over 24", () =>
  buildInteractive({
    type: "select",
    body: "b",
    title: "t",
    options: [{ label: "x".repeat(25) }],
  }),
);
throws("row description over 72", () =>
  buildInteractive({
    type: "select",
    body: "b",
    title: "t",
    options: [{ label: "x", description: "y".repeat(73) }],
  }),
);
for (const url of [
  "javascript:alert(1)",
  "file:///etc/passwd",
  "whatsapp://send?text=hi",
  "https://user:pass@example.com",
  "https://example.com/a b",
  "example.com",
]) {
  throws(`refused link ${url}`, () => link(url));
}
throws("phone with letters", () => buttons([{ kind: "call", label: "Call", phone: "12ab" }]));

section("a tap in any reply shape");

for (const [label, tap] of [
  ["native flow", nativeTap],
  ["list", listTap],
  ["buttons response", buttonTap],
  ["template", templateTap],
]) {
  clear();
  built = select();
  const id = idsOf(built)[1];
  equal(`${label}: registered`, wait(built), true);
  equal(`${label}: returns the action`, reasonOf(read(tap(id), from())), "ok:1");
  equal(`${label}: replay is refused`, reasonOf(read(tap(id), from())), "unknown");
  equal(`${label}: the number is used up too`, reasonOf(read(typed("1"), from())), "no_pending");
}

section("a typed number");

clear();
equal("no request, no match", reasonOf(read(typed("1"), from())), "no_pending");
equal("ordinary text is not a reply", reasonOf(read(typed("1 more"), from())), "not_a_reply");
built = select();
wait(built);
throws("one message registers once", () => wait(built));
equal(
  "a caption is not a reply",
  reasonOf(read({ message: { imageMessage: { caption: "1" } } }, from())),
  "not_a_reply",
);
equal("out of range", reasonOf(read(typed("4"), from())), "invalid_choice");
equal("zero", reasonOf(read(typed("0"), from())), "invalid_choice");
equal("Arabic digits", reasonOf(read(typed("٢"), from())), "ok:1");
equal("one time", reasonOf(read(typed("2"), from())), "no_pending");

section("actor, chat, expiry");

clear();
built = confirm();
let [first] = idsOf(built);
wait(built);
equal("wrong actor, tap", reasonOf(read(nativeTap(first), from({ actor: BOB }))), "wrong_actor");
equal("wrong actor, number", reasonOf(read(typed("1"), from({ actor: BOB }))), "no_pending");
equal("no actor", reasonOf(read(nativeTap(first), from({ actor: [] }))), "wrong_actor");
equal(
  "wrong chat, tap",
  reasonOf(read(nativeTap(first), from({ chat: OTHER_CHAT }))),
  "wrong_chat",
);
equal("wrong chat, number", reasonOf(read(typed("1"), from({ chat: OTHER_CHAT }))), "no_pending");
equal(
  "a device suffix is the same person",
  reasonOf(read(nativeTap(first), from({ actor: ["201000000001:7@s.whatsapp.net"] }))),
  "ok:0",
);

built = confirm();
[first] = idsOf(built);
wait(built);
equal("expired tap", reasonOf(read(nativeTap(first), from({ now: 61_000 }))), "expired");
equal("and gone", reasonOf(read(nativeTap(first), from())), "unknown");
wait(confirm());
equal("expired number", reasonOf(read(typed("1"), from({ now: 61_000 }))), "expired");

section("a verified PN/LID mapping");

clear();
store.storeLidPnMapping("999000111@lid", ALICE);
built = confirm();
wait(built);
equal(
  "the mapped LID answers",
  reasonOf(read(typed("1"), from({ actor: "999000111@lid" }))),
  "ok:0",
);

section("forwarded replies");

clear();
built = confirm();
[first] = idsOf(built);
wait(built);
const forwarded = { isForwarded: true, forwardingScore: 1 };
equal("forwarded number", reasonOf(read(typed("1", forwarded), from())), "forwarded");
equal("forwarded tap", reasonOf(read(nativeTap(first, forwarded), from())), "forwarded");
equal(
  "an id forwarded to another chat",
  reasonOf(read(nativeTap(first), from({ chat: OTHER_CHAT, actor: BOB }))),
  "wrong_chat",
);
equal("the request survives refusals", reasonOf(read(nativeTap(first), from())), "ok:0");
equal("an id Core never made", reasonOf(read(nativeTap("confirm"), from())), "unknown");

section("the newest request owns the typed number");

clear();
const older = confirm();
const newer = select();
const [olderId] = idsOf(older);
wait(older);
wait(newer);
equal("the number goes to the newest", reasonOf(read(typed("3"), from())), "ok:2");
equal("never falls back to an older one", reasonOf(read(typed("1"), from())), "no_pending");
equal("the older one still takes a tap", reasonOf(read(nativeTap(olderId), from())), "ok:0");

section("bounds and account changes");

clear();
built = confirm();
[first] = idsOf(built);
wait(built);
for (let i = 0; i < MAX_PENDING; i++) {
  wait(confirm(), { actor: `20100${String(i).padStart(7, "0")}@s.whatsapp.net` });
}
equal("the oldest is evicted", reasonOf(read(nativeTap(first), from())), "unknown");

clear();
wait(confirm());
clear();
equal("clear drops everything", reasonOf(read(typed("1"), from())), "no_pending");

const epoch = store.accountEpoch();
wait(confirm());
store.advanceAccountEpoch();
equal("a new account finds nothing", reasonOf(read(typed("1"), from())), "no_pending");
equal("stale work cannot register", wait(confirm(), { accountEpoch: epoch }), false);

built = confirm();
throws("actions must match the choices", () => wait(built, { actions: [1] }));
throws("actions are data", () => wait(built, { actions: [() => {}, null] }));
throws("ttl is bounded", () => wait(built, { ttlMs: Number.POSITIVE_INFINITY }));

ok(
  "unlink clears pending requests",
  readFileSync(join(ROOT, "src/core/session.js"), "utf8").includes(
    'require("../messaging/interactive.cjs").clear()',
  ),
);

section("the password reset copy button is unchanged");

const reset = harnessRequire("./src/panel/password-reset.cjs");
const { withLang, t } = harnessRequire("./src/utils/i18n.cjs");
const brand = harnessRequire("./src/config/brand.cjs");
const sent = [];
reset.setSession({
  socket: {
    user: { id: ALICE },
    async sendMessage(_jid, content) {
      sent.push(content);
      return { key: { id: "fake" } };
    },
  },
});
for (const [lang, peer, now] of [
  ["en", "10.0.0.1", 1_000],
  ["ar", "10.0.0.2", 100_000_000],
]) {
  sent.length = 0;
  reset._resetForTests();
  await reset.requestResetCode(peer, { lang, now });
  const code = sent[0]?.interactive.nativeFlow.buttons[0].code;
  const expected = withLang(lang, () => ({
    interactive: {
      body: t("bot.core.passwordReset.codeMessage", { brandName: brand.name, code }),
      nativeFlow: {
        buttons: [{ type: "cta_copy", text: t("bot.core.passwordReset.copyButton"), code }],
      },
    },
  }));
  equal(`${lang}: same content as before`, JSON.stringify(sent[0]), JSON.stringify(expected));
}

section("sendInteractive: recipient table");

async function rejects(label, fn) {
  try {
    await fn();
    ok(label, false, "expected rejection, but it resolved");
    return null;
  } catch (error) {
    ok(label, true);
    return error;
  }
}

const BOT = "201000000099@s.whatsapp.net";
const OPEN_GROUP = "120363111111111111@g.us";
const ADMIN_GROUP = "120363222222222222@g.us";
const COMMUNITY_GROUP = "120363333333333333@g.us";
const UNKNOWN_GROUP = "120363444444444444@g.us";
const CHANNEL = "120363555555555555@newsletter";

const confirmReq = () => ({
  type: "confirm",
  body: "Delete the data?",
  confirmLabel: "Delete",
  cancelLabel: "Keep",
});
const selectReq = () => ({
  type: "select",
  body: "Pick one",
  title: "Open list",
  options: [{ label: "Task 1" }, { label: "Task 2" }],
});
const copyReq = () => ({
  type: "buttons",
  body: "Your code: *123456*.",
  buttons: [{ kind: "copy", label: "Copy code", code: "123456" }],
});

function makeFakeSock({ onSend, metadata = {}, user = { id: BOT } } = {}) {
  const calls = [];
  const sock = {
    user,
    async sendPresenceUpdate() {},
    async groupMetadata(jid) {
      return Object.hasOwn(metadata, jid) ? metadata[jid] : null;
    },
    async sendMessage(jid, content, opts) {
      calls.push({ jid, content, opts });
      if (onSend) return onSend(jid, content, opts, calls.length);
      return { key: { id: `fake-${calls.length}`, remoteJid: jid, fromMe: true } };
    },
  };
  return { sock, calls };
}

{
  clear();
  groupMetadataCache.flushAll();

  // Person (@s.whatsapp.net, device suffix, @lid): interactive for both action & reply.
  const { sock, calls } = makeFakeSock();
  let res = await sendInteractive(sock, `${ALICE.split("@")[0]}:4@s.whatsapp.net`, copyReq(), {
    typing: false,
    delayMs: 0,
  });
  equal("person action: ok", res.ok, true);
  equal("person action: interactive mode", res.mode, "interactive");
  equal("person action: not fallback", res.fallback, false);
  equal("person action: not registered", res.registered, false);
  equal("person action: normalized jid", calls.at(-1).jid, ALICE);
  equal(
    "person action: sent cta_copy",
    calls.at(-1).content.interactive.nativeFlow.buttons[0].type,
    "cta_copy",
  );

  res = await sendInteractive(sock, "999000222@lid", confirmReq(), {
    actor: "999000222@lid",
    actions: [{ choice: "yes" }, { choice: "no" }],
    ttlMs: 60_000,
    now: 1000,
    typing: false,
    delayMs: 0,
  });
  equal("person LID reply: ok", res.ok, true);
  equal("person LID reply: interactive", res.mode, "interactive");
  equal("person LID reply: registered", res.registered, true);
  equal(
    "person LID reply: read matches typed choice",
    read(typed("1"), { actor: "999000222@lid", chat: "999000222@lid", now: 2000 }).action?.choice,
    "yes",
  );

  // Explicit buttons: false on a person sends numbered text and still registers.
  res = await sendInteractive(sock, ALICE, confirmReq(), {
    buttons: false,
    actor: ALICE,
    actions: [{ choice: "del" }, { choice: "keep" }],
    ttlMs: 60_000,
    now: 1000,
    typing: false,
    delayMs: 0,
  });
  equal("person buttons:false -> text", res.mode, "text");
  equal("person buttons:false -> not fallback", res.fallback, false);
  equal(
    "person buttons:false -> sent text",
    calls.at(-1).content.text,
    "Delete the data?\n\n1. Delete\n2. Keep",
  );
  equal(
    "person buttons:false -> registered",
    read(typed("2"), { actor: ALICE, chat: ALICE, now: 2000 }).action?.choice,
    "keep",
  );
}

{
  // Open group: interactive for both action and reply.
  clear();
  groupMetadataCache.flushAll();
  const { sock, calls } = makeFakeSock({
    metadata: {
      [OPEN_GROUP]: {
        id: OPEN_GROUP,
        announce: false,
        participants: [
          { id: BOT, admin: null },
          { id: ALICE, admin: null },
        ],
      },
    },
  });
  let res = await sendInteractive(sock, OPEN_GROUP, copyReq(), { typing: false, delayMs: 0 });
  equal("open group action: ok", res.ok, true);
  equal("open group action: interactive", res.mode, "interactive");
  res = await sendInteractive(sock, OPEN_GROUP, selectReq(), {
    actor: ALICE,
    actions: [{ id: 1 }, { id: 2 }],
    ttlMs: 60_000,
    now: 1000,
    typing: false,
    delayMs: 0,
  });
  equal("open group reply: ok", res.ok, true);
  equal("open group reply: interactive", res.mode, "interactive");
  equal("open group reply: registered", res.registered, true);
  equal("open group sent two interactive messages", calls.length, 2);
  equal(
    "open group reply: read matches tap",
    read(nativeTap(calls[1].content.interactive.nativeFlow.buttons[0].sections[0].rows[1].id), {
      actor: ALICE,
      chat: OPEN_GROUP,
      now: 2000,
    }).action?.id,
    2,
  );
}

{
  // Admin-only group (announce: true and isCommunityAnnounce: true):
  // - action buttons refused (after a phone test = not allowed yet)
  // - reply buttons/lists refused when no actor, non-admin actor, or non-admin bot
  // - reply buttons/lists send numbered text when both bot and actor are admins
  clear();
  groupMetadataCache.flushAll();
  const adminRoster = {
    id: ADMIN_GROUP,
    announce: true,
    participants: [
      { id: BOT, admin: "admin" },
      { id: ALICE, admin: "admin" },
      { id: BOB, admin: null },
    ],
  };
  const { sock, calls } = makeFakeSock({
    metadata: {
      [ADMIN_GROUP]: adminRoster,
      [COMMUNITY_GROUP]: {
        id: COMMUNITY_GROUP,
        announce: false,
        isCommunityAnnounce: true,
        participants: [
          { id: BOT, admin: "superadmin" },
          { id: ALICE, admin: "admin" },
        ],
      },
    },
  });

  let res = await sendInteractive(sock, ADMIN_GROUP, copyReq(), { typing: false, delayMs: 0 });
  equal("admin-only action: refused", res.ok, false);
  equal("admin-only action: reason", res.reason, "admin_only_group");
  equal("admin-only action: nothing sent", calls.length, 0);

  res = await sendInteractive(sock, ADMIN_GROUP, confirmReq(), { typing: false, delayMs: 0 });
  equal("admin-only reply without actor: refused", res.reason, "admin_only_group");

  res = await sendInteractive(sock, ADMIN_GROUP, confirmReq(), {
    actor: BOB,
    actions: [1, 2],
    ttlMs: 60_000,
    now: 1000,
    typing: false,
    delayMs: 0,
  });
  equal("admin-only reply for non-admin actor: refused", res.reason, "admin_only_group");
  equal("admin-only non-admin: nothing sent", calls.length, 0);
  equal(
    "admin-only non-admin: nothing registered",
    read(typed("1"), { actor: BOB, chat: ADMIN_GROUP, now: 2000 }).reason,
    "no_pending",
  );

  // Bot is not admin in the admin-only group -> refused even for admin actor.
  groupMetadataCache.flushAll();
  const nonAdminBot = makeFakeSock({
    metadata: {
      [ADMIN_GROUP]: {
        id: ADMIN_GROUP,
        announce: true,
        participants: [
          { id: BOT, admin: null },
          { id: ALICE, admin: "admin" },
        ],
      },
    },
  });
  res = await sendInteractive(nonAdminBot.sock, ADMIN_GROUP, confirmReq(), {
    actor: ALICE,
    actions: [1, 2],
    ttlMs: 60_000,
    typing: false,
    delayMs: 0,
  });
  equal("admin-only non-admin bot: refused", res.reason, "admin_only_group");
  equal("admin-only non-admin bot: nothing sent", nonAdminBot.calls.length, 0);

  // Both bot and actor are admins -> sends numbered text and registers.
  groupMetadataCache.flushAll();
  res = await sendInteractive(sock, ADMIN_GROUP, confirmReq(), {
    actor: ALICE,
    actions: [{ op: "delete" }, { op: "keep" }],
    ttlMs: 60_000,
    now: 1000,
    typing: false,
    delayMs: 0,
  });
  equal("admin-only reply for admin actor: ok", res.ok, true);
  equal("admin-only reply for admin actor: text mode", res.mode, "text");
  equal("admin-only reply for admin actor: not fallback", res.fallback, false);
  equal("admin-only reply for admin actor: registered", res.registered, true);
  equal(
    "admin-only sent numbered text",
    calls.at(-1).content.text,
    "Delete the data?\n\n1. Delete\n2. Keep",
  );
  equal(
    "admin-only numbered reply works",
    read(typed("1"), { actor: ALICE, chat: ADMIN_GROUP, now: 2000 }).action?.op,
    "delete",
  );

  // Community announce group behaves as admin-only even when announce is false.
  res = await sendInteractive(sock, COMMUNITY_GROUP, copyReq(), { typing: false, delayMs: 0 });
  equal("community announce action: refused", res.reason, "admin_only_group");
  res = await sendInteractive(sock, COMMUNITY_GROUP, selectReq(), {
    actor: ALICE,
    actions: ["a", "b"],
    ttlMs: 60_000,
    now: 1000,
    typing: false,
    delayMs: 0,
  });
  equal("community announce reply for admin: text mode", res.mode, "text");
  equal(
    "community announce numbered reply works",
    read(typed("2"), { actor: ALICE, chat: COMMUNITY_GROUP, now: 2000 }).action,
    "b",
  );
}

{
  // Group with missing/unknown metadata fails closed.
  clear();
  groupMetadataCache.flushAll();
  const { sock, calls } = makeFakeSock({
    metadata: { [UNKNOWN_GROUP]: { id: UNKNOWN_GROUP, participants: [] } },
  });
  let res = await sendInteractive(sock, UNKNOWN_GROUP, confirmReq(), { typing: false, delayMs: 0 });
  equal("group without announce flag: refused", res.reason, "group_metadata_unavailable");
  res = await sendInteractive(sock, "120363999999999998@g.us", confirmReq(), {
    typing: false,
    delayMs: 0,
  });
  equal("group without metadata: refused", res.reason, "group_metadata_unavailable");
  equal("unknown groups sent nothing", calls.length, 0);
}

{
  // Channel (@newsletter) and Status (status@broadcast / @broadcast) and invalid JIDs: refused.
  clear();
  const { sock, calls } = makeFakeSock();
  equal(
    "channel action: refused",
    (await sendInteractive(sock, CHANNEL, copyReq(), { typing: false, delayMs: 0 })).reason,
    "channel_unsupported",
  );
  equal(
    "channel reply: refused",
    (
      await sendInteractive(sock, CHANNEL, confirmReq(), {
        actor: ALICE,
        actions: [1, 2],
        ttlMs: 60_000,
        typing: false,
        delayMs: 0,
      })
    ).reason,
    "channel_unsupported",
  );
  equal(
    "status action: refused",
    (await sendInteractive(sock, "status@broadcast", copyReq(), { typing: false, delayMs: 0 }))
      .reason,
    "status_unsupported",
  );
  equal(
    "status reply (case-insensitive): refused",
    (await sendInteractive(sock, "STATUS@BROADCAST", confirmReq(), { typing: false, delayMs: 0 }))
      .reason,
    "status_unsupported",
  );
  equal(
    "other broadcast: refused",
    (await sendInteractive(sock, "12345@broadcast", copyReq(), { typing: false, delayMs: 0 }))
      .reason,
    "unsupported_recipient",
  );
  equal(
    "invalid jid: refused",
    (await sendInteractive(sock, "not-a-jid", copyReq(), { typing: false, delayMs: 0 })).reason,
    "invalid_recipient",
  );
  equal(
    "missing socket: refused",
    (await sendInteractive(null, ALICE, copyReq(), { typing: false, delayMs: 0 })).reason,
    "no_socket",
  );
  equal("none of the refused recipients sent anything", calls.length, 0);
}

section("sendInteractive: pre-delivery fallback and no double send");

{
  // Baileys 400 / INTERACTIVE_UNSUPPORTED / beforeDelivery falls back ONCE to text and registers.
  for (const [label, makeErr] of [
    [
      "Boom 400",
      () => Object.assign(new Error("bad interactive"), { output: { statusCode: 400 } }),
    ],
    ["status 501", () => Object.assign(new Error("not implemented"), { statusCode: 501 })],
    [
      "INTERACTIVE_UNSUPPORTED",
      () => Object.assign(new Error("no"), { code: "INTERACTIVE_UNSUPPORTED" }),
    ],
    ["beforeDelivery flag", () => Object.assign(new Error("pre-relay"), { beforeDelivery: true })],
  ]) {
    clear();
    const { sock, calls } = makeFakeSock({
      onSend(_jid, content) {
        if (content.interactive) throw makeErr();
        return { key: { id: "fallback-ok", remoteJid: ALICE, fromMe: true } };
      },
    });
    const res = await sendInteractive(sock, ALICE, confirmReq(), {
      actor: ALICE,
      actions: [{ k: "yes" }, { k: "no" }],
      ttlMs: 60_000,
      now: 1000,
      typing: false,
      delayMs: 0,
    });
    equal(`${label}: succeeded via fallback`, res.ok, true);
    equal(`${label}: mode is text`, res.mode, "text");
    equal(`${label}: fallback flag is true`, res.fallback, true);
    equal(`${label}: registered`, res.registered, true);
    equal(`${label}: sent interactive then text once`, calls.length, 2);
    ok(`${label}: first attempt was interactive`, Boolean(calls[0].content.interactive));
    equal(
      `${label}: second attempt was numbered text`,
      calls[1].content.text,
      "Delete the data?\n\n1. Delete\n2. Keep",
    );
    equal(
      `${label}: typed number matches registered action`,
      read(typed("2"), { actor: ALICE, chat: ALICE, now: 2000 }).action?.k,
      "no",
    );
  }

  // Fallback fails too: stops after 2 attempts (never loops), registers nothing.
  clear();
  const { sock: doubleFailSock, calls: doubleFailCalls } = makeFakeSock({
    onSend() {
      throw Object.assign(new Error("rejected"), { output: { statusCode: 400 } });
    },
  });
  await rejects("fallback failure propagates without a third send", () =>
    sendInteractive(doubleFailSock, ALICE, confirmReq(), {
      actor: ALICE,
      actions: [1, 2],
      ttlMs: 60_000,
      now: 1000,
      typing: false,
      delayMs: 0,
    }),
  );
  equal("fallback failure attempted at most once", doubleFailCalls.length, 2);
  equal(
    "fallback failure registers nothing",
    read(typed("1"), { actor: ALICE, chat: ALICE, now: 2000 }).reason,
    "no_pending",
  );

  // Ambiguous / post-dispatch errors NEVER fall back (no double send) and never register.
  for (const [label, makeErr] of [
    ["network error", () => new Error("Connection Closed")],
    ["timeout 408", () => Object.assign(new Error("Timed Out"), { output: { statusCode: 408 } })],
    ["server 500", () => Object.assign(new Error("Server Error"), { statusCode: 500 })],
    ["fetch TypeError", () => new TypeError("fetch failed")],
    [
      "mayHaveSent flag",
      () => Object.assign(new Error("uncertain"), { beforeDelivery: true, mayHaveSent: true }),
    ],
  ]) {
    clear();
    const { sock, calls } = makeFakeSock({
      onSend() {
        throw makeErr();
      },
    });
    await rejects(`${label}: propagates without fallback`, () =>
      sendInteractive(sock, ALICE, confirmReq(), {
        actor: ALICE,
        actions: [1, 2],
        ttlMs: 60_000,
        now: 1000,
        typing: false,
        delayMs: 0,
      }),
    );
    equal(`${label}: sent only once (no double send)`, calls.length, 1);
    equal(
      `${label}: nothing registered`,
      read(typed("1"), { actor: ALICE, chat: ALICE, now: 2000 }).reason,
      "no_pending",
    );
  }

  // Refused send ({ key: null, refused: true }) neither falls back nor registers.
  clear();
  const { sock: refusedSock, calls: refusedCalls } = makeFakeSock({
    onSend() {
      return { key: null, refused: true };
    },
  });
  const refusedRes = await sendInteractive(refusedSock, ALICE, confirmReq(), {
    actor: ALICE,
    actions: [1, 2],
    ttlMs: 60_000,
    now: 1000,
    typing: false,
    delayMs: 0,
  });
  equal("refused send returns ok:false", refusedRes.ok, false);
  equal("refused send reason", refusedRes.reason, "send_refused");
  equal("refused send did not retry", refusedCalls.length, 1);
  equal(
    "refused send registered nothing",
    read(typed("1"), { actor: ALICE, chat: ALICE, now: 2000 }).reason,
    "no_pending",
  );
}

section("sendInteractive: registration timing, signal, deliveryGuard, epoch, core/socket.js");

{
  // Invalid registration options fail BEFORE any send.
  clear();
  const { sock, calls } = makeFakeSock();
  await rejects("actions on action buttons fail before send", () =>
    sendInteractive(sock, ALICE, copyReq(), {
      actor: ALICE,
      actions: [1],
      ttlMs: 60_000,
      typing: false,
      delayMs: 0,
    }),
  );
  await rejects("non-cloneable actions fail before send", () =>
    sendInteractive(sock, ALICE, confirmReq(), {
      actor: ALICE,
      actions: [() => {}, null],
      ttlMs: 60_000,
      typing: false,
      delayMs: 0,
    }),
  );
  equal("invalid registration never touched socket", calls.length, 0);

  // Registration happens ONLY after sendMessage resolves, and uses cloned actions + explicit chat.
  let seenDuringSend = null;
  const actions = [{ tag: "original" }, { tag: "cancel" }];
  const { sock: timingSock } = makeFakeSock({
    onSend() {
      seenDuringSend = read(typed("1"), { actor: ALICE, chat: OTHER_CHAT, now: 2000 }).reason;
      actions[0].tag = "mutated";
      return { key: { id: "ok", remoteJid: ALICE, fromMe: true } };
    },
  });
  const res = await sendInteractive(timingSock, ALICE, confirmReq(), {
    actor: ALICE,
    chat: OTHER_CHAT,
    actions,
    ttlMs: 60_000,
    now: 1000,
    typing: false,
    delayMs: 0,
  });
  equal("nothing registered while send is still in flight", seenDuringSend, "no_pending");
  equal("registered after send resolved", res.registered, true);
  equal(
    "registered for explicit chat with cloned actions",
    read(typed("1"), { actor: ALICE, chat: OTHER_CHAT, now: 2000 }).action?.tag,
    "original",
  );
}

{
  // AbortSignal: pre-aborted and aborted mid-send never send twice or register.
  clear();
  const ac = new AbortController();
  ac.abort(new DOMException("cancelled", "AbortError"));
  const { sock, calls } = makeFakeSock();
  await rejects("pre-aborted signal rejects", () =>
    sendInteractive(sock, ALICE, confirmReq(), {
      signal: ac.signal,
      actor: ALICE,
      actions: [1, 2],
      ttlMs: 60_000,
      typing: false,
      delayMs: 0,
    }),
  );
  equal("pre-aborted sent nothing", calls.length, 0);

  const midAc = new AbortController();
  const { sock: midSock, calls: midCalls } = makeFakeSock({
    onSend() {
      midAc.abort(new DOMException("stopped", "AbortError"));
      throw Object.assign(new Error("aborted"), { output: { statusCode: 400 } });
    },
  });
  await rejects("aborted during send does not fall back", () =>
    sendInteractive(midSock, ALICE, confirmReq(), {
      signal: midAc.signal,
      actor: ALICE,
      actions: [1, 2],
      ttlMs: 60_000,
      typing: false,
      delayMs: 0,
    }),
  );
  equal("aborted mid-send made one attempt only", midCalls.length, 1);
  equal(
    "aborted mid-send registered nothing",
    read(typed("1"), { actor: ALICE, chat: ALICE, now: 2000 }).reason,
    "no_pending",
  );
}

{
  // deliveryGuard and core/socket.js withOutboundSavers integration:
  // - guard refusal never falls back (even with statusCode 400)
  // - withOutboundSavers runs deliveryGuard, strips internal options, sets linkPreview: null on text
  // - stale accountEpoch before send or during send is refused before original() runs
  clear();
  const rawCalls = [];
  const rawSock = {
    user: { id: BOT },
    async sendPresenceUpdate() {},
    async sendMessage(jid, content, opts) {
      rawCalls.push({ jid, content, opts });
      return {
        key: { id: "wire-1", remoteJid: jid, fromMe: true },
        message: { conversation: "x" },
      };
    },
  };
  const wrapped = withOutboundSavers(rawSock);

  let refreshed = 0;
  let asserted = 0;
  const refusingGuard = {
    async refresh() {
      refreshed += 1;
    },
    assert() {
      asserted += 1;
      throw Object.assign(new Error("blocked"), { statusCode: 400 });
    },
  };
  await rejects("deliveryGuard refusal propagates and never falls back", () =>
    sendInteractive(wrapped, ALICE, confirmReq(), {
      deliveryGuard: refusingGuard,
      actor: ALICE,
      actions: [1, 2],
      ttlMs: 60_000,
      typing: false,
      delayMs: 0,
    }),
  );
  equal("refusing guard refreshed", refreshed, 1);
  equal("refusing guard asserted", asserted, 1);
  equal("refusing guard prevented socket send", rawCalls.length, 0);

  // Passing guard through withOutboundSavers: internal options stripped, linkPreview: null on text.
  let okRefreshes = 0;
  let okAsserts = 0;
  const okGuard = {
    async refresh() {
      okRefreshes += 1;
    },
    assert() {
      okAsserts += 1;
    },
  };
  const okRes = await sendInteractive(wrapped, ALICE, copyReq(), {
    buttons: false,
    deliveryGuard: okGuard,
    levix: { sensitivity: "source" },
    typing: false,
    delayMs: 0,
  });
  equal("withOutboundSavers send succeeded", okRes.ok, true);
  ok("withOutboundSavers ran guard refresh and assert", okRefreshes >= 2 && okAsserts >= 2);
  equal(
    "wire options stripped deliveryGuard",
    Object.hasOwn(rawCalls[0].opts, "deliveryGuard"),
    false,
  );
  equal("wire options stripped signal", Object.hasOwn(rawCalls[0].opts, "signal"), false);
  equal("wire options stripped levix", Object.hasOwn(rawCalls[0].opts, "levix"), false);
  equal("text send kept linkPreview: null guard", rawCalls[0].content.linkPreview, null);

  // Stale accountEpoch before send: refused without calling socket.
  const oldEpoch = store.accountEpoch();
  store.advanceAccountEpoch();
  rawCalls.length = 0;
  const staleBefore = await sendInteractive(wrapped, ALICE, confirmReq(), {
    accountEpoch: oldEpoch,
    actor: ALICE,
    actions: [1, 2],
    ttlMs: 60_000,
    typing: false,
    delayMs: 0,
  });
  equal("stale accountEpoch before send refused", staleBefore.reason, "stale_account");
  equal("stale accountEpoch sent nothing", rawCalls.length, 0);

  // Account epoch changes during typing wait -> blocked by composedGuard in withOutboundSavers before original().
  const realSleep = sendTiming.sleep;
  const midEpoch = store.accountEpoch();
  sendTiming.sleep = async () => {
    store.advanceAccountEpoch();
  };
  try {
    const staleDuring = await sendInteractive(wrapped, ALICE, confirmReq(), {
      accountEpoch: midEpoch,
      actor: ALICE,
      actions: [1, 2],
      ttlMs: 60_000,
      typing: true,
      delayMs: 0,
    });
    equal("epoch change during send refused before wire", staleDuring.reason, "stale_account");
    equal("epoch change prevented wire send", rawCalls.length, 0);
  } finally {
    sendTiming.sleep = realSleep;
  }

  // Account epoch changes after wire send resolves -> not registered for the new account.
  const afterEpoch = store.accountEpoch();
  const { sock: afterSock } = makeFakeSock({
    onSend() {
      store.advanceAccountEpoch();
      return { key: { id: "late", remoteJid: ALICE, fromMe: true } };
    },
  });
  const afterRes = await sendInteractive(afterSock, ALICE, confirmReq(), {
    accountEpoch: afterEpoch,
    actor: ALICE,
    actions: [1, 2],
    ttlMs: 60_000,
    now: 1000,
    typing: false,
    delayMs: 0,
  });
  equal("epoch change after wire still returns sent", afterRes.ok, true);
  equal("epoch change after wire does not register", afterRes.registered, false);
  equal(
    "new account has no pending request",
    read(typed("1"), { actor: ALICE, chat: ALICE, now: 2000 }).reason,
    "no_pending",
  );
}

section("only one module writes or sends interactive content");

const WRITES =
  /\b(interactive|replyButtons|interactiveMessage|buttonsMessage|listMessage|templateMessage)["']?\s*:(?!:)|\bnativeFlow/;
const DIRECT_BUILD = /\bbuildInteractive\b/;
const srcFiles = readdirSync(join(ROOT, "src"), { recursive: true })
  .filter((name) => /\.(c|m)?js$/.test(name))
  .map((name) =>
    relative(ROOT, join(ROOT, "src", name))
      .split(sep)
      .join("/"),
  )
  .filter((name) => name !== "src/messaging/interactive.cjs");
const offenders = srcFiles.filter((name) => WRITES.test(readFileSync(join(ROOT, name), "utf8")));
const directSenders = srcFiles.filter((name) =>
  DIRECT_BUILD.test(readFileSync(join(ROOT, name), "utf8")),
);
equal("no other writer under src", offenders.join(", "), "");
equal(
  "no other module builds/sends buildInteractive content under src",
  directSenders.join(", "),
  "",
);
ok(
  "the write pattern matches the builder itself",
  WRITES.test(readFileSync(join(ROOT, "src/messaging/interactive.cjs"), "utf8")),
);
ok(
  "the guard catches sock.sendMessage(jid, buildInteractive(req).content)",
  DIRECT_BUILD.test("await sock.sendMessage(jid, buildInteractive(req).content);"),
);
ok(
  "the guard catches two-step built.content send",
  DIRECT_BUILD.test(
    "const built = buildInteractive(req);\nawait sock.sendMessage(jid, built.content);",
  ),
);

finish();
