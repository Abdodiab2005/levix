// The only module that writes, sends, and reads interactive WhatsApp content.
// See docs/plans/v6/CHANNELS-WORKFLOWS.md, "Interactive messages". A test
// fails when another module under src writes interactive content or sends
// buildInteractive output itself.
//
// buildInteractive() is pure apart from making the reply ids. sendInteractive()
// builds with it, enforces the recipient table, sends through sendBotMessage()
// (keeping core/socket.js guards), falls back once to plain/numbered text only
// on errors proved to happen before delivery, and registers pending actions
// only after a successful send. A message nobody registers (a schedule, a
// model's message) has ids that match nothing, so the choice arrives as an
// ordinary reply. register() binds the ids of one built message to an actor, a
// chat, an expiry and one action per choice. read() returns that action once.
//
// Pending requests live in memory. A restart drops them.

const { randomBytes } = require("node:crypto");
const { accountEpoch } = require("../db/store.cjs");
const normalizeJid = require("../utils/normalizeJid.cjs");
const { isAdminInGroup, isBotAdminInGroup, sameUserSync } = require("../utils/permissions.cjs");
const { resolveGroupMetadata } = require("../utils/groupMetadataCache.cjs");
const { sendBotMessage } = require("../utils/sendBotMessage.cjs");
const { unwrapMessage, isForwarded } = require("../utils/messageContent.cjs");
const { convertNumerals } = require("../utils/numerals.cjs");
const { Refused } = require("../capabilities/errors.cjs");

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

function validateRegistration(built, { actor, chat, actions, ttlMs, accountEpoch: epoch }) {
  const ids = replyIds.get(built);
  if (!ids) invalid("message: no reply choices, or already registered");
  const people = actorIds(actor);
  if (!people.length) invalid("actor");
  if (typeof chat !== "string" || !chat.includes("@")) invalid("chat");
  if (!Array.isArray(actions) || actions.length !== ids.length) invalid("actions count");
  if (!(ttlMs > 0 && ttlMs <= MAX_TTL_MS)) invalid("ttlMs");
  if (!Number.isInteger(epoch)) invalid("accountEpoch");
  return { ids, people, actions: structuredClone(actions) };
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
  const validated = validateRegistration(built, {
    actor,
    chat,
    actions,
    ttlMs,
    accountEpoch: epoch,
  });
  if (epoch !== accountEpoch()) return false;

  sweep();
  for (const entry of pending) {
    if (entry.expiresAt <= now) pending.delete(entry);
    else if (samePerson(entry.chat, chat) && sharesActor(entry, validated.people)) {
      entry.typed = false;
    }
  }
  while (pending.size >= MAX_PENDING) pending.delete(pending.values().next().value);
  pending.add({
    ids: validated.ids,
    actor: validated.people,
    chat,
    actions: validated.actions,
    epoch,
    expiresAt: now + ttlMs,
    typed: true,
  });
  replyIds.delete(built);
  return true;
}

// ---------------------------------------------------------------------------
// Sender
// ---------------------------------------------------------------------------

const refused = (reason) => ({ ok: false, reason });
const STALE_ACCOUNT = Symbol("interactive.staleAccount");
const SEND_OPTION_KEYS = ["quoted", "replyTo", "quote", "typing", "delayMs", "signal", "levix"];
const PRE_DELIVERY_CODES = new Set([
  "INTERACTIVE_UNSUPPORTED",
  "UNSUPPORTED_CONTENT",
  "BAD_REQUEST",
]);
const PRE_DELIVERY_STATUSES = new Set([400, 406, 501]);

/**
 * True only when the interactive send failed before delivery was possible.
 * Ambiguous transport errors, timeouts, aborts, stale accounts and guard
 * refusals return false so a message is never sent twice.
 */
function isPreDeliveryError(err) {
  if (!err || typeof err !== "object") return false;
  if (err[STALE_ACCOUNT]) return false;
  if (err.name === "AbortError") return false;
  if (err instanceof Refused || err.name === "Refused") return false;
  if (err.code === "ROUTE_REFUSED" || err.code === "STALE_ACCOUNT") return false;
  if (typeof err.code === "string" && err.code.startsWith("REACTION_")) return false;
  if (err.mayHaveSent === true || err.sent === true || err.dispatched === true) return false;
  if (err.beforeDelivery === true) return true;
  if (typeof err.code === "string" && PRE_DELIVERY_CODES.has(err.code)) return true;
  const status = err.output?.statusCode ?? err.statusCode ?? err.data?.statusCode;
  return PRE_DELIVERY_STATUSES.has(status);
}

