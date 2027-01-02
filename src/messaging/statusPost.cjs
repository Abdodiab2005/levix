// Status posts from the schedule: who receives one, and what is sent.
//
// The contact list is read from WhatsApp's app-state collection each time, so
// it matches the phone and Levix stores no list of its own. A recipient is
// always a phone JID of a contact in that list: every rule here can only
// remove people, and an audience that cannot be resolved refuses the post.
const fs = require("node:fs");
const path = require("node:path");
const { setTimeout: sleep } = require("node:timers/promises");

const { ensureDataDir } = require("../config/paths.cjs");
const storage = require("../utils/storage.cjs");
const { normalizeJid } = require("../utils/normalizeJid.cjs");
const { prepare, StatusMediaError } = require("./statusMedia.cjs");

const STATUS_JID = "status@broadcast";
const MODES = new Set(["all", "except", "only"]);
const MAX_AUDIENCE_ENTRIES = 5000;
// A long video is uploaded whole and trimmed; the converted file stays <= 20 MB.
const STATUS_UPLOAD_MAX_BYTES = 64 * 1024 * 1024;
// The app-state collection that holds the phone's address book.
const CONTACTS_COLLECTION = "critical_unblock_low";
const CONTACTS_TIMEOUT_MS = 30_000;
// Baileys releases buffered events 100 ms after a resync.
const EVENT_FLUSH_MS = 150;
const VOICE_BACKGROUND = "#1F7A5C";

/** `code` is shown to the operator through the panel's error catalog. */
class StatusPostError extends Error {
  constructor(code, options) {
    super(code, options);
    this.name = "StatusPostError";
    this.code = code;
  }
}

/** A phone JID without a device suffix, or null. */
function toPn(jid) {
  const value = normalizeJid(String(jid || ""));
  return /^\d{5,15}@s\.whatsapp\.net$/.test(value) ? value : null;
}

const isLid = (jid) => String(jid || "").endsWith("@lid");

/**
 * Validate an audience and turn every entry into a phone JID. An entry that
 * has no verified phone number refuses the whole audience.
 */
function parseAudience(input) {
  const mode = input?.mode;
  const entries = input?.jids ?? [];
  if (!MODES.has(mode) || !Array.isArray(entries) || entries.length > MAX_AUDIENCE_ENTRIES) {
    throw new StatusPostError("STATUS_AUDIENCE_INVALID");
  }
  if (mode === "all") {
    // Names sent with "all" would be silently ignored, which widens the audience.
    if (entries.length) throw new StatusPostError("STATUS_AUDIENCE_INVALID");
    return { mode, jids: [] };
  }
  if (!entries.length) throw new StatusPostError("STATUS_AUDIENCE_EMPTY");
  const jids = entries.map((entry) => {
    const jid = String(entry || "").trim();
    const pn = isLid(jid) ? toPn(storage.getPnForLid(normalizeJid(jid))) : toPn(jid);
    if (!pn) throw new StatusPostError("STATUS_AUDIENCE_UNRESOLVED");
    return pn;
  });
  return { mode, jids: [...new Set(jids)] };
}

async function contactPhone(sock, contact) {
  const direct = toPn(contact.id) || toPn(contact.phoneNumber);
  if (direct) return direct;
  const lid = [contact.lid, contact.id].find(isLid);
  if (!lid) return null;
  return (
    toPn(storage.getPnForLid(normalizeJid(lid))) ||
    toPn(await sock.signalRepository?.lidMapping?.getPNForLID(lid))
  );
}

async function readContacts(sock) {
  if (!sock?.user || !sock.resyncAppState || !sock.authState?.keys || !sock.ev) {
    throw new StatusPostError("STATUS_CONTACTS_UNAVAILABLE");
  }
  const seen = new Map();
  const collect = (contacts) => {
    for (const contact of contacts || []) {
      // Only address-book records carry `name`. A removed contact has none.
      if (contact?.id && String(contact.name || "").trim()) seen.set(contact.id, contact);
    }
  };
  const deadline = Date.now() + CONTACTS_TIMEOUT_MS;
  const timer = new AbortController();
  sock.ev.on("contacts.upsert", collect);
  try {
    // Without a stored version WhatsApp returns the whole current address book.
    await sock.authState.keys.set({
      "app-state-sync-version": { [CONTACTS_COLLECTION]: null },
    });
    await Promise.race([
      sock.resyncAppState([CONTACTS_COLLECTION], false),
      sleep(CONTACTS_TIMEOUT_MS, null, { signal: timer.signal }).then(() => {
        throw new StatusPostError("STATUS_CONTACTS_UNAVAILABLE");
      }),
    ]);
    do await sleep(EVENT_FLUSH_MS);
    while (sock.ev.isBuffering?.() && Date.now() < deadline);
  } catch (error) {
    if (error instanceof StatusPostError) throw error;
    throw new StatusPostError("STATUS_CONTACTS_UNAVAILABLE", { cause: error });
  } finally {
    timer.abort();
    sock.ev.off("contacts.upsert", collect);
  }

  const contacts = new Map();
  const self = toPn(sock.user.id);
  for (const contact of seen.values()) {
    const pn = await contactPhone(sock, contact);
    if (pn && pn !== self) contacts.set(pn, String(contact.name).trim().slice(0, 128));
  }
  if (!contacts.size) throw new StatusPostError("STATUS_CONTACTS_UNAVAILABLE");
  return contacts;
}

