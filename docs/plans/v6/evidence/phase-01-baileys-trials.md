# Phase 01 evidence — Baileys upgrade trials

- **Date:** 2026-12-09, 12:33Z to 13:16Z.
- **Branch / commit:** `claude/hopeful-pascal-d0659b` at `4a3e1fc`.
- **Toolchain:** node `v24.19.0`, npm `11.21.3` (scratchpad, per PHASE-00-PLAN §10.1), `.node-version` pins `24.22.2`.
- **Method:** one `npm install --save-exact @whiskeysockets/baileys@<version>` per candidate,
  then `node tests/run.mjs` in full, then `npm audit --package-lock-only`.
  `package.json` and `package-lock.json` were restored from git between candidates
  and the tree was returned to the committed `7.0.2` pin at the end.
  Nothing was committed and no version was pinned.
- **Platform:** Linux workstation only. No Android build, no Docker, no device, no WhatsApp account.

## Result

**No candidate passes. Phase 01 is BLOCKED on one upstream change.**

| Version | Exit | Files | Checks | Failed | Crashed | Wall | `npm audit` |
|---|---|---|---|---|---|---|---|
| `7.0.2` (committed) | **0** | 182 | **72077** | 0 | 0 | 441 s | 2 high |
| `7.1.0` | 1 | 182 | 72063 | 0 | **1** | 435 s | 2 high |
| `7.1.1` | 1 | 182 | 72063 | 0 | **1** | 438 s | 2 high |
| `7.2.0` | 1 | 182 | 72063 | 0 | **1** | 441 s | 2 high |

Zero assertion failures at every candidate. One test file crashes at load, the
same file each time, and its 14 checks never run: 72077 minus 14 is 72063.

The `7.0.2` row also closes out the P0 from commit `8f4ec21`: the whole suite
passes with the stdio guard in place, and the count is the Phase 00 baseline of
72072 plus the 5 new checks in `tests/crash-fatal.test.mjs`.

## The crash (CONFIRMED)

```
tests/signal-session-inspect.test.mjs:22
const entry = SessionRecord.createEntry();
TypeError: Cannot read properties of undefined (reading 'createEntry')
```

`tests/signal-session-inspect.test.mjs:8-9` resolves `libsignal` through
Baileys' own require and destructures `SessionRecord`. Every candidate moves
`libsignal` from `6.0.1` to `7.0.1`, and **`libsignal@7.0.1` does not export
`SessionRecord`.**

Its public surface is 20 names and that is not one of them:
`SignalError, UntrustedIdentityError, addressToString, createAddress,
createSenderKeyDistribution, decrypt, deleteSession, encrypt,
generateIdentityKeyPair, generatePreKey, generateRegistrationId,
generateSignedPreKey, groupDecrypt, groupEncrypt, hasSession, isSignalError,
parseAddress, processPreKeyBundle, processSenderKeyDistribution, senderKeyId`.
The session code still exists at `dist/{cjs,esm}/session.js` and
`legacy-session.js`, and `package.json` `exports` publishes only `.`,
`./crypto`, `./curve`, `./session-format` and `./package.json`.

## Why this is not just a test to update (CONFIRMED)

That test exists to hold a privacy guarantee, stated in its first line: "The
installed libsignal must keep Signal session secrets out of logs."

`libsignal@6.0.1` keeps that guarantee with an inspect hook.
`node_modules/libsignal/src/session_record.js:32-33` defines
`[Symbol.for('nodejs.util.inspect.custom')]()`, with the comment that it exists
to stop `util.inspect` printing every key in the session. Observed on the
installed copy:

```
util.inspect(SessionRecord.createEntry()) -> <SessionEntry [baseKey=undefined]>
```

The ratchet private key does not appear.

**`libsignal@7.0.1` has no inspect hook at all.** A grep for
`inspect`, `redact`, `[REDACTED]` and `toJSON` across every file in
`dist/cjs/*.js` returns nothing. A session entry is then an ordinary object, and
`util.inspect` prints its buffers in full:

