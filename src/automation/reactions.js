// Bounded verified transport intake. Execution belongs to engine.js.
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { deserialize, serialize } from "node:v8";
import { sameUser } from "../utils/permissions.esm.js";
import { isOutboundId, outboundIdsSaturated } from "../utils/recentMessageCache.esm.js";

const require = createRequire(import.meta.url);
const store = require("../db/store.cjs");
const status = require("./status.cjs");
const { linkedIdentity } = require("../messaging/identity.cjs");
const { canonicalJid } = require("../messaging/router.cjs");
const { isReactionEmoji } = require("./rules.cjs");
const { MAX_IDENTITY_ALIASES, MAX_WINDOW_MS } = require("./limits.cjs");
const logger = require("../utils/logger.cjs");

export const REACTION_LIMITS = Object.freeze({
  ttlMs: 30 * 60_000,
  futureSkewMs: 30_000,
  maxItems: 500,
  maxBytes: 8 * 1024 * 1024,
  maxEntryBytes: 64 * 1024,
  maxBatch: 100,
});
const sockets = new WeakMap();
const idPattern = /^[A-Za-z0-9_-]{1,128}$/;
const jidPattern =
  /^(?:\d{1,30}(?::\d{1,5})?@(s\.whatsapp\.net|lid|g\.us)|\d{1,30}-\d{1,30}@g\.us)$/;
const mediaFields = [
  "url",
  "directPath",
  "mediaKey",
  "fileEncSha256",
  "fileSha256",
  "fileLength",
  "mimetype",
  "seconds",
  "ptt",
  "width",
  "height",
  "caption",
  "fileName",
];
const contentKeys = [
  "conversation",
  "extendedTextMessage",
  "audioMessage",
  "imageMessage",
  "videoMessage",
  "documentMessage",
  "stickerMessage",
];
const hash = (parts) => createHash("sha256").update(JSON.stringify(parts)).digest("hex");
const numberOf = (value) => (value == null ? NaN : Number(String(value)));

// Validate BEFORE normalization; normalizeJid deliberately accepts legacy inputs.
function jid(value) {
  if (typeof value !== "string" || !jidPattern.test(value)) return null;
  if (value.endsWith("@g.us") && value.includes(":")) return null;
  return canonicalJid(value);
}
function aliases(value) {
  const ids = store.reactionIdentityAliases(value);
  return ids.length <= MAX_IDENTITY_ALIASES && ids.every((id) => jid(id)) ? ids : [];
}
function sameIdentity(a, b) {
  if (a === b) return true;
  if (!a || !b || a.endsWith("@g.us") || b.endsWith("@g.us")) return false;
  // sameUser's legacy numeric fallback alone is not proof of a LID/PN link.
  return aliases(a).includes(b) && sameUser(a, b);
}
function user(value) {
  const normalized = jid(value);
  return normalized && !normalized.endsWith("@g.us") ? normalized : null;
}
function linkedIdsFor(sock) {
  const ids = [];
  const add = (value) => {
    const id = user(value);
    if (id && !ids.includes(id)) ids.push(id);
  };
  add(sock?.user?.id);
  add(sock?.user?.lid);
  try {
    const linked = linkedIdentity();
    add(linked.phone);
    add(linked.lid);
    for (const id of linked.selfJids || []) add(id);
  } catch {
    // A live socket identity still counts when the credential row is unreadable.
  }
  return ids;
}

// Progress and the phone share one WhatsApp actor. A simultaneous phone write
// cannot be distinguished from our write and may race this ledger reset.
export function resetLinkedReactionSlot(sock, key) {
  const linked = linkedIdsFor(sock);
  const chat = jid(key?.remoteJid);
  if (!linked.length || !chat || typeof key?.id !== "string" || !idPattern.test(key.id)) return;
  if (typeof key.fromMe !== "boolean") return;
  const target = { ...key, remoteJid: chat };
  const cached = sockets.get(sock)?.linkedSlotTarget(target, linked);
  if (
    cached &&
    pairsConflict(
      dmPair(chat, dmChatAlt(target, linked)),
      dmPair(cached.remoteJid, dmChatAlt(cached, linked)),
    )
  )
    return;
  const slots = linkedReactionSlots(linked, target);
  if (cached) slots.push(...linkedReactionSlots(linked, cached));
  if (slots.length) store.resetReactionSlots([...new Set(slots)]);
}
function isLinkedActor(linked, author) {
  return linked.some((id) => sameIdentity(id, author));
}
function dmChatAlt(key, linked) {
  const chat = user(key?.remoteJid);
  const alt = user(key?.remoteJidAlt);
  if (!chat || !alt || chat.endsWith("@lid") === alt.endsWith("@lid")) return null;
  // Since Baileys 7.4 outbound DMs use the recipient alt or none. Ignore legacy sender alts.
  return isLinkedActor(linked, alt) ? null : alt;
}
// Baileys 7.2 stores normal message mappings in its Signal key store without
// emitting lid-mapping.update. Only use a round-tripping pair for chat lookup.
// Never promote it to an account role or a persistent Levix mapping.
function storedPeerAlt(chat, linked) {
  if (!chat || isLinkedActor(linked, chat)) return null;
  const lid = chat.endsWith("@lid");
  const digits = chat.split("@")[0];
  const read = (id) => JSON.parse(store.authRead(`lid-mapping-${id}`));
  try {
    const other = read(lid ? `${digits}_reverse` : digits);
    if (typeof other !== "string" || !/^\d{1,30}$/.test(other)) return null;
    if (read(lid ? other : `${other}_reverse`) !== digits) return null;
    const alt = other + (lid ? "@s.whatsapp.net" : "@lid");
    return isLinkedActor(linked, alt) ? null : alt;
  } catch {
    return null;
  }
}

