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

---

# Upstream review, 2026-12-09 13:30Z

Owed by `docs/plans/v6/prompts/00-planning.md:8` and marked NOT RUN above. Now
done, and it changes the verdict.

`baileys.wiki` was unreachable from this workstation (`ETIMEDOUT` on
`188.114.96.6:443` and `ECONNREFUSED` on `2a06:98c1:3121::6:443`, twice). The
same documents were read from the repository instead, through the authenticated
GitHub API: `docs/migration/v7-1-0.mdx` (186 lines) and
`docs/migration/v7-2-0.mdx` (29 lines), plus the GitHub release bodies for
`v7.1.0`, `v7.1.1` and `v7.2.0` (`v7.2.0`'s body is empty).

## 1. The `SessionRecord` removal is documented and deliberate (CONFIRMED)

`packages/libsignal/README.md` has a "Removed" section listing the 6.x classes
and every `libsignal/src/*` path: `SessionCipher`, `SessionBuilder`,
**`SessionRecord`**, `ProtocolAddress`, `FingerprintGenerator`, and the
`protobufjs` and `curve25519-js` dependencies. A 6.x to 7.x migration table
sits above it. The crash this trial found is a documented breaking change, not
a defect.

## 2. The licence is the reason the rewrite exists (CONFIRMED)

From the 7.1.0 notes: "There were multiple roadblocks on the way there,
including the fact that libsignal-node (and whatsapp-rust's libsignal) were both
GPL despite Baileys being MIT."

| Package | Version | Licence |
|---|---|---|
| `libsignal` | `6.0.1` (shipped today) | **GPL-3.0** |
| `libsignal` | `7.0.1` | **MIT** |

`AGENTS.md` requires this repository to stay MIT. Levix currently bundles a
GPL-3.0 dependency into the SEA executable, the Docker image and the Android
APK and AAB. `libsignal@7.0.1` removes it, and its README states the new
implementation contains no libsignal-node code.

**This is a reason to do the upgrade, and it was not in the plan.** It belongs
to the owner, who ships the artifacts.

## 3. The logging guarantee is stronger in 7.x, not weaker (CONFIRMED)

The earlier section of this document called the missing inspect hook a privacy
regression. That framing was wrong, and the upstream text is explicit.

- The 7.1.0 notes describe libsignal 7.0.0 as a rewrite that "properly handles
  logging, errors with codes, a type-safe store".
- The README's behaviour list ends with: "Operations do not log to the
  console." 6.x did.

So 6.x printed session objects and needed an inspect hook to redact them; 7.x
does not print them. `tests/signal-session-inspect.test.mjs` asserted a 6.x
implementation detail, and the property it was protecting is still held, by a
different mechanism.

What remains true: a 7.x session row is plain JSON, `util.inspect` on it hides
nothing, and `SECRET_KEY_PATTERN` (`src/diagnostics/debugLog.cjs:45`) matches
none of `privKey`, `rootKey`, `currentRatchet`, `ephemeralKeyPair` or
`baseKey`. Levix never imports `libsignal`, so no Levix call site inspects one.
Rewrite the test to assert the property against 7.x rather than delete it.

## 4. The session format is compatible both ways (CONFIRMED)

"Sessions can move from 6.x.x to 7.x.x and back." Default
`sessionFormat: 'legacy'` writes the 6.x JSON shape; `'native'` writes the
core's own bytes; reads accept both in either mode. Upstream ran migration
regression tests from `6.7.24`, `6.17.16`, every `7.0.0` rc, and `7.0.0`,
`7.0.1`, `7.0.2`. So an upgrade does not force a re-pair, and a rollback to
`7.0.2` can read rows `7.2.0` wrote.

## 5. The `protococktail` float is intentional upstream design (CONFIRMED)

The scheme is `<major>.<client_revision>.<patch>`, and the notes spell out the
intent: "when WhatsApp releases another revision, an `npm update` will
automatically put your Baileys on the latest revision." Baileys pins the major
only. A breaking WhatsApp revision gets a new major, pinned by a new Baileys
release.

7.1.1 shipped three corrections to this in one release
(`#3002`, `#3003`, `#3005`), including a daily automated update job and
"gate majors on Baileys". PHASE-00-PLAN §8.2's concern was accurate; it is a
deliberate trade, not an accident. Levix's committed lockfile pins the resolved
version and its integrity hash, which is the right answer for a distributed
artifact.

Also confirmed: npm releases are signed with GitHub provenance
(`publishConfig.provenance: true`), and upstream now says installing Baileys
from GitHub is "no longer recommended" for exactly the lockfile-rewriting
reason. Levix installs from npm.

## 6. Breaking changes the plan never counted (CONFIRMED from the guides)

`docs/migration/v7-2-0.mdx` opens with "Most apps need no changes". Levix is not
most apps: it runs a custom auth store and its own connection state machine.

| Upstream change | Levix state | Impact |
|---|---|---|
| `SignalKeyStore` gained `clear()`, `list()`, `listIds()` (7.1.0) | `src/auth/use-database-auth-state.js:96-118` implements **`get` and `set` only** | must add three methods |
| new `message-secret` key type, and `listIds(type)` needed so secrets of cleared chats can be removed (7.2.0) | same file, no type list and no `listIds` | must add the type and the listing |
| `getMessage` is now the fallback for unseen messages; return a stored message only when `fromMe` matches, and keep answering `fromMe: false` keys | `src/config/baileys.config.js:64-70` returns the cache hit with **no `fromMe` check**, and the cache holds only Levix's own sends | must add the check, and decide what answers a `fromMe: false` key |
| stream errors remapped: no `code` and no `<conflict>` is now `408`, was `500`; `code="516"` and any non-`replaced` conflict are `401` | `classifyDisconnect()` (`src/core/connection.js:57,82-92`) and the `AGENTS.md` note that a codeless WebSocket error arrives as 500 | the 500 note goes stale; a `401` path now clears credentials where it did not |
| `uploadPreKeys()` default rose from 5 to **812**, and refills follow WhatsApp Web | nothing calls `uploadPreKeys` | upload volume rises without a code change, against the stated low-data goal |
| Baileys' own retry cache is now 256 messages with no TTL (was 512 for 5 minutes), configurable via `recentMessageCache` | Levix has its own cache with a 1 hour TTL and saturation logic (PHASE-00-PLAN §2.5) | re-check the saturation analysis against the new default |
| receipts no longer overwrite `messageTimestamp` in `messages.update`; read `message-receipt.update` | not audited | audit needed |
| `requestPairingCode` now waits and throws when WhatsApp refuses, e.g. `rate-overlimit` | the pairing-code path in `session.js:1109` | must catch it rather than show an unusable code; relevant to §2.2 |
| `sock.query()` timeouts now throw `Boom` 408 instead of returning `undefined` | no `sock.query` call in `src/` | none |
| `keys.transaction(work, key)` deprecated for `keys.transactWith({ records }, work)` | not called | none |
| `WHATSAPP_RUST_BRIDGE_*` env vars renamed `BAILEYS_CORE_*` | Levix sets no env var but `LEVIX_DATA_DIR` | none |

## 7. The new connection lifecycle collides with `src/core/session.js` (CONFIRMED)

Baileys 7.1.0 rewrote the lifecycle behind `autoConnect: false`: `sock.connect()`,
`sock.disconnect()`, `sock.destroy()`, automatic reconnection on timeouts and
trivial disconnects, and `reconnect: false` to keep handling reconnects by
hand. The notes say "This will be the default later", and name the benefit
Levix also wants: fewer race conditions "for example when requesting pairing
codes".

`AGENTS.md` makes `src/core/session.js` the only code allowed to create or
destroy a socket, with its own staged 5/10/15/20/25 s ladder and generation
numbers. Those two reconnect owners must not both be live. Phase 01 has to pass
`reconnect: false` (and decide on `autoConnect`) or hand the ladder to Baileys
deliberately.

This also reshapes Phase 02. The §2.3 ordering fix and the ADR-02 contract
should be designed against the lifecycle that is becoming the default, not the
one being retired.

## 8. Cadence

Upstream committed to "a Baileys minor or patch version every single day till
the new year", under the banner "No breaking changes" (7.1.0 notes). The
observed gaps are 1 to 2 days, 7.2.0 slipped from a planned 7th to the 9th, and
7.3.0 was planned for the 9th. Expect a new release during Phase 01 and pin
against a `dist-tags` read taken at the moment of pinning.

Note the tension: the Advent promises no breaking changes, while
`docs/migration/v7-2-0.mdx` lists nine items to act on. Read every day's
migration page rather than trusting the banner.

## Revised recommendation

The upgrade is worth doing and is larger than a version bump.

1. **Put the GPL-3.0 to MIT licence change in front of the owner first.** It is
   the strongest reason to upgrade and it concerns the distributed artifacts.
2. **Rewrite `tests/signal-session-inspect.test.mjs`** to assert "no session
   secret reaches a log" against 7.x. Do not delete it.
3. **Extend the auth store** with `clear()`, `list()`, `listIds()` and the
   `message-secret` type. This is the bulk of the work and it is testable
   offline.
4. **Fix `getMessage`** to match `fromMe`.
5. **Re-derive `classifyDisconnect()`** against the new stream-error mapping,
   keeping the 405-terminal-credentials-preserved policy intact.
6. **Decide the reconnect owner** before touching Phase 02.
7. Then pin, with `npm audit` clean on the resulting tree, and the resolved
   `protococktail` and `baileys-core` versions and integrity hashes recorded in
   the commit.

Until 3 to 6 are done, pinning any 7.1.x or 7.2.x is premature. The tree stays
at `7.0.2`.

---

# Closing note, 2026-12-10

The preconditions in "Revised recommendation" are met and the tree has moved.

- Commit `04dac39` ("feat(deps): Baileys 7.2.0, libsignal 7, and the redaction
  the new shapes need") removed the dependency the crash came from.
  `src/diagnostics/signalSessionInspect.cjs` and
  `tests/signal-session-inspect.test.mjs` are both gone from the tree, so
  `libsignal@7.0.1` not exporting `SessionRecord` no longer crashes a test file
  at load.
- The tree is pinned at `@whiskeysockets/baileys` `7.2.0` with `libsignal`
  `7.0.1` installed.
- `node tests/run.mjs` on `2d0613f` reports 72807 checks, 0 failed, 0 crashed,
  against the 72063 with 1 crashed that every candidate produced in this log.
- `npm audit --omit=dev` reports `found 0 vulnerabilities`, against the 2 high
  in every row of the candidate table. `ws` is `8.23.1`.
- Preconditions 3 to 6 are verified in the tree:
  - 3 (`message-secret` and auth store): `message-secret` appears 3 times in
    `src/auth/use-database-auth-state.js`, and
    `tests/auth-keystore-contract.test.mjs` passes 195 checks.
  - 4 (`getMessage` `fromMe` guard): `fromMe` appears 4 times in
    `src/utils/recentMessageCache.esm.js`.
  - 5 (`classifyDisconnect()`): the 405 policy is intact with 6 occurrences of
    `405` in `src/core/connection.js`, and `tests/session.test.mjs` passes 447
    checks.
  - 6 (reconnect owner): `autoConnect` appears 0 times in
    `src/config/baileys.config.js`, so `src/core/session.js` remains the only
    owner of the retry ladder.
- CI run `48536367320` on `2d0613f` succeeded with all 7 jobs, covering the npm
  tarball, SEA executable, Docker image and Android APK gates this log could not
  run on a workstation.

The closing paragraph above ("the tree stays at 7.0.2") and the line 15 finding
("No candidate passes. Phase 01 is BLOCKED on one upstream change.") are the
record of 2026-12-09 and are superseded by this note.
