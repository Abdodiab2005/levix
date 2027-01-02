// The sticker library. Every call takes an owner ({ key }) and treats another
// owner's ids as missing. `key` is opaque: a sticker_owners id for a WhatsApp
// sender, or any string a caller passes. Files are content-addressed by the
// WebP's sha256 under <data>/stickers/<sha[0..2]>/ and are removed only when
// no row, of any owner, still points at that hash.
//
// The write-then-insert and the delete-then-unlink pairs are synchronous, with
// no await between them, so two requests cannot interleave halfway. A crash
// after the commit and before the unlink leaves an orphan file; the reverse
// would leave a row whose bytes are gone.

const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");

const { dataPath } = require("../config/paths.cjs");
const settings = require("../config/settings.cjs");
const store = require("../db/store.cjs");
const logger = require("../utils/logger.cjs");
const { StickerError } = require("./errors.cjs");
const webp = require("./webp.cjs");
const {
  PACK_NAME_MAX,
  PACK_SUBCOMMANDS,
  PACKS_MAX_PER_OWNER,
  STICKER_NAME_MAX,
} = require("./limits.cjs");

const SOURCES = new Set(["BOT_COMMAND", "PANEL_UPLOAD", "WHATSAPP_STICKER", "MEDIA_HUB"]);
const ID_RE = /^[0-9a-f]{16}$/;
// Letters, marks, numbers, the allowed punctuation, variation selectors and
// emoji with their modifiers. A control or bidi-format character is rejected
// before this test and is not in the class either, so a newline cannot slip
// through collapsed to a space. ZWNJ/ZWJ (Persian, Urdu, and the joiners inside
// an emoji sequence) are stripped before the test: they are only meaningful
// between two already-valid characters, which a character class cannot say.
const PACK_NAME_CHARS =
  /^[\p{L}\p{N}\p{M}\p{Extended_Pictographic}\p{Emoji_Modifier}\p{Regional_Indicator} _'’.&,-]+$/u;
const NAME_JOINERS_RE = /[\u200C\u200D]/g;
const FORBIDDEN_NAME_RE = /[\p{Cc}\u202A-\u202E\u2066-\u2069]/u;
const QUOTE_PAIRS = [
  ['"', '"'],
  ["'", "'"],
  ["“", "”"],
  ["«", "»"],
  ["„", "‟"],
  ["‹", "›"],
];
const GRAPHEMES = new Intl.Segmenter("en", { granularity: "grapheme" });
const SORTS = new Set(["newest", "oldest", "name", "recent"]);
const FILTERS = new Set(["all", "favorites", "recent", "animated", "static"]);
const DEFAULT_LIBRARY_LIMIT = 1000;
// Hard ceiling on the number of sticker libraries (owners) on one install.
// The per-owner limit bounds each library; without a global bound every
// distinct sender got a full allowance and N senders could exhaust the host
// disk (security audit X-846e36ca7a).
const MAX_OWNERS = 500;
const MAX_BATCH = 100_000;
let epoch = 0;

function assertEpoch(captured) {
  if (captured !== undefined && captured !== epoch) throw new StickerError("CANCELLED");
}

function graphemeCount(text) {
  let n = 0;
  for (const _ of GRAPHEMES.segment(text)) n += 1;
  return n;
}

// ZWNJ/ZWJ are allowed only as joiners between valid characters, so they are
// dropped before the charset test (see PACK_NAME_CHARS).
function isAllowedPackName(name) {
  return PACK_NAME_CHARS.test(name.replace(NAME_JOINERS_RE, ""));
}

// One pair of surrounding quotes is decoration, not part of the name: users
// type `!pack create "My Pack"` and `!pack create "حزمة العيد"`. A lone
// apostrophe inside a name (Abdo's pack) is not a pair and is kept.
function stripQuotes(raw) {
  const text = String(raw ?? "").trim();
  if (text.length < 2) return text;
  for (const [open, close] of QUOTE_PAIRS) {
    if (
      text.startsWith(open) &&
      text.endsWith(close) &&
      text.length > open.length + close.length - 1
    ) {
      return text.slice(open.length, text.length - close.length).trim();
    }
  }
  return text;
}

// The key a name is stored and matched by: case-insensitive, NFC. Names saved
// before NFC normalization used NFKC keys, so both forms are looked up; that
// keeps every already-stored pack addressable without a migration.
function normalizationKeys(name) {
  const keys = [name.normalize("NFC").toLowerCase()];
  const compat = name.normalize("NFKC").toLowerCase();
  if (compat !== keys[0]) keys.push(compat);
  return keys;
}

const RESERVED_PACK_NAMES = new Set();
for (const words of Object.values(PACK_SUBCOMMANDS)) {
  for (const word of words) {
    const text = String(word).replace(/\s+/g, " ").trim();
    for (const key of normalizationKeys(text)) RESERVED_PACK_NAMES.add(key);
  }
}

function newId() {
  return crypto.randomBytes(8).toString("hex");
}

function libraryLimit() {
  try {
    const value = settings.get("sticker_library_limit");
    if (Number.isFinite(value) && value >= 1) return value;
  } catch {
    // A broken settings read must not refuse every save.
  }
  return DEFAULT_LIBRARY_LIMIT;
}

function canonicalContent(buffer) {
  if (
    buffer.length < 12 ||
    buffer.toString("ascii", 0, 4) !== "RIFF" ||
    buffer.toString("ascii", 8, 12) !== "WEBP"
  )
    return buffer;
  try {
    return webp.canonical(buffer);
  } catch (error) {
    // Old library callers and API fixtures can provide opaque bytes with a
    // WebP-looking header. Keep their existing storage behavior. The studio
    // validates actual WhatsApp media before it reaches this function.
    if (error instanceof StickerError && error.code === "CORRUPT") return buffer;
    throw error;
  }
}

function bind(owner) {
  if (!owner || typeof owner.key !== "string" || !owner.key || owner.key.length > 128) {
    throw new StickerError("INVALID_OPTIONS", { field: "owner" });
  }
  return { key: owner.key };
}

function eachId(ids, field = "ids") {
  if (!Array.isArray(ids) || ids.length > MAX_BATCH) {
    throw new StickerError("INVALID_OPTIONS", { field });
  }
  for (const id of ids) {
    if (typeof id !== "string" || !ID_RE.test(id)) {
      throw new StickerError("INVALID_OPTIONS", { field });
    }
  }
  return ids;
}

function sanitizeStickerName(raw) {
  if (raw == null) return "";
  if (typeof raw !== "string") throw new StickerError("INVALID_OPTIONS", { field: "name" });
  const text = raw.replace(/\p{Cc}/gu, "").trim();
  return [...text].slice(0, STICKER_NAME_MAX).join("");
}

// The one entry point for a pack name: a single surrounding quote pair is
// decoration (see stripQuotes), a control or bidi-format character is refused
// outright rather than collapsed away, then NFC, collapsed internal runs of
// whitespace, a grapheme-count length check, and a charset test. Returns the
// stored name plus every key it may already live under (NFC now, NFKC for
// packs stored before this normalization).
function normalizePackName(raw) {
  if (typeof raw !== "string") throw new StickerError("INVALID_NAME");
  const stripped = stripQuotes(raw);
  if (FORBIDDEN_NAME_RE.test(stripped)) {
    throw new StickerError("INVALID_NAME", { reason: "forbidden" });
  }
  const name = stripped.normalize("NFC").replace(/\s+/g, " ").trim();
  const length = graphemeCount(name);
  if (length < 1 || length > PACK_NAME_MAX || !isAllowedPackName(name)) {
    throw new StickerError("INVALID_NAME");
  }
  const nameKeys = normalizationKeys(name);
  if (nameKeys.some((key) => RESERVED_PACK_NAMES.has(key))) {
    throw new StickerError("INVALID_NAME", { reason: "reserved" });
  }
  return { name, nameKey: nameKeys[0], nameKeys };
}

// A name may have been stored under the NFC or the NFKC key, so every lookup
// checks both. The first match wins.
function packByAnyKey(bound, nameKeys) {
  for (const key of nameKeys) {
    const row = store.stickerPackByKey(bound.key, key);
    if (row) return row;
  }
  return null;
}

function isUnique(error) {
  return /UNIQUE constraint failed/i.test(String(error?.message || ""));
}

function storageError(error) {
  if (error?.code === "EACCES" || error?.code === "ENOSPC" || error?.code === "EROFS") {
    return new StickerError("STORAGE_UNAVAILABLE", {}, { cause: error });
  }
  return error;
}

// Every sticker file path is built here, from a hash read back from the
// database. A restored backup carries its own rows, so the hash is checked
// before it becomes part of a path.
const SHA256_RE = /^[0-9a-f]{64}$/;

function bucket(sha) {
  if (!SHA256_RE.test(String(sha))) throw new StickerError("NOT_FOUND");
  return dataPath("stickers", sha.slice(0, 2));
}

function webpPath(sha) {
  return path.join(bucket(sha), `${sha}.webp`);
}

function thumbPath(sha) {
  return path.join(bucket(sha), `${sha}.thumb.webp`);
}

// The sound of a video sticker. WebP cannot carry audio, so it is a file beside
// the image. Its name holds the owner as well as the image hash: two people can
// save the same image, and each one's sticker plays only the sound that owner
// gave it. The owner part is a hash of the owner key, so the name is always 16
// hex characters whatever the key holds.
function audioPath(sha, owner) {
  const tag = crypto.createHash("sha256").update(`levix-sticker-owner|${owner}`).digest("hex");
  return path.join(bucket(sha), `${sha}.${tag.slice(0, 16)}.audio.ogg`);
}

// The name Levix 5.2.3 used: the image hash alone, so the first sound saved
// for an image played for every owner of that image. Never written now. It is
// read only while one sticker uses the image, and handed to that sticker's
// owner before a second owner saves the same image (claimLegacyAudio).
function legacyAudioPath(sha) {
  return path.join(bucket(sha), `${sha}.audio.ogg`);
}

function isFile(file) {
  try {
    return fs.statSync(file).isFile();
  } catch {
    return false;
  }
}

/** The sound file of one sticker row, or null when it has none. */
function rowAudioPath(row) {
  const own = audioPath(row.sha256, row.owner);
  if (isFile(own)) return own;
  const legacy = legacyAudioPath(row.sha256);
  return isFile(legacy) && store.stickerShaCount(row.sha256) === 1 ? legacy : null;
}

function claimLegacyAudio(sha) {
  const legacy = legacyAudioPath(sha);
  if (!isFile(legacy)) return;
  const owners = store.stickerOwnersBySha(sha);
  if (owners.length !== 1) return;
  const target = audioPath(sha, owners[0]);
  try {
    if (isFile(target)) fs.rmSync(legacy, { force: true });
    else fs.renameSync(legacy, target);
  } catch (error) {
    throw storageError(error);
  }
}

function writeAtomic(target, buffer) {
  const dir = path.dirname(target);
  const tmp = path.join(
    dir,
    `.${path.basename(target)}.${crypto.randomBytes(6).toString("hex")}.tmp`,
  );
  try {
    // Inside the catch: a read-only stickers directory fails here (EACCES),
    // and that has to become STORAGE_UNAVAILABLE rather than a raw fs error.
    fs.mkdirSync(dir, { recursive: true });
    const fd = fs.openSync(tmp, "w", 0o644);
    try {
      fs.writeSync(fd, buffer);
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    fs.renameSync(tmp, target);
  } catch (error) {
    try {
      fs.rmSync(tmp, { force: true });
    } catch {
      // The original error is the one the caller needs.
    }
    throw storageError(error);
  }
}

function writeIfAbsent(target, buffer) {
  if (fs.existsSync(target)) return;
  writeAtomic(target, buffer);
}

function rmQuiet(file) {
  try {
    fs.rmSync(file, { force: true });
  } catch (error) {
    logger.warn({ err: error }, "[Stickers] failed to remove an unreferenced file");
  }
}

/** Remove a file that must not survive; failing to is a storage error. */
function removeOrFail(file) {
  try {
    fs.rmSync(file, { force: true });
  } catch (error) {
    throw storageError(error);
  }
}

function removeIfOrphan(sha) {
  if (!sha || store.stickerShaCount(sha) > 0) return;
  rmQuiet(webpPath(sha));
  rmQuiet(thumbPath(sha));
  rmQuiet(legacyAudioPath(sha));
  try {
    fs.rmdirSync(bucket(sha));
  } catch {
    // The bucket still holds another hash, or is already gone.
  }
}

function versionOf(sha) {
  return String(sha || "").slice(0, 12);
}

function stickerDto(row, packIds) {
  const version = versionOf(row.sha256);
  const hasAudio = rowAudioPath(row) !== null;
  return {
    id: row.id,
    name: row.name,
    animated: !!row.animated,
    width: row.width,
    height: row.height,
    durationMs: row.duration_ms,
    fileSize: row.file_size,
    sourceMime: row.source_mime,
    source: row.source,
    favorite: !!row.is_favorite,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    lastUsedAt: row.last_used_at,
    packIds: packIds || [],
    url: `/dashboard/api/stickers/${row.id}/file?v=${version}`,
    thumbUrl: `/dashboard/api/stickers/${row.id}/thumb?v=${version}`,
    hasAudio,
    audioUrl: hasAudio ? `/dashboard/api/stickers/${row.id}/audio?v=${version}` : null,
  };
}

const PACK_PREVIEW_COUNT = 4;

function toPreview(row) {
  return { sticker_id: row.id, sha256: row.sha256 };
}

function thumbUrlOf(id, sha) {
  return `/dashboard/api/stickers/${id}/thumb?v=${versionOf(sha)}`;
}

// previews: the first few stickers of the pack, in pack order. Without them a
// pack shows its cover alone.
function packDto(row, previews) {
  const coverUrl = row.cover_id && row.cover_sha ? thumbUrlOf(row.cover_id, row.cover_sha) : null;
  const previewUrls = (previews || [])
    .slice(0, PACK_PREVIEW_COUNT)
    .map((item) => thumbUrlOf(item.sticker_id, item.sha256));
  return {
    id: row.id,
    name: row.name,
    count: row.item_count,
    coverUrl,
    previewUrls: previewUrls.length ? previewUrls : coverUrl ? [coverUrl] : [],
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function present(bound, row) {
  if (!row) throw new StickerError("NOT_FOUND");
  const membership = store.stickerPackMembership(bound.key, [row.id]);
  return stickerDto(row, membership.get(row.id) || []);
}

function presentMany(bound, rows) {
  if (!rows.length) return [];
  const membership = store.stickerPackMembership(
    bound.key,
    rows.map((row) => row.id),
  );
  return rows.map((row) => stickerDto(row, membership.get(row.id) || []));
}

function requireStickerRow(bound, id) {
  if (typeof id !== "string" || !ID_RE.test(id)) {
    throw new StickerError("INVALID_OPTIONS", { field: "id" });
  }
  const row = store.stickerGet(bound.key, id);
  if (!row) throw new StickerError("NOT_FOUND");
  return row;
}

function requirePack(bound, id) {
  if (typeof id !== "string" || !ID_RE.test(id)) {
    throw new StickerError("INVALID_OPTIONS", { field: "packId" });
  }
  const pack = store.stickerPackGet(bound.key, id);
  if (!pack) throw new StickerError("NOT_FOUND");
  return pack;
}

function fileNameFor(sticker, ext) {
  const raw = sticker?.name ? String(sticker.name) : sticker.id;
  const cleaned = raw
    .replace(/[\\/:*?"<>|]/g, " ")
    .replace(/\p{Cc}/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
  const base = [...cleaned].slice(0, STICKER_NAME_MAX).join("") || sticker.id;
  return `${base}.${ext}`;
}

function integerOrNull(value) {
  if (value == null || value === "") return null;
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0) return null;
  return Math.round(n);
}

function saveSticker(owner, input) {
  assertEpoch(input?.epoch);
  const bound = bind(owner);
  const sourceBuffer = input?.buffer;
  if (!Buffer.isBuffer(sourceBuffer) || sourceBuffer.length === 0)
    throw new StickerError("NO_MEDIA");
  const buffer = canonicalContent(sourceBuffer);
  if (!SOURCES.has(input.source)) throw new StickerError("INVALID_OPTIONS", { field: "source" });
  const name = sanitizeStickerName(input.name);
  const sha = crypto.createHash("sha256").update(buffer).digest("hex");
  const thumb =
    Buffer.isBuffer(input.thumbBuffer) && input.thumbBuffer.length ? input.thumbBuffer : null;
  const audio =
    Buffer.isBuffer(input.audioBuffer) && input.audioBuffer.length ? input.audioBuffer : null;

  const existing = store.stickerFindBySha(bound.key, sha);
  if (existing) {
    // The row won the race against a deleted file. Put the bytes back, still
    // one copy, and hand the original sticker back.
    writeIfAbsent(webpPath(sha), buffer);
    if (thumb) writeIfAbsent(thumbPath(sha), thumb);
    if (audio && !rowAudioPath(existing)) writeIfAbsent(audioPath(sha, bound.key), audio);
    return {
      sticker: present(bound, store.stickerGet(bound.key, existing.id)),
      created: false,
    };
  }

  const limit = libraryLimit();
  // Bound the number of libraries too: each owner carries a full per-owner
  // allowance, so an unbounded owner count is unbounded disk use
  // (security audit X-846e36ca7a). The panel owner is never refused.
  if (bound.key !== "panel") {
    const owners = store.stickerOwnerCount();
    const isNew = store.stickerCount(bound.key) === 0;
    if (isNew && owners >= MAX_OWNERS) {
      throw new StickerError("LIBRARY_FULL", { limit: MAX_OWNERS });
    }
  }
  if (store.stickerCount(bound.key) >= limit) {
    throw new StickerError("LIBRARY_FULL", { limit });
  }

  const id = newId();
  const now = Date.now();
  try {
    claimLegacyAudio(sha);
    writeIfAbsent(webpPath(sha), buffer);
    if (thumb) writeIfAbsent(thumbPath(sha), thumb);
    // No row of this owner uses this image yet, so a sound file under the
    // owner's name is left over from a delete that could not remove it. The
    // new row gets the sound it came with, or none.
    if (audio) writeAtomic(audioPath(sha, bound.key), audio);
    else removeOrFail(audioPath(sha, bound.key));
    store.stickerInsert({
      id,
      owner: bound.key,
      sha256: sha,
      name,
      animated: !!input.animated,
      width: integerOrNull(input.width),
      height: integerOrNull(input.height),
      durationMs: integerOrNull(input.durationMs),
      fileSize: buffer.length,
      source: input.source,
      sourceMime: input.sourceMime == null ? null : String(input.sourceMime),
      favorite: 0,
      createdAt: now,
      updatedAt: now,
      lastUsedAt: null,
    });
  } catch (error) {
    if (isUnique(error)) {
      const raced = store.stickerFindBySha(bound.key, sha);
      if (raced) return { sticker: present(bound, raced), created: false };
    }
    if (audio && !store.stickerFindBySha(bound.key, sha)) rmQuiet(audioPath(sha, bound.key));
    removeIfOrphan(sha);
    throw storageError(error);
  }
  return { sticker: present(bound, store.stickerGet(bound.key, id)), created: true };
}

function hasRoom(owner) {
  const bound = bind(owner);
  return store.stickerCount(bound.key) < libraryLimit();
}

function findStickerByContent(owner, buffer) {
  const bound = bind(owner);
  if (!Buffer.isBuffer(buffer) || !buffer.length) throw new StickerError("NOT_FOUND");
  const sha = crypto.createHash("sha256").update(canonicalContent(buffer)).digest("hex");
  return present(bound, store.stickerFindBySha(bound.key, sha));
}

function getSticker(owner, id) {
  const bound = bind(owner);
  return present(bound, requireStickerRow(bound, id));
}

function readBytes(owner, id, which) {
  const bound = bind(owner);
  const row = requireStickerRow(bound, id);
  const file =
    which === "thumb"
      ? thumbPath(row.sha256)
      : which === "audio"
        ? rowAudioPath(row)
        : webpPath(row.sha256);
  // A sticker without sound is an ordinary "no audio", not a damaged library.
  if (file === null) throw new StickerError("NOT_FOUND");
  try {
    return fs.readFileSync(file);
  } catch (error) {
    // A sticker without a thumbnail (an older row, a restored backup) previews
    // as its own image instead of a broken one.
    if (which === "thumb" && error?.code === "ENOENT") return readBytes(owner, id, "file");
    // A sticker without sound is an ordinary "no audio", not a damaged library.
    if (which !== "audio") {
      logger.error({ err: error, stickerId: id }, "[Stickers] library row has no file");
    }
    throw new StickerError("NOT_FOUND");
  }
}

function readStickerFile(owner, id) {
  return readBytes(owner, id, "file");
}

function readThumbnail(owner, id) {
  return readBytes(owner, id, "thumb");
}

function readAudio(owner, id) {
  return readBytes(owner, id, "audio");
}

function listStickers(owner, query = {}) {
  const bound = bind(owner);
  const sort = query.sort || "newest";
  const filter = query.filter || "all";
  if (!SORTS.has(sort)) throw new StickerError("INVALID_OPTIONS", { field: "sort" });
  if (!FILTERS.has(filter)) throw new StickerError("INVALID_OPTIONS", { field: "filter" });
  const pack = query.pack ?? null;
  if (pack != null && pack !== "none" && (typeof pack !== "string" || !ID_RE.test(pack))) {
    throw new StickerError("INVALID_OPTIONS", { field: "pack" });
  }
  const limit = query.limit == null ? 60 : query.limit;
  const offset = query.offset == null ? 0 : query.offset;
  if (!Number.isInteger(limit) || limit < 1 || limit > 200) {
    throw new StickerError("INVALID_OPTIONS", { field: "limit" });
  }
  if (!Number.isInteger(offset) || offset < 0) {
    throw new StickerError("INVALID_OPTIONS", { field: "offset" });
  }
  const q = query.q == null ? "" : String(query.q);
  if (q.length > 200) throw new StickerError("INVALID_OPTIONS", { field: "q" });
  const { rows, total } = store.stickerQuery(bound.key, {
    q,
    sort,
    filter,
    pack,
    limit,
    offset,
  });
  return { items: presentMany(bound, rows), total };
}

function updateSticker(owner, id, patch = {}) {
  const bound = bind(owner);
  const row = requireStickerRow(bound, id);
  const fields = {};
  if (patch.name !== undefined) fields.name = sanitizeStickerName(patch.name);
  if (patch.favorite !== undefined) {
    if (typeof patch.favorite !== "boolean") {
      throw new StickerError("INVALID_OPTIONS", { field: "favorite" });
    }
    fields.isFavorite = patch.favorite;
  }
  if (Object.keys(fields).length) {
    fields.updatedAt = Date.now();
    store.stickerUpdate(row.id, fields);
  }
  return present(bound, store.stickerGet(bound.key, row.id));
}

function deleteStickers(owner, ids, options = {}) {
  assertEpoch(options.epoch);
  const bound = bind(owner);
  const list = eachId(ids);
  const rows = list.map((id) => requireStickerRow(bound, id));
  if (!options.confirm) {
    for (const row of rows) {
      const packs = store.stickerPacksUsing(bound.key, row.id);
      if (packs.length) throw new StickerError("IN_USE", { packs });
    }
  }
  const shas = store.withImmediateTransaction(() => {
    const touched = new Set();
    for (const row of rows) {
      for (const pack of store.stickerPackIdsOf(row.id)) touched.add(pack.pack_id);
    }
    for (const row of rows) store.stickerDelete(row.id);
    for (const packId of touched) store.stickerPackRenumber(packId);
    return rows.map((row) => row.sha256);
  });
  for (const row of rows) rmQuiet(audioPath(row.sha256, row.owner));
  for (const sha of new Set(shas)) removeIfOrphan(sha);
  return { deleted: rows.map((row) => row.id) };
}

function applyEach(owner, ids, fn) {
  const bound = bind(owner);
  const list = eachId(ids);
  let affected = 0;
  const skipped = [];
  for (const id of list) {
    const row = store.stickerGet(bound.key, id);
    if (!row) {
      skipped.push({ id, code: "NOT_FOUND" });
      continue;
    }
    if (fn(row)) affected += 1;
  }
  return { affected, skipped };
}

function setFavorite(owner, ids, favorite) {
  if (typeof favorite !== "boolean") {
    throw new StickerError("INVALID_OPTIONS", { field: "favorite" });
  }
  const now = Date.now();
  return applyEach(owner, ids, (row) => {
    store.stickerUpdate(row.id, { isFavorite: favorite, updatedAt: now });
    return true;
  });
}

function touch(owner, ids) {
  const now = Date.now();
  return applyEach(owner, ids, (row) => {
    store.stickerUpdate(row.id, { lastUsedAt: now });
    return true;
  });
}

function createPack(owner, name) {
  const bound = bind(owner);
  const parsed = normalizePackName(name);
  if (packByAnyKey(bound, parsed.nameKeys)) {
    throw new StickerError("PACK_EXISTS", { name: parsed.name });
  }
  if (store.stickerPackCount(bound.key) >= PACKS_MAX_PER_OWNER) {
    throw new StickerError("PACK_LIMIT", { limit: PACKS_MAX_PER_OWNER });
  }
  const now = Date.now();
  const id = newId();
  try {
    store.stickerPackInsert({
      id,
      owner: bound.key,
      name: parsed.name,
      nameKey: parsed.nameKey,
      createdAt: now,
      updatedAt: now,
    });
  } catch (error) {
    if (isUnique(error)) throw new StickerError("PACK_EXISTS", { name: parsed.name });
    throw error;
  }
  return packDto(store.stickerPackGet(bound.key, id));
}

function listPacks(owner) {
  const bound = bind(owner);
  const previews = store.stickerPackPreviews(bound.key, PACK_PREVIEW_COUNT);
  return store.stickerPackList(bound.key).map((row) => packDto(row, previews.get(row.id)));
}

function getPack(owner, id) {
  const bound = bind(owner);
  const pack = requirePack(bound, id);
  const rows = store.stickerPackItems(pack.id);
  return {
    pack: packDto(pack, rows.slice(0, PACK_PREVIEW_COUNT).map(toPreview)),
    items: presentMany(bound, rows),
  };
}

function updatePack(owner, id, name) {
  const bound = bind(owner);
  const pack = requirePack(bound, id);
  const parsed = normalizePackName(name);
  const other = packByAnyKey(bound, parsed.nameKeys);
  if (other && other.id !== pack.id) throw new StickerError("PACK_EXISTS", { name: parsed.name });
  store.stickerPackRename(pack.id, parsed.name, parsed.nameKey, Date.now());
  return packDto(store.stickerPackGet(bound.key, pack.id));
}

function deletePack(owner, id, options = {}) {
  const bound = bind(owner);
  const pack = requirePack(bound, id);
  const removed = store.withImmediateTransaction(() => {
    const exclusive = options.deleteStickers ? store.stickerPackExclusive(pack.id) : [];
    store.stickerPackDelete(pack.id);
    for (const item of exclusive) store.stickerDelete(item.id);
    return exclusive;
  });
  for (const item of removed) {
    rmQuiet(audioPath(item.sha256, bound.key));
    removeIfOrphan(item.sha256);
  }
  return { deletedPack: pack.id, deletedStickers: removed.map((item) => item.id) };
}

function findPackByName(owner, name) {
  const bound = bind(owner);
  let parsed;
  try {
    parsed = normalizePackName(name);
  } catch (error) {
    if (error instanceof StickerError && error.code === "INVALID_NAME") return null;
    throw error;
  }
  const row = packByAnyKey(bound, parsed.nameKeys);
  return row ? packDto(row) : null;
}

// Resolve the pack a rename refers to when the sender did not use `|`: the
// longest leading run of words that names an existing pack is the target and
// everything after it is the new name. `!pack rename My Pack New Name` moves
// `My Pack` to `New Name`; `!pack rename حزمة العيد عيد` moves `حزمة` to
// `العيد عيد` only if `حزمة العيد` itself is not a pack. A quoted pair is
// handled by normalizePackName inside findPackByName, so `"My Pack"` matches.
function findLeadingPackName(owner, text) {
  const bound = bind(owner);
  const raw = String(text ?? "").trim();
  if (!raw) return null;
  const words = raw.split(/\s+/);
  for (let count = words.length - 1; count >= 1; count -= 1) {
    const candidate = words.slice(0, count).join(" ");
    let pack;
    try {
      pack = findPackByName(bound, candidate);
    } catch (error) {
      if (error instanceof StickerError && error.code === "INVALID_NAME") continue;
      throw error;
    }
    if (pack) return { pack, newName: words.slice(count).join(" ").trim() };
  }
  return null;
}

function membershipResult(bound, packId, ids, mutate) {
  const list = eachId(ids);
  return store.withImmediateTransaction(() => {
    const pack = requirePack(bound, packId);
    let affected = 0;
    const skipped = [];
    const now = Date.now();
    for (const id of list) {
      const sticker = store.stickerGet(bound.key, id);
      if (!sticker) {
        skipped.push({ id, code: "NOT_FOUND" });
        continue;
      }
      if (mutate(pack, sticker, now)) affected += 1;
    }
    return { affected, skipped };
  });
}

function addToPack(owner, packId, ids, options = {}) {
  assertEpoch(options.epoch);
  const bound = bind(owner);
  return membershipResult(bound, packId, ids, (pack, sticker, now) =>
    store.stickerPackAdd(pack.id, sticker.id, now),
  );
}

function removeFromPack(owner, packId, ids, options = {}) {
  assertEpoch(options.epoch);
  const bound = bind(owner);
  return membershipResult(bound, packId, ids, (pack, sticker) =>
    store.stickerPackRemoveItem(pack.id, sticker.id),
  );
}

function moveToPack(owner, ids, packId, options = {}) {
  const bound = bind(owner);
  const list = eachId(ids);
  const fromPackId = options.fromPackId;
  return store.withImmediateTransaction(() => {
    const pack = requirePack(bound, packId);
    const from = fromPackId == null ? null : requirePack(bound, fromPackId);
    let affected = 0;
    const skipped = [];
    const now = Date.now();
    for (const id of list) {
      const sticker = store.stickerGet(bound.key, id);
      if (!sticker) {
        skipped.push({ id, code: "NOT_FOUND" });
        continue;
      }
      if (from) {
        if (from.id !== pack.id) store.stickerPackRemoveItem(from.id, sticker.id);
      } else {
        for (const membership of store.stickerPackIdsOf(sticker.id)) {
          if (membership.pack_id === pack.id) continue;
          if (!store.stickerPackGet(bound.key, membership.pack_id)) continue;
          store.stickerPackRemoveItem(membership.pack_id, sticker.id);
        }
      }
      store.stickerPackAdd(pack.id, sticker.id, now);
      affected += 1;
    }
    return { affected, skipped };
  });
}

function reorderPack(owner, packId, ids) {
  const bound = bind(owner);
  const list = eachId(ids);
  store.withImmediateTransaction(() => {
    const pack = requirePack(bound, packId);
    if (!store.stickerPackReorder(pack.id, list)) {
      throw new StickerError("INVALID_OPTIONS", { field: "ids" });
    }
  });
  return { ok: true };
}

function mergePacks(owner, sourceId, intoPackId) {
  const bound = bind(owner);
  if (sourceId === intoPackId) throw new StickerError("INVALID_OPTIONS", { field: "intoPackId" });
  const moved = store.withImmediateTransaction(() => {
    const source = requirePack(bound, sourceId);
    const target = requirePack(bound, intoPackId);
    const items = store.stickerPackItems(source.id);
    const now = Date.now();
    let added = 0;
    for (const item of items) {
      if (store.stickerPackAdd(target.id, item.id, now)) added += 1;
    }
    store.stickerPackDelete(source.id);
    store.stickerPackRenumber(target.id);
    return added;
  });
  return { pack: packDto(store.stickerPackGet(bound.key, intoPackId)), moved };
}

function resetForActivation() {
  require("./jobs.cjs").cancelAll();
  epoch++;
  try {
    require("./uploads.cjs").discardAll();
  } catch (error) {
    logger.warn({ err: error }, "[Stickers] failed to discard uploads");
  }
}

function clearAll() {
  resetForActivation();
  store.stickerClearAll();
  try {
    // discardAll() forgets upload ids even when file deletion fails. Unlink
    // must also remove those bytes before a different account can pair.
    fs.rmSync(dataPath("tmp", "stickers"), { recursive: true, force: true });
    fs.rmSync(dataPath("stickers"), { recursive: true, force: true });
  } catch (error) {
    logger.error({ err: error }, "[Stickers] failed to remove sticker files");
    throw new StickerError("STORAGE_UNAVAILABLE", {}, { cause: error });
  }
}

module.exports = {
  resetForActivation,
  saveSticker,
  hasRoom,
  findStickerByContent,
  getSticker,
  readStickerFile,
  readThumbnail,
  listStickers,
  updateSticker,
  deleteStickers,
  setFavorite,
  touch,
  createPack,
  listPacks,
  getPack,
  updatePack,
  deletePack,
  findPackByName,
  findLeadingPackName,
  normalizePackName,
  stripQuotes,
  addToPack,
  removeFromPack,
  moveToPack,
  reorderPack,
  mergePacks,
  clearAll,
  epoch: () => epoch,
  fileNameFor,
  webpPath,
  thumbPath,
  audioPath,
  legacyAudioPath,
  readAudio,
};