const inFlight = new WeakMap();

/** The phone's saved contacts as `Map<phone JID, saved name>`, without self. */
function fetchContacts(sock) {
  if (!sock) return Promise.reject(new StatusPostError("STATUS_CONTACTS_UNAVAILABLE"));
  let pending = inFlight.get(sock);
  if (!pending) {
    pending = readContacts(sock).finally(() => inFlight.delete(sock));
    inFlight.set(sock, pending);
  }
  return pending;
}

/** The phone never shows a status to a blocked account. */
async function withoutBlocked(sock, recipients) {
  let blocked;
  try {
    blocked = await sock.fetchBlocklist();
    if (!Array.isArray(blocked)) throw new Error("no blocklist");
    const phones = new Set(blocked.map(toPn).filter(Boolean));
    const lids = new Set(blocked.filter(isLid).map(normalizeJid));
    const remaining = recipients.filter((pn) => !phones.has(pn));
    if (!lids.size || !remaining.length) return remaining;
    const mapped = new Map();
    for (const row of (await sock.signalRepository.lidMapping.getLIDsForPNs(remaining)) || []) {
      mapped.set(toPn(row.pn), normalizeJid(row.lid));
    }
    // A contact with no known LID cannot be proven unblocked, so it is left out.
    return remaining.filter((pn) => mapped.get(pn) && !lids.has(mapped.get(pn)));
  } catch (error) {
    throw new StatusPostError("STATUS_BLOCKLIST_UNAVAILABLE", { cause: error });
  }
}

/** The statusJidList for one post, the linked account included. */
async function resolveAudience(input, sock) {
  const { mode, jids } = parseAudience(input);
  const contacts = await fetchContacts(sock);
  const named = new Set(jids);
  const wanted = [...contacts.keys()].filter(
    (pn) => mode === "all" || (mode === "only") === named.has(pn),
  );
  const recipients = await withoutBlocked(sock, wanted);
  if (!recipients.length) throw new StatusPostError("STATUS_AUDIENCE_EMPTY");
  const self = toPn(sock.user.id);
  if (!self) throw new StatusPostError("STATUS_CONTACTS_UNAVAILABLE");
  return [...recipients, self];
}

function statusKind(mime) {
  const type = String(mime || "")
    .split("/")[0]
    .toLowerCase();
  if (type === "image" || type === "video") return type;
  return type === "audio" ? "voice" : null;
}

const optionalSeconds = (value) =>
  value === undefined || value === null || value === "" ? undefined : Number(value);

/**
 * Convert an upload into the file a status post sends, written to `target`.
 * Returns the metadata stored with the schedule (the audience excluded).
 */
async function prepareStatusMedia({ bytes, mimeType, fileName, start, duration, caption, target }) {
  const kind = statusKind(mimeType);
  if (!kind) throw new StatusPostError("STATUS_MEDIA_UNSUPPORTED_TYPE");
  if (kind === "voice" && caption) throw new StatusPostError("STATUS_VOICE_TEXT");
  const dir = fs.mkdtempSync(path.join(ensureDataDir("media"), "status-"));
  try {
    const input = path.join(dir, "upload");
    fs.writeFileSync(input, bytes);
    const result = await prepare({
      inputPath: input,
      kind,
      outputDir: dir,
      start: kind === "image" ? undefined : optionalSeconds(start),
      duration: kind === "image" ? undefined : optionalSeconds(duration),
    });
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.renameSync(result.path, target);
    return {
      kind: kind === "voice" ? "audio" : kind,
      mimeType: result.mimetype,
      fileName: fileName || null,
      seconds: result.seconds,
      width: result.width,
      height: result.height,
      waveform: result.waveform?.toString("base64"),
    };
  } catch (error) {
    if (error instanceof StatusMediaError) {
      throw new StatusPostError(`STATUS_MEDIA_${error.code}`, { cause: error });
    }
    throw error;
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

/** `sendMessage` content and options for a stored status job. */
function buildStatusPost(job, bytes) {
  const { kind, mimeType: mimetype, seconds, width, height, waveform } = job.media;
  const caption = job.message || undefined;
  if (kind === "image") return { content: { image: bytes, mimetype, caption }, options: {} };
  if (kind === "video") {
    return {
      content: { video: bytes, mimetype, caption, seconds, width, height },
      options: {},
    };
  }
  if (kind !== "audio") throw new StatusPostError("STATUS_MEDIA_UNSUPPORTED_TYPE");
  return {
    content: {
      audio: bytes,
      mimetype,
      ptt: true,
      seconds,
      waveform: Buffer.from(waveform || "", "base64"),
    },
    options: { backgroundColor: VOICE_BACKGROUND },
  };
}

module.exports = {
  STATUS_JID,
  STATUS_UPLOAD_MAX_BYTES,
  StatusPostError,
  buildStatusPost,
  fetchContacts,
  parseAudience,
  prepareStatusMedia,
  resolveAudience,
};
