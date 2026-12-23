// use-database-auth-state.js
import { initAuthCreds } from "@whiskeysockets/baileys";
import { createRequire } from "module";

const require = createRequire(import.meta.url);
const { createAuthStorage } = require("./auth-storage.cjs");
const logger = require("../utils/logger.cjs");

export const AUTH_STORE_FENCED = "AUTH_STORE_FENCED";

// Baileys' `SignalDataTypeMap` names every typed record a SignalKeyStore
// holds. It is a TypeScript type with no runtime export, so the list lives
// here; `tests/auth-keystore-contract.test.mjs` parses it back out of the
// installed Baileys `lib/Types/Auth.d.ts` and fails on any drift, which is
// how a new type announces itself instead of arriving as a silent gap.
// `message-secret` is new in 7.2.0 and a custom store must accept it.
export const SIGNAL_DATA_TYPES = Object.freeze([
  "app-state-sync-key",
  "app-state-sync-version",
  "device-list",
  "identity-key",
  "lid-mapping",
  "message-secret",
  "pre-key",
  "sender-key",
  "sender-key-memory",
  "session",
  "tctoken",
]);

// One row holds one record under the flat key `${type}-${id}`, so a type that
// is the prefix of another type shares its rows: every
// `sender-key-memory-<id>` row also reads as a `sender-key` row whose id
// begins with `memory-`. Listing a type skips the ids a longer type owns.
// Derived rather than written out, so a future nested type is covered the
// moment it joins the list above.
const NESTED_ID_PREFIXES = new Map(
  SIGNAL_DATA_TYPES.map((type) => [
    type,
    Object.freeze(
      SIGNAL_DATA_TYPES.filter((other) => other !== type && other.startsWith(`${type}-`)).map(
        (other) => `${other.slice(type.length + 1)}-`,
      ),
    ),
  ]),
);

const unknownTypesSeen = new Set();

// An unknown type still lists by prefix, because that is the right answer for
// a type with no nested type under it, and refusing would break a Baileys
// release that adds one. It warns once so the gap is visible in the log as
// well as in the test.
function nestedIdPrefixes(type) {
  const known = NESTED_ID_PREFIXES.get(type);
  if (known) return known;
  if (!unknownTypesSeen.has(type)) {
    unknownTypesSeen.add(type);
    logger.warn({ type }, "[Auth] Listing an unknown Baileys key type; update SIGNAL_DATA_TYPES");
  }
  return [];
}

function fencedError() {
  const err = new Error("Auth store is fenced");
  err.code = AUTH_STORE_FENCED;
  return err;
}

// Baileys' typed shape is `{ [type]: { [id]: value } }`. The untyped shape is
// a flat id → value map left over from older sessions; the key names stay.
function collectKeyEntries(data) {
  const entries = [];
  const topKeys = Object.keys(data);
  const looksLikeTyped = topKeys.some((key) => typeof data[key] === "object" && data[key] !== null);

  if (looksLikeTyped) {
    for (const type of topKeys) {
      const typed = data[type];
      if (typeof typed !== "object" || typed === null) continue;
      for (const id of Object.keys(typed)) {
        entries.push({ key: `${type}-${id}`, value: typed[id] });
      }
    }
    return entries;
  }

  for (const id of topKeys) {
    let keyName = id;
    const base64Id = id.length > 20 && /^[A-Za-z0-9+/=]+$/.test(id);
    if (id.includes("@")) keyName = `session-${id}`;
    else if (/^\d+$/.test(id)) keyName = `pre-key-${id}`;
    else if (base64Id) keyName = `app-state-sync-key-${id}`;
    entries.push({ key: keyName, value: data[id] });
  }
  return entries;
}