```
currentRatchet: {
  ephemeralKeyPair: {
    pubKey:  <Buffer be ff ba cf 29 06 8f 7a ...>,
    privKey: <Buffer ab aa f2 e9 1c 41 6c 46 ...>
  },
  rootKey: <Buffer ...>
```

Both the 32-byte ratchet private key and the root key are recoverable from that
output byte for byte.

Levix's own redaction does not cover it. `SECRET_KEY_PATTERN` in
`src/diagnostics/debugLog.cjs:45-46` was tested against each leaking key name:

| Key | Redacted by name? |
|---|---|
| `privKey` | no |
| `rootKey` | no |
| `currentRatchet` | no |
| `ephemeralKeyPair` | no |
| `lastRemoteEphemeralKey` | no |
| `baseKey` | no |
| `indexInfo` | no |
| `remoteIdentityKey` | yes, matches `identity` |
| `session`, `_sessions` | yes, matches `session` |

So the inspect hook was the guard, and only a containing key named `session`
would catch the object after it is gone.

**HYPOTHESIS, not confirmed:** that a session entry actually reaches a log on
this upgrade. Levix never imports `libsignal` (`grep -rn 'libsignal\|SessionRecord' src/`
returns nothing) and Baileys protocol records pass through
`src/diagnostics/baileysLog.cjs` first. Whether Baileys 7.1.x or 7.2.0 logs a
session entry at `connection_log_level` `debug` or `trace` was **NOT RUN**: it
needs a paired account, and prerequisite 2 in PHASE-00-PLAN §7 is missing.

## The advisory is unchanged by the upgrade (CONFIRMED)

`npm audit` reports the same 2 high findings at all three candidates. Every
candidate declares `ws: ^8.21.0`, so the hoisted copy stays at `8.21.3` under
`socket.io-adapter@2.5.8`'s `~8.21.0`. The fix in PHASE-00-PLAN §3.1 is
orthogonal to the Baileys version and still NOT APPLIED.

## Lockfile movement, as installed (CONFIRMED)

Matches the isolated prediction in PHASE-00-PLAN §8.2.

| Version | npm reported |
|---|---|
| `7.1.0` | added 3, removed 7, changed 2 |
| `7.1.1` | removed 3, changed 2 (from the 7.1.0 tree) |
| `7.2.0` | removed 1, changed 2 (from the 7.1.1 tree) |

`libsignal` resolves to `7.0.1` at all three. No candidate avoids the major.

## What Phase 01 owes before it can pin anything

1. **Decide the privacy question first.** Either upstream restores a redacted
   representation, or Levix stops depending on one. The second option is real
   work, not a test edit: it means proving no session object can reach a log,
   which is what `tests/signal-session-inspect.test.mjs` currently asserts in
   one line.
2. **Read the upstream release notes and diff** for `7.1.0`, `7.1.1`, `7.2.0`
   and for `libsignal@7.0.0`/`7.0.1`. Owed by
   `docs/plans/v6/prompts/00-planning.md:8` and still NOT RUN. The `SessionRecord`
   removal is itself a documented-or-not breaking change that this trial found
   by crashing.
3. **Rewrite the test against whatever the new guard is**, so the guarantee keeps
   a gate. Deleting it to make the suite green would remove the only check that
   caught this.
4. **Apply the `ws` fix** in the same commit, then re-audit the resulting tree.

Recommendation: **do not pin any candidate today.** The tree stays at `7.0.2`,
which passes 72077 checks. The upgrade is blocked on a privacy decision that
belongs to the owner, not on a compatibility bug.

## Artifacts

Under `/tmp/claude-1000/s/339635193438/scratchpad/runs/phase01/`:
`SUMMARY.txt`, `v7.0.2-head.test.log`, `v7.1.0.test.log`, `v7.1.1.test.log`,
`v7.2.0.test.log`, one `<version>.install.log`, and the
`<version>.package-lock.json` each candidate produced. Scratch storage, so copy
anything that must outlive the session.
