// The only module that writes interactive WhatsApp content, and the only one
// that reads a choice back. See docs/plans/v6/CHANNELS-WORKFLOWS.md,
// "Interactive messages". A test fails when another module under src writes it.
//
// buildInteractive() is pure apart from making the reply ids. A message nobody
// registers (a schedule, a model's message) has ids that match nothing, so the
// choice arrives as an ordinary reply. register() binds the ids of one built
// message to an actor, a chat, an expiry and one action per choice. read()
// returns that action once. Nothing here sends or executes.
//
// Pending requests live in memory. A restart drops them.

const { randomBytes } = require("node:crypto");
const { accountEpoch } = require("../db/store.cjs");
const normalizeJid = require("../utils/normalizeJid.cjs");
const { sameUserSync } = require("../utils/permissions.cjs");
const { unwrapMessage, isForwarded } = require("../utils/messageContent.cjs");
const { convertNumerals } = require("../utils/numerals.cjs");

// WhatsApp's published limits for interactive messages.
const LIMITS = Object.freeze({
  body: 1024,
  listBody: 4096,
  footer: 60,
  buttonLabel: 20,
  rowTitle: 24,
  rowDescription: 72,
  buttons: 3,
  rows: 10,
  url: 2000,
  copyCode: 256,
});
const MAX_PENDING = 256;
const MAX_TTL_MS = 24 * 60 * 60 * 1000;

const REQUEST_KEYS = {
  confirm: ["type", "body", "footer", "confirmLabel", "cancelLabel"],
  select: ["type", "body", "footer", "title", "options"],
  buttons: ["type", "body", "footer", "buttons"],
};
const BUTTON_KEYS = {
  reply: ["kind", "label"],
  url: ["kind", "label", "url"],
  call: ["kind", "label", "phone"],
  copy: ["kind", "label", "code"],
};

/** built message -> its reply ids, in the order of the numbered choices */
const replyIds = new WeakMap();
/** pending requests, oldest first */
const pending = new Set();

// ---------------------------------------------------------------------------
// Builder
// ---------------------------------------------------------------------------

function invalid(what) {
  throw new TypeError(`interactive: invalid ${what}`);
}

function checkKeys(value, allowed, what) {
  if (!value || typeof value !== "object" || Array.isArray(value)) invalid(what);
  for (const key of Object.keys(value)) {
    if (!allowed.includes(key)) invalid(`${what} field "${key}"`);
  }
}

function checkText(value, max, what) {
  if (typeof value !== "string" || !value.trim() || value.length > max) invalid(what);
  return value;
}

// One line, so a label cannot add a fake numbered choice to the fallback.
function checkLine(value, max, what) {
  checkText(value, max, what);
  if (/[\r\n\u2028\u2029]/.test(value)) invalid(what);
  return value;
}

function checkList(value, max, what) {
  if (!Array.isArray(value) || value.length < 1 || value.length > max) invalid(`${what} count`);
  return value;
}

function checkUnique(labels, what) {
  if (new Set(labels).size !== labels.length) invalid(`${what}: labels repeat`);
}