export async function useDatabaseAuthState(storageType = null) {
  // SQLite unless the caller explicitly asks for the throwaway memory store.
  const resolvedType = storageType || "sqlite";
  const storage = createAuthStorage(resolvedType);
  logger.info(`[Auth] Using ${resolvedType} storage backend`);

  // Creds only. The first load runs while the socket is built, and saveCreds
  // is the `creds.update` listener (src/core/events.js). A rejection there is
  // an unhandled exception, so these three helpers still swallow. keys.get
  // and keys.set do not use them.
  const writeData = async (key, data) => {
    try {
      await storage.writeData(key, data);
    } catch (err) {
      logger.error({ err, key }, "[Auth] Failed to write data");
    }
  };

  const readData = async (key) => {
    try {
      return await storage.readData(key);
    } catch (err) {
      logger.error({ err, key }, "[Auth] Failed to read data");
      return null;
    }
  };

  const removeData = async (key) => {
    try {
      await storage.removeData(key);
    } catch (err) {
      logger.error({ err, key }, "[Auth] Failed to remove data");
    }
  };

  // load or init creds
  // A read fault must never look like absence: minting fresh creds after a
  // failed read would overwrite the stored WhatsApp identity with an empty
  // one (security audit F-4566021da8). The strict read lets the fault reach
  // socket construction, where the session's init-failure path retries and
  // surfaces it instead of silently re-pairing as a new account.
  let creds;
  try {
    creds = await storage.readData("creds");
  } catch (err) {
    logger.error({ err }, "[Auth] Failed to read credentials; refusing to initialize new ones");
    throw err;
  }
  if (!creds) {
    creds = initAuthCreds();
    await writeData("creds", creds);
    logger.info("[Auth] Initialized new credentials");
  } else {
    logger.info("[Auth] Loaded existing credentials from database");
  }

  let fenced = false;
  let fencedSaveLogged = false;
  const fence = () => {
    fenced = true;
  };

  const keys = {
    get: async (type, ids) => {
      if (fenced) throw fencedError();
      const out = {};
      await Promise.all(
        ids.map(async (id) => {
          if (fenced) throw fencedError();
          const val = await storage.readData(`${type}-${id}`);
          if (fenced) throw fencedError();
          if (val !== null && val !== undefined) out[id] = val;
        }),
      );
      if (fenced) throw fencedError();
      return out;
    },

    set: async (data) => {
      if (fenced) throw fencedError();
      const entries = collectKeyEntries(data);
      if (entries.length === 0) return;
      if (fenced) throw fencedError();
      await storage.apply(entries);
    },

    // Baileys 7.1.0 added these three to SignalKeyStore. 7.2.0 needs
    // `listIds`: it writes one `message-secret` record per message with a
    // secret, and without a way to enumerate them the records of a cleared or
    // deleted chat are never removed.
    //
    // `list` and `listIds` are async iterables by contract. Both page through
    // the rows, so the caller may delete while it walks.
    clear: async () => {
      if (fenced) throw fencedError();
      await storage.clearKeys();
    },

    list: async function* (type) {
      if (fenced) throw fencedError();
      const skip = nestedIdPrefixes(type);
      for await (const [id, value] of storage.listPrefix(`${type}-`)) {
        if (fenced) throw fencedError();
        if (skip.some((prefix) => id.startsWith(prefix))) continue;
        if (value === null || value === undefined) continue;
        yield [id, value];
      }
    },

    listIds: async function* (type) {
      if (fenced) throw fencedError();
      const skip = nestedIdPrefixes(type);
      for await (const id of storage.listPrefix(`${type}-`, { values: false })) {
        if (fenced) throw fencedError();
        if (skip.some((prefix) => id.startsWith(prefix))) continue;
        yield id;
      }
    },
  };

  const state = { creds, keys };

  const saveCreds = async () => {
    if (fenced) {
      if (!fencedSaveLogged) {
        fencedSaveLogged = true;
        logger.debug("[Auth] Ignoring saveCreds on fenced auth state");
      }
      return;
    }
    try {
      await writeData("creds", state.creds);
    } catch (err) {
      logger.error({ err }, "[Auth] Failed to save credentials");
    }
  };

  // Unlike saveCreds, a failed wipe must reject. The fence stays set so a
  // later keys.set cannot write the credentials the delete did not remove.
  const clearAll = async () => {
    fenced = true;
    try {
      if (storage.clearAll) {
        await storage.clearAll();
      } else {
        await storage.removeData("creds");
      }
      logger.info("[Auth] Cleared all authentication data");
    } catch (err) {
      logger.error({ err }, "[Auth] Failed to clear all data");
      throw err;
    }
  };

  return { state, saveCreds, clearAll, fence };
}

export default useDatabaseAuthState;
