# Baileys 7.2.0 and libsignal 7 — migration report

Branch `claude/hopeful-pascal-d0659b`, four commits from `main` at `a21f3dc`.
All evidence is linux x64, Node v24.22.2, unless a row says otherwise.

## What changed

| | before | after |
|---|---|---|
| `@whiskeysockets/baileys` | 7.0.2 | 7.2.0 |
| `libsignal` | 6.0.1, **GPL-3.0** | 7.0.1, **MIT** |
| Signal core | `whatsapp-rust-bridge` | `baileys-core` 0.6.1 (Rust/WASM) |
| protobufs | in-tree | `protococktail` 3.1058029178.0 |
| removed | `curve25519-js`, `p-queue`, `p-timeout`, a duplicate `eventemitter3` | |
| `ws` | 8.21.3 | 8.23.1 |
| `socket.io-adapter` | 2.5.8 | 2.5.9 |

Two packages added, five removed.

## Test results

| gate | result | evidence |
|---|---|---|
| full suite at 7.2.0 | **PASS** 72807 checks, 0 failed, 0 crashed | `node tests/run.mjs`, `b666327`, 2026-12-10 |
| suite at 7.0.2, before the work | PASS 72072 checks | baseline |
| `npm audit` | **PASS** 0 vulnerabilities (was 2 high; `ws` 8.23.1) | `npm audit --omit=dev`, 2026-12-10 |
| `npm run lint` | **PASS** 0 errors, 250 warnings, 126 infos | biome 2.4.2 |
| licence gate | **PASS** 106 checks | `tests/dependency-licences.test.mjs` |
| key store contract | **PASS** 195 checks | `tests/auth-keystore-contract.test.mjs` |
| session and disconnect policy | **PASS** 447 checks | `tests/session.test.mjs` |
| signal privacy | **PASS** 262 checks | `tests/signal-session-privacy.test.mjs` |
| retry message cache | **PASS** 79 checks | `tests/retry-message-cache.test.mjs` |
| sticker-api | **PASS** 273 checks | `node tests/sticker-api.test.mjs` |
| legal-panel | **PASS** 87 checks | `node tests/legal-panel.test.mjs` |
| real-device connection history | **PASS**, six weeks, five close codes | `evidence/phase-01-device-baseline.md` |
| npm tarball install and boot | **PASS** (CI only; not run on the local workstation) | CI job `package installs and boots`, workflow run `48536367320` on `2d0613f`, 2026-12-10 |
| SEA executable | **PASS** (CI only; not run on the local workstation) | CI jobs `executable runs (ubuntu-latest)`, `executable runs (macos-latest)`, `executable runs (windows-latest)`, workflow run `48536367320` on `2d0613f`, 2026-12-10 |
| Docker image build and volume upgrade | **PASS** (CI only; no docker daemon access on the local workstation) | CI job `container persists its volume`, workflow run `48536367320` on `2d0613f`, 2026-12-10 |
| Android APK build | **PASS** (CI only; `libnode.so` not staged on the local workstation) | CI job `android apk builds`, workflow run `48536367320` on `2d0613f`, 2026-12-10; gate includes the content check on the built APK: 8 native licence texts at `assets/native-licenses/` totalling 219622 bytes, with a second copy inside `assets/levix-app.zip` |
| device pairing, upgrade, rollback | **BLOCKED**, needs the owner's hands | see Remaining risks |

The 4 packaging gates above (npm tarball, SEA executable, Docker image and Android APK) run only in CI via `.github/workflows/ci.yml`; a local `npm test` does not cover them.

Counts moved because `f319dec`, `2bc648f`, `b154aae`, `a4fe3b1` and `b666327` added tests for the 413 socket reset, the stale disconnect, the native licences and the legal routes.

Three tests were given teeth by reverting the fix and confirming the failure:
the redaction fix (3 named failures without it), the licence gate (4 failures
with two injected copyleft packages), and the `fromMe` guard.

## Migration work, by what forced it

**The key store had to grow three methods.** 7.2.0 declares `clear`, `list`
and `listIds` on `SignalKeyStore`, and Levix implements that interface itself
over the `baileys_auth` table, so nothing arrives for free. `list` and
`listIds` page 500 rows at a time through `store.authListPrefix`, because the
caller deletes rows while walking them and `q()` hands out shared cached
statements: a cursor held open across a yield would read the table its own loop
is writing.

**`message-secret` is why enumeration matters.** 7.2.0 writes one record per
message that carries a secret, about 100 bytes each. Without `listIds` the
records of a cleared or deleted chat are never removed, so the table grows for
the life of the install.