function checkUrl(value) {
  checkLine(value, LIMITS.url, "url");
  if (/\s/.test(value) || !/^https?:\/\//i.test(value) || !URL.canParse(value)) invalid("url");
  const url = new URL(value);
  if (url.username || url.password) invalid("url");
  return value;
}

const newId = () => `lvx_${randomBytes(16).toString("hex")}`;

const numbered = (lines) => lines.map((line, index) => `${index + 1}. ${line}`);

// A link, number or code the body already shows is not repeated.
function showsValue(body, value) {
  return body
    .split(/\s+/)
    .some((word) => word.replace(/^[*_~`"'([]+|[*_~`"')\].,:;!?،؟]+$/g, "") === value);
}

function message(body, footer, buttons, maxBody) {
  checkText(body, maxBody, "body length");
  const interactive = {
    body,
    ...(footer === undefined ? {} : { footer }),
    nativeFlow: { buttons },
  };
  return {
    content: { interactive },
    text: footer === undefined ? body : `${body}\n\n${footer}`,
  };
}

function replyMessage({ body, footer }, labels) {
  checkUnique(labels, "buttons");
  const ids = labels.map(newId);
  const built = message(
    `${body}\n\n${numbered(labels).join("\n")}`,
    footer,
    labels.map((text, index) => ({ type: "quick_reply", id: ids[index], text })),
    LIMITS.body,
  );
  replyIds.set(built, ids);
  return built;
}

function selectMessage({ body, footer, title, options }) {
  checkLine(title, LIMITS.buttonLabel, "title");
  const rows = checkList(options, LIMITS.rows, "options").map((option) => {
    checkKeys(option, ["label", "description"], "option");
    const row = { id: newId(), title: checkLine(option.label, LIMITS.rowTitle, "option label") };
    if (option.description !== undefined) {
      row.description = checkLine(option.description, LIMITS.rowDescription, "option description");
    }
    return row;
  });
  checkUnique(
    rows.map((row) => row.title),
    "options",
  );
  const lines = numbered(
    rows.map((row) => (row.description ? `${row.title} (${row.description})` : row.title)),
  );
  const built = message(
    `${body}\n\n${lines.join("\n")}`,
    footer,
    [{ type: "single_select", title, sections: [{ title, rows }] }],
    LIMITS.listBody,
  );
  replyIds.set(
    built,
    rows.map((row) => row.id),
  );
  return built;
}

function actionButton(button) {
  const text = button.label;
  if (button.kind === "url") {
    const url = checkUrl(button.url);
    return { wire: { type: "cta_url", text, url }, value: url };
  }
  if (button.kind === "call") {
    if (typeof button.phone !== "string" || !/^\+?[0-9]{3,20}$/.test(button.phone)) {
      invalid("phone");
    }
    return { wire: { type: "cta_call", text, phoneNumber: button.phone }, value: button.phone };
  }
  const code = checkLine(button.code, LIMITS.copyCode, "code");
  return { wire: { type: "cta_copy", text, code }, value: code };
}

function buttonsMessage(request) {
  const { body, footer } = request;
  checkList(request.buttons, LIMITS.buttons, "buttons");
  for (const button of request.buttons) {
    if (!Object.hasOwn(BUTTON_KEYS, button?.kind)) invalid("button kind");
    checkKeys(button, BUTTON_KEYS[button.kind], "button");
    checkLine(button.label, LIMITS.buttonLabel, "button label");
  }
  const replies = request.buttons.filter((button) => button.kind === "reply").length;
  if (replies) {
    // WhatsApp does not render reply buttons next to link, call or copy ones.
    if (replies !== request.buttons.length) invalid("mix of reply and action buttons");
    return replyMessage(
      { body, footer },
      request.buttons.map((button) => button.label),
    );
  }
  const actions = request.buttons.map(actionButton);
  const missing = actions
    .filter((action) => !showsValue(body, action.value))
    .map((action) => `${action.wire.text}: ${action.value}`);
  return message(
    missing.length ? `${body}\n\n${missing.join("\n")}` : body,
    footer,
    actions.map((action) => action.wire),
    LIMITS.body,
  );
}

/**
 * Build one interactive message.
 *
 * - `{ type: "confirm", body, footer?, confirmLabel, cancelLabel }`
 * - `{ type: "select", body, footer?, title, options: [{ label, description? }] }`
 * - `{ type: "buttons", body, footer?, buttons: [...] }`, each button one of
 *   `{ kind: "reply", label }`, `{ kind: "url", label, url }`,
 *   `{ kind: "call", label, phone }`, `{ kind: "copy", label, code }`
 *
 * Labels and the body come from the caller, already translated.
 *
 * @returns {{ content: object, text: string }} Baileys `sendMessage` content and
 *   the same message as plain text, with the choices numbered
 * @throws {TypeError} on an unknown field or type, or a WhatsApp limit
 */
function buildInteractive(request) {
  const type = request?.type;
  if (!Object.hasOwn(REQUEST_KEYS, type)) invalid("type");
  checkKeys(request, REQUEST_KEYS[type], "request");
  checkText(request.body, LIMITS.listBody, "body");
  if (request.footer !== undefined) checkLine(request.footer, LIMITS.footer, "footer");
  if (type === "select") return selectMessage(request);
  if (type === "buttons") return buttonsMessage(request);
  return replyMessage(
    request,
    [request.confirmLabel, request.cancelLabel].map((label) =>
      checkLine(label, LIMITS.buttonLabel, "button label"),
    ),
  );
}

// ---------------------------------------------------------------------------
// Reader
// ---------------------------------------------------------------------------

// Exact id first, then the verified PN/LID mapping.
const samePerson = (a, b) => normalizeJid(a) === normalizeJid(b) || sameUserSync(a, b);

function actorIds(actor) {
  return (Array.isArray(actor) ? actor : [actor]).filter(
    (id) => typeof id === "string" && id.includes("@"),
  );
}

const sharesActor = (entry, ids) =>
  entry.actor.some((known) => ids.some((id) => samePerson(known, id)));

function sweep() {
  for (const entry of pending) {
    if (entry.epoch !== accountEpoch()) pending.delete(entry);
  }
}

/**
 * Wait for a reply to a built message. Only the newest request of an actor in a
 * chat answers a typed number. Older ones still answer a tap.
 *
 * @param {object} built the value buildInteractive() returned, registered once
 * @param {object} request
 * @param {string | string[]} request.actor getSenderCandidates() of the person
 * @param {string} request.chat
 * @param {Array} request.actions plain data, one per choice, in order
 * @param {number} request.ttlMs
 * @param {number} request.accountEpoch captured when the work started
 * @returns {boolean} false when that account is gone
 */
function register(built, { actor, chat, actions, ttlMs, accountEpoch: epoch, now = Date.now() }) {
  const ids = replyIds.get(built);
  if (!ids) invalid("message: no reply choices, or already registered");
  const people = actorIds(actor);
  if (!people.length) invalid("actor");
  if (typeof chat !== "string" || !chat.includes("@")) invalid("chat");
  if (!Array.isArray(actions) || actions.length !== ids.length) invalid("actions count");
  if (!(ttlMs > 0 && ttlMs <= MAX_TTL_MS)) invalid("ttlMs");
  if (!Number.isInteger(epoch)) invalid("accountEpoch");
  if (epoch !== accountEpoch()) return false;

  sweep();
  for (const entry of pending) {
    if (entry.expiresAt <= now) pending.delete(entry);
    else if (samePerson(entry.chat, chat) && sharesActor(entry, people)) entry.typed = false;
  }
  while (pending.size >= MAX_PENDING) pending.delete(pending.values().next().value);
  pending.add({
    ids,
    actor: people,
    chat,
    actions: structuredClone(actions),
    epoch,
    expiresAt: now + ttlMs,
    typed: true,
  });
  replyIds.delete(built);
  return true;
}

/** The reply id of a tap, or null. */
function tappedId(inner) {
  const flow = inner.interactiveResponseMessage?.nativeFlowResponseMessage;
  if (flow) {
    try {
      const { id } = JSON.parse(flow.paramsJson);
      return typeof id === "string" ? id : null;
    } catch {
      return null;
    }
  }
  return (
    inner.listResponseMessage?.singleSelectReply?.selectedRowId ||
    inner.buttonsResponseMessage?.selectedButtonId ||
    inner.templateButtonReplyMessage?.selectedId ||
    null
  );
}

/** A message that is only a number, in Western, Arabic or Persian digits. */
function typedNumber(inner) {
  const text = inner.conversation || inner.extendedTextMessage?.text || "";
  const digits = convertNumerals(text.trim(), "en");
  return /^[0-9]{1,2}$/.test(digits) ? Number(digits) : null;
}

const refused = (reason) => ({ ok: false, reason });

/**
 * Match an incoming message to a pending request. A match is used up.
 *
 * Reasons: `not_a_reply` (neither a tap nor a number), `forwarded`,
 * `no_pending` (a number nobody is waiting for), `unknown` (a tapped id that is
 * used, dropped or not ours), `wrong_chat`, `wrong_actor`, `expired`,
 * `invalid_choice` (a number outside the list).
 *
 * @param {object} incoming the Baileys message
 * @param {{ actor: string | string[], chat: string, now?: number }} context
 * @returns {{ ok: true, action: * } | { ok: false, reason: string }}
 */
function read(incoming, { actor, chat, now = Date.now() }) {
  const inner = unwrapMessage(incoming?.message);
  const id = tappedId(inner);
  const number = id === null ? typedNumber(inner) : null;
  if (id === null && number === null) return refused("not_a_reply");
  if (isForwarded(incoming.message)) return refused("forwarded");

  sweep();
  const people = actorIds(actor);
  const here = (entry) => typeof chat === "string" && samePerson(entry.chat, chat);
  let entry;
  let index;
  if (id !== null) {
    entry = [...pending].find((item) => item.ids.includes(id));
    if (!entry) return refused("unknown");
    if (!here(entry)) return refused("wrong_chat");
    if (!sharesActor(entry, people)) return refused("wrong_actor");
    index = entry.ids.indexOf(id);
  } else {
    entry = [...pending].findLast((item) => item.typed && here(item) && sharesActor(item, people));
    if (!entry) return refused("no_pending");
    index = number - 1;
  }
  if (entry.expiresAt <= now) {
    pending.delete(entry);
    return refused("expired");
  }
  if (index < 0 || index >= entry.ids.length) return refused("invalid_choice");
  pending.delete(entry);
  return { ok: true, action: entry.actions[index] };
}

/** Account change: drop every pending request. */
function clear() {
  pending.clear();
}

module.exports = { LIMITS, MAX_PENDING, buildInteractive, register, read, clear };