// A direct peer is the other end of a one-to-one chat. When Levix has
// directory evidence, only its own verified role lookup may resolve a
// selection. Never use a stale, conflicting or one-way Signal mapping.
function currentPeerAlt(chat, linked) {
  const alt = storedPeerAlt(chat, linked);
  if (!alt) return null;
  const [lid, pn] = dmPair(chat, alt);
  if (store.getPnForLid(lid) || store.getLidsForPn(pn).length) return null;
  return alt;
}

// Baileys alts are evidence for their stanza. A verified DM pair can be reused
// for that original during its RAM cache lifetime only.
function expand(primary, alts) {
  const base = aliases(primary);
  if (!base.length) return [];
  const out = [...base];
  const list = Array.isArray(alts) ? alts : alts == null ? [] : [alts];
  for (const alt of list) {
    const extra = user(alt);
    if (!extra || out.includes(extra)) continue;
    const counterpart =
      sameIdentity(primary, extra) ||
      (String(primary).endsWith("@lid") && extra.endsWith("@s.whatsapp.net")) ||
      (String(primary).endsWith("@s.whatsapp.net") && extra.endsWith("@lid"));
    if (!counterpart) continue;
    out.push(extra);
  }
  return out.length <= MAX_IDENTITY_ALIASES ? out : [];
}
function reactionSlots(account, key, chats, authors, actors) {
  const slots = [];
  for (const chat of chats)
    for (const author of authors)
      for (const actor of actors)
        slots.push(hash([account, chat, key.id, key.fromMe, author, actor]));
  return slots;
}
// Linked writes and progress resets share aliases from the original and the linked identity.
function linkedReactionSlots(linked, key) {
  const chats = expand(key.remoteJid, dmChatAlt(key, linked));
  const actors = [...new Set(linked.flatMap((id) => expand(id)))];
  let authors = chats;
  if (key.fromMe) authors = actors;
  else if (key.remoteJid.endsWith("@g.us"))
    authors = expand(user(key.participant), key.participantAlt);
  return reactionSlots(linked[0], key, chats, authors, actors);
}
const slotTarget = (entry) => ({
  remoteJid: entry.chat,
  remoteJidAlt: entry.counterpart,
  id: entry.id,
  fromMe: entry.fromMe,
  participant: entry.author,
  participantAlt: entry.participantAlt,
});
function cleanPushName(entry) {
  const raw =
    typeof entry?.reaction?.pushName === "string" ? entry.reaction.pushName : entry?.pushName;
  if (typeof raw !== "string" || raw.length < 1 || raw.length > 128) return undefined;
  // biome-ignore lint/suspicious/noControlCharactersInRegex: a push name with control characters is refused.
  if (/[\u0000-\u001F\u007F]/.test(raw)) return undefined;
  return raw;
}
function messageKey(key, linked, chatAlt, enforce) {
  const chat = jid(key?.remoteJid);
  if (
    !chat ||
    key?.isViewOnce ||
    typeof key?.id !== "string" ||
    !idPattern.test(key.id) ||
    (key?.fromMe !== true && key?.fromMe !== false) ||
    isOutboundId(key.id)
  )
    return null;
  const fromMe = key.fromMe === true;
  const group = chat.endsWith("@g.us");
  // Inbound LID DMs need peer identity evidence. A linked echo gets its
  // author from the socket identity and can address the peer by LID alone.
  if (!group && !fromMe) {
    if (key.remoteJidAlt != null) {
      const stated = user(key.remoteJidAlt);
      if (!stated || (stated !== chatAlt && !sameIdentity(chat, stated))) return null;
    }
    const expanded = expand(chat, chatAlt);
    if (chat.endsWith("@lid") && !expanded.some((id) => id.endsWith("@s.whatsapp.net")))
      return null;
    if (chatAlt && !expanded.includes(chatAlt)) return null;
  }
  let author;
  let participant;
  if (fromMe) {
    // The phone's own echo. remoteJid in a DM is the peer, never the reactor.
    if (!linked.length) return null;
    if (group) {
      const stated = key.participant ? user(key.participant) : null;
      if (key.participant && (!stated || !isLinkedActor(linked, stated))) return null;
      author = stated || linked[0];
      participant = author;
    } else {
      if (key.participant) {
        const stated = user(key.participant);
        if (!stated || !isLinkedActor(linked, stated)) return null;
      }
      author = linked[0];
    }
  } else {
    author = group ? user(key.participant) : chat;
    if (!author) return null;
    if (key.participant) {
      const stated = user(key.participant);
      if (!stated || (stated !== chatAlt && !sameIdentity(author, stated))) return null;
    }
    // fromMe false naming the linked account is a forged echo, not a phone send.
    if (isLinkedActor(linked, author)) return null;
    if (group) participant = author;
  }
  if (enforce && enforce.inbound !== true) return null;
  if (enforce && fromMe) {
    if (outboundIdsSaturated(enforce.now ?? Date.now())) return null;
    const stamp = enforce.timestampMs;
    if (!Number.isSafeInteger(stamp) || stamp < enforce.connectionAt) return null;
  }
  return {
    remoteJid: chat,
    id: key.id,
    fromMe,
    ...(participant ? { participant } : {}),
    author,
  };
}
const identityOf = (key) => [key.remoteJid, key.id, key.fromMe, key.participant || key.remoteJid];
const lookupKey = (key) => JSON.stringify(identityOf(key));
const invalidationKeys = (chat, id = "*") => aliases(chat).map((alias) => hash([alias, id]));