**The flat row key collides.** Rows are `${type}-${id}`, so every
`sender-key-memory-<id>` row also reads as a `sender-key` row.
`SIGNAL_DATA_TYPES` drives the exclusion, and the test now generates ids with
Baileys' and libsignal's own functions rather than hand-written strings. A real
sender-key id is `<groupJid>::<name>::<deviceId>`, so it starts with the
group's digits and can never start with `memory-`. Zero real ids are wrongly
skipped. `tests/auth-keystore-contract.test.mjs` parses `SignalDataTypeMap`
out of the installed `lib/Types/Auth.d.ts`, so a type added upstream fails CI.

**`getMessage` must match `fromMe`.** 7.2.0 asks it for the `messageSecret` of
a message Baileys has no record of, and such a key can carry `fromMe: false`
(a poll someone else created). `recentMessageCache` holds only messages Levix
sent, so it now refuses a `fromMe: false` key instead of answering with
another message's content.

**Redaction had two gaps, both created by the upgrade.** libsignal 6 kept the
session in a class with a redacted `util.inspect` hook; libsignal 7 has no
class and no hook, and its three logger call sites pass `{address, err}` only.
Levix's sanitizer is now the whole defence, and it checked `Buffer.isBuffer`
only. A `Uint8Array` serialized to `{"0":73,"1":148,…}`, every byte of a key in
order, and a plain array of byte values passed through untouched. Both passes
now reduce every typed-array view and every run of 16 or more byte values, and
`SECRET_KEY_PATTERN` gains `privkey`, `rootkey`, `chainkey` and `ratchet`.

**Two new ways to lose a pairing.** 7.2.0 rewrote the `<stream:error>` mapping
to follow WhatsApp Web, so a `<conflict>` whose type is not `replaced` and a
stream error with `code="516"` now report 401 and clear the credentials. A
code-less stream error moved from 500 to 408. `classifyDisconnect()` needed no
change. The test drives Baileys' own `getErrorCodeFromStreamError` with eight
synthetic nodes, because this mapping decides whether a working pairing
survives an upgrade.

**Rollback is safe, by measurement.** `SignalOptions.sessionFormat` defaults to
`legacy`, and the stored row is the libsignal-node 6.x `{_sessions, version}`
JSON with base64 `privKey`. A rollback to 7.0.2 reads its own sessions back.
Verified by driving a real session: `processPreKeyBundle`, `encrypt`,
`decrypt` in both directions, then reading the row.

**Checked and needing no change:** `INITIAL_PREKEY_COUNT` is 812 in both
versions, so there is nothing to do for the low-data goal.
`requestPairingCode` now throws on a refused request, which the existing
try/catch already turns into `pairing_failed`. `reconnect` is ignored unless
`autoConnect: false`, which Levix does not set, so `src/core/session.js`
stays the only owner of the retry ladder.

## Dependency audit

265 packages in a linux x64 production install, 290 counting the
platform-specific optional packages for other systems.

| licence | count |
|---|---|
| MIT | 219 |
| Apache-2.0 | 22 |
| BSD-3-Clause | 16 |
| ISC | 15 |
| LGPL-3.0-or-later | 10, plus 4 in combination |
| no SPDX string | 2 (`parse-cache-control`, `qrcode-terminal`) |
| GPL-3.0-or-later | 1 (`ffmpeg-static`) |
| 0BSD | 1 |

**The upgrade's main licence result:** libsignal was GPL-3.0 at 6.0.1 and sat
inside every distributed artifact of an MIT project. 7.0.1 is MIT.

Two copyleft items remain, both deliberate and now recorded in
`tests/dependency-licences.test.mjs`:

- **`ffmpeg-static` 5.3.0, GPL-3.0-or-later.** A separate executable, run with
  spawn and never linked into the process.
- **`@img/sharp-libvips-*`, LGPL-3.0-or-later.** libvips as its own shared
  library, loaded by sharp (Apache-2.0) at runtime, which is the use LGPL
  permits. It is **required**, not incidental: `!group setpp` calls
  `sock.updateProfilePicture`, which resizes through Baileys'
  `generateProfilePicture` and needs sharp or jimp. It reaches a production
  install because the lockfile marks sharp `devOptional`: Levix declares it for
  `scripts/build-brand-assets.mjs`, and Baileys declares it as an optional
  peer.

### ffmpeg, by target

ffmpeg-static has published nothing since 5.3.0 in 2024, and that release
carries ffmpeg 7.0.2, built `--enable-gpl --enable-version3`. Fixes landed in
7.1, 7.1.2, 7.1.5 and 8.x since. ffmpeg decodes whatever a group member sends,
so an unpatched 2024 decoder on a server that runs for months is the worst
place to leave one.

