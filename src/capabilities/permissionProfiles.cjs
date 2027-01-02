// Per-person, per-scope permission profiles and grants (docs/plans/v6/PERMISSIONS.md).
//
// A profile belongs to one WhatsApp person in one scope (a group JID or "private").
// Matching uses only canonical JIDs and verified lid_mapping aliases — never
// numeric equality across PN/LID or unverified secondary contact columns.

const crypto = require("node:crypto");
const { q } = require("../db/db.cjs");
const { withImmediateTransaction } = require("../db/store.cjs");
const runtimeConfig = require("../config/runtime-config.cjs");
const { COMMAND_KEYS } = require("../automation/commandEligibility.cjs");
const { canonicalJid } = require("../messaging/router.cjs");
const { verifiedIdentityAliases } = require("./actors.cjs");

const PRIVATE_SCOPE = "private";
const ACTION_GRANTS = Object.freeze([
  "action:send_elsewhere",
  "action:schedule",
  "action:ai",
]);
const ACTION_GRANT_SET = new Set(ACTION_GRANTS);
// `group` is the `!group` command router; each sub-command is granted as `command:group:<sub>`.
const KNOWN_COMMAND_KEYS = Object.freeze(COMMAND_KEYS.filter((key) => key !== "group"));
const KNOWN_COMMAND_SET = new Set(KNOWN_COMMAND_KEYS);

function profileError(code, message) {
  return Object.assign(new Error(message), { code });
}

function sqlIn(values) {
  return values.map(() => "?").join(", ");
}

function validatePerson(personJid) {
  if (typeof personJid !== "string") {
    throw profileError("INVALID_PERSON", "Person must be a WhatsApp user JID");
  }
  const canon = canonicalJid(personJid);
  if (!canon || canon.endsWith("@g.us")) {
    throw profileError("INVALID_PERSON", `Invalid person JID: ${personJid}`);
  }
  return canon;
}

function validateScope(scope) {
  if (typeof scope !== "string") {
    throw profileError("INVALID_SCOPE", "Scope must be a group JID or 'private'");
  }
  const trimmed = scope.trim();
  if (trimmed === PRIVATE_SCOPE) return PRIVATE_SCOPE;
  const canon = canonicalJid(trimmed);
  if (!canon?.endsWith("@g.us")) {
    throw profileError("INVALID_SCOPE", `Invalid permission profile scope: ${scope}`);
  }
  return canon;
}

function validateGrant(grant) {
  if (typeof grant !== "string") {
    throw profileError("INVALID_GRANTS", "Grant name must be a string");
  }
  if (ACTION_GRANT_SET.has(grant)) return grant;
  if (grant.startsWith("command:")) {
    const commandKey = grant.slice("command:".length);
    if (!KNOWN_COMMAND_SET.has(commandKey)) {
      throw profileError("UNKNOWN_GRANT", `Unknown command grant: ${grant}`);
    }
    if (runtimeConfig.getPermission(commandKey) === "OWNER_ONLY") {
      throw profileError("OWNER_ONLY_GRANT", `OWNER_ONLY command cannot be granted: ${grant}`);
    }
    return grant;
  }
  throw profileError("UNKNOWN_GRANT", `Unknown grant: ${grant}`);
}

function validateGrants(grants) {
  if (!Array.isArray(grants)) {
    throw profileError("INVALID_GRANTS", "Grants must be an array");
  }
  const unique = new Set();
  for (const grant of grants) {
    unique.add(validateGrant(grant));
  }
  return [...unique].sort();
}

function loadGrants(profileId) {
  return q(
    "SELECT grant_name FROM permission_grants WHERE profile_id = ? ORDER BY grant_name ASC",
  )
    .all(profileId)
    .map((row) => row.grant_name);
}

function findRowsByAliases(aliases, scope) {
  if (!Array.isArray(aliases) || !aliases.length) return [];
  if (aliases.length === 1) {
    const row = q(
      `SELECT id, person_jid, scope, created_at, updated_at
       FROM permission_profiles
       WHERE scope = ? AND person_jid = ?`,
    ).get(scope, aliases[0]);
    return row ? [row] : [];
  }
  return q(
    `SELECT id, person_jid, scope, created_at, updated_at
     FROM permission_profiles
     WHERE scope = ? AND person_jid IN (${sqlIn(aliases)})
     ORDER BY updated_at DESC, id ASC`,
  ).all(scope, ...aliases);
}