function dmPair(a, b) {
  const first = user(a);
  const second = user(b);
  if (!first || !second || first.endsWith("@lid") === second.endsWith("@lid")) return null;
  return first.endsWith("@lid") ? [first, second] : [second, first];
}
function pairsConflict(a, b) {
  return a && b && (a[0] === b[0]) !== (a[1] === b[1]);
}

function chatAliases(chat, counterpart) {
  if (!counterpart) return aliases(chat);
  const pair = dmPair(chat, counterpart);
  if (!pair) return [];
  const [lid, phone] = pair;
  const mapped = store.getPnForLid(lid);
  if (mapped && user(mapped) !== phone) return [];
  return expand(chat, counterpart);
}

function counterpartFor(entry, chat) {
  if (!entry.counterpart) return null;
  if (entry.chat === chat) return entry.counterpart;
  if (entry.counterpart === chat) return entry.chat;
  return null;
}
const matchesChat = (entry, chat) => entry.counterpart === chat || sameIdentity(entry.chat, chat);

function safeContent(message) {
  // Disappearing, view-once and edited content is deliberately unsupported.
  let inner = message;
  if (inner?.documentWithCaptionMessage?.message) inner = inner.documentWithCaptionMessage.message;
  if (
    !inner ||
    Object.keys(inner).some(
      (key) =>
        !contentKeys.includes(key) &&
        !["messageContextInfo", "senderKeyDistributionMessage"].includes(key),
    )
  )
    return null;
  const keys = contentKeys.filter((key) => inner[key] != null);
  if (keys.length !== 1) return null;
  const key = keys[0];
  const source = inner[key];
  if (
    inner.messageContextInfo?.botMetadata ||
    inner.messageContextInfo?.botMessageSecret ||
    source?.contextInfo?.botMessageSharingInfo ||
    source?.contextInfo?.botMessageInvokerJid
  )
    return null;
  if (source?.viewOnce || source?.contextInfo?.expiration || inner.messageContextInfo?.expiration)
    return null;
  if (key === "conversation")
    return typeof source === "string" && source.length <= 65536 ? { conversation: source } : null;
  if (key === "extendedTextMessage") {
    return typeof source?.text === "string" && source.text.length <= 65536
      ? { extendedTextMessage: { text: source.text } }
      : null;
  }
  if (!source || typeof source !== "object") return null;
  const media = {};
  for (const field of mediaFields) {
    const value = source[field];
    if (value == null) continue;
    if (["mediaKey", "fileEncSha256", "fileSha256"].includes(field)) {
      if (!(value instanceof Uint8Array) || value.byteLength > 64) return null;
      media[field] = value;
    } else if (field === "ptt") {
      if (typeof value !== "boolean") return null;
      media[field] = value;
    } else if (["seconds", "width", "height", "fileLength"].includes(field)) {
      const number = numberOf(value);
      if (!Number.isSafeInteger(number) || number < 0) return null;
      media[field] = number;
    } else {
      if (typeof value !== "string" || value.length > (field === "caption" ? 65536 : 4096))
        return null;
      media[field] = value;
    }
  }
  return { [key]: media };
}

