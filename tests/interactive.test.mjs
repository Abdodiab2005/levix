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

const { buildInteractive, register, read, clear, LIMITS, MAX_PENDING } = interactive;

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

section("only one module writes interactive content");

const WRITES =
  /\b(interactive|replyButtons|interactiveMessage|buttonsMessage|listMessage|templateMessage)["']?\s*:(?!:)|\bnativeFlow/;
const offenders = readdirSync(join(ROOT, "src"), { recursive: true })
  .filter((name) => /\.(c|m)?js$/.test(name))
  .map((name) =>
    relative(ROOT, join(ROOT, "src", name))
      .split(sep)
      .join("/"),
  )
  .filter((name) => name !== "src/messaging/interactive.cjs")
  .filter((name) => WRITES.test(readFileSync(join(ROOT, name), "utf8")));
equal("no other writer under src", offenders.join(", "), "");
ok(
  "the pattern matches the builder itself",
  WRITES.test(readFileSync(join(ROOT, "src/messaging/interactive.cjs"), "utf8")),
);

finish();