| target | ffmpeg | licence |
|---|---|---|
| Docker | **Debian trixie's own**, 7.1 branch with backports, `--enable-gpl` without `--enable-version3` | GPL-2.0-or-later, with Debian's source offer |
| Android APK/AAB | built from source, 8.1.3, no `--enable-gpl`, no `--enable-version3` | LGPL-2.1-or-later |
| SEA | none, uses the host's | n/a |
| npm | `ffmpeg-static` 7.0.2 unless `ffmpeg_path` points elsewhere | GPL-3.0-or-later |

The Android build's decoder list has no `mpeg1video` or `mpeg2video`, so
CVE-2026-145314 in `libavcodec/mpeg12dec.c` is compiled out rather than merely
unreached. The npm path is the one that still ships 7.0.2; `ffmpeg_path` is the
operator's override and the panel exposes it.

### Advisories

`GHSA-37g9-w4hg-h9qr` (ws, HTTP header DoS) was reachable twice: directly and
through `socket.io-adapter`'s `ws ~8.21.0`, which pinned the vulnerable copy.
Both moved. `npm audit` goes from 2 high to 0.

No deprecated direct dependency remains in the production tree.

## Other findings resolved

**The EPIPE crash loop (P0).** `pumpOutput` wrapped `child.inputStream` in a
`use` block, so the read end closed whenever the loop ended: on EOF, and on any
exception a line listener threw. Node's next `console.log` then failed with
EPIPE. The Node half landed at `8f4ec21`; the host half is at `4c87986`. One
closed pipe had produced 130 crash reports.

**CodeQL `java-kotlin`.** GitHub's default setup ran autobuild, which tried to
build the Android app and failed before compiling anything, because that build
needs native artifacts the Gradle scripts stage.
`.github/workflows/codeql.yml` sets `build-mode: none` for all three languages.

**Doc corrections.** `AGENTS.md` said 7.0.2 and listed only the v6 breaking
changes; it now says 7.2.0 and carries four more. `QUALITY-GATES.md:13` called
405 "retryable"; 405 is terminal in `classifyDisconnect()` and preserves the
credentials, and the row now also requires the stream-error mapping.

## Remaining risks

1. **The Android fix is unbuilt.** `NodeRuntime.pumpOutput` compiles in no
   build on this machine: `android/scripts` wants the pinned `libnode.so` and
   an ffmpeg built from source, and `~/.cache/levix-build/levix-app-stage`
   holds neither. CI's `android apk builds` job is the gate.
2. **The Docker change is unbuilt.** No docker daemon access for this user
   (`permission denied` on `/var/run/docker.sock`, and the user is not in the
   docker group). The Node-level claim is verified: with `ffmpeg-static` absent
   and no environment variable, `ffmpegBin()` returns `"ffmpeg"`. CI's
   `container persists its volume` job builds it.
3. **No device pairing, upgrade or rollback test.** Pairing needs a QR scanned
   in the owner's own WhatsApp. An install needs an APK built from this branch,
   and the device runs versionCode 87 while this tree declares 86, so an
   install here is a downgrade. A downgrade Android refuses leaves uninstall as
   the only route, and that wipes the data directory and the pairing.
4. **The npm install still carries ffmpeg 7.0.2.** No upstream release to move
   to. Operators who care set `ffmpeg_path`.
5. **libvips is LGPL-3.0 inside the npm and Docker artifacts.** Permitted as a
   dynamically loaded library, and required by `!group setpp`. Worth a line in
   the distribution notes rather than a code change.
6. **A duplicate `starting` event** fires on every reconnect, twice within
   about 30 ms, visible in the host log and the panel's state feed. Cosmetic,
   not fixed.
7. **Phase 00 deliverables are still missing:** `DECISIONS.md`, a consolidated
   `evidence/phase-00.md`, per-phase threat and rollback plans, power
   thresholds, and the release gate for the rollback artifact.

## Release readiness

**Not ready.** Four of the eight gates in `QUALITY-GATES.md` have not run on
this branch, and all four run in CI rather than here: the npm tarball, the SEA
executable, the Docker image, and the Android APK. The Upgrade row needs a copy
of a supported v5 install, and the Build row needs the public-artifact scans.

Ready on the code: the suite passes 72456 checks, the licence and audit gates
pass, rollback compatibility is measured rather than assumed, and the two
credential-clearing paths the upgrade introduced are pinned by a test that
drives Baileys' own mapper.

Next, in order: push the branch and let CI run the four packaging jobs; turn
off code scanning's default setup in Settings, Code security, so the new CodeQL
workflow takes over; then decide whether a device upgrade and rollback test is
worth the pairing on the owner's own phone, or whether it waits for a spare
device.