/** One bounded lookup per live socket. Timers/closures are disposed with it. */
export function createReactionIntake(
  sock,
  {
    now = Date.now,
    limits = REACTION_LIMITS,
    recovery,
    onTransition = () => {},
    onInvalidate = () => {},
    onClose = () => {},
    intakeBlockReason = () => null,
  } = {},
) {
  let cache = new Map();
  let ttlMs = limits.ttlMs;
  const verified = new WeakMap();
  // Transport id -> "notify" | "append". Notify is never downgraded.
  const provenance = new Map();
  // Stanza id -> first ingress stamp across PN and LID redelivery.
  const arrivals = new Map();
  // Negative markers must outlive a later increase in the selected window.
  const markerTtl = recovery ? MAX_WINDOW_MS : limits.ttlMs;
  const arrivalRetention = markerTtl + limits.futureSkewMs;
  let arrivalOverflowAt = null;
  let bytes = 0;
  let active = false;
  let closed = false;
  let connectionAt = Infinity;
  function clearArrivals() {
    arrivals.clear();
    arrivalOverflowAt = null;
  }
  function pruneArrivals(time) {
    for (const [id, { at }] of arrivals) {
      if (at >= time - arrivalRetention) break;
      arrivals.delete(id);
    }
  }
  function noteArrival(id, attrs) {
    // Baileys can dispatch stanzas before it reports the socket open.
    if (closed || typeof id !== "string" || !idPattern.test(id)) return;
    const at = now();
    pruneArrivals(at);
    if (arrivals.has(id)) return;
    if (arrivals.size >= limits.maxItems * 4) {
      arrivalOverflowAt = at;
      return;
    }
    const ambiguous = arrivalOverflowAt !== null && at - arrivalOverflowAt < arrivalRetention;
    const stamp = { at, ambiguous };
    arrivals.set(id, stamp);
    // Baileys 7.4 puts the recipient alternate on outbound DM keys. Bind
    // it to the linked sender and the matching recipient before decryption.
    if (!active || ambiguous || attrs?.participant || !attrs?.recipient) return;
    const recipient = user(attrs.recipient);
    const lid = recipient?.endsWith("@lid");
    const direct = lid ? attrs.recipient_pn : attrs.recipient_lid;
    const peer = lid ? attrs.peer_recipient_pn : attrs.peer_recipient_lid;
    if (direct && peer && user(direct) !== user(peer)) return;
    const alt = user(peer || direct);
    if (!dmPair(recipient, alt) || store.getBotSetting("reaction:enabled", false) !== true) return;
    const linked = linkedIdsFor(sock);
    if (
      linked.includes(user(attrs.from)) &&
      !isLinkedActor(linked, recipient) &&
      !isLinkedActor(linked, alt) &&
      enabled(recipient, alt)
    )
      stamp.peer = { recipient, alt };
  }
  function arrivalFor(id) {
    const time = now();
    pruneArrivals(time);
    const stamp = arrivals.get(id);
    return stamp && Number.isSafeInteger(stamp.at) && stamp.at <= time ? stamp : null;
  }
  function noteProvenance(id, type) {
    if (typeof id !== "string" || !idPattern.test(id)) return;
    if (type !== "notify" && type !== "append") return;
    if (provenance.get(id) === "notify") return;
    if (provenance.has(id)) provenance.delete(id);
    provenance.set(id, type);
    while (provenance.size > limits.maxItems) provenance.delete(provenance.keys().next().value);
  }
  function block() {
    cache.clear();
    provenance.clear();
    clearArrivals();
    bytes = 0;
    onInvalidate();
    store.invalidateReactionLookup(null, now() + markerTtl + limits.futureSkewMs, now());
  }
  function enabled(chat, counterpart) {
    return chatAliases(chat, counterpart).some((id) => store.isReactionChatEnabled(id));
  }
  // Fixed reason codes only. Avoid one log write per stanza during a burst.
  const lastDiagnostic = new Map();
  function recordDrop(entry, code, expectedEpoch = status.epoch(), reason) {
    const chat = jid(entry?.key?.remoteJid);
    if (!chat || expectedEpoch !== status.epoch() || !enabled(chat, cachedCounterpart(entry.key)))
      return;
    const time = now();
    status.record(null, code, time, expectedEpoch, reason);
    if (time - (lastDiagnostic.get(code) ?? -Infinity) < 10_000) return;
    lastDiagnostic.set(code, time);
    logger.debug({ code }, "[Reactions] intake refused");
  }
  const fresh = (timestamp, time) =>
    Number.isSafeInteger(timestamp) &&
    timestamp > time - ttlMs &&
    timestamp <= time + limits.futureSkewMs;

  function drop(key) {
    const entry = cache.get(key);
    if (entry) bytes -= entry.size;
    cache.delete(key);
    if (entry) onInvalidate(entry.chat, entry.id);
  }
  function sweep() {
    const time = now();
    const scopes = new Map();
    for (const [key, entry] of cache) {
      const scope = JSON.stringify([entry.chat, entry.counterpart]);
      if (!scopes.has(scope)) scopes.set(scope, enabled(entry.chat, entry.counterpart));
      if (entry.expiresAt <= time || !scopes.get(scope)) drop(key);
    }
  }
  function invalidated(chat, id, ...alternates) {
    if (!aliases(chat).length) return true;
    const chats = [...new Set([chat, ...alternates.filter(Boolean)])];
    return store.isReactionLookupInvalidated(
      chats.flatMap((address) => [...invalidationKeys(address), ...invalidationKeys(address, id)]),
      now(),
    );
  }
  function invalidate(chatValue, id, relatedChats = []) {
    const chat = jid(chatValue);
    if (!active || !chat) return;
    // A deletion can use a LID first learned after the phone-only original.
    const phone = chat.endsWith("@lid") ? currentPeerAlt(chat, linkedIdsFor(sock)) : null;
    const chats = [...new Set([chat, ...relatedChats, ...(phone ? [phone] : [])])];
    for (const address of chats) onInvalidate(address, id);
    // A configured but disabled chat still needs negative lookup state: a
    // delete during disablement must not revive when the rule is re-enabled.
    // A pair conflict also invalidates addresses with no rule or cached entry yet.
    if (!relatedChats.length) {
      const tracked = [...cache.values()].some((entry) =>
        chats.some((address) => matchesChat(entry, address)),
      );
      if (
        !tracked &&
        !chats.some((address) =>
          aliases(address).some((alias) => store.isReactionChatConfigured(alias)),
        )
      )
        return;
    }
    sweep();
    const keys = new Set(chats.flatMap((address) => invalidationKeys(address, id)));
    if (relatedChats.length) {
      // Each stated address needs a marker even if its mapped aliases are saturated.
      for (const address of chats) keys.add(hash([address, id]));
    }
    for (const [key, entry] of cache) {
      if ((id && entry.id !== id) || !chats.some((address) => matchesChat(entry, address)))
        continue;
      if (entry.counterpart) {
        // Retain only the normal hashed markers after dropping the pair.
        for (const address of [entry.chat, entry.counterpart])
          for (const marker of invalidationKeys(address, id)) keys.add(marker);
      }
      drop(key);
    }
    const blocked = store.invalidateReactionLookup(
      keys.size ? [...keys] : null,
      now() + markerTtl + limits.futureSkewMs,
      now(),
      limits.maxItems,
    );
    if (blocked) {
      cache.clear();
      clearArrivals();
      bytes = 0;
    }
  }
  function cachedCounterpart(key) {
    const chat = user(key?.remoteJid);
    if (
      !chat ||
      typeof key.fromMe !== "boolean" ||
      typeof key.id !== "string" ||
      !idPattern.test(key.id)
    )
      return null;
    let result = null;
    for (const entry of cache.values()) {
      if (entry.id !== key.id || entry.fromMe !== key.fromMe) continue;
      const counterpart = counterpartFor(entry, chat);
      if (!counterpart) continue;
      if (result && result !== counterpart) return null;
      result = counterpart;
    }
    return result;
  }
  function findOriginal(key) {
    const exact = cache.get(lookupKey(key));
    if (exact) return exact;
    const wanted = key.fromMe === true;
    const author = key.author || key.participant || key.remoteJid;
    return [...cache.values()].find(
      (entry) =>
        entry.id === key.id &&
        entry.fromMe === wanted &&
        matchesChat(entry, key.remoteJid) &&
        (sameIdentity(entry.author, author) ||
          // A linked phone can omit its own group participant on the target.
          // messageKey already checked any stated participant against the socket.
          (wanted && isLinkedActor(linkedIdsFor(sock), entry.author)) ||
          (entry.participantAlt === author && chatAliases(entry.author, author).length) ||
          (!entry.fromMe && counterpartFor(entry, author))),
    );
  }
  function linkedSlotTarget(key, linked) {
    sweep();
    const chatAlt = key.remoteJidAlt == null ? cachedCounterpart(key) : dmChatAlt(key, linked);
    const target = messageKey(key, linked, chatAlt);
    const stored = target && findOriginal(target);
    return stored ? slotTarget(stored) : null;
  }
  function remember(msg, originalConnectionAt) {
    if (!active || (recovery && store.getBotSetting("reaction:enabled", false) !== true))
      return false;
    const linked = linkedIdsFor(sock);
    if (!linked.length) return false;
    const stamp = numberOf(msg.messageTimestamp) * 1000;
    const time = now();
    const chat = user(msg?.key?.remoteJid);
    const statedAlt = dmChatAlt(msg?.key, linked);
    const linkedAlt = msg?.key?.fromMe && isLinkedActor(linked, user(msg.key.remoteJidAlt));
    const arrival = arrivalFor(msg?.key?.id);
    const peer = arrival?.peer;
    if (peer) delete arrival.peer;
    const recipientAlt = peer && msg?.key?.fromMe && peer.recipient === chat ? peer.alt : null;
    // A decoded alternate alone must never establish a linked DM pair.
    // Old Baileys versions only provided it on the raw envelope.
    if (msg?.key?.fromMe && statedAlt && !recipientAlt) return false;
    const fallback = chat && !statedAlt && (msg.key.remoteJidAlt == null || linkedAlt);
    const mapped = fallback || recipientAlt ? storedPeerAlt(chat, linked) : null;
    if (
      recipientAlt &&
      ((statedAlt && statedAlt !== recipientAlt) || (mapped && mapped !== recipientAlt))
    )
      return false;
    const chatAlt = statedAlt || (fallback ? recipientAlt || mapped : null);
    const key = messageKey(msg?.key, linked, chatAlt, {
      inbound: true,
      timestampMs: stamp,
      connectionAt,
      now: time,
    });
    if (!key) return false;
    const pair = dmPair(key.remoteJid, chatAlt);
    const counterpart = pair ? chatAlt : null;
    sweep();
    if (pair) {
      const conflictingChats = new Set();
      for (const entry of cache.values()) {
        if (entry.id !== key.id || entry.fromMe !== key.fromMe) continue;
        const oldPair = dmPair(entry.chat, entry.counterpart);
        if (!pairsConflict(pair, oldPair)) continue;
        for (const address of oldPair) conflictingChats.add(address);
      }
      if (conflictingChats.size) {
        conflictingChats.add(counterpart);
        invalidate(key.remoteJid, key.id, [...conflictingChats]);
        return false;
      }
    }
    if (
      !enabled(key.remoteJid, counterpart) ||
      invalidated(key.remoteJid, key.id, counterpart) ||
      !fresh(numberOf(msg.messageTimestamp) * 1000, time) ||
      msg.messageStubType != null ||
      numberOf(msg.ephemeralStartTimestamp) > 0 ||
      numberOf(msg.ephemeralDuration) > 0
    )
      return false;
    const content = safeContent(msg.message);
    if (!content) return false;
    const value = { key, message: content, messageTimestamp: numberOf(msg.messageTimestamp) };
    const data = serialize(value);
    if (data.byteLength > limits.maxEntryBytes || data.byteLength > limits.maxBytes) return false;
    const index = lookupKey(key);
    // Redelivery never extends retention or replaces a verified snapshot.
    if (findOriginal(key)) return false;
    const configurationRevision = store.getBotSetting("reaction:revision", "");
    const arrivedAt = arrival?.at ?? null;
    const arrivalAmbiguous = arrival?.ambiguous === true;
    // Only the original stanza can establish its author's alternate address.
    const alt = user(msg.key.participantAlt);
    const participantAlt =
      key.participant &&
      alt &&
      dmPair(key.participant, alt) &&
      isLinkedActor(linked, alt) === key.fromMe &&
      chatAliases(key.participant, alt).length
        ? alt
        : null;
    const size =
      data.byteLength +
      serialize([
        configurationRevision, counterpart, arrivedAt, arrivalAmbiguous, participantAlt, originalConnectionAt,
      ]).byteLength;
    if (size > limits.maxEntryBytes || size > limits.maxBytes) return false;
    while (cache.size >= limits.maxItems || bytes + size > limits.maxBytes)
      drop(cache.keys().next().value);
    cache.set(index, {
      chat: key.remoteJid,
      counterpart,
      id: key.id,
      author: key.author || key.participant || key.remoteJid,
      participantAlt,
      fromMe: key.fromMe === true,
      data,
      connectionAt: originalConnectionAt,
      receivedAt: time,
      arrivedAt,
      arrivalAmbiguous,
      configurationRevision,
      size,
      expiresAt: Math.min(time, numberOf(msg.messageTimestamp) * 1000) + ttlMs,
    });
    bytes += size;
    return true;
  }
  function observeUpsert(payload, recovered) {
    if (!active || payload?.requestId || !Array.isArray(payload.messages)) return;
    const type = payload?.type;
    // Live messages are notify. The phone's own offline echo is append.
    if (type !== "notify" && type !== "append") return;
    if (payload.messages.length > limits.maxBatch) {
      block();
      return;
    }
    sweep();
    const folded = [];
    for (const msg of payload.messages.slice(0, limits.maxBatch)) {
      if (typeof msg?.key?.id === "string") noteProvenance(msg.key.id, type);
      const protocol = msg?.message?.protocolMessage;
      if (protocol?.key?.id) {
        const chat = jid(msg?.key?.remoteJid);
        // Revoke and edit envelopes are invalidations, never new originals.
        if (chat && (!protocol.key.remoteJid || jid(protocol.key.remoteJid) === chat))
          invalidate(chat, protocol.key.id);
      }
      // Live server delivery is notify. append is a local echo or history
      // replay and is never an original, including the linked account's.
      if (type !== "notify") continue;
      // A recovered original must still postdate the same account's first open.
      // Live originals always keep the boundary of their own socket.
      remember(msg, recovered?.has(msg) ? recovery.since : connectionAt);
      if (Array.isArray(msg?.reactions)) {
        if (folded.length + msg.reactions.length > limits.maxBatch) {
          block();
          return [];
        }
        for (const reaction of msg.reactions) folded.push({ key: msg.key, reaction });
      }
    }
    // A folded reaction does not inherit the original's notify label. Its own
    // stanza id has to have been noted as notify.
    return observeReactions(folded);
  }
  function observeUpdates(updates) {
    if (!Array.isArray(updates)) return;
    if (updates.length > limits.maxBatch) {
      block();
      return;
    }
    for (const item of updates.slice(0, limits.maxBatch)) {
      if (item?.key?.id && item.update && Object.hasOwn(item.update, "message"))
        invalidate(item.key.remoteJid, item.key.id);
    }
  }
  function observeDeletes(payload) {
    if (payload?.all === true) invalidate(payload.jid);
    else if (Array.isArray(payload?.keys)) {
      if (payload.keys.length > limits.maxBatch) {
        block();
        return;
      }
      for (const key of payload.keys.slice(0, limits.maxBatch))
        if (key?.id) invalidate(key.remoteJid, key.id);
    }
  }
  function reaction(entry) {
    if (!active) return null;
    // Our progress reactions may return as append. They must not replace
    // the latest real result with a history warning.
    const stanzaKey = entry?.reaction?.key;
    const target = entry?.key;
    if (isOutboundId(stanzaKey?.id) || isOutboundId(target?.id)) return null;
    const linked = linkedIdsFor(sock);
    if (!linked.length) return null;
    const reason = intakeBlockReason();
    if (reason) {
      recordDrop(entry, reason);
      return null;
    }
    sweep();
    // The original was vetted when it was cached. Re-checking its provenance
    // here would drop it. Outbound ids are still rejected.
    const targetAlt = dmChatAlt(target, linked);
    let remoteJidAlt = target?.remoteJidAlt == null ? cachedCounterpart(target) : targetAlt;
    // A text can arrive by phone number before WhatsApp learns its LID.
    // cleanMessage then rewrites the target to the LID on the reaction.
    // Only bridge a peer's own message, with an exact cached phone key.
    const chat = user(target?.remoteJid);
    let latePeer = null;
    if (
      !remoteJidAlt &&
      target?.remoteJidAlt == null &&
      target?.fromMe === false &&
      stanzaKey?.fromMe === false &&
      chat?.endsWith("@lid") &&
      user(stanzaKey.remoteJid) === chat &&
      typeof target.id === "string" &&
      idPattern.test(target.id)
    ) {
      const pn = currentPeerAlt(chat, linked);
      if (pn) {
        const original = cache.get(lookupKey({ remoteJid: pn, id: target.id, fromMe: false }));
        if (original && !original.counterpart && original.author === pn) {
          latePeer = original;
          remoteJidAlt = pn;
        }
      }
    }
    const originalKey = messageKey(target, linked, remoteJidAlt);
    const stored = originalKey && (latePeer || findOriginal(originalKey));
    const actorAlt =
      stored && stanzaKey?.remoteJidAlt == null
        ? latePeer?.chat || counterpartFor(stored, user(stanzaKey?.remoteJid))
        : dmChatAlt(stanzaKey, linked);
    const actorId = stanzaKey?.id;
    const noted = typeof actorId === "string" ? provenance.get(actorId) : undefined;
    const inbound = noted === "notify";
    const timestampMs = numberOf(entry?.reaction?.senderTimestampMs);
    const time = now();
    const actorKey = messageKey(stanzaKey, linked, actorAlt, {
      inbound,
      timestampMs,
      connectionAt,
      now: time,
    });
    if (!inbound) {
      recordDrop(entry, "REACTION_NOT_LIVE");
      return null;
    }
    if (!fresh(timestampMs, time)) {
      recordDrop(entry, "REACTION_STALE");
      return null;
    }
    if (!originalKey || !actorKey) {
      recordDrop(entry, "REACTION_IDENTITY_INVALID");
      return null;
    }
    const emoji = entry?.reaction?.text ?? "";
    if (typeof emoji !== "string" || emoji.length > 32 || (emoji && !isReactionEmoji(emoji))) {
      recordDrop(entry, "NO_MATCH", status.epoch(), "emoji");
      return null;
    }
    const dm = !originalKey.remoteJid.endsWith("@g.us");
    if (dm) {
      const storedPair = dmPair(stored?.chat, latePeer ? chat : stored?.counterpart);
      const targetPair = dmPair(target.remoteJid, targetAlt);
      const actorPair = dmPair(actorKey.remoteJid, actorAlt);
      if (
        pairsConflict(storedPair, targetPair) ||
        pairsConflict(storedPair, actorPair) ||
        pairsConflict(targetPair, actorPair)
      ) {
        recordDrop(entry, "REACTION_IDENTITY_INVALID");
        logger.debug({ reason: "pair_conflict" }, "[Reactions] reaction refused");
        return null;
      }
    }
    const originalChats = stored
      ? chatAliases(stored.chat, latePeer ? chat : stored.counterpart)
      : [];
    if (
      !originalChats.includes(actorKey.remoteJid) &&
      !sameIdentity(originalKey.remoteJid, actorKey.remoteJid)
    ) {
      recordDrop(entry, "REACTION_IDENTITY_INVALID");
      return null;
    }
    if (invalidated(originalKey.remoteJid, originalKey.id, stored?.chat, stored?.counterpart)) {
      recordDrop(entry, "REACTION_INVALIDATED");
      return null;
    }
    if (!stored) {
      recordDrop(entry, "REACTION_ORIGINAL_UNAVAILABLE");
      return null;
    }
    const account = linked[0];
    // Transport ids are account-wide. Conservatively refuse any reuse, even
    // across PN/LID chat aliases learned after the original claim.
    const eventKey = hash([account, actorKey.id]);
    const targetChats = expand(originalKey.remoteJid, remoteJidAlt);
    const chatIds = [...new Set([...targetChats, ...originalChats])];
    if (!targetChats.length || !originalChats.length || chatIds.length > MAX_IDENTITY_ALIASES) {
      recordDrop(entry, "REACTION_CAPACITY");
      return null;
    }
    const authorIds = expand(stored.author, [
      stored.participantAlt,
      ...(dm && !originalKey.fromMe ? chatIds : []),
    ]);
    if (!authorIds.length) {
      recordDrop(entry, "REACTION_CAPACITY");
      return null;
    }
    const actor = actorKey.author || actorKey.participant || actorKey.remoteJid;
    const slotKeys = actorKey.fromMe
      ? linkedReactionSlots(linked, slotTarget(stored))
      : reactionSlots(
          account,
          originalKey,
          chatIds,
          authorIds,
          expand(actor, [
            stanzaKey.participantAlt,
            actorAlt,
            dm ? counterpartFor(stored, actor) : null,
          ]),
        );
    if (!slotKeys.length || slotKeys.length > 64) {
      recordDrop(entry, "REACTION_CAPACITY");
      return null;
    }
    const transition = store.claimReactionEvent(
      {
        eventKey,
        slotKeys,
        timestampMs,
        emoji,
        expiresAt: timestampMs + markerTtl + limits.futureSkewMs,
      },
      time,
      true,
    );
    // The ledger caps its rows (REACTION_LEDGER_CAP): a saturated ledger
    // refuses the claim rather than growing the install-wide reaction state
    // without bound (security audit X-5b01d91ab3). Report it as capacity so
    // the drop is visible instead of silent. A duplicate event key is the
    // ordinary replay path and stays silent — only a real saturation counts.
    if (!transition) {
      if (store.isReactionLedgerSaturated()) recordDrop(entry, "REACTION_CAPACITY");
      return null;
    }
    const pushName = cleanPushName(entry);
    const value = {
      eventKey,
      ...transition,
      emoji,
      timestampMs,
      actorKey,
      original: deserialize(stored.data),
      receivedAt: stored.receivedAt,
      arrivedAt: stored.arrivedAt,
      arrivalAmbiguous: stored.arrivalAmbiguous,
      configurationRevision: stored.configurationRevision,
      connectionAt: stored.connectionAt,
      slotKeys,
      chatAliases: originalChats,
      authorAliases: authorIds,
      ...(pushName ? { pushName } : {}),
    };
    verified.set(value, { stored, lateLid: latePeer ? chat : null, data: serialize(value) });
    onTransition(value);
    return value;
  }
  function observeReactions(entries) {
    if (!Array.isArray(entries)) return [];
    if (entries.length > limits.maxBatch) {
      // Examine only the bounded prefix when choosing a tracked chat.
      const tracked = entries.slice(0, limits.maxBatch + 1).find((entry) => {
        const chat = jid(entry?.key?.remoteJid);
        return chat && enabled(chat);
      });
      if (tracked) recordDrop(tracked, "REACTION_CAPACITY");
    }
    sweep();
    return entries
      .slice(0, limits.maxBatch)
      .map((entry) => reaction(entry))
      .filter(Boolean);
  }
  function close(discard = false) {
    if (closed) return;
    if (active && !discard && recovery?.current(sock)) {
      recovery.park(cache, now);
      cache = new Map();
    }
    closed = true;
    active = false;
    cache.clear();
    provenance.clear();
    clearArrivals();
    bytes = 0;
    onClose();
    clearInterval(timer);
  }
  const timer = setInterval(() => {
    try {
      sweep();
    } catch {
      close(true);
      logger.warn("[Reactions] lookup sweep failed; cached originals discarded");
    }
  }, 60_000);
  timer.unref?.();
  return {
    get ttlMs() {
      return ttlMs;
    },
    open() {
      if (!closed && !active) {
        connectionAt = now();
        if (recovery) {
          cache = recovery.open(sock, connectionAt);
          ttlMs = store.getReactionAutomation().windowMinutes * 60_000;
          for (const entry of cache.values()) bytes += entry.size;
          sweep();
        }
        active = true;
      }
    },
    close,
    noteArrival,
    observeUpsert,
    observeUpdates,
    observeDeletes,
    observeReactions,
    recordDrop,
    linkedSlotTarget,
    resetLookup() {
      if (recovery) ttlMs = store.getReactionAutomation().windowMinutes * 60_000;
      // A stanza can arrive before activation and reach its upsert after it.
      for (const stamp of arrivals.values()) delete stamp.peer;
      for (const key of cache.keys()) drop(key);
    },
    // Used only to compare selected DM contacts, never to set roles. Both
    // addresses must belong to the verified chat and still round-trip now.
    selectedPeerAlt(value) {
      const actor = value.actorKey;
      if (actor.fromMe || !actor.remoteJid.endsWith("@lid")) return null;
      const alt = currentPeerAlt(actor.remoteJid, linkedIdsFor(sock));
      return alt && value.chatAliases.includes(alt) ? alt : null;
    },
    resolveTransition(value) {
      const record = verified.get(value);
      if (
        !active ||
        !record ||
        record.stored.expiresAt <= now() ||
        (record.lateLid &&
          (currentPeerAlt(record.lateLid, linkedIdsFor(sock)) !== record.stored.chat ||
            invalidated(record.lateLid, record.stored.id))) ||
        !enabled(record.stored.chat, record.stored.counterpart) ||
        invalidated(record.stored.chat, record.stored.id, record.stored.counterpart) ||
        findOriginal(deserialize(record.stored.data).key) !== record.stored
      )
        return null;
      return deserialize(record.data);
    },
    // Resource counters only; no private cache contents in diagnostics.
    stats() {
      sweep();
      return { items: cache.size, bytes };
    },
  };
}

export function attachReactionIntake(sock, options) {
  disposeReactionIntake(sock);
  const intake = createReactionIntake(sock, options);
  sockets.set(sock, intake);
  return intake;
}
export function disposeReactionIntake(sock) {
  sockets.get(sock)?.close();
  sockets.delete(sock);
}
export function invalidateReactionMessage(sock, key) {
  sockets.get(sock)?.observeDeletes({ keys: [key] });
}
