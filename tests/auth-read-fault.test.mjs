// A transient storage read fault must never look like "no credentials": the
// old code minted fresh creds and overwrote the stored WhatsApp identity
// (security audit F-4566021da8). The strict creds read now lets the fault
// abort socket construction instead.

import { equal, finish, ok, require as harnessRequire, section, useTempDataDir } from "./harness.mjs";

useTempDataDir("levix-auth-read-fault");
const store = harnessRequire("./src/db/store.cjs");
const { useDatabaseAuthState } = await import("../src/auth/use-database-auth-state.js");

section("a stored credential survives a read fault");

// First boot on a fresh store: the empty creds row is minted and written.
const first = await useDatabaseAuthState();
ok("a fresh install initializes credentials", Boolean(first.state.creds));
const realAuthRead = store.authRead;
const stored = realAuthRead.call(store, "creds");
ok("the creds row exists", typeof stored === "string" && stored.length > 0);

// Now the storage layer faults on every read — a transient SQLite error, not
// an empty database.
store.authRead = () => {
  throw new Error("SQLITE_IOERR: disk I/O error");
};

let rejected = null;
try {
  await useDatabaseAuthState();
} catch (error) {
  rejected = error;
}
ok("a read fault aborts startup instead of initializing", rejected !== null);

// Restore the store and prove the original identity is untouched: no second
// creds row was written over it.
store.authRead = realAuthRead;
const after = store.authRead("creds");
equal("the stored credentials are byte-identical", after, stored);

section("an empty store still initializes");

store.authRemove("creds");
const fresh = await useDatabaseAuthState();
ok("a genuinely absent row mints new credentials", Boolean(fresh.state.creds));

finish();