function materializeMatch(rows, preferredPerson) {
  if (!rows.length) return null;
  if (rows.length === 1) {
    const row = rows[0];
    return {
      id: row.id,
      personJid: row.person_jid,
      scope: row.scope,
      grants: loadGrants(row.id),
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }
  // If separate PN and LID profiles existed before a verified mapping joined
  // them, intersect their grants so neither profile widens the other.
  const grantSets = rows.map((row) => new Set(loadGrants(row.id)));
  const grants = [...grantSets[0]]
    .filter((grant) => grantSets.every((set) => set.has(grant)))
    .sort();
  const primary = (preferredPerson && rows.find((row) => row.person_jid === preferredPerson)) || rows[0];
  return {
    id: primary.id,
    personJid: primary.person_jid,
    scope: primary.scope,
    grants,
    createdAt: primary.created_at,
    updatedAt: primary.updated_at,
  };
}

/**
 * Hot-path lookup for `authorize.cjs`. Accepts already-verified aliases and
 * returns a profile with `grants` as a Set, or null when no profile exists.
 */
function resolveProfileForAliases(aliases, scope) {
  if (!Array.isArray(aliases) || !aliases.length || typeof scope !== "string" || !scope) {
    return null;
  }
  const matched = materializeMatch(findRowsByAliases(aliases, scope), aliases[0]);
  if (!matched) return null;
  return { ...matched, grants: new Set(matched.grants) };
}

function getProfile(personJid, scope) {
  const person = validatePerson(personJid);
  const validScope = validateScope(scope);
  const aliases = verifiedIdentityAliases(person);
  if (!aliases.length) return null;
  return materializeMatch(findRowsByAliases(aliases, validScope), person);
}

function setProfile(personJid, scope, grants) {
  const person = validatePerson(personJid);
  const validScope = validateScope(scope);
  const validGrants = validateGrants(grants);
  const aliases = verifiedIdentityAliases(person);
  const now = Date.now();

  return withImmediateTransaction(() => {
    const existing = findRowsByAliases(aliases, validScope);
    let id;
    let createdAt;

    if (existing.length) {
      const keep = existing.find((row) => row.person_jid === person) || existing[0];
      id = keep.id;
      createdAt = keep.created_at;
      for (const extra of existing) {
        if (extra.id !== id) {
          q("DELETE FROM permission_profiles WHERE id = ?").run(extra.id);
        }
      }
      q("UPDATE permission_profiles SET person_jid = ?, updated_at = ? WHERE id = ?").run(
        person,
        now,
        id,
      );
      q("DELETE FROM permission_grants WHERE profile_id = ?").run(id);
    } else {
      id = crypto.randomBytes(8).toString("hex");
      createdAt = now;
      q(
        `INSERT INTO permission_profiles (id, person_jid, scope, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?)`,
      ).run(id, person, validScope, createdAt, now);
    }

    const insertGrant = q(
      "INSERT INTO permission_grants (profile_id, grant_name) VALUES (?, ?)",
    );
    for (const grant of validGrants) {
      insertGrant.run(id, grant);
    }

    return {
      id,
      personJid: person,
      scope: validScope,
      grants: validGrants,
      createdAt,
      updatedAt: now,
    };
  });
}

function deleteProfile(personJid, scope) {
  const person = validatePerson(personJid);
  const validScope = validateScope(scope);
  const aliases = verifiedIdentityAliases(person);
  if (!aliases.length) return false;

  return withImmediateTransaction(() => {
    const { changes } = q(
      `DELETE FROM permission_profiles
       WHERE scope = ? AND person_jid IN (${sqlIn(aliases)})`,
    ).run(validScope, ...aliases);
    return changes > 0;
  });
}

function listProfiles(filter = {}) {
  const opts = filter && typeof filter === "object" ? filter : {};
  const hasScope = opts.scope !== undefined && opts.scope !== null;
  const hasPerson = opts.personJid !== undefined && opts.personJid !== null;
  const validScope = hasScope ? validateScope(opts.scope) : null;
  const aliases = hasPerson ? verifiedIdentityAliases(validatePerson(opts.personJid)) : null;

  if (hasPerson && !aliases.length) return [];

  let rows;
  if (hasScope && hasPerson) {
    rows = q(
      `SELECT id, person_jid, scope, created_at, updated_at
       FROM permission_profiles
       WHERE scope = ? AND person_jid IN (${sqlIn(aliases)})
       ORDER BY scope ASC, person_jid ASC`,
    ).all(validScope, ...aliases);
  } else if (hasScope) {
    rows = q(
      `SELECT id, person_jid, scope, created_at, updated_at
       FROM permission_profiles
       WHERE scope = ?
       ORDER BY scope ASC, person_jid ASC`,
    ).all(validScope);
  } else if (hasPerson) {
    rows = q(
      `SELECT id, person_jid, scope, created_at, updated_at
       FROM permission_profiles
       WHERE person_jid IN (${sqlIn(aliases)})
       ORDER BY scope ASC, person_jid ASC`,
    ).all(...aliases);
  } else {
    rows = q(
      `SELECT id, person_jid, scope, created_at, updated_at
       FROM permission_profiles
       ORDER BY scope ASC, person_jid ASC`,
    ).all();
  }

  return rows.map((row) => ({
    id: row.id,
    personJid: row.person_jid,
    scope: row.scope,
    grants: loadGrants(row.id),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }));
}

module.exports = {
  PRIVATE_SCOPE,
  ACTION_GRANTS,
  KNOWN_COMMAND_KEYS,
  validatePerson,
  validateScope,
  validateGrant,
  validateGrants,
  getProfile,
  setProfile,
  deleteProfile,
  listProfiles,
  resolveProfileForAliases,
};