async function actorIsGroupAdmin(metadata, actor) {
  const ids = actorIds(actor);
  for (const id of ids) {
    if (await isAdminInGroup(metadata, id)) return true;
  }
  return false;
}

async function decideMode(sock, normJid, { hasReplies, allowButtons, actor, signal, epoch }) {
  const lower = normJid.toLowerCase();
  if (lower === "status@broadcast") return refused("status_unsupported");
  if (lower.endsWith("@broadcast")) return refused("unsupported_recipient");
  if (lower.endsWith("@newsletter")) return refused("channel_unsupported");
  if (lower.endsWith("@s.whatsapp.net") || lower.endsWith("@lid")) {
    return { ok: true, mode: allowButtons ? "interactive" : "text" };
  }
  if (!lower.endsWith("@g.us")) return refused("unsupported_recipient");

  const meta = await resolveGroupMetadata(sock, normJid, { fresh: true });
  signal?.throwIfAborted();
  if (epoch !== accountEpoch()) return refused("stale_account");
  if (!meta || typeof meta !== "object" || (meta.id && normalizeJid(meta.id) !== normJid)) {
    return refused("group_metadata_unavailable");
  }
  const isAdminOnly = meta.announce === true || meta.isCommunityAnnounce === true;
  const isOpen = meta.announce === false && !meta.isCommunityAnnounce;
  if (!isOpen && !isAdminOnly) return refused("group_metadata_unavailable");
  if (isOpen) return { ok: true, mode: allowButtons ? "interactive" : "text" };

  // Admin-only group: action buttons await a phone test ("not allowed yet");
  // reply buttons/lists are refused, but numbered text works when both the
  // linked account and the acting user are group admins.
  if (!hasReplies) return refused("admin_only_group");
  const botAdmin = await isBotAdminInGroup(meta, sock);
  const actorAdmin = botAdmin && (await actorIsGroupAdmin(meta, actor));
  signal?.throwIfAborted();
  if (epoch !== accountEpoch()) return refused("stale_account");
  if (botAdmin && actorAdmin) return { ok: true, mode: "text" };
  return refused("admin_only_group");
}

/**
 * Build and send one interactive message through sendBotMessage().
 *
 * Enforces the recipient table in docs/plans/v6/CHANNELS-WORKFLOWS.md
 * ("after a phone test" = not allowed yet):
 * - person (`@s.whatsapp.net`, `@lid`) and open group (`@g.us`, `announce: false`):
 *   sends interactive content (or text when `options.buttons === false`).
 * - admin-only group (`announce: true` or `isCommunityAnnounce: true`):
 *   refuses action buttons; for reply choices sends numbered text only when
 *   both the linked account and `options.actor` are group admins, else refuses.
 * - channel (`@newsletter`), status (`status@broadcast`), unknown/stale group
 *   metadata, or invalid recipient: refuses with a typed `reason`.
 *
 * Falls back to plain/numbered text ONCE when sending interactive content
 * throws before delivery is possible. Registers `options.actions` only after a
 * successful send.
 *
 * @param {object} sock Baileys socket (or command proxy)
 * @param {string} jid destination JID
 * @param {object} request typed buildInteractive() request
 * @param {object} [options]
 * @returns {Promise<{ ok: true, mode: "interactive" | "text", fallback: boolean, sent: object, registered: boolean } | { ok: false, reason: string, sent?: object }>}
 */
async function sendInteractive(sock, jid, request, options) {
  const built = buildInteractive(request);
  if (
    options !== undefined &&
    (!options || typeof options !== "object" || Array.isArray(options))
  ) {
    invalid("options");
  }
  const opts = options || {};
  const epoch = opts.accountEpoch === undefined ? accountEpoch() : opts.accountEpoch;
  if (!Number.isInteger(epoch)) invalid("accountEpoch");

  const wantsRegister = opts.actions !== undefined;
  let pendingRegistration = null;
  if (wantsRegister && opts.chat !== undefined) {
    const validated = validateRegistration(built, {
      actor: opts.actor,
      chat: opts.chat,
      actions: opts.actions,
      ttlMs: opts.ttlMs,
      accountEpoch: epoch,
    });
    pendingRegistration = {
      actor: opts.actor,
      chat: opts.chat,
      actions: validated.actions,
      ttlMs: opts.ttlMs,
      accountEpoch: epoch,
    };
  }

  opts.signal?.throwIfAborted();
  if (epoch !== accountEpoch()) return refused("stale_account");
  if (!sock || typeof sock.sendMessage !== "function") return refused("no_socket");
  if (typeof jid !== "string") return refused("invalid_recipient");
  const trimmed = jid.trim();
  if (!trimmed || !/^[^@\s]+@[^@\s]+$/.test(trimmed)) return refused("invalid_recipient");
  const normJid = normalizeJid(trimmed);

  if (wantsRegister && !pendingRegistration) {
    const validated = validateRegistration(built, {
      actor: opts.actor,
      chat: normJid,
      actions: opts.actions,
      ttlMs: opts.ttlMs,
      accountEpoch: epoch,
    });
    pendingRegistration = {
      actor: opts.actor,
      chat: normJid,
      actions: validated.actions,
      ttlMs: opts.ttlMs,
      accountEpoch: epoch,
    };
  }

  const decision = await decideMode(sock, normJid, {
    hasReplies: replyIds.has(built),
    allowButtons: opts.buttons !== false,
    actor: opts.actor,
    signal: opts.signal,
    epoch,
  });
  if (!decision.ok) return decision;

  let guardFailed = false;
  const composedGuard = {
    async refresh() {
      try {
        await opts.deliveryGuard?.refresh?.();
      } catch (err) {
        guardFailed = true;
        throw err;
      }
    },
    assert() {
      try {
        opts.signal?.throwIfAborted();
        if (accountEpoch() !== epoch) {
          const err = new Error("stale_account");
          err[STALE_ACCOUNT] = true;
          err.code = "STALE_ACCOUNT";
          throw err;
        }
        opts.deliveryGuard?.assert?.();
      } catch (err) {
        guardFailed = true;
        throw err;
      }
    },
  };

  const sendOpts = { deliveryGuard: composedGuard };
  for (const key of SEND_OPTION_KEYS) {
    if (opts[key] !== undefined) sendOpts[key] = opts[key];
  }

  let sent;
  let finalMode = decision.mode;
  let fallback = false;

  try {
    if (opts.deliveryGuard) {
      await composedGuard.refresh();
      composedGuard.assert();
    } else {
      opts.signal?.throwIfAborted();
      if (accountEpoch() !== epoch) return refused("stale_account");
    }
    const payload = decision.mode === "interactive" ? built.content : { text: built.text };
    sent = await sendBotMessage(sock, normJid, payload, sendOpts);
  } catch (err) {
    if (err?.[STALE_ACCOUNT]) return refused("stale_account");
    if (
      decision.mode !== "interactive" ||
      guardFailed ||
      opts.signal?.aborted ||
      epoch !== accountEpoch() ||
      !isPreDeliveryError(err)
    ) {
      throw err;
    }
    guardFailed = false;
    finalMode = "text";
    fallback = true;
    try {
      if (opts.deliveryGuard) {
        await composedGuard.refresh();
        composedGuard.assert();
      } else {
        opts.signal?.throwIfAborted();
        if (accountEpoch() !== epoch) return refused("stale_account");
      }
      sent = await sendBotMessage(
        sock,
        normJid,
        { text: built.text },
        { ...sendOpts, typing: false, delayMs: 0 },
      );
    } catch (fallbackErr) {
      if (fallbackErr?.[STALE_ACCOUNT]) return refused("stale_account");
      throw fallbackErr;
    }
  }

  if (!sent || sent.refused === true) {
    return sent ? { ok: false, reason: "send_refused", sent } : refused("send_refused");
  }

  const registered = pendingRegistration
    ? register(built, { ...pendingRegistration, now: opts.now })
    : false;
  return { ok: true, mode: finalMode, fallback, sent, registered };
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

module.exports = {
  LIMITS,
  MAX_PENDING,
  buildInteractive,
  sendInteractive,
  register,
  read,
  clear,
};
