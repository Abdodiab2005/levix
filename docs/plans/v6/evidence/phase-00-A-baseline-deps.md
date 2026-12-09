# Phase 00 evidence — Task A: repository baseline, Baileys inventory, build matrix

- **Base SHA / head SHA:** base `009bbd9c508505b73da689b304944e62f15862b5`; head at audit start `009bbd9c508505b73da689b304944e62f15862b5`; branch `claude/hopeful-pascal-d0659b`. Template fields: `docs/plans/v6/evidence/TEMPLATE.md:1-13`. Base checkout: `docs/plans/v6/README.md:4`.
- **Date / platforms / device and WA versions (redacted):** `2026-12-09` local; Linux workstation; Node `v24.19.0`; npm `9.2.0`; no Android device; no WhatsApp account; no WhatsApp version measured; no network; no installed `node_modules`. Pinned Node `24.22.2`: `.node-version:1`. Package Node `>=24 <25`: `package.json:79-80`. No device or WA data recorded.
- **Scope and exclusions:** read-only repository audit for Baileys `@whiskeysockets/baileys`, version `7.0.2`, patch remnants, WhatsApp Web version handling, 405 / logged-out / retry / credential preservation, gate commands, tests, build matrix, branch state. Searched `package.json`, `package-lock.json`, `src/`, `scripts/`, `tests/`, `android/`, `Dockerfile`, `docker-compose.yml`, `deploy/`, `.github/workflows/`, `docs/`, root and nested `*.md`, Gradle/Kotlin/shell, Android `*.lock`, `.patch`, `.diff`, `.gitmodules`, tracked/untracked repo files; excluded `.git`, `node_modules`, `.claude`, no private `levix-plus`, no network, no installs, no builds, no Gradle, no Docker, no source edits. Baileys pin: `package.json:47`. Plan-pack name mismatch: supplied `docs/plans/v6`, while pack says `docs/plans/v5.1` and `v5.1.0` (`docs/plans/v6/README.md:1`, `docs/plans/v6/README.md:9`, `docs/plans/v6/prompts/00-planning.md:3`); this run follows `docs/plans/v6`. `CHANGELOG.md:11` stale reference; see §3.
- **Confirmed root cause vs hypotheses:**
  - **CONFIRMED:** Baileys exact registry pin `@whiskeysockets/baileys` `7.0.2`; lockfile version `7.0.2`, registry `resolved`, `integrity`, `hasInstallScript`; lockfile `libsignal` `6.0.1`. Source pin `package.json:44-62`, `package-lock.json:14`, `package-lock.json:1472-1509`, `package-lock.json:2951-2954`. Lockfile version `3`: `package-lock.json:4`. Repo Levix version `5.0.4`: `package.json:1-4`.
  - **CONFIRMED:** no `scripts/patch-baileys-version.mjs`; no repo `postinstall`, `preinstall`, `prepare`, `patch-package`, `patchedDependencies`, `.patch`, `.diff`, vendored/forked Baileys; `package.json` no patch hooks; `package.json` `prepack` only runs `npm run build:frontend`; `package.json` `allowScripts` includes `@whiskeysockets/baileys` for dependency install scripts, not Levix patching. Source: `package.json:6-27`, `package.json:64-70`. `prepack`: `package.json:21`. `scripts/build-frontend.mjs:1-41`. `CHANGELOG.md:3-6`. Current `CHANGELOG.md:11` contradicts current tree.
  - **CONFIRMED:** Levix supplies no WhatsApp Web `version`; it does not fetch one; `getBaileysConfig()` returns no `version`; `makeWASocket({ auth: state, ...config })`; Baileys bundled version applies. Source `src/config/baileys.config.js:43-72`, `src/core/socket.js:212-230`, `tests/low-data.test.mjs:20-32`, `tests/photo-proxy.test.mjs:100-104`, `CHANGELOG.md:3-6`, `AGENTS.md:430-432`. `src/commands/status.cjs:166-172` reads Baileys package `.version`, which is Baileys library version, not WhatsApp Web version.
  - **CONFIRMED:** `CHANGELOG.md:11` is **stale**. It says `scripts/patch-baileys-version.mjs` writes current WhatsApp Web version into Baileys bundled default and Levix still reads version on each connection; current `CHANGELOG.md:3-6`, source, tests, and absence proof say no patch and Baileys bundled version. It is historical `5.0.3` text (`CHANGELOG.md:8-11`), contradicted by current `5.0.4`. `CHANGELOG.md:10` is also historical `5.0.3` wording contradicted by `CHANGELOG.md:6`. No doc rewrite performed.
  - **CONFIRMED:** `frontend/src/views/plus/plusUiLogic.ts:393-414`, specifically `frontend/src/views/plus/plusUiLogic.ts:401`, has sample placeholder `baileysVersion: "7.0.0"`; it is not runtime version selection. `samplePlaceholderValue()` uses it `frontend/src/views/plus/plusUiLogic.ts:583-603`. Runtime `!status debug` uses `@whiskeysockets/baileys/package.json`.version `src/commands/status.cjs:153-173`; current lock pin is `7.0.2`. Sample `7.0.0` is stale/misleading.
  - **CONFIRMED:** failure `405` is `CONNECTION_FAILURE_405 = 405`; `classifyDisconnect(405)` returns `{ terminal: true, loggedOut: false, restartRequired: false, reason: "connection_failure" }`; no credential wipe; state `DISCONNECTED`; no reconnect; manual start and unlink remain available. Source `src/core/connection.js:50-57`, `src/core/connection.js:82-94`, `src/core/session.js:1206-1217`, `src/core/session.js:303-345`, `src/core/session.js:385-431`, `src/routes/dashboard.api.esm.js:1966-1995`, `AGENTS.md:416-432`. Application-level policy is independent of Baileys version and must survive Phase 01 (`docs/plans/v6/ARCHITECTURE.md:10`, `docs/plans/v6/prompts/01-baileys.md:6`).
  - **CONFIRMED:** retry ladder `RETRY_DELAY_MS=5000`; `MAX_RETRIES=5`; `RETRY_SCHEDULE_MS=[5000,10000,15000,20000,25000]`; staged linear not exponential; one retry timer; attempt reset on `open`, `start`, `stop`, `setInternetOnline`, logged out/unlink; terminal `retry_exhausted`; process not exited. Source `src/config/constants.js:8-19`, `src/core/session.js:36-48`, `src/core/session.js:242-248`, `src/core/session.js:321`, `src/core/session.js:385-431`, `src/core/session.js:483-549`, `src/core/session.js:556-569`, `src/core/session.js:1132-1234`, `src/core/session.js:1439-1505`, `src/core/session.js:1507-1513`. No `process.exit` in `src/core/session.js`; retry exhaustion handling `src/index.js:94-119`, `src/index.js:172-179`.
  - **CONFIRMED:** `DisconnectReason.loggedOut` (Baileys enum; test checks value `401`) is terminal `logged_out`; no `loggedOut` for 405; no `loggedOut` for 403; `restartRequired` recoverable; `forbidden` terminal no logout. Source `src/core/connection.js:68-128`, `src/core/session.js:50`, `src/core/session.js:1557-1558`, `tests/session.test.mjs:607-637`. `DisconnectReason.loggedOut` import `src/core/connection.js:12`.
  - **CONFIRMED:** logged-out close `#handleLoggedOut` advances account epoch; fences; detaches; `#wipeCredentials(clearAll)`; clears QR + pairing code; cancels retry; resets attempt; stops jobs; `#finishUnlink`; `clearAccountScopedState`; `S.LOGGED_OUT`. Source `src/core/session.js:93-128`, `src/core/session.js:1206`, `src/core/session.js:1236-1264`, `src/core/session.js:1310-1365`, `src/core/session.js:1527-1539`, `src/core/session.js:917-984`. Manual `logout()` `#runLogout` `src/core/session.js:581-722`. `clearCredentials` defaults to `store.authClearAll` `src/core/session.js:303-345`. `clearAll` `src/auth/use-database-auth-state.js:139-154`. `authClearAll` `DELETE FROM baileys_auth` `src/db/store.cjs:2053-2060`. Table `baileys_auth` `src/db/db.cjs:193-195`. Failed wipe `#failUnlink` + `auth:unlink-pending`; no account cleanup until credentials gone; `#wipeCredentials`, `#finishUnlink`, `src/db/store.cjs:2062-2075`. Failed manual/logged-out unlink remains `ERROR reason=unlink_incomplete`, `S.LOGGED_OUT` only after `#finishUnlink`, `src/core/session.js:1282-1364`.
  - **CONFIRMED:** `clearAccountScopedState` clears reaction/account data, group data, roles, LID mappings, moderation, schedules pause, AI history, long-term memory, buffered AI, sticker library, recent messages, auto-delete copies/counters, caches, account epoch; panel password and recovery email not included. Source `src/core/session.js:93-128`, `src/db/store.cjs:302-323`. Credential clearing itself `authClearAll`. Full account-boundary rules `AGENTS.md`.
  - **CONFIRMED:** credentials are read/written through `useDatabaseAuthState`; `initAuthCreds`, `saveCreds`, `creds.update`, keys `get/set`, `BufferJSON`; `creds` + session keys `baileys_auth`; `authWrite`, `authRead`, `authRemove`, `authApply`, `authClearAll`; vault sealing. Source `src/auth/use-database-auth-state.js:1-156`, `src/auth/auth-storage.cjs:1-120`, `src/core/events.js:42-127`, `src/db/store.cjs:2026-2095`, `src/config/vault.cjs`. Fencing prevents late `creds.update` / key writes restoring wiped credentials `src/core/session.js:684-690`, `src/core/session.js:1236-1254`, `src/auth/use-database-auth-state.js:91-153`. `#detach` removes listeners `src/core/session.js:964-984`.
  - **CONFIRMED:** packaging. npm production dependency + lock + `prepack` + `allowScripts` + tarball packing `package.json`, `scripts/validate-tarball.mjs`, `.github/workflows/ci.yml`, `.github/workflows/release.yml`. `scripts/build-frontend.mjs:17-35` would run `npm ci`, then fall back to `npm install`, if `frontend/node_modules` absent; it does not patch Baileys. `scripts/build-sea.mjs:131-139`, `scripts/build-sea.mjs:215-358`; SEA esbuild `scripts/build-sea.mjs:265-281`; postject `scripts/build-sea.mjs:323-335`; no Baileys mutation; `stubFfmpegStatic` `scripts/build-sea.mjs:223-246`; `unwrapCreateRequire` `scripts/build-sea.mjs:248-263` transforms only Levix `src/*.js` in memory, not Baileys. CI SEA `.github/workflows/ci.yml:69-96`; release SEA `.github/workflows/release.yml:146-184`. Docker `Dockerfile:10-36`; `npm ci --omit=dev`, frontend `npm ci`, `COPY node_modules`, source `Dockerfile:31-36`; `.dockerignore`. Docker Compose no Baileys pin; image `docker-compose.yml:13-29`. Docker does **not** use `--ignore-scripts`; Baileys `hasInstallScript` can run; no Levix patch. Android `android/scripts/stage-levix-app.sh:82-111`, `android/scripts/stage-levix-app.sh:63-79`; `npm ci` root/frontend CI `.github/workflows/ci.yml:125-154`; stage `npm ci --omit=dev --ignore-scripts` `android/scripts/stage-levix-app.sh:87-95`; copy production `node_modules` `android/scripts/stage-levix-app.sh:97-98`; remove `sharp`, `@img`, `*.node`, `ffmpeg-static`, `@types`, maps, `.package-lock`, **not** Baileys; `check-stage-deps` `android/scripts/check-stage-deps.mjs:225-263`; zip `android/scripts/zip-tree.mjs`; `stageLevixApp` `android/app/build.gradle.kts:285-319`; `preBuild` `android/app/build.gradle.kts:349-353`; output `levix-app.zip` currently absent, generated; `.gitignore`. Plus `android/scripts/stage-levix-app.sh:69-79` optional `LEVIX_EXTENSIONS_DIR` stages `levix-plus`, no Baileys patch; private Plus not inspected BLOCKED. `deploy/install.sh:172` `npm install -g levix-bot@version`, no patch; `scripts/build-release-installer.mjs`, `scripts/publish-installer.sh`, `scripts/deploy-installer.sh` no Baileys patch. `scripts/scan-public-artifacts.mjs` scans private Plus, not Baileys patch; `tests/package.test.mjs`.
  - **HYPOTHESIS / BLOCKED:** Baileys `package-lock` `hasInstallScript=true` (`package-lock.json:1472-1477`) proves an install script exists, not its contents. Repo `docs/plans/v5/PHASE-01-RESULTS.md:34-35` historically says Baileys install script is an engine check, but installed Baileys is absent and cannot be re-read. It cannot be proven here whether Baileys itself mutates anything on install; no Levix script does. Historical `docs/plans/v5/PHASE-07.5-E2EE-REMEDIATION-RESULTS.md:83-101` records local/external Baileys experiments, **not** current repo patching; no `.patch` / `.diff`; no `.gitmodules`. Clean install + recursive checksum diff + `npm ci --ignore-scripts` vs normal `npm ci` comparison is BLOCKED pending install/network/owner approval. It is not presented as current cause.
- **Files changed and why:** `docs/plans/v6/evidence/phase-00-A-baseline-deps.md` only; audit report. No source, `package.json`, lockfile, Android, config, generated, test, doc outside this report changed. Template `docs/plans/v6/evidence/TEMPLATE.md:1-27`.
- **Compatibility / privacy / permissions / migration impact:** none at runtime. No secrets, pairing data, accounts, messages, logs with personal data, screenshots, production endpoints. No permissions changed; no migration. No dependency update recommended in this phase. Stale docs listed only.
- **Rollback procedure and proof:** remove this report; no runtime rollback needed. Verify `git diff` empty for tracked files, `node_modules` absent, only `docs/plans/v6` / this report untracked addition; no network. `docs/plans/v6/evidence/TEMPLATE.md:7-12`.

## 1. Baileys reference inventory

**Search.** Case-insensitive `baileys`, exact `@whiskeysockets`, `@whiskeysockets/baileys`, Baileys version `7.0.2`, `7.0.0`, `7.1.0`, `rc14`, `rc10`, `libsignal`, `patch-package`, `patchedDependencies`, `postinstall`, `preinstall`, `prepare`, `prepack`, `patch-baileys-version`, `.patch`, `.diff`, `node_modules`, `npm ci`, `npm install`, `npm pack`, `npm publish`, `stage-levix-app`. Full scan returned **584 matching `baileys` lines** at audit time before this report was created, excluding `.git`, `node_modules`, `.claude`; base `git grep -ni baileys HEAD` returned **542** matching tracked lines; `ls` + `grep` + `find` checks verified absence of patch files. `docs/plans/v6` was untracked at audit start; sibling Phase 00 reports were included. **This report itself is not counted.** Classification in generated rows preserves exact source text; `<code>` + HTML entities are Markdown encoding only. Citation for scan scope `docs/plans/v6/prompts/00-planning.md:1-8`.

### Key dependency / packaging references

| File:line | Exact text / reference | What it is | Confidence |
|---|---|---|---|
| `package.json:47` | `"@whiskeysockets/baileys": "7.0.2",` | exact production pin | CONFIRMED |
| `package.json:32` | `"baileys",` | package keyword, not version | CONFIRMED |
| `package.json:44-62` | production dependencies | Baileys included; npm production dependency staging | CONFIRMED |
| `package.json:64-70` | `"@whiskeysockets/baileys": true,` under `allowScripts` | permits dependency install script; not Levix patch | CONFIRMED |
| `package.json:21` | `"prepack": "npm run build:frontend",` | repo `prepack`, not `postinstall`; builds frontend | CONFIRMED |
| `package.json:22` | `"build:sea": "node scripts/build-sea.mjs",` | SEA build | CONFIRMED |
| `package-lock.json:4` | `"lockfileVersion": 3,` | npm lockfile version | CONFIRMED |
| `package-lock.json:14` | `"@whiskeysockets/baileys": "7.0.2",` | root lock dependency pin | CONFIRMED |
| `package-lock.json:1472` | `"node_modules/@whiskeysockets/baileys": {` | resolved Baileys package key | CONFIRMED |
| `package-lock.json:1473` | `"version": "7.0.2",` | Baileys version | CONFIRMED |
| `package-lock.json:1474` | `"resolved": "https://registry.npmjs.org/@whiskeysockets/baileys/-/baileys-7.0.2.tgz",` | official registry URL; provenance not re-verified online | CONFIRMED offline |
| `package-lock.json:1475` | `"integrity": "sha512-rOIDM2G8wY2G4Y7KgDDTMzIAXt+9dPYWSK/wxqH41WhoslM6W8IFpgpF8N4vpuJd2Dw+Yyok4Xwjj+d404QEcg==",` | lock integrity | CONFIRMED lockfile; artifact not checked |
| `package-lock.json:1476` | `"hasInstallScript": true,` | dependency has install script; contents not read | CONFIRMED; runtime BLOCKED |
| `package-lock.json:1478-1509` | Baileys dependencies + peer metadata | `libsignal`, `protobufjs`, `whatsapp-rust-bridge`, `ws`, `sharp`, etc.; no patch refs | CONFIRMED |
| `package-lock.json:2951-2954` | `node_modules/libsignal`, version `6.0.1`, registry `resolved` | Baileys-related transitive `libsignal` `6.0.1` | CONFIRMED lockfile |
| `src/core/socket.js:2`, `src/core/socket.js:222-230` | `makeWASocket`, `makeWASocket({ auth: state, ...config })`, proxy hooks | runtime import + socket construction; no version | CONFIRMED |
| `src/config/baileys.config.js:1`, `src/config/baileys.config.js:43-72` | `Browsers`, `getBaileysConfig`, no `version` | runtime config; Baileys bundled version | CONFIRMED |
| `src/core/connection.js:12`, `src/core/session.js:50` | `DisconnectReason` | Baileys enum consumers | CONFIRMED runtime import |
| `src/handlers/group.handler.js:1` | `delay` | Baileys runtime import | CONFIRMED runtime import |
| `src/auth/use-database-auth-state.js:2`, `src/auth/auth-storage.cjs:11` | `initAuthCreds`, `BufferJSON` | Baileys auth runtime imports | CONFIRMED runtime import |
| `src/utils/recentMessageCache.esm.js:18` | `proto` | Baileys proto runtime import | CONFIRMED runtime import |
| `src/utils/stickerBot.cjs:1`, `src/commands/send.cjs:9`, `src/commands/group/setpp.cjs:2`, `src/commands/gemini.cjs:62`, `src/commands/stt.cjs:4`, `src/services/aiTools.cjs:1167` | `downloadContentFromMessage`, `downloadMediaMessage` | Baileys media runtime imports | CONFIRMED runtime import |
| `src/commands/status.cjs:166-172` | `@whiskeysockets/baileys/package.json`.version | Baileys library version read; `!status debug` | CONFIRMED runtime import |
| `src/core/socket.js` outbound `sendMessage`, `src/messaging`, `src/automation`, `src/utils` | Baileys socket/message APIs | runtime references; exhaustive lines below | CONFIRMED |

### Transitive packaging references without a literal `baileys` token

| File:line | Reference | What it is | Confidence |
|---|---|---|---|
| `Dockerfile:14-15` | `COPY package.json package-lock.json`, `RUN npm ci --omit=dev` | Baileys installed from lock into `node_modules`; no patch | CONFIRMED |
| `Dockerfile:31` | `COPY --from=deps /app/node_modules ./node_modules` | Baileys copied from deps stage | CONFIRMED staging copy |
| `Dockerfile:32-36` | `COPY package.json`, `bin`, `src`, `public`, `app.cjs`, `scheduler.cjs`, frontend | app payload; Baileys from `node_modules` | CONFIRMED staging copy |
| `Dockerfile:48` | `node bin/levix.js` | runtime resolves installed Baileys | CONFIRMED runtime resolution |
| `.dockerignore` | `node_modules` | host `node_modules` excluded; image `npm ci` rebuilds | CONFIRMED |
| `docker-compose.yml:13-29` | `ghcr.io/abdodiab2005/levix:latest`, volume, replicas | image consumer; no direct Baileys version/patch | CONFIRMED |
| `android/scripts/stage-levix-app.sh:86`, `android/scripts/stage-levix-app.sh:94` | `cp package.json package-lock`, `npm ci --omit=dev --ignore-scripts ...` | production `node_modules` in `$PROD`; no patch | CONFIRMED staging copy |
| `android/scripts/stage-levix-app.sh:97-98` | `mkdir "$STAGE/node_modules"`, `cp -a "$PROD/node_modules/." "$STAGE/node_modules/"` | Baileys + production deps copied into app staging | CONFIRMED staging copy |
| `android/scripts/stage-levix-app.sh:100-111` | removes `ffmpeg-static`, `sharp`, `@img`, `@types`, `*.node`, `*.map`, `.package-lock` | pruning; Baileys not removed | CONFIRMED staging copy |
| `android/scripts/stage-levix-app.sh:135` | `zip-tree "$STAGE" "$OUT"` | Baileys packaged inside `levix-app.zip` when built | CONFIRMED staging copy |
| `android/app/build.gradle.kts:285-319`, `android/app/build.gradle.kts:349-353` | `stageLevixApp`, `preBuild` | Gradle triggers staging | CONFIRMED CI step / build step |
| `android/app/src/main/assets/levix-app.zip` | generated output; currently absent; `.gitignore` | not committed; would contain Baileys in builds | CONFIRMED currently absent; output BLOCKED |
| `scripts/build-sea.mjs:265-281` | `esbuild.build({ bundle: true, ... })` | Baileys imports in Levix source bundled into SEA; no Baileys-specific version rewrite | CONFIRMED staging copy |
| `scripts/build-sea.mjs:323-335` | `postject` SEA injection | final executable staging; no Baileys patch | CONFIRMED staging copy |
| `scripts/validate-sea.mjs` | no `node_modules`, no source tree validation `scripts/validate-sea.mjs:1-6`, `scripts/validate-sea.mjs:40-45`, `scripts/validate-sea.mjs:238-248` | verifies bundled Baileys resolution would work; not run | CONFIRMED source; test NOT RUN |
| `scripts/validate-tarball.mjs` | pack + install + boot `scripts/validate-tarball.mjs:1-6`, `scripts/validate-tarball.mjs:34-77`, `scripts/validate-tarball.mjs:83-245` | npm artifact staging; not run | CONFIRMED source; test NOT RUN |
| `.github/workflows/ci.yml`, `.github/workflows/release.yml`, `android`, `Dockerfile`, `deploy`, `scripts` | Baileys reaches artifacts transitively; no patch references found | npm / Android / SEA / Docker / release / installer / Plus search result | CONFIRMED repo scan; private Plus BLOCKED |

### Exhaustive raw inventory (every matching `baileys` / `Baileys` line found; case-insensitive)

| File:line | Exact text | What it is |
|---|---|---|
| .gitignore:23 | <code>auth_info_baileys</code> | reference |
| .zcodeignore:23 | <code>auth_info_baileys</code> | reference |
| AGENTS.md:106 | <code>- **WhatsApp**: `@whiskeysockets/baileys@7.0.2` (ESM)</code> | doc mention |
| AGENTS.md:1167 | <code>`creds.me.id` only when the credentials have no lid; when Baileys later fills</code> | doc mention |
| AGENTS.md:1171 | <code>phone JID asks Baileys for the current mapping</code> | doc mention |
| AGENTS.md:1405 | <code>- Baileys and Node's network layer write only to that debug log, through</code> | doc mention |
| AGENTS.md:1408 | <code>  how much; it applies on the next session start. Baileys records pass through</code> | doc mention |
| AGENTS.md:1409 | <code>  `src/diagnostics/baileysLog.cjs` first, which reduces protocol nodes, attrs,</code> | doc mention |
| AGENTS.md:1412 | <code>  (`tests/baileys-log.test.mjs`). `src/diagnostics/nodeRuntime.cjs` logs the</code> | doc mention |
| AGENTS.md:1415 | <code>  logs its full error there as well (`describeCloseError()`): Baileys reports</code> | doc mention |
| AGENTS.md:1525 | <code>  Baileys otherwise silently fetches the page behind every URL in outgoing</code> | doc mention |
| AGENTS.md:1568 | <code>  and Baileys auth blobs are sealed at rest with the same install-local</code> | doc mention |
| AGENTS.md:1630 | <code>**Configuration**: Set via Baileys config or logger initialization</code> | doc mention |
| AGENTS.md:1641 | <code>   server query (Baileys never consults its own `cachedGroupMetadata` hook for</code> | doc mention |
| AGENTS.md:1647 | <code>   create a Baileys socket — go through the session manager.</code> | doc mention |
| AGENTS.md:1654 | <code>8. **Media Thumbnails**: Baileys can't build them here (no `sharp`/`jimp`, and its</code> | doc mention |
| AGENTS.md:1677 | <code>    messages the bot ITSELF sent so Baileys' `getMessage` can answer a retry.</code> | doc mention |
| AGENTS.md:172 | <code># LID mappings (Baileys v7 feature)</code> | doc mention |
| AGENTS.md:235 | <code>│   └── baileys.config.js # Baileys socket configuration (ESM)</code> | doc mention |
| AGENTS.md:292 | <code>    ├── messageContent.cjs # unwrap visible text/media from Baileys envelopes</code> | doc mention |
| AGENTS.md:342 | <code>`registered` alone: Baileys sets it only in the pairing-code flow, so a QR-linked</code> | doc mention |
| AGENTS.md:371 | <code>create or destroy a Baileys socket. The panel *displays* it and asks it to</code> | doc mention |
| AGENTS.md:426 | <code>405 is not in Baileys' enum; WhatsApp sends `&lt;failure reason=&quot;405&quot;&gt;` and Baileys</code> | doc mention |
| AGENTS.md:430 | <code>Baileys supplies the bundled WhatsApp Web version for the handshake. If</code> | doc mention |
| AGENTS.md:432 | <code>a later Baileys update.</code> | doc mention |
| AGENTS.md:449 | <code>Baileys has three network paths and they do not take the same object. Getting</code> | doc mention |
| AGENTS.md:452 | <code>&#124; path &#124; Baileys option &#124; what it needs &#124;</code> | doc mention |
| AGENTS.md:462 | <code>**Not covered, by Baileys' own design:** `getRawMediaUploadData` (newsletter</code> | doc mention |
| AGENTS.md:470 | <code>when *nothing* is listening for `unexpected-response`, and Baileys registers a</code> | doc mention |
| AGENTS.md:566 | <code>### Baileys v7 (IMPORTANT)</code> | doc mention |
| AGENTS.md:568 | <code>This project uses **Baileys v7.0.2** which has breaking changes from v6:</code> | doc mention |
| AGENTS.md:577 | <code>3. **getMessage required**: Baileys config must include `getMessage` function (see `src/config/baileys.config.js:94`)</code> | doc mention |
| AGENTS.md:609 | <code>&#124; `baileys_auth` &#124; WhatsApp creds and session keys &#124; — &#124;</code> | application data name |
| AGENTS.md:9 | <code>**Baileys v7**: a 70-command system, group moderation, an AI agent whose</code> | doc mention |
| ANDROID.md:8 | <code>- **Baileys v7** WhatsApp protocol engine with local LID mapping</code> | doc mention |
| android/host-boot.mjs:27 | <code>// Baileys reported it as close 500. Trust Node's bundled roots plus Android's</code> | runtime reference |
| android/README.md:7 | <code>The Android host embeds **Node.js 24 LTS (ARM64 + ARMv7)**, **SQLite**, **Baileys v7**, **native FFmpeg**, and the complete **React + Vite Control Panel**, enabling a 24/7 self-hosted WhatsApp automation server on your mobile device without needing Termux or a cloud server.</code> | doc mention |
| android/scripts/stage-levix-app.sh:101 | <code># Baileys pulls sharp in as a peer dependency; its native parts are linux-x64 binaries that cannot load on Android, and v4.9.2 shipped without them (Baileys falls back when sharp is missing).</code> | staging copy |
| CHANGELOG.md:11 | <code>- `npm install` writes the current WhatsApp Web version into Baileys' bundled default (`scripts/patch-baileys-version.mjs`, shipped in the package). Offline, the install continues and Levix still reads the version on each connection.</code> | doc mention |
| CHANGELOG.md:5 | <code>- Baileys 7.0.2 and libsignal 6.0.1 harden WhatsApp handshakes, media downloads, retry receipts, and session logging. Baileys also acknowledges status updates so queued messages can keep arriving.</code> | doc mention |
| CHANGELOG.md:6 | <code>- Levix uses Baileys' bundled WhatsApp Web version for connections. Installation no longer patches Baileys.</code> | doc mention |
| docs/plans/next/PHASE-11-PLAN.md:27 | <code>- Baileys v7 rc14 `fetchStatus(...jids)` returns a USync result array whose</code> | doc mention |
| docs/plans/v5/ARCHITECTURE.md:133 | <code>&#124; WhatsApp credentials and signal keys &#124; `baileys_auth` rows &#124; sealed with the vault key (`src/db/store.cjs:37`, `:1275`) &#124;</code> | application data name |
| docs/plans/v5/ARCHITECTURE.md:211 | <code>   database (no `baileys_auth`, `auth:*`, `secret:session`, device keys or unknown keys), the API</code> | application data name |
| docs/plans/v5/ARCHITECTURE.md:258 | <code>A reaction rules engine subscribed to Baileys reaction events, with a bounded message lookup only</code> | doc mention |
| docs/plans/v5/ARCHITECTURE.md:295 | <code>then synchronous live authorization/routing and AbortSignal check before Baileys.</code> | doc mention |
| docs/plans/v5/ARCHITECTURE.md:35 | <code>- `messages.upsert` is the only Baileys message event Levix subscribes to (`src/core/events.js:119`).</code> | doc mention |
| docs/plans/v5/ARCHITECTURE.md:61 | <code>  hour, at most 500, to answer Baileys retries.</code> | doc mention |
| docs/plans/v5/ARCHITECTURE.md:63 | <code>  Baileys version, platform, `os.release()` and the FFmpeg version or path</code> | doc mention |
| docs/plans/v5/AUDIT.md:54 | <code>&#124; C-11 &#124; `!status` is `OWNER_ONLY` and prints Node, Baileys and kernel versions and the FFmpeg path on failure. &#124; `src/config/defaults.cjs:52`, `src/commands/status.cjs:41` &#124; If an operator lowers the permission, members see internals. &#124; Phase 05 short output plus owner-only debug (Q-06). &#124;</code> | doc mention |
| docs/plans/v5/BACKUP_FORMAT.md:169 | <code>&#124; `baileys_auth`, `qr_codes` &#124; never &#124; WhatsApp pairing. The operator pairs manually after a restore. &#124;</code> | application data name |
| docs/plans/v5/BACKUP_FORMAT.md:197 | <code>  (`baileys_auth`, `qr_codes`), no panel password hash (`auth:password`), no recovery email record</code> | application data name |
| docs/plans/v5/BASELINE.md:129 | <code>&#124; `node_modules/@whiskeysockets/baileys` &#124; 1,181,123 &#124; 8,111,466 &#124; production &#124;</code> | doc mention |
| docs/plans/v5/DECISIONS.md:162 | <code>- Storage/event flow (07a): authenticated Baileys `messages.reaction` → validate</code> | doc mention |
| docs/plans/v5/DECISIONS.md:313 | <code>- Decision (secret material): secret material means the WhatsApp pairing (`baileys_auth` and</code> | application data name |
| docs/plans/v5/DECISIONS.md:354 | <code>  `*.node`). The lockfile marks `sharp` as a production package because `@whiskeysockets/baileys`</code> | doc mention |
| docs/plans/v5/DECISIONS.md:464 | <code>  Baileys and records that id, with no content, before the send starts. A linked-account</code> | doc mention |
| docs/plans/v5/HTTPS-FETCH-HARDENING.md:14 | <code>  for Baileys to download when sending the actual media.</code> | doc mention |
| docs/plans/v5/HTTPS-FETCH-HARDENING.md:21 | <code>  Give Baileys buffers, never unchecked remote media URLs. Keep local files,</code> | doc mention |
| docs/plans/v5/HTTPS-FETCH-HARDENING.md:23 | <code>- Override Baileys's `getUrlInfo` per send with a Levix-owned HTTPS-only preview</code> | doc mention |
| docs/plans/v5/HTTPS-FETCH-HARDENING.md:32 | <code>  oversized/slow responses, preview-image URLs, implicit Baileys fallback fetches.</code> | doc mention |
| docs/plans/v5/HTTPS-FETCH-HARDENING.md:9 | <code>- `src/core/socket.js` leaves opted-in text previews to Baileys. rc14's preview</code> | doc mention |
| docs/plans/v5/LEGAL_COPY_REVIEW.md:18 | <code>&#124; Not affiliated with WhatsApp or Meta &#124; Terms 2.1 &#124; Names an unofficial protocol implementation, not Baileys. &#124;</code> | doc mention |
| docs/plans/v5/PHASE-01-RESULTS.md:173 | <code>  - `sharp` and `@img/*`: linux-x64 binaries pulled in as a Baileys peer dependency. Baileys loads `sharp` with `import('sharp').catch(() =&gt; {})`, and v4.9.2 also shipped without it.</code> | runtime import / reference |
| docs/plans/v5/PHASE-01-RESULTS.md:35 | <code>&#124; P1-09 &#124; Five packages have install scripts: `@google/genai` (a no-op `echo`), `@whiskeysockets/baileys` (an engine check), `protobufjs` (a version check), `ffmpeg-static` (downloads a host FFmpeg) and `esbuild` (dev). None of them produces a file that Levix uses on Android. &#124; `package-lock.json` `hasInstallScript`, each package's `scripts` &#124; 01b &#124;</code> | doc mention |
| docs/plans/v5/PHASE-02-RESULTS.md:20 | <code>&#124; P2-05 &#124; Seven `setting:*` keys are sealed secrets (`gemini_api_key`, `openai_api_key`, `anthropic_api_key`, `google_search_api_key`, `google_translate_api_key`, `openweathermap_api_key`, `whatsapp_proxy_password`), plus `baileys_auth` and `auth:recovery-email`. `secret:session` is plain hex. A legacy unsealed value can survive a failed `initStore()` sealing pass. &#124; `src/config/settings.cjs:517`, `src/db/store.cjs:36`, `:59` &#124;</code> | application data name |
| docs/plans/v5/PHASE-02-RESULTS.md:21 | <code>&#124; P2-06 &#124; With another install's `levix.key`, `vault.open()` throws. Recovery-email reads catch it and look unset; Baileys `authRead()` does not catch it. &#124; `src/config/vault.cjs:77`, `src/config/secrets.cjs:100`, `src/db/store.cjs:1272` &#124;</code> | doc mention |
| docs/plans/v5/PHASE-02-RESULTS.md:40 | <code>&#124; Never &#124; WhatsApp pairing (`baileys_auth`, `qr_codes`), panel password, panel session key and sessions, recovery email, unknown `bot_settings` keys, device keys (`port`, `bind_address`, `trust_proxy`, `public_domain`, `dashboard_origin`, `ffmpeg_path`), `levix.key`, `moderation_applied`, `forward_scores`, logs, crash reports, temporary files, Android preferences &#124; &#124;</code> | application data name |
| docs/plans/v5/PHASE-02-RESULTS.md:89 | <code>  table and every row except the secret material: no WhatsApp pairing (`baileys_auth`, `qr_codes`),</code> | application data name |
| docs/plans/v5/PHASE-04-RESULTS.md:239 | <code>The headless and connection tests now use fake Baileys sockets, and the suite preloads a guard</code> | doc mention |
| docs/plans/v5/PHASE-05-RESULTS.md:17 | <code>&#124; `!status` was `OWNER_ONLY` and printed Node, Baileys, the kernel, and the ffmpeg path. &#124; `src/commands/status.cjs` before this phase &#124; The short line has none of those. `!status debug` is owner-only even if the command permission is lowered. &#124;</code> | doc mention |
| docs/plans/v5/PHASE-06-RESULTS.md:283 | <code>   notices and edits), and check it immediately before Baileys is invoked.</code> | doc mention |
| docs/plans/v5/PHASE-06-RESULTS.md:284 | <code>   The socket consumes the signal rather than passing it to Baileys. No await</code> | doc mention |
| docs/plans/v5/PHASE-06-RESULTS.md:303 | <code>providers and socket preparation, and fake Baileys only. It covers generation</code> | doc mention |
| docs/plans/v5/PHASE-07-RESULTS.md:112 | <code>- Installed Baileys can fold reactions into buffered original-message upserts.</code> | doc mention |
| docs/plans/v5/PHASE-07-RESULTS.md:136 | <code>provided a read-only database/backup audit; its incorrect claim that Baileys</code> | doc mention |
| docs/plans/v5/PHASE-07-RESULTS.md:16 | <code>  deletes or content updates. The installed Baileys rc14</code> | doc mention |
| docs/plans/v5/PHASE-07-RESULTS.md:164 | <code>&#124; Focused intake regressions &#124; PASS: 150 checks; fake Baileys sockets/event buffer, fake clock, fresh process, isolated DB &#124;</code> | doc mention |
| docs/plans/v5/PHASE-07-RESULTS.md:214 | <code>routing and Phase 06 checks signals immediately before Baileys. Reaction roles</code> | doc mention |
| docs/plans/v5/PHASE-07-RESULTS.md:243 | <code>   strip it before Baileys. Preserve ordinary commands without the option.</code> | doc mention |
| docs/plans/v5/PHASE-07-RESULTS.md:339 | <code>  Baileys. Normal callers without the optional guard keep their behavior.</code> | doc mention |
| docs/plans/v5/PHASE-07-RESULTS.md:469 | <code>send path is delivery guard refresh and assert, abort check, Baileys send, then</code> | doc mention |
| docs/plans/v5/PHASE-07-RESULTS.md:47 | <code>   action executor and no queue. Consume Baileys' dedicated reaction event and folded `WAMessage.reactions`;</code> | doc mention |
| docs/plans/v5/PHASE-07-RESULTS.md:495 | <code>   that Baileys uses to choose sender-key recipients, did not coalesce with a</code> | doc mention |
| docs/plans/v5/PHASE-07.5-ANDROID-DEVICE-QA-RESULTS.md:115 | <code>&#124; F-05 &#124; Baileys app-state sync &#124; PASS (device), note &#124; Two app-state warnings right after pairing (`failed to find key ... to decode mutation`, a RangeError), attempt 2, no disconnect &#124;</code> | doc mention |
| docs/plans/v5/PHASE-07.5-ANDROID-DEVICE-QA-RESULTS.md:148 | <code>&#124; QA-D2 &#124; P2, privacy &#124; The sanitized debug log keeps `update.participants[].username` (Levix), `key.participantUsername`, `recv.attrs.participant_username` and `recv.attrs.notify` (a display name) from Baileys. The log can be attached to feedback and crash reports &#124; PR #139 &#124;</code> | doc mention |
| docs/plans/v5/PHASE-07.5-ANDROID-DEVICE-QA-RESULTS.md:151 | <code>&#124; OBS-2 &#124; P3, diagnostics &#124; The debug log reduces every Baileys message text to `[N chars]`, so the E-1 field plan cannot search for lines such as &quot;sending new sender key&quot;. Structured fields survive (`participants`, `senderKeyJids`, `msgId`) and were enough here &#124; Not fixed &#124;</code> | doc mention |
| docs/plans/v5/PHASE-07.5-ANDROID-DEVICE-QA-RESULTS.md:194 | <code>4. Decide on the upstream Baileys fixes B1 to B4 (still local only), and on reporting the SessionEntry</code> | doc mention |
| docs/plans/v5/PHASE-07.5-ANDROID-DEVICE-QA-RESULTS.md:225 | <code>&#124; Claude's workstation (scratchpad, task outputs, agent relay folders, this evidence folder) &#124; No device key material. Three Baileys jest logs in `remediation/evidence/baileys/` hold dumps of synthetic test keys from the offline Baileys suite, not device keys &#124; Clean of device keys &#124;</code> | doc mention |
| docs/plans/v5/PHASE-07.5-ANDROID-DEVICE-QA-RESULTS.md:268 | <code>Phase 07.5 is closed for the Levix fixes. The upstream Baileys fixes B1 to B4 stay on their own track.</code> | doc mention |
| docs/plans/v5/PHASE-07.5-ANDROID-DEVICE-QA-RESULTS.md:34 | <code>&#124; Baileys &#124; `@whiskeysockets/baileys` 7.0.0-rc14 (read from the APK's `levix-app.zip`) &#124;</code> | doc mention |
| docs/plans/v5/PHASE-07.5-ANDROID-DEVICE-QA-RESULTS.md:48 | <code>   `baileys.config.js`, `socket.js`, `use-database-auth-state.js`, `group.handler.js`, `session.js`)</code> | doc mention |
| docs/plans/v5/PHASE-07.5-ANDROID-DEVICE-QA-RESULTS.md:55 | <code>5. The QA package had no WhatsApp pairing before this run (0 `baileys_auth` rows), so session</code> | application data name |
| docs/plans/v5/PHASE-07.5-ARCHITECTURE-RESULTS.md:17 | <code>  no dependency change, no Baileys change, no change to Signal keys, credentials or</code> | doc mention |
| docs/plans/v5/PHASE-07.5-ARCHITECTURE-RESULTS.md:58 | <code>&#124; D-3 &#124; P2 &#124; `src/auth/use-database-auth-state.js:clearAll`, `session.js` logout &#124; A failed `DELETE FROM baileys_auth` (disk full, busy) is swallowed; unlink reports success. &#124; Pairing data can survive an unlink that said it succeeded. &#124; Propagate the failure; report unlink failure. &#124; Changes credential-lifecycle failure handling. &#124; **Fixed, 07.5e** (owner-approved) &#124;</code> | application data name |
| docs/plans/v5/PHASE-07.5-E2EE-REMEDIATION-RESULTS.md:10 | <code>  1. The group roster Baileys uses for every group send is refreshed on membership changes and never</code> | doc mention |
| docs/plans/v5/PHASE-07.5-E2EE-REMEDIATION-RESULTS.md:111 | <code>&#124; Levix full suite on patched Baileys &#124; n/a &#124; `0c3af3c` + Baileys `0580992`: 10546 checks, 0 failed (178.7 s) &#124; same, `node_modules` copy pointing at the Baileys build &#124;</code> | doc mention |
| docs/plans/v5/PHASE-07.5-E2EE-REMEDIATION-RESULTS.md:113 | <code>&#124; Baileys jest &#124; master: 28 suites, 407 tests &#124; integration `0580992`: 32 suites, 450 tests &#124; `node --experimental-vm-modules ./node_modules/.bin/jest` &#124;</code> | doc mention |
| docs/plans/v5/PHASE-07.5-E2EE-REMEDIATION-RESULTS.md:114 | <code>&#124; Baileys new tests on master (must fail) &#124; B1 5/5 fail, B2 11/11 fail, B3 9/10 fail, B4 7/8 fail &#124; pass &#124; same &#124;</code> | doc mention |
| docs/plans/v5/PHASE-07.5-E2EE-REMEDIATION-RESULTS.md:115 | <code>&#124; Baileys tsc, eslint, build &#124; PASS (0 errors, 103 warnings) &#124; PASS (0 errors, 103 warnings) &#124; `tsc`, `eslint src`, `tsc -P tsconfig.build.json` &#124;</code> | doc mention |
| docs/plans/v5/PHASE-07.5-E2EE-REMEDIATION-RESULTS.md:122 | <code>`b383ed1` + rc14, levix = this branch + rc14, full = this branch + patched Baileys):</code> | doc mention |
| docs/plans/v5/PHASE-07.5-E2EE-REMEDIATION-RESULTS.md:128 | <code>&#124; B-10b retry after Baileys' cache cleared &#124; empty text resent &#124; original text resent &#124; original text resent &#124;</code> | doc mention |
| docs/plans/v5/PHASE-07.5-E2EE-REMEDIATION-RESULTS.md:14 | <code>  3. Signal key-store failures reach Baileys instead of being swallowed; `null` deletes (C-6).</code> | doc mention |
| docs/plans/v5/PHASE-07.5-E2EE-REMEDIATION-RESULTS.md:145 | <code>&quot;ship&quot; for Levix and &quot;ready&quot; for each Baileys fix. The orchestrator corrected four test helpers</code> | doc mention |
| docs/plans/v5/PHASE-07.5-E2EE-REMEDIATION-RESULTS.md:150 | <code>recipients decrypt with Baileys' own functions; interleavings in B-13c are forced. A simulation cannot</code> | doc mention |
| docs/plans/v5/PHASE-07.5-E2EE-REMEDIATION-RESULTS.md:159 | <code>- Key-store errors: a persistent SQLite failure now fails the operation after Baileys' 10 commit retries</code> | doc mention |
| docs/plans/v5/PHASE-07.5-E2EE-REMEDIATION-RESULTS.md:19 | <code>- Fixed in upstream Baileys, local branches only, not shipped in Levix (C-5, C-8, identity change,</code> | doc mention |
| docs/plans/v5/PHASE-07.5-E2EE-REMEDIATION-RESULTS.md:193 | <code>&#124; perf(baileys): device-list cache with notification coherence (C-7) &#124; needs ordering between USync answers and device notifications &#124;</code> | doc mention |
| docs/plans/v5/PHASE-07.5-E2EE-REMEDIATION-RESULTS.md:195 | <code>Upstream Baileys (not opened; owner approval and a fork needed):</code> | doc mention |
| docs/plans/v5/PHASE-07.5-E2EE-REMEDIATION-RESULTS.md:26 | <code>  Baileys fixes ship: a device marked as having the key after a failed encryption (C-5) and a member</code> | doc mention |
| docs/plans/v5/PHASE-07.5-E2EE-REMEDIATION-RESULTS.md:36 | <code>&#124; C-1 &#124; Levix never refreshed the group cache on `group-participants.update`; Baileys trusts any cached roster &#124; `events.js:147-151` (b383ed1); sim B-09a &#124; Levix &#124; L1 `951a8a0` + review fix `3210d05` &#124; `group-roster-sync` fails on base, passes; sim B-09a base FAIL to patched decrypt &#124;</code> | doc mention |
| docs/plans/v5/PHASE-07.5-E2EE-REMEDIATION-RESULTS.md:37 | <code>&#124; C-2 &#124; Device-0 retry re-reads the same stale roster &#124; rc14 `messages-recv.js:1075,1144-1154`; sim B-10e &#124; Levix trigger, Baileys behavior &#124; L1 (roster fresh, so retry uses it) &#124; sim B-10e patched: M2 decrypts &#124;</code> | doc mention |
| docs/plans/v5/PHASE-07.5-E2EE-REMEDIATION-RESULTS.md:38 | <code>&#124; C-3 &#124; `getMessage` returned `{ conversation: &quot;&quot; }` on a miss &#124; `baileys.config.js:65-71` &#124; Levix &#124; L2 `71f89a6` &#124; `retry-message-cache`; sim B-10b2: no resend on a true miss &#124;</code> | doc mention |
| docs/plans/v5/PHASE-07.5-E2EE-REMEDIATION-RESULTS.md:39 | <code>&#124; C-4 &#124; Bot sends never reached Levix's retry cache (`append` guard) &#124; `message.handler.js:46,60-61` &#124; Levix &#124; L2 (send-boundary cache) + fence `f642786` &#124; sim B-10b: original text resent after Baileys' cache is cleared &#124;</code> | doc mention |
| docs/plans/v5/PHASE-07.5-E2EE-REMEDIATION-RESULTS.md:4 | <code>confirmed on a real phone. Every test below is offline; the simulation runs the real Baileys send,</code> | doc mention |
| docs/plans/v5/PHASE-07.5-E2EE-REMEDIATION-RESULTS.md:40 | <code>&#124; C-5 &#124; rc14 marks a device before encryption; failed devices stay marked &#124; rc14 `messages-send.js:552-584` &#124; Baileys &#124; B1 `6bd556a` &#124; jest `sender-key-memory` 5/5 (fails on master); sim B-13b full &#124;</code> | doc mention |
| docs/plans/v5/PHASE-07.5-E2EE-REMEDIATION-RESULTS.md:42 | <code>&#124; C-7 &#124; node-cache `mset` reads `val`, Baileys passes `value`; device cache inert &#124; `node_cache.js:459`, rc14 `messages-send.js:244` &#124; Levix &#124; Held (review P2: coherence race) &#124; Adapter branch kept locally; not in this PR &#124;</code> | doc mention |
| docs/plans/v5/PHASE-07.5-E2EE-REMEDIATION-RESULTS.md:43 | <code>&#124; C-8 &#124; One retry receipt counted twice; failures before resend did not count &#124; rc14 `messages-recv.js:1143,1212` &#124; Baileys &#124; B3 `91b25c5`, `3cf659d`, `4a40dcd` &#124; jest `retry-count` 15 tests; sim B-14r full: 5 resends &#124;</code> | doc mention |
| docs/plans/v5/PHASE-07.5-E2EE-REMEDIATION-RESULTS.md:47 | <code>&#124; B2 &#124; Same-jid identity change leaves the device marked in every group; offline notices skipped &#124; rc14 `identity-change-handler.js:36-48` &#124; Baileys &#124; B2 `a0a1151`, `0fdde32` &#124; jest identity tests; sim B-13 full &#124;</code> | doc mention |
| docs/plans/v5/PHASE-07.5-E2EE-REMEDIATION-RESULTS.md:48 | <code>&#124; B4 &#124; Label-keyed transaction mutex lets transactions and direct writes overwrite each other &#124; rc14 `auth-utils.js:116-340`; sim B-13c &#124; Baileys &#124; B4 `06e7971`, `78de4ff`, `b6ac0c8` &#124; jest concurrency tests (7 of 8 fail on master); sim B-13c full &#124;</code> | doc mention |
| docs/plans/v5/PHASE-07.5-E2EE-REMEDIATION-RESULTS.md:49 | <code>&#124; B5 &#124; Participant-hash recovery path commented out upstream &#124; rc14 `messages-recv.js:1500` &#124; Baileys &#124; None: no safe offline reproduction &#124; Not implemented (speculative protocol work) &#124;</code> | doc mention |
| docs/plans/v5/PHASE-07.5-E2EE-REMEDIATION-RESULTS.md:77 | <code>- Storage errors in the Signal store now surface in logs and can make a send fail after Baileys' own</code> | doc mention |
| docs/plans/v5/PHASE-07.5-E2EE-REMEDIATION-RESULTS.md:80 | <code>No schema change, no migration, no new dependency, no new setting, no change to `baileys_auth` data</code> | application data name |
| docs/plans/v5/PHASE-07.5-E2EE-REMEDIATION-RESULTS.md:83 | <code>## D. Baileys changes (local, not pushed)</code> | doc mention |
| docs/plans/v5/PHASE-07.5-E2EE-REMEDIATION-RESULTS.md:85 | <code>Repository: `~/Documents/levix-wt/baileys-upstream` (WhiskeySockets/Baileys, master `81345be`; rc14 is</code> | doc mention |
| docs/plans/v5/PHASE-07.5-E2EE-REMEDIATION-RESULTS.md:96 | <code>`~/Documents/levix-backups/phase-07.5-e2ee/remediation/baileys-patches/`.</code> | doc mention |
| docs/plans/v5/PHASE-07.5-E2EE-REMEDIATION-RESULTS.md:98 | <code>Contribution boundaries: four PRs to WhiskeySockets/Baileys master (B1, B3, B4 independent; B2 stacked on</code> | doc mention |
| docs/plans/v5/PHASE-07.5-GROUP-E2EE-REPORT.md:10 | <code>  repair it has defects of its own. An offline simulation that runs the real Baileys 7.0.0-rc14 send,</code> | doc mention |
| docs/plans/v5/PHASE-07.5-GROUP-E2EE-REPORT.md:101 | <code>&#124; Partial `groups.update` events merge into the stale entry and restart its 1 h TTL &#124; Confirmed in code &#124; `src/core/events.js:121-131`; `groupMetadataCache.cjs:26-31` &#124; A `groups` dirty notification makes Baileys fetch all groups and emit `groups.update` with full participants (`lib/Socket/groups.js:52-62`), which refreshes the entry &#124; High &#124;</code> | doc mention |
| docs/plans/v5/PHASE-07.5-GROUP-E2EE-REPORT.md:105 | <code>&#124; Levix `getMessage` makes Baileys resend an empty text under the original id &#124; Confirmed in code; reproduced offline (B-10b, B-10e miss) &#124; `baileys.config.js:65-71`; `messages-recv.js:1061-1063,1142-1154` &#124; Baileys' own cache answers first while it still holds the message (512-entry LRU, 5 min TTL; B-10a). B-10b clears that cache; it does not wait for expiry &#124; High &#124;</code> | doc mention |
| docs/plans/v5/PHASE-07.5-GROUP-E2EE-REPORT.md:110 | <code>&#124; The Levix key store swallows write and read errors; Baileys sees success &#124; Confirmed in code; reproduced offline (H3) &#124; `use-database-auth-state.js:15-38,63-99`; H3 `commitSawError: false` &#124; No SQLite write failure is reported in the field &#124; High (code), unknown (field) &#124;</code> | doc mention |
| docs/plans/v5/PHASE-07.5-GROUP-E2EE-REPORT.md:115 | <code>&#124; v5 introduced the bug &#124; Predates v5 (code level) &#124; the same three behaviors exist in v4.8.0 and v4.9.2, on the same Baileys &#124; Another v5 change could still contribute; no field data from v4.x under matched conditions &#124; Medium &#124;</code> | doc mention |
| docs/plans/v5/PHASE-07.5-GROUP-E2EE-REPORT.md:117 | <code>&#124; A newer Baileys fixes it &#124; **Disproved** &#124; npm `latest` is 7.0.0-rc14 (2026-07-29); master has 3 unrelated commits since &#124; none &#124; High &#124;</code> | doc mention |
| docs/plans/v5/PHASE-07.5-GROUP-E2EE-REPORT.md:130 | <code>  -&gt; Baileys sendMessage -&gt; relayMessage (lib/Socket/messages-send.js:428), inside keys.transaction</code> | doc mention |
| docs/plans/v5/PHASE-07.5-GROUP-E2EE-REPORT.md:139 | <code>     addRecentMessage to Baileys' own cache, LRU of 512 entries, 5 min TTL (:880; message-retry-manager.js:3,33-36)</code> | doc mention |
| docs/plans/v5/PHASE-07.5-GROUP-E2EE-REPORT.md:145 | <code>       msg = Baileys cache (:1051) else config.getMessage (:1061) -&gt; Levix returns { conversation: &quot;&quot; }</code> | doc mention |
| docs/plans/v5/PHASE-07.5-GROUP-E2EE-REPORT.md:157 | <code>&#124; sender-key-memory &#124; Baileys rows in `baileys_auth` (SQLite) &#124; reset only by a retry receipt &#124; not logged by Levix &#124;</code> | application data name |
| docs/plans/v5/PHASE-07.5-GROUP-E2EE-REPORT.md:158 | <code>&#124; USync devices &#124; Baileys; Levix cache inert &#124; throws on IQ error &#124; debug log &#124;</code> | doc mention |
| docs/plans/v5/PHASE-07.5-GROUP-E2EE-REPORT.md:159 | <code>&#124; Per-device SKDM encryption &#124; Baileys &#124; caught, device dropped, still marked &#124; debug log &quot;Failed to encrypt for recipient&quot; (error level) &#124;</code> | doc mention |
| docs/plans/v5/PHASE-07.5-GROUP-E2EE-REPORT.md:160 | <code>&#124; Retry resend &#124; Baileys + Levix `getMessage` &#124; empty fallback &#124; debug log &quot;found message via getMessage&quot; &#124;</code> | doc mention |
| docs/plans/v5/PHASE-07.5-GROUP-E2EE-REPORT.md:175 | <code>2. **False memory mark (Baileys rc14, F3).** The member's device is marked in sender-key-memory but has</code> | doc mention |
| docs/plans/v5/PHASE-07.5-GROUP-E2EE-REPORT.md:183 | <code>- (b) Baileys' own cache no longer holds the message (LRU of 512, 5 min TTL, cleared on a new socket):</code> | doc mention |
| docs/plans/v5/PHASE-07.5-GROUP-E2EE-REPORT.md:189 | <code>  (`baileys.config.js:20-23`).</code> | doc mention |
| docs/plans/v5/PHASE-07.5-GROUP-E2EE-REPORT.md:191 | <code>Simulation evidence is code-level. It shows what Baileys and Levix compute and send; it cannot show</code> | doc mention |
| docs/plans/v5/PHASE-07.5-GROUP-E2EE-REPORT.md:20 | <code>  1. Levix never refreshes the group cache that Baileys reads for every group send when members</code> | doc mention |
| docs/plans/v5/PHASE-07.5-GROUP-E2EE-REPORT.md:208 | <code>and device state, so the Levix cache and Baileys' memory do not apply to it. O-01 is expected under</code> | doc mention |
| docs/plans/v5/PHASE-07.5-GROUP-E2EE-REPORT.md:214 | <code>(`src/utils/moderationAction.cjs:508`), using the raw incoming key. Baileys sends that revoke as an</code> | doc mention |
| docs/plans/v5/PHASE-07.5-GROUP-E2EE-REPORT.md:223 | <code>  `groups.update` and `group-participants.update` (https://raw.githubusercontent.com/WhiskeySockets/Baileys/master/README.md).</code> | doc mention |
| docs/plans/v5/PHASE-07.5-GROUP-E2EE-REPORT.md:225 | <code>  phone; sender-key memory is reset only in the retry path. https://github.com/WhiskeySockets/Baileys/issues/2704</code> | doc mention |
| docs/plans/v5/PHASE-07.5-GROUP-E2EE-REPORT.md:23 | <code>  2. Baileys sends a primary-phone retry back to the whole group using the same cached roster</code> | doc mention |
| docs/plans/v5/PHASE-07.5-GROUP-E2EE-REPORT.md:230 | <code>  https://github.com/WhiskeySockets/Baileys/pull/2811</code> | doc mention |
| docs/plans/v5/PHASE-07.5-GROUP-E2EE-REPORT.md:232 | <code>  https://github.com/WhiskeySockets/Baileys/pull/2711</code> | doc mention |
| docs/plans/v5/PHASE-07.5-GROUP-E2EE-REPORT.md:241 | <code>Harness: `&lt;scratchpad&gt;/p075/harness` (head `f55b5f1`), real Baileys rc14 send, receipt, retry and</code> | doc mention |
| docs/plans/v5/PHASE-07.5-GROUP-E2EE-REPORT.md:243 | <code>WebSocket transport, an IQ responder for USync and prekeys, recipient devices built from Baileys'</code> | doc mention |
| docs/plans/v5/PHASE-07.5-GROUP-E2EE-REPORT.md:258 | <code>  carry no field weight. Recipients decrypt with Baileys' own</code> | doc mention |
| docs/plans/v5/PHASE-07.5-GROUP-E2EE-REPORT.md:26 | <code>  3. Baileys rc14 records a device as &quot;has the sender key&quot; before encrypting, and drops a device whose</code> | doc mention |
| docs/plans/v5/PHASE-07.5-GROUP-E2EE-REPORT.md:265 | <code>- B-11 replaces the socket inside one process: Baileys' socket state resets and the harness flushes</code> | doc mention |
| docs/plans/v5/PHASE-07.5-GROUP-E2EE-REPORT.md:285 | <code>&#124; B-10a &#124; Sim, retry while Baileys' cache holds the message, roster refreshed &#124; original text resent; all decrypt next &#124; original text, `getMessage` not called &#124; PASS &#124; `B-10a.json` &#124;</code> | doc mention |
| docs/plans/v5/PHASE-07.5-GROUP-E2EE-REPORT.md:286 | <code>&#124; B-10b &#124; Sim, retry after Baileys' cache is cleared, roster refreshed &#124; Levix returns empty; resend is empty &#124; `getMessage` returned `conversation: &quot;&quot;`; all 4 devices decrypt an empty text; next message decrypts &#124; PASS &#124; `B-10b.json` &#124;</code> | doc mention |
| docs/plans/v5/PHASE-07.5-GROUP-E2EE-REPORT.md:296 | <code>&#124; B-14 &#124; v4.9.2 vs v5 runtime &#124; regression or not &#124; code-level: same behaviors and same Baileys in v4.8.0, v4.9.2, v5; runtime comparison not run &#124; NOT RUN (runtime) &#124; section 2 &#124;</code> | doc mention |
| docs/plans/v5/PHASE-07.5-GROUP-E2EE-REPORT.md:30 | <code>     (`src/config/baileys.config.js:65-71`), and Levix's own retry cache never receives bot messages</code> | doc mention |
| docs/plans/v5/PHASE-07.5-GROUP-E2EE-REPORT.md:305 | <code>`groups.*` cache listeners, or any Baileys retry path.</code> | doc mention |
| docs/plans/v5/PHASE-07.5-GROUP-E2EE-REPORT.md:31 | <code>     (`src/handlers/message.handler.js:46,60-61`). Simulation B-10b: once Baileys' internal cache has</code> | doc mention |
| docs/plans/v5/PHASE-07.5-GROUP-E2EE-REPORT.md:317 | <code>- C-1 Levix group cache is not refreshed on membership changes, and Baileys trusts it for every group</code> | doc mention |
| docs/plans/v5/PHASE-07.5-GROUP-E2EE-REPORT.md:319 | <code>- C-2 Baileys' primary-device retry path re-reads the same cache, so a stale roster also blocks recovery.</code> | doc mention |
| docs/plans/v5/PHASE-07.5-GROUP-E2EE-REPORT.md:320 | <code>- C-3 Levix `getMessage` returns `{ conversation: &quot;&quot; }` instead of `undefined` (Baileys default,</code> | doc mention |
| docs/plans/v5/PHASE-07.5-GROUP-E2EE-REPORT.md:323 | <code>  Baileys' own cache (LRU of 512, 5 min) or was sent before a restart.</code> | doc mention |
| docs/plans/v5/PHASE-07.5-GROUP-E2EE-REPORT.md:325 | <code>- C-6 The Levix key store swallows storage errors; Baileys' commit retry (10 attempts, 3 s) never runs.</code> | doc mention |
| docs/plans/v5/PHASE-07.5-GROUP-E2EE-REPORT.md:328 | <code>- C-8 Baileys counts a retry receipt twice on the normal path; two successful resends per message and</code> | doc mention |
| docs/plans/v5/PHASE-07.5-GROUP-E2EE-REPORT.md:336 | <code>and &quot;a newer Baileys already fixes it&quot;. Not supported: message shape for one quoted and mentioned text</code> | doc mention |
| docs/plans/v5/PHASE-07.5-GROUP-E2EE-REPORT.md:34 | <code>- Scope: every Levix build with this code: v4.8.0, v4.9.2 and v5.0.0-beta.1, all on Baileys</code> | doc mention |
| docs/plans/v5/PHASE-07.5-GROUP-E2EE-REPORT.md:355 | <code>&#124; 2 &#124; F2 correct retry content &#124; C-3, C-4; B-10b, B-10d, B-10e &#124; `src/config/baileys.config.js`, `src/core/socket.js`, `src/utils/recentMessageCache.esm.js` &#124; Low &#124; High for the empty resend &#124;</code> | doc mention |
| docs/plans/v5/PHASE-07.5-GROUP-E2EE-REPORT.md:365 | <code>     reads the old participants while the refresh runs; Baileys then fetches live</code> | doc mention |
| docs/plans/v5/PHASE-07.5-GROUP-E2EE-REPORT.md:374 | <code>  4. `groups.update` with a `participants` array is full metadata (Baileys' dirty refresh,</code> | doc mention |
| docs/plans/v5/PHASE-07.5-GROUP-E2EE-REPORT.md:423 | <code>- Operations: one roster query per membership change per group, at event time. Baileys' own send-path</code> | doc mention |
| docs/plans/v5/PHASE-07.5-GROUP-E2EE-REPORT.md:432 | <code>  1. `getMessage` returns `undefined` on a miss (`baileys.config.js:65-71`). Baileys then logs</code> | doc mention |
| docs/plans/v5/PHASE-07.5-GROUP-E2EE-REPORT.md:436 | <code>     `${result.key.remoteJid}\u0000${result.key.id}` (Baileys' own key shape). Look up by the same</code> | doc mention |
| docs/plans/v5/PHASE-07.5-GROUP-E2EE-REPORT.md:441 | <code>  text, media, edits, revokes, reactions and polls. The pair (chat, id) matches Baileys' own cache key</code> | doc mention |
| docs/plans/v5/PHASE-07.5-GROUP-E2EE-REPORT.md:47 | <code>&#124; Baileys &#124; `@whiskeysockets/baileys` 7.0.0-rc14 (`package.json:46`; lock integrity `sha512-WK+X8ju8...`) &#124;</code> | doc mention |
| docs/plans/v5/PHASE-07.5-GROUP-E2EE-REPORT.md:476 | <code>     into Baileys internals; not recommended without the upstream answer.</code> | doc mention |
| docs/plans/v5/PHASE-07.5-GROUP-E2EE-REPORT.md:490 | <code>shows cause 2. No Baileys upgrade exists. Patching Baileys in place is not proposed: the Android build</code> | doc mention |
| docs/plans/v5/PHASE-07.5-GROUP-E2EE-REPORT.md:495 | <code>Separate items, not part of this fix: propagate key-store write errors so Baileys' commit retry works</code> | doc mention |
| docs/plans/v5/PHASE-07.5-GROUP-E2EE-REPORT.md:498 | <code>Baileys' device notifications, `messages-recv.js:713-821`).</code> | doc mention |
| docs/plans/v5/PHASE-07.5-GROUP-E2EE-REPORT.md:521 | <code>  `baileys_auth`.</code> | application data name |
| docs/plans/v5/PHASE-07.5-GROUP-E2EE-REPORT.md:525 | <code>- Compatibility: no migration, no key rotation, no relink. Existing `baileys_auth` rows stay as they are.</code> | application data name |
| docs/plans/v5/PHASE-07.5-GROUP-E2EE-REPORT.md:549 | <code>     `!ping` normally hits Baileys' own cache, so it does not exercise the empty resend. E-1 cannot</code> | doc mention |
| docs/plans/v5/PHASE-07.5-GROUP-E2EE-REPORT.md:57 | <code>&#124; Build &#124; Baileys &#124; getMessage fallback &#124; participants update refreshes cache &#124; own sends reach Levix retry cache &#124;</code> | doc mention |
| docs/plans/v5/PHASE-07.5-GROUP-E2EE-REPORT.md:592 | <code>1. **قائمة أعضاء قديمة في Levix.** عند إرسال أي رسالة في جروب، Baileys يأخذ قائمة الأعضاء من كاش</code> | doc mention |
| docs/plans/v5/PHASE-07.5-GROUP-E2EE-REPORT.md:596 | <code>2. **مشكلة في Baileys نفسه (rc14).** Baileys يسجّل أن جهاز العضو استلم المفتاح قبل أن يتأكد أن التشفير</code> | doc mention |
| docs/plans/v5/PHASE-07.5-GROUP-E2EE-REPORT.md:598 | <code>   لا توجد نسخة أحدث من Baileys تصلح هذا.</code> | doc mention |
| docs/plans/v5/PHASE-07.5-GROUP-E2EE-REPORT.md:600 | <code>**عيب في طريق الإصلاح:** عندما يطلب العضو إعادة رسالة لم تعد في ذاكرة Baileys (بعد 5 دقائق أو 512</code> | doc mention |
| docs/plans/v5/PHASE-07.5-GROUP-E2EE-REPORT.md:601 | <code>رسالة أو إعادة تشغيل)، Levix يعطي Baileys رسالة نصية فارغة بدل &quot;غير موجودة&quot;، فيعاد إرسال نص فارغ لكل</code> | doc mention |
| docs/plans/v5/PHASE-07.5-GROUP-E2EE-REPORT.md:605 | <code>**ملاحظة جانبية:** رسالة الترحيب بالأعضاء الجدد تفشل مع Baileys rc14، لأن الكود يتوقع نصًا ويستلم</code> | doc mention |
| docs/plans/v5/PHASE-07.5-GROUP-E2EE-REPORT.md:608 | <code>**الأدلة:** محاكاة بدون إنترنت تستخدم كود Baileys الحقيقي للإرسال وطلبات الإعادة والتشفير وفك التشفير:</code> | doc mention |
| docs/plans/v5/PHASE-07.5-GROUP-E2EE-REPORT.md:63 | <code>Between v4.8.0 and `b383ed1`, `src/config/baileys.config.js` changed only its logger (silent in</code> | doc mention |
| docs/plans/v5/PHASE-07.5-GROUP-E2EE-REPORT.md:632 | <code>4. هل نفتح بلاغًا عند مطوري Baileys بالمشكلة الثالثة؟</code> | doc mention |
| docs/plans/v5/PHASE-07.5-GROUP-E2EE-REPORT.md:73 | <code>npm ls @whiskeysockets/baileys --depth=0</code> | doc mention |
| SECURITY.md:36 | <code>Levix uses Baileys, an unofficial WhatsApp Web client. Protocol changes, account</code> | doc mention |
| src/auth/auth-storage.cjs:11 | <code>  BufferJSON = require(&quot;@whiskeysockets/baileys&quot;).BufferJSON;</code> | runtime import |
| src/auth/auth-storage.cjs:3 | <code>// Where Baileys' credentials and session keys live: the `baileys_auth` table</code> | application data name |
| src/auth/auth-storage.cjs:82 | <code>// TEXT column: Baileys' session keys are full of Buffers, and BufferJSON is</code> | runtime import / reference |
| src/auth/use-database-auth-state.js:17 | <code>// Baileys' typed shape is `{ [type]: { [id]: value } }`. The untyped shape is</code> | runtime reference |
| src/auth/use-database-auth-state.js:2 | <code>import { initAuthCreds } from &quot;@whiskeysockets/baileys&quot;;</code> | runtime import |
| src/automation/reactions.js:96 | <code>// Baileys alts on this event are verified for this stanza only. They are not stored.</code> | runtime reference |
| src/backup/content.cjs:11 | <code>const EXCLUDED_TABLES = Object.freeze([&quot;baileys_auth&quot;, &quot;qr_codes&quot;, &quot;moderation_applied&quot;, &quot;forward_scores&quot;, &quot;reaction_events&quot;, &quot;reaction_state&quot;, &quot;reaction_invalidations&quot;, &quot;reaction_executions&quot;, &quot;reaction_budgets&quot;]);</code> | application data name |
| src/backup/create.cjs:120 | <code>  const creds = db.prepare(&quot;SELECT value FROM baileys_auth WHERE key = 'creds'&quot;).get()?.value;</code> | application data name |
| src/bootstrap/core.js:105 | <code>  // A `creds` row alone is not enough: Baileys creates one before pairing.</code> | runtime reference |
| src/bootstrap/session-startup-policy.js:5 | <code>// Baileys writes a `creds` row as soon as auth state is initialized, even before</code> | runtime reference |
| src/commands/gemini.cjs:62 | <code>const { downloadContentFromMessage } = require(&quot;@whiskeysockets/baileys&quot;);</code> | runtime import |
| src/commands/group/setpp.cjs:2 | <code>const { downloadMediaMessage } = require(&quot;@whiskeysockets/baileys&quot;);</code> | runtime import |
| src/commands/send.cjs:9 | <code>const { downloadContentFromMessage } = require(&quot;@whiskeysockets/baileys&quot;);</code> | runtime import |
| src/commands/status.cjs:166 | <code>  let baileys = &quot;unknown&quot;;</code> | runtime reference |
| src/commands/status.cjs:168 | <code>    baileys = require(&quot;@whiskeysockets/baileys/package.json&quot;).version;</code> | runtime import |
| src/commands/status.cjs:170 | <code>    baileys = t(&quot;bot.core.status.osUnknown&quot;);</code> | runtime reference |
| src/commands/status.cjs:172 | <code>  lines.push(t(&quot;bot.core.status.debugBaileys&quot;, { version: baileys }));</code> | runtime reference |
| src/commands/stt.cjs:4 | <code>const { downloadContentFromMessage } = require(&quot;@whiskeysockets/baileys&quot;);</code> | runtime import |
| src/config/baileys.config.js:1 | <code>import { Browsers } from &quot;@whiskeysockets/baileys&quot;;</code> | runtime import |
| src/config/baileys.config.js:10 | <code> * Baileys writes into the sanitized debug log at the operator's chosen level,</code> | runtime reference |
| src/config/baileys.config.js:11 | <code> * through the shaping in src/diagnostics/baileysLog.cjs. Read per socket, so a</code> | runtime reference |
| src/config/baileys.config.js:14 | <code>export function baileysLogger() {</code> | runtime reference |
| src/config/baileys.config.js:15 | <code>  return createBaileysLogger(settings.get(&quot;connection_log_level&quot;) &#124;&#124; &quot;info&quot;);</code> | runtime reference |
| src/config/baileys.config.js:32 | <code>// result tells Baileys to skip the resend when the message is unavailable.</code> | runtime reference |
| src/config/baileys.config.js:40 | <code>export const BAILEYS_BROWSER_QR = Browsers.windows(&quot;Desktop&quot;);</code> | runtime import / reference |
| src/config/baileys.config.js:41 | <code>export const BAILEYS_BROWSER_PAIRING = Browsers.macOS(&quot;Chrome&quot;);</code> | runtime import / reference |
| src/config/baileys.config.js:43 | <code>export const getBaileysConfig = (cachedGroupMetadata, { pairingCode = false } = {}) =&gt; ({</code> | runtime reference |
| src/config/baileys.config.js:44 | <code>  browser: pairingCode ? BAILEYS_BROWSER_PAIRING : BAILEYS_BROWSER_QR,</code> | runtime reference |
| src/config/baileys.config.js:46 | <code>  logger: baileysLogger(),</code> | runtime reference |
| src/config/baileys.config.js:48 | <code>  // Baileys supplies the bundled WhatsApp Web version.</code> | runtime reference |
| src/config/baileys.config.js:7 | <code>const { createBaileysLogger } = require(&quot;../diagnostics/baileysLog.cjs&quot;);</code> | runtime import / reference |
| src/config/settings.cjs:558 | <code>    hint: &quot;How much Baileys and Node's network layer write to the sanitized debug log, which leaves the device only when you attach it to a crash report or feedback. Applies on the next session start. Trace records every protocol frame and fills the 5 MB daily cap fast.&quot;,</code> | runtime reference |
| src/config/vault.cjs:3 | <code>// The WhatsApp session (baileys_auth) and operator API keys must not sit in</code> | application data name |
| src/core/connection.js:12 | <code>import { DisconnectReason } from &quot;@whiskeysockets/baileys&quot;;</code> | runtime import |
| src/core/connection.js:132 | <code> * The facts inside a close, for the log. Baileys wraps a WebSocket error in a</code> | runtime reference |
| src/core/connection.js:52 | <code> * outright — the number is not in Baileys' DisconnectReason enum, so it is</code> | runtime import / reference |
| src/core/connection.js:68 | <code>  // Baileys reports an intentional logout and a server-side unlink with the</code> | runtime reference |
| src/core/connection.js:9 | <code>// Keeping them apart is what lets the state machine be tested without Baileys</code> | runtime reference |
| src/core/events.js:113 | <code>  // 'unexpected-response' (ws/lib/websocket.js:928), and Baileys' own</code> | runtime reference |
| src/core/events.js:146 | <code>  // Group metadata updates. A participants array is a full roster (Baileys</code> | runtime reference |
| src/core/events.js:244 | <code>// Baileys rc14 emits an offline own message as append, then synchronously</code> | runtime reference |
| src/core/events.js:57 | <code>  // One disposer removes exactly the callbacks this call registered. Baileys</code> | runtime reference |
| src/core/events.js:75 | <code>  // promise to Baileys' emitter, which drops it — so one rejection anywhere in</code> | runtime reference |
| src/core/proxy.js:5 | <code>// Baileys rc14 does not have one network layer, it has two, and they want</code> | runtime reference |
| src/core/session-holder.cjs:4 | <code>// destroy a Baileys socket, but it is built once in bootstrap/core.js and not</code> | runtime reference |
| src/core/session.js:1038 | <code>  // events from Baileys</code> | runtime reference |
| src/core/session.js:1245 | <code>    // Baileys destroys its emitter inside end() before this close is reported,</code> | runtime reference |
| src/core/session.js:130 | <code>// Baileys' `end()` awaits `ws.close()`, which waits for the socket's own</code> | runtime reference |
| src/core/session.js:146 | <code>/** Digits-only international number for Baileys `requestPairingCode`. */</code> | runtime reference |
| src/core/session.js:1557 | <code>/** The numbers Baileys hands back, for anything that needs to name them. */</code> | runtime reference |
| src/core/session.js:233 | <code> * or a phone; the defaults wire the real Baileys socket.</code> | runtime reference |
| src/core/session.js:5 | <code>// The bot used to create a Baileys socket as an unavoidable part of starting</code> | runtime reference |
| src/core/session.js:50 | <code>import { DisconnectReason } from &quot;@whiskeysockets/baileys&quot;;</code> | runtime import |
| src/core/session.js:888 | <code>   * that will not tunnel to WhatsApp. Nothing else in Baileys reacts to it, so</code> | runtime reference |
| src/core/session.js:909 | <code>    // Baileys' end() is idempotent and emits the close through the normal</code> | runtime reference |
| src/core/socket.js:115 | <code> * Baileys can't generate media previews in this install (no sharp/jimp, and its</code> | runtime reference |
| src/core/socket.js:140 | <code>    // limits. Baileys still handles explicit linkPreview objects and null.</code> | runtime reference |
| src/core/socket.js:141 | <code>    // `levix` is a routing hint for the command proxy. It is not a Baileys field.</code> | runtime reference |
| src/core/socket.js:152 | <code>    // No await between this check and Baileys: cancellation cannot retract a</code> | runtime reference |
| src/core/socket.js:155 | <code>    // Assign the id before relay. Baileys can emit the local echo while</code> | runtime reference |
| src/core/socket.js:2 | <code>import { makeWASocket } from &quot;@whiskeysockets/baileys&quot;;</code> | runtime import |
| src/core/socket.js:212 | <code>  const config = getBaileysConfig(cachedGroupMetadata, { pairingCode });</code> | runtime reference |
| src/core/socket.js:214 | <code>  // Three separate hooks, because Baileys has three separate network paths:</code> | runtime reference |
| src/core/socket.js:24 | <code>// Same shape as Baileys generateMessageIDV2 (3EB0 + 18 hex). Computed here so</code> | runtime reference |
| src/core/socket.js:38 | <code>// Never leave a remote media URL for Baileys to fetch again without validation.</code> | runtime reference |
| src/core/socket.js:6 | <code>import { getBaileysConfig, setRecentMessageGetter } from &quot;../config/baileys.config.js&quot;;</code> | runtime import / reference |
| src/core/socket.js:90 | <code>// Let Baileys recover our outbound messages after its own retry cache expires.</code> | runtime reference |
| src/core/socket.js:94 | <code> * Link previews are opt-in. Baileys fetches the page behind any URL in an</code> | runtime reference |
| src/db/copy.cjs:6 | <code>const SECRET_TABLES = Object.freeze([&quot;baileys_auth&quot;, &quot;qr_codes&quot;]);</code> | application data name |
| src/db/db.cjs:193 | <code>      -- Baileys credentials and session keys. No expiry either: losing these</code> | runtime reference |
| src/db/db.cjs:195 | <code>      CREATE TABLE IF NOT EXISTS baileys_auth (</code> | application data name |
| src/db/db.cjs:236 | <code>  // v4 — address-book name from the linked phone (Baileys `contact.name`),</code> | runtime reference |
| src/db/store.cjs:1438 | <code> * Persist a Baileys v7 contact record from `contacts.upsert` / `contacts.update`.</code> | runtime reference |
| src/db/store.cjs:2026 | <code>// --- Baileys auth ---</code> | runtime reference |
| src/db/store.cjs:2033 | <code>  const row = q(&quot;SELECT value FROM baileys_auth WHERE key = ?&quot;).get(key);</code> | application data name |
| src/db/store.cjs:2044 | <code>    `INSERT INTO baileys_auth (key, value) VALUES (?, ?)</code> | application data name |
| src/db/store.cjs:2050 | <code>  q(&quot;DELETE FROM baileys_auth WHERE key = ?&quot;).run(key);</code> | application data name |
| src/db/store.cjs:2058 | <code>    q(&quot;DELETE FROM baileys_auth&quot;).run();</code> | application data name |
| src/db/store.cjs:2079 | <code>// (Baileys passes null to remove a key). A throw rolls the whole batch back</code> | runtime reference |
| src/db/store.cjs:2095 | <code>  return !!q(&quot;SELECT 1 AS x FROM baileys_auth WHERE key = 'creds'&quot;).get();</code> | application data name |
| src/db/store.cjs:3053 | <code>  // Baileys auth</code> | runtime reference |
| src/db/store.cjs:52 | <code>  const rows = q(&quot;SELECT key, value FROM baileys_auth&quot;).all();</code> | application data name |
| src/db/store.cjs:55 | <code>      q(&quot;UPDATE baileys_auth SET value = ? WHERE key = ?&quot;).run(vault.seal(row.value), row.key);</code> | application data name |
| src/db/store.cjs:600 | <code>// Rows are keyed by (group_id, user_id). Baileys v7 names the same person as a</code> | runtime reference |
| src/db/store.cjs:992 | <code>// Baileys rc14 emits { lid, pn } or an array of those. Older builds emit a</code> | runtime reference |
| src/diagnostics/baileysLog.cjs:1 | <code>// What Baileys may put in the debug log.</code> | runtime reference |
| src/diagnostics/baileysLog.cjs:14 | <code>// Top-level keys Baileys uses for protocol objects or personal data.</code> | runtime reference |
| src/diagnostics/baileysLog.cjs:3 | <code>// Baileys logs whole protocol objects: binary nodes, their attrs (`notify`</code> | runtime reference |
| src/diagnostics/baileysLog.cjs:7 | <code>// a group subject is ordinary text to it. So every Baileys record passes</code> | runtime reference |
| src/diagnostics/baileysLog.cjs:82 | <code>/** Baileys' logger: the debug log only, at `level`, with the shaping above. */</code> | runtime reference |
| src/diagnostics/baileysLog.cjs:83 | <code>function createBaileysLogger(level) {</code> | runtime reference |
| src/diagnostics/baileysLog.cjs:84 | <code>  return logger.debugOnly.child({ module: &quot;baileys&quot; }, { level, serializers });</code> | runtime reference |
| src/diagnostics/baileysLog.cjs:87 | <code>module.exports = { createBaileysLogger, shape, SHAPED_KEYS };</code> | runtime reference |
| src/diagnostics/nodeRuntime.cjs:3 | <code>// Baileys reports most transport failures as one generic close. The facts that</code> | runtime reference |
| src/handlers/group.handler.js:1 | <code>import { delay } from &quot;@whiskeysockets/baileys&quot;;</code> | runtime import |
| src/handlers/group.handler.js:23 | <code>// Baileys rc14 sends group-participants.update participants as objects</code> | runtime reference |
| src/handlers/message.handler.js:50 | <code>  // arrived but its content couldn't be decrypted (Baileys requests a resend).</code> | runtime reference |
| src/i18n/catalog.generated.cjs:1175 | <code>      &quot;bot.core.status.report&quot;: &quot;*🤖 حالة البوت 🤖*\n\n*⏰ وقت التشغيل:* {uptime}\n*📊 استخدام الذاكرة:* {memoryMb} MB\n*🟢 إصدار Node.js:* {nodeVersion}\n*📚 إصدار Baileys:* v{baileysVersion}\n*💻 نظام التشغيل:* {platform}\n*💿 إصدار نظام التشغيل:* {osRelease}\n*🎞️ ffmpeg (الصور المصغرة):* {ffmpegLine}&quot;,</code> | localization string |
| src/i18n/catalog.generated.cjs:1234 | <code>      &quot;bot.core.status.debugBaileys&quot;: &quot;Baileys: {version}&quot;,</code> | localization string |
| src/i18n/catalog.generated.cjs:1735 | <code>      &quot;bot.tools.shortlink.usageHint&quot;: &quot;أرسل الرابط الذي تريد اختصاره، أو اعمل رد على رسالة تحتوي رابطًا.\n\n*مثال:*\n`!shortlink https://github.com/WhiskeySockets/Baileys`&quot;,</code> | localization string |
| src/i18n/catalog.generated.cjs:2063 | <code>      &quot;bot.core.status.report&quot;: &quot;*🤖 Status do bot 🤖*\n\n*⏰ Tempo ativo:* {uptime}\n*📊 Memória:* {memoryMb} MB\n*🟢 Node.js:* {nodeVersion}\n*📚 Baileys:* v{baileysVersion}\n*💻 SO:* {platform}\n*💿 Versão do SO:* {osRelease}\n*🎞️ ffmpeg (miniaturas):* {ffmpegLine}&quot;,</code> | localization string |
| src/i18n/catalog.generated.cjs:2122 | <code>      &quot;bot.core.status.debugBaileys&quot;: &quot;Baileys: {version}&quot;,</code> | localization string |
| src/i18n/catalog.generated.cjs:2612 | <code>      &quot;bot.tools.shortlink.usageHint&quot;: &quot;Envie o link que você quer encurtar ou responda a uma mensagem que tenha um.\n\n*Exemplo:*\n`!shortlink https://github.com/WhiskeySockets/Baileys`&quot;,</code> | localization string |
| src/i18n/catalog.generated.cjs:2940 | <code>      &quot;bot.core.status.report&quot;: &quot;*🤖 Estado del bot 🤖*\n\n*⏰ Tiempo activo:* {uptime}\n*📊 Memoria:* {memoryMb} MB\n*🟢 Node.js:* {nodeVersion}\n*📚 Baileys:* v{baileysVersion}\n*💻 SO:* {platform}\n*💿 Versión del SO:* {osRelease}\n*🎞️ ffmpeg (miniaturas):* {ffmpegLine}&quot;,</code> | localization string |
| src/i18n/catalog.generated.cjs:2999 | <code>      &quot;bot.core.status.debugBaileys&quot;: &quot;Baileys: {version}&quot;,</code> | localization string |
| src/i18n/catalog.generated.cjs:303 | <code>      &quot;bot.core.status.report&quot;: &quot;*🤖 Bot Status 🤖*\n\n*⏰ Uptime:* {uptime}\n*📊 Memory:* {memoryMb} MB\n*🟢 Node.js:* {nodeVersion}\n*📚 Baileys:* v{baileysVersion}\n*💻 OS:* {platform}\n*💿 OS release:* {osRelease}\n*🎞️ ffmpeg (thumbnails):* {ffmpegLine}&quot;,</code> | localization string |
| src/i18n/catalog.generated.cjs:3489 | <code>      &quot;bot.tools.shortlink.usageHint&quot;: &quot;Envía el enlace que quieres acortar, o responde a un mensaje que tenga uno.\n\n*Ejemplo:*\n`!shortlink https://github.com/WhiskeySockets/Baileys`&quot;,</code> | localization string |
| src/i18n/catalog.generated.cjs:362 | <code>      &quot;bot.core.status.debugBaileys&quot;: &quot;Baileys: {version}&quot;,</code> | localization string |
| src/i18n/catalog.generated.cjs:847 | <code>      &quot;bot.tools.shortlink.usageHint&quot;: &quot;Send the link you want to shorten, or reply to a message containing one.\n\n*Example:*\n`!shortlink https://github.com/WhiskeySockets/Baileys`&quot;,</code> | localization string |
| src/messaging/router.cjs:6 | <code>// read here. Callers pass the Baileys key's remote JID as `sourceJid`.</code> | runtime reference |
| src/middleware/permissions.middleware.js:102 | <code> * @param {object} msg          - Baileys message</code> | runtime reference |
| src/middleware/permissions.middleware.js:104 | <code> * @param {object} sock          - Baileys socket</code> | runtime reference |
| src/middleware/permissions.middleware.js:68 | <code> * @param {object} msg           - Baileys message</code> | runtime reference |
| src/middleware/permissions.middleware.js:70 | <code> * @param {object} sock          - Baileys socket</code> | runtime reference |
| src/panel/account-profile.cjs:211 | <code>    // connection open or via live notify messages, avoiding Baileys replay mutations).</code> | runtime reference |
| src/routes/dashboard.api.esm.js:1869 | <code>// pairing was already waiting showed an empty frame until Baileys happened to</code> | runtime reference |
| src/services/aiToolAuth.cjs:57 | <code> * @param {object} options.msg             - the Baileys message that invoked the AI</code> | runtime reference |
| src/services/aiToolAuth.cjs:58 | <code> * @param {object} options.sock            - Baileys socket (fromMe resolves to its account)</code> | runtime reference |
| src/services/aiToolAuth.cjs:6 | <code>// model. The caller is resolved once from the Baileys message that started the</code> | runtime reference |
| src/services/aiTools.cjs:1167 | <code>            require(&quot;@whiskeysockets/baileys&quot;).downloadContentFromMessage,</code> | runtime import |
| src/services/levix-docs.generated.json:135 | <code>      &quot;text&quot;: &quot;- **Node.js 24** with ES modules and CommonJS where needed. A newer Node starts with a warning that it\n  is not officially supported.\n- **Baileys v7** for the WhatsApp protocol engine, LID support, and phone pairing codes.\n- **`node:sqlite`** for a zero-dependency, single-file datastore.\n- **React + Vite Control Panel** (`frontend/`) with TypeScript, native RTL Arabic / English internationalization, Lucide icons, responsive drawer, modal dialogs, and real-time Socket.IO synchronization.\n- **Express + EJS Gateways** for lightweight setup, login, and pairing QR gateway screens.\n- **Pluggable AI providers** — Google Gemini, OpenAI / any OpenAI-compatible endpoint, or\n  Anthropic — each with its own endpoint, API key, and model in the control panel, no env file.\n- **Biome** for fast formatting and linting across the codebase.\n- **GitHub Actions** validation for tests, npm packaging, Docker persistence,\n  Android APK packaging, and standalone executables on Linux, macOS, and Windows.\n\nAGENTS.md documents the module layout, message flow, storage API,\nand architectural constraints. PACKAGING.md covers npm, Docker,\nsystemd, installers, and single-executable releases.&quot;</code> | generated or source doc mention |

| src/services/levix-docs.generated.json:254 | <code>      &quot;text&quot;: &quot;Run **Levix** directly on your Android phone as an autonomous background companion — **no VPS, no Termux at runtime, no cloud server, and no subscription fees**.\n\nLevix for Android packages the complete Levix stack into a standalone Android APK:\n- **Node.js 24 LTS** compiled for Android Bionic (ARM64 **and** ARMv7)\n- **SQLite** datastore powered by Node's built-in `node:sqlite`\n- **Baileys v7** WhatsApp protocol engine with local LID mapping\n- **AI Agent** with multi-provider support (Gemini, OpenAI, Anthropic)\n- **All 70 commands** &amp; group moderation tools\n- **Embedded FFmpeg** for native WhatsApp voice notes (`!tts`) and video/image preview thumbnails\n- **Local Web Control Panel** accessible only inside the app's built-in WebView; a phone browser cannot open it\n\n---&quot;</code> | generated or source doc mention |
| src/services/levix-docs.generated.json:44 | <code>      &quot;text&quot;: &quot;Free, open-source, self-hosted WhatsApp automation that stays under your control.\n\n\n\n\n\n\n\n\n\n\nLevix is a personal WhatsApp bot with a growing command catalog, group moderation, scheduled\nmessages, an AI agent, media tools, and a web control panel. You run it on your\nown computer or server, keep its database and session files yourself, and can\nchange almost everything while it is running.\n\nThere is no paid tier, hosted account, external database, or configuration file\nto maintain. Levix is released under the MIT License.\n\n&gt; [!WARNING]\n&gt; Levix uses Baileys, an unofficial\n&gt; WhatsApp Web client, and is not affiliated with or endorsed by WhatsApp or\n&gt; Meta. Unofficial automation can lead to temporary restrictions or an account\n&gt; ban. Do not use Levix for spam or unsolicited bulk messaging. If an outage or\n&gt; account restriction is unacceptable, use the official WhatsApp Business\n&gt; Platform instead.&quot;</code> | generated or source doc mention |
| src/stickers/owner.cjs:12 | <code>// A message that has only a phone JID asks Baileys for the current mapping of</code> | runtime reference |
| src/stickers/owner.cjs:51 | <code>  // its phone. When Baileys later fills in me.lid, that is the same pairing,</code> | runtime reference |
| src/stickers/owner.cjs:80 | <code> * @param {object} msg a Baileys message</code> | runtime reference |
| src/utils/geminiMedia.cjs:73 | <code> * Baileys verifies the media MAC at the end. Return bytes only after the</code> | runtime reference |
| src/utils/groupMetadataCache.cjs:366 | <code> * Baileys send-path hook. A fresh roster, or the shared fetch's answer.</code> | runtime reference |
| src/utils/groupMetadataCache.cjs:367 | <code> * Never a stale roster. Undefined on failure so Baileys queries itself.</code> | runtime reference |
| src/utils/groupMetadataCache.cjs:4 | <code>// Why a shared module: Baileys' `sock.groupMetadata()` is ALWAYS a live server</code> | runtime reference |
| src/utils/groupMetadataCache.cjs:55 | <code>// event in this window. Baileys can deliver that payload long after its query:</code> | runtime reference |
| src/utils/lid-helper.esm.js:1 | <code>// Baileys v7 LID Helper Functions</code> | runtime reference |
| src/utils/lid-helper.esm.js:24 | <code>    // Try to get from Baileys' internal store if available</code> | runtime reference |
| src/utils/lid-helper.esm.js:58 | <code>    // Try to get from Baileys' internal store if available</code> | runtime reference |
| src/utils/linkedCreds.cjs:1 | <code>// Whether Baileys credentials describe a finished link to a WhatsApp account.</code> | runtime reference |
| src/utils/linkedCreds.cjs:5 | <code>// they used to disagree with Baileys instead of with each other.</code> | runtime reference |
| src/utils/linkedCreds.cjs:9 | <code>//   registered    Baileys sets it true only in the pairing-code flow. A link</code> | runtime reference |
| src/utils/linkPreview.cjs:86 | <code>    return undefined; // Baileys sends the text without an unsafe fallback</code> | runtime reference |
| src/utils/logger.cjs:69 | <code>// console. For detail that matters only when diagnosing (Baileys, Node's</code> | runtime reference |
| src/utils/permissions.esm.js:299 | <code> * Resolve the sender's identifier from a Baileys message, normalized.</code> | runtime reference |
| src/utils/permissions.esm.js:313 | <code> * de-duped. Baileys v7 delivers both a LID and its PN alternate on the message</code> | runtime reference |
| src/utils/recentMessageCache.esm.js:12 | <code>//   message returns undefined so Baileys skips the resend instead of sending an</code> | runtime reference |
| src/utils/recentMessageCache.esm.js:130 | <code>/** Record an id before Baileys relays it. Ids only. */</code> | runtime reference |
| src/utils/recentMessageCache.esm.js:18 | <code>import { proto } from &quot;@whiskeysockets/baileys&quot;;</code> | runtime import |
| src/utils/recentMessageCache.esm.js:3 | <code>// Sole purpose: back Baileys' getMessage callback so retry receipts can resend</code> | runtime reference |
| src/utils/recentMessageCache.esm.js:319 | <code>// Used by Baileys getMessage; expects a `proto.IMessage` (or undefined).</code> | runtime import / reference |
| src/utils/recentMessageCache.esm.js:4 | <code>// the exact proto.IMessage that was relayed when Baileys' 5-minute internal</code> | runtime import / reference |
| src/utils/sendBotMessage.esm.js:109 | <code>  // The command proxy reads this and strips it before Baileys sees the call.</code> | runtime reference |
| src/utils/sendBotMessage.esm.js:116 | <code>  // without an explicit `linkPreview`, Baileys fetches the page behind any URL</code> | runtime reference |
| src/utils/sendBotMessage.esm.js:14 | <code>// The helper is resilient: if presence updates fail (rare on Baileys v7) the</code> | runtime reference |
| src/utils/sendBotMessage.esm.js:66 | <code> * @param {object} sock - Baileys socket</code> | runtime reference |
| src/utils/sendBotMessage.esm.js:76 | <code> * @returns {Promise&lt;object&gt;} Baileys send result</code> | runtime reference |
| src/utils/stickerBot.cjs:1 | <code>const { downloadContentFromMessage } = require(&quot;@whiskeysockets/baileys&quot;);</code> | runtime import |
| src/utils/storage.cjs:70 | <code>  // LID Mapping (Baileys v7)</code> | runtime reference |
| src/utils/storage.esm.js:60 | <code>// ===== LID mapping (Baileys v7) =====</code> | runtime reference |
| src/utils/thumbnail.cjs:12 | <code>// NOT on the PATH. So Baileys silently gives up and every picture / clip the</code> | runtime reference |
| src/utils/thumbnail.cjs:17 | <code>// and hand it to Baileys ready-made — Baileys skips its own generation when</code> | runtime reference |
| src/utils/thumbnail.cjs:19 | <code>// open we also read the real dimensions (and a video's duration), which Baileys</code> | runtime reference |
| src/utils/thumbnail.cjs:431 | <code> * Turn whatever Baileys accepts as media into a local file path.</code> | runtime reference |
| src/utils/thumbnail.cjs:5 | <code>// Baileys only attaches a `jpegThumbnail` to an outgoing image/video when it</code> | runtime reference |
| tests/ai-media-cancellation.test.mjs:248 | <code>    equal(&quot;no Baileys send begins after preparation&quot;, out.sent.length, 0);</code> | test reference |
| tests/ai-media-cancellation.test.mjs:260 | <code>  ok(&quot;signal is consumed before Baileys options&quot;, !(&quot;signal&quot; in out.sent[0].options));</code> | test reference |
| tests/ai-media-cancellation.test.mjs:432 | <code>              equal(`${label}: Baileys send never starts`, out.sent.length, before);</code> | test reference |
| tests/ai-media-cancellation.test.mjs:450 | <code>          `${tool}: guard is consumed before Baileys`,</code> | test reference |
| tests/ai-media-cancellation.test.mjs:65 | <code>// Only the Baileys constructor is replaced: the real socket's async outbound</code> | test reference |
| tests/ai-media-cancellation.test.mjs:74 | <code>    const needle = 'import { makeWASocket } from &quot;@whiskeysockets/baileys&quot;;';</code> | runtime import / test |
| tests/ai-tool-authz.test.mjs:4 | <code>// against a caller resolved from the incoming Baileys message. These checks</code> | test reference |
| tests/auth-keystore-contract.test.mjs:1 | <code>// SignalKeyStore contract for Baileys' commit retry.</code> | test reference |
| tests/auth-keystore-contract.test.mjs:276 | <code>section(&quot;Baileys commit retry&quot;);</code> | test reference |
| tests/auth-keystore-contract.test.mjs:492 | <code>  &quot;pending Baileys commitWithRetry after fence writes nothing into cleared or next account state&quot;,</code> | test reference |
| tests/auth-keystore-contract.test.mjs:513 | <code>      // the operator unlinks and pairs a new account while Baileys waits to retry.</code> | test reference |
| tests/auth-keystore-contract.test.mjs:548 | <code>    &quot;old account session key is absent from baileys_auth&quot;,</code> | application data name |
| tests/auth-keystore-contract.test.mjs:553 | <code>    &quot;old account sender-key is absent from baileys_auth&quot;,</code> | application data name |
| tests/auth-keystore-contract.test.mjs:609 | <code>    `CREATE TEMP TRIGGER unlink_wipe_abort BEFORE DELETE ON baileys_auth</code> | application data name |
| tests/auth-keystore-contract.test.mjs:8 | <code>import { addTransactionCapability, BufferJSON } from &quot;@whiskeysockets/baileys&quot;;</code> | runtime import / test |
| tests/autoreply-decisions.test.mjs:9 | <code>import { DisconnectReason } from &quot;@whiskeysockets/baileys&quot;;</code> | runtime import / test |
| tests/backup-create.test.mjs:124 | <code>for (const table of [&quot;baileys_auth&quot;, &quot;qr_codes&quot;, &quot;moderation_applied&quot;, &quot;forward_scores&quot;])</code> | application data name |
| tests/backup-create.test.mjs:233 | <code>    const storedAuth = live.prepare(&quot;SELECT value FROM baileys_auth ORDER BY key&quot;).all().map(({ value }) =&gt; value);</code> | application data name |
| tests/backup-restore-merge.test.mjs:61 | <code>      db.prepare(&quot;SELECT value FROM baileys_auth WHERE key = 'creds'&quot;).get()?.value ?? null,</code> | application data name |
| tests/backup-restore.test.mjs:497 | <code>  crafted.prepare(&quot;INSERT INTO baileys_auth (key, value) VALUES (?, ?)&quot;).run(&quot;creds&quot;, &quot;crafted-auth-row&quot;);</code> | application data name |
| tests/backup-restore.test.mjs:502 | <code>for (const [label, archiveFile] of [[&quot;baileys_auth&quot;, authArchive], [&quot;auth:password&quot;, passwordArchive]]) {</code> | application data name |
| tests/connection.test.mjs:8 | <code>//   * starting Levix creates no Baileys socket, and the dashboard works anyway</code> | test reference |
| tests/db-copy.test.mjs:15 | <code>const SECRET_TABLE_NAMES = [&quot;baileys_auth&quot;, &quot;qr_codes&quot;];</code> | application data name |
| tests/db-copy.test.mjs:200 | <code>  const putAuth = source.prepare(&quot;INSERT INTO baileys_auth (key, value) VALUES (?, ?)&quot;);</code> | application data name |
| tests/db-copy.test.mjs:436 | <code>    equal(&quot;omit still clears baileys_auth&quot;, countOf(copy, &quot;baileys_auth&quot;), 0);</code> | application data name |
| tests/db-copy.test.mjs:458 | <code>    equal(&quot;empty omit list clears baileys_auth&quot;, countOf(copy, &quot;baileys_auth&quot;), 0);</code> | application data name |
| tests/fixtures/fake-whatsapp-loader.mjs:11 | <code>    const original = 'import { makeWASocket } from &quot;@whiskeysockets/baileys&quot;;';</code> | runtime import / test |
| tests/fixtures/fake-whatsapp.mjs:2 | <code>// replacing only the Baileys socket constructor. No WhatsApp traffic occurs.</code> | test reference |
| tests/fixtures/start-order-child.mjs:181 | <code>      authRows: copy.prepare(&quot;SELECT count(*) AS n FROM baileys_auth&quot;).get().n,</code> | application data name |
| tests/fixtures/start-order-child.mjs:222 | <code>      authRows: restored.prepare(&quot;SELECT count(*) AS n FROM baileys_auth&quot;).get().n,</code> | application data name |
| tests/fixtures/start-order-child.mjs:38 | <code>    const auth = database.prepare(&quot;INSERT INTO baileys_auth (key, value) VALUES (?, ?)&quot;);</code> | application data name |
| tests/fixtures/v49-schema.sql:103 | <code>CREATE TABLE baileys_auth (</code> | application data name |
| tests/gemini-media.test.mjs:49 | <code>/** A stand-in for Baileys' downloadContentFromMessage: records the type. */</code> | test import / reference |
| tests/headless.test.mjs:214 | <code>    &quot;Baileys is loaded&quot;,</code> | test reference |
| tests/headless.test.mjs:215 | <code>    headlessModules.some((p) =&gt; /@whiskeysockets&#124;baileys/.test(p)),</code> | test reference |
| tests/headless.test.mjs:8 | <code>// A fake Baileys socket emits a deterministic QR; the real session, auth and</code> | test reference |
| tests/https-fetch.test.mjs:22 | <code>mock.module(require.resolve(&quot;@whiskeysockets/baileys&quot;), {</code> | runtime import / test |
| tests/https-fetch.test.mjs:26 | <code>        // Model Baileys's fallback behavior: an explicit null/object wins;</code> | test reference |
| tests/https-fetch.test.mjs:310 | <code>  section(&quot;socket closes implicit Baileys paths while preserving text sends&quot;);</code> | test reference |
| tests/https-fetch.test.mjs:350 | <code>    equal(&quot;unsafe media never reaches Baileys&quot;, sent.length, before);</code> | test reference |
| tests/https-fetch.test.mjs:364 | <code>  ok(&quot;Baileys receives bytes instead of unchecked URL&quot;, Buffer.isBuffer(sent.at(-1).content.image));</code> | test reference |
| tests/https-fetch.test.mjs:405 | <code>  equal(&quot;proxy media reaches Baileys as bytes&quot;, sent.at(-1).content.audio.toString(), &quot;audio&quot;);</code> | test reference |
| tests/https-fetch.test.mjs:45 | <code>mock.module(source(&quot;src/config/baileys.config.js&quot;), {</code> | test reference |
| tests/https-fetch.test.mjs:46 | <code>  namedExports: { getBaileysConfig: () =&gt; ({}), setRecentMessageGetter() {} },</code> | test reference |
| tests/low-data.test.mjs:14 | <code>const { getBaileysConfig } = await import(&quot;../src/config/baileys.config.js&quot;);</code> | test import / reference |
| tests/low-data.test.mjs:23 | <code>  const config = getBaileysConfig(null);</code> | test reference |
| tests/low-data.test.mjs:31 | <code>  ok(&quot;Baileys supplies the WhatsApp Web version&quot;, !Object.hasOwn(config, &quot;version&quot;));</code> | test reference |
| tests/low-data.test.mjs:83 | <code>  // Opting in restores Baileys' own preview generation.</code> | test reference |
| tests/low-data.test.mjs:93 | <code>    &quot;opted in: linkPreview is left for Baileys to fill&quot;,</code> | test reference |
| tests/message-health.test.mjs:190 | <code>  ok(&quot;no baileys&quot;, !/Baileys&#124;baileys/.test(short));</code> | test reference |
| tests/message-health.test.mjs:200 | <code>  ok(&quot;the refusal has no version&quot;, !/Baileys/.test(sent.at(-1).content.text));</code> | test reference |
| tests/migrations.test.mjs:22 | <code>  &quot;baileys_auth&quot;,</code> | application data name |
| tests/package.test.mjs:134 | <code>  pkg.allowScripts?.[&quot;@whiskeysockets/baileys&quot;] === true &amp;&amp;</code> | runtime import / test |
| tests/persistence.test.mjs:105 | <code>section(&quot;baileys auth survives the round trip&quot;);</code> | test reference |
| tests/persistence.test.mjs:40 | <code>// Baileys hands us objects full of Buffers; they have to come back as Buffers.</code> | test reference |
| tests/persistence.test.mjs:8 | <code>// Also covers the Baileys auth round-trip, because the buffers in a session</code> | test reference |
| tests/photo-proxy.test.mjs:100 | <code>  section(&quot;Baileys selects its bundled WhatsApp Web version&quot;);</code> | test reference |
| tests/photo-proxy.test.mjs:23 | <code>mock.module(require.resolve(&quot;@whiskeysockets/baileys&quot;), {</code> | runtime import / test |
| tests/photo-proxy.test.mjs:37 | <code>mock.module(source(&quot;src/config/baileys.config.js&quot;), {</code> | test reference |
| tests/photo-proxy.test.mjs:38 | <code>  namedExports: { getBaileysConfig: () =&gt; ({}), setRecentMessageGetter() {} },</code> | test reference |
| tests/proxy.test.mjs:168 | <code>section(&quot;the two agent shapes Baileys actually needs&quot;);</code> | test reference |
| tests/proxy.test.mjs:171 | <code>  // Baileys has three network paths and they do NOT all want the same object:</code> | test reference |
| tests/proxy.test.mjs:217 | <code>  // Read from the source rather than by booting Baileys: what matters is which</code> | test reference |
| tests/proxy.test.mjs:434 | <code>  // and Baileys registers a listener that ignores it — so a 407 used to produce</code> | test reference |
| tests/proxy.test.mjs:457 | <code>          // What Baileys does: end() emits the close through the normal path.</code> | test reference |
| tests/proxy.test.mjs:6 | <code>//     agent shapes Baileys needs, and the redaction that keeps the password out</code> | test reference |
| tests/reaction-commands.test.mjs:55 | <code>    const needle = 'import { makeWASocket } from &quot;@whiskeysockets/baileys&quot;;';</code> | runtime import / test |
| tests/reaction-engine.test.mjs:375 | <code>  equal(&quot;internal guard removed before Baileys&quot;, &quot;deliveryGuard&quot; in f.state.sent[0].options, false);</code> | test reference |
| tests/reaction-engine.test.mjs:376 | <code>  equal(&quot;signal removed before Baileys&quot;, &quot;signal&quot; in f.state.sent[0].options, false);</code> | test reference |
| tests/reaction-engine.test.mjs:41 | <code>    const needle = 'import { makeWASocket } from &quot;@whiskeysockets/baileys&quot;;';</code> | runtime import / test |
| tests/reaction-execution-migration.test.mjs:15 | <code>old.exec(&quot;INSERT INTO baileys_auth(key,value) VALUES('creds','pairing-sentinel')&quot;);</code> | application data name |
| tests/reaction-execution-migration.test.mjs:30 | <code>  backup.prepare(&quot;SELECT COUNT(*) AS n FROM baileys_auth&quot;).get().n,</code> | application data name |
| tests/reaction-execution-migration.test.mjs:57 | <code>  db.prepare(&quot;SELECT value FROM baileys_auth WHERE key='creds'&quot;).get().value,</code> | application data name |
| tests/reaction-intake.test.mjs:17 | <code>    const needle = 'import { makeWASocket } from &quot;@whiskeysockets/baileys&quot;;';</code> | runtime import / test |
| tests/reaction-intake.test.mjs:261 | <code>section(&quot;real Baileys event buffer folding and ordering&quot;);</code> | test reference |
| tests/reaction-intake.test.mjs:9 | <code>const { makeEventBuffer } = await import(&quot;@whiskeysockets/baileys&quot;);</code> | runtime import / test |
| tests/reaction-migration.test.mjs:15 | <code>old.prepare(&quot;INSERT INTO baileys_auth (key,value) VALUES ('creds','pairing-sentinel')&quot;).run();</code> | application data name |
| tests/reaction-migration.test.mjs:28 | <code>equal(&quot;backup contains no pairing&quot;, copy.prepare(&quot;SELECT COUNT(*) AS n FROM baileys_auth&quot;).get().n, 0);</code> | application data name |
| tests/reaction-migration.test.mjs:32 | <code>equal(&quot;pairing untouched&quot;, database.db.prepare(&quot;SELECT value FROM baileys_auth WHERE key='creds'&quot;).get().value, &quot;pairing-sentinel&quot;);</code> | application data name |
| tests/reaction-provenance.test.mjs:127 | <code>    ok(&quot;raw send uses a Baileys id&quot;, idShape.test(seen));</code> | test reference |
| tests/reaction-provenance.test.mjs:137 | <code>    ok(&quot;helper uses a Baileys id&quot;, idShape.test(seen));</code> | test reference |
| tests/retry-message-cache.test.mjs:17 | <code>import { proto } from &quot;@whiskeysockets/baileys&quot;;</code> | runtime import / test |
| tests/retry-message-cache.test.mjs:171 | <code>const config = getBaileysConfig(() =&gt; undefined);</code> | test reference |
| tests/retry-message-cache.test.mjs:23 | <code>const { getBaileysConfig } = await import(&quot;../src/config/baileys.config.js&quot;);</code> | test import / reference |
| tests/retry-message-cache.test.mjs:36 | <code>    const needle = 'import { makeWASocket } from &quot;@whiskeysockets/baileys&quot;;';</code> | runtime import / test |
| tests/session-consent.test.mjs:11 | <code>const { DisconnectReason } = await import(&quot;@whiskeysockets/baileys&quot;);</code> | runtime import / test |
| tests/session.test.mjs:1106 | <code>  // 5. Real useDatabaseAuthState wired into WhatsAppSession: a pending Baileys</code> | test reference |
| tests/session.test.mjs:1108 | <code>  const { addTransactionCapability } = await import(&quot;@whiskeysockets/baileys&quot;);</code> | runtime import / test |
| tests/session.test.mjs:3 | <code>// No network, no phone, no Baileys: the socket factory, the listener wiring and</code> | test reference |
| tests/session.test.mjs:31 | <code>const { DisconnectReason } = await import(&quot;@whiskeysockets/baileys&quot;);</code> | runtime import / test |
| tests/session.test.mjs:36 | <code>/** A Boom-shaped close, the way Baileys reports one. */</code> | test reference |
| tests/session.test.mjs:612 | <code>  equal(&quot;…and comes from the Baileys enum, not a magic number&quot;, DisconnectReason.loggedOut, 401);</code> | test import / reference |
| tests/session.test.mjs:889 | <code>  equal(&quot;the number was given to Baileys&quot;, h.latest().pairingPhone, &quot;201012345678&quot;);</code> | test reference |
| tests/signal-session-inspect.test.mjs:8 | <code>const requireFromBaileys = createRequire(require.resolve(&quot;@whiskeysockets/baileys&quot;));</code> | runtime import / test |
| tests/signal-session-inspect.test.mjs:9 | <code>const { SessionRecord } = requireFromBaileys(&quot;libsignal&quot;);</code> | test reference |
| tests/sticker-library.test.mjs:134 | <code>  equal(&quot;a phone message with no Baileys mapping has no key&quot;, later.key, null);</code> | test reference |
| tests/sticker-library.test.mjs:183 | <code>  equal(&quot;a shared phone with no Baileys mapping has no key&quot;, asPhone.key, null);</code> | test reference |
| tests/sticker-owner.test.mjs:115 | <code>section(&quot;Baileys has the current phone mapping and lid_mapping does not&quot;);</code> | test reference |
| tests/sticker-owner.test.mjs:188 | <code>    &quot;a phone with no Baileys LID does not open it&quot;,</code> | test reference |
| tests/sticker-owner.test.mjs:357 | <code>  // Baileys fills in me.lid for a session paired before it carried one.</code> | test reference |
| tests/storage.test.mjs:290 | <code>section(&quot;baileys auth&quot;);</code> | test reference |
| tests/storage.test.mjs:304 | <code>  const rawCreds = q(&quot;SELECT value FROM baileys_auth WHERE key = ?&quot;).get(&quot;creds&quot;).value;</code> | application data name |
| tests/storage.test.mjs:319 | <code>  q(&quot;INSERT INTO baileys_auth (key, value) VALUES (?, ?)&quot;).run(&quot;legacy&quot;, &quot;plain-legacy-creds&quot;);</code> | application data name |
| tests/storage.test.mjs:323 | <code>    vault.isSealed(q(&quot;SELECT value FROM baileys_auth WHERE key = ?&quot;).get(&quot;legacy&quot;).value),</code> | application data name |
| tests/v49-upgrade.test.mjs:162 | <code>insert(&quot;baileys_auth&quot;, { key: &quot;creds&quot;, value: encryptedCreds });</code> | application data name |
| tests/v49-upgrade.test.mjs:163 | <code>insert(&quot;baileys_auth&quot;, { key: &quot;session-synthetic&quot;, value: encryptedSignal });</code> | application data name |
| tests/v49-upgrade.test.mjs:164 | <code>insert(&quot;baileys_auth&quot;, { key: &quot;pre-key-7&quot;, value: encryptedPreKey });</code> | application data name |
| tests/v49-upgrade.test.mjs:23 | <code>    const original = 'import { makeWASocket } from &quot;@whiskeysockets/baileys&quot;;';</code> | runtime import / test |
| tests/v49-upgrade.test.mjs:4 | <code>// The Baileys constructor is the offline fake. Identities, keys and content are synthetic.</code> | test reference |
| tests/v49-upgrade.test.mjs:407 | <code>    copyTrace.partAuth = part.prepare(&quot;SELECT count(*) AS n FROM baileys_auth&quot;).get().n;</code> | application data name |
| tests/v49-upgrade.test.mjs:429 | <code>  ok(&quot;Baileys constructor is the offline fake&quot;, globalThis.__levixV49SocketHooked === true);</code> | test reference |
| tests/v49-upgrade.test.mjs:531 | <code>      if (table === &quot;baileys_auth&quot; &#124;&#124; table === &quot;qr_codes&quot;) {</code> | application data name |
| tests/v49-upgrade.test.mjs:77 | <code>  return database.prepare(&quot;SELECT value FROM baileys_auth WHERE key = ?&quot;).get(key).value;</code> | application data name |
| tests/welcome-participants.test.mjs:1 | <code>// The welcome path on Baileys rc14.</code> | test reference |
| tests/writes.test.mjs:135 | <code>for (const legacy of [&quot;logs&quot;, &quot;memory&quot;, &quot;media&quot;, &quot;data&quot;, &quot;auth_info_baileys&quot;]) {</code> | test reference |

| docs/plans/v5/PHASE-07.5-GROUP-E2EE-REPORT.md:228 | <code>  https://github.com/WhiskeySockets/Baileys/issues/2297</code> | doc mention |
| docs/plans/v5/PHASES.md:138 | <code>&#124; Tests &#124; fake Baileys streams; add/change/remove; replay/restart; exact actor/target; stale/deleted/hidden originals; alias, bounds and lifecycle tests. 07b adds role/action/routing/rate/cancel tests; 07c adds auth/CSRF/four-language UI tests. &#124;</code> | doc mention |
| docs/plans/v5/RELEASE-5.0.1-PLAN.md:254 | <code>&#124; 6.1.7 provenance &#124; The send wrapper assigns and records every outbound message id before Baileys sends. A linked-account reaction or original counts only when it arrives as an inbound server event, is not a recorded outbound id, and is newer than the socket open time. &#124;</code> | doc mention |
| docs/plans/v5/size-baseline-v4.9.2.json:1740 | <code>          &quot;@whiskeysockets/baileys&quot;: {</code> | doc mention |
| docs/plans/v5/size-baseline-v4.9.2.json:1745 | <code>          &quot;@whiskeysockets/baileys/node_modules/pino&quot;: {</code> | doc mention |
| docs/plans/v5/size-baseline-v4.9.2.json:1750 | <code>          &quot;@whiskeysockets/baileys/node_modules/thread-stream&quot;: {</code> | doc mention |
| docs/plans/v5/size-baseline-v4.9.2.json:265 | <code>          &quot;@whiskeysockets/baileys&quot;: {</code> | doc mention |
| docs/plans/v5/size-baseline-v4.9.2.json:270 | <code>          &quot;@whiskeysockets/baileys/node_modules/pino&quot;: {</code> | doc mention |
| docs/plans/v5/size-baseline-v4.9.2.json:275 | <code>          &quot;@whiskeysockets/baileys/node_modules/thread-stream&quot;: {</code> | doc mention |
| docs/plans/v5/size-baseline-v4.9.2.json:3271 | <code>          &quot;@whiskeysockets/baileys&quot;: {</code> | doc mention |
| docs/plans/v5/size-baseline-v4.9.2.json:3276 | <code>          &quot;@whiskeysockets/baileys/node_modules/pino&quot;: {</code> | doc mention |
| docs/plans/v5/size-baseline-v4.9.2.json:3281 | <code>          &quot;@whiskeysockets/baileys/node_modules/thread-stream&quot;: {</code> | doc mention |
| docs/plans/v6/ARCHITECTURE.md:19 | <code>Use exact vetted registry version, deterministic lockfile, official upstream artifacts and existing Node 24 policy. Review upstream changes including transport/version negotiation, ESM/CJS imports, signal/LID/PN behavior and Android packaging. Never mutate installed Baileys files during install/build/start. Remove residual patch references only after confirming they are patch-specific; retain legitimate compatibility adapters, 405 handling, logs redaction and session recovery. No unrelated dependency bumps. Failed compatibility gate blocks release; report blocker rather than silently reintroducing a patch or shipping a broken update. Rollback to last known compatible unpatched pinned artifact if verified and explicitly approved.</code> | doc mention |
| docs/plans/v6/ARCHITECTURE.md:64 | <code>Retain `createStatus()` public internal call contract or introduce a thin compatible adapter; migrate callers deliberately. Use Baileys native reaction to the invoking message (correct complete key and same-chat authorization). A progress phase maps to one emoji; e.g. thinking 🧠, calculating 🧮, transcribing 🎙️, converting 🔄, downloading ⬇️. These are proposed defaults, not text that WhatsApp can attach to an emoji reaction. Use semantic phase IDs, not parsing localized status strings. Repeated phase no-op; serialize/coalesce/rate-limit updates; one owner per target and generation. Only clear/replace the reaction owned by the active operation; do not accidentally clear a newer operation or user-set reaction when detected. Evaluate limitations when linked phone and bot share the same WhatsApp identity; document any race that cannot be reliably distinguished. Never silently target a quoted third-party message or another chat.</code> | doc mention |
| docs/plans/v6/ARCHITECTURE.md:7 | <code>- [`package.json`](https://github.com/Abdodiab2005/levix/blob/009bbd9c508505b73da689b304944e62f15862b5/package.json): Levix 5.0.4, exact `@whiskeysockets/baileys` 7.0.2; Node &gt;=24 &lt;25. No patch postinstall script in this manifest. Old `scripts/patch-baileys-version.mjs` not present in this tree. Other build paths must still be searched.</code> | doc mention |
| docs/plans/v6/ARCHITECTURE.md:8 | <code>- [npm versions](https://www.npmjs.com/package/@whiskeysockets/baileys?activeTab=versions): latest tag observed 7.1.0 on 2026-12-06; verify registry/release provenance again at implementation time. [Upstream releases](https://github.com/WhiskeySockets/Baileys/releases), [migration guide](https://whiskey.so/migrate-latest). Latest is a candidate, not proof of compatibility.</code> | doc mention |
| docs/plans/v6/evidence/phase-00-B-session-state.md:134 | <code>## 2. The event path, Baileys to pixel</code> | doc mention |
| docs/plans/v6/evidence/phase-00-B-session-state.md:138 | <code>1. **Baileys socket → `src/core/events.js` (`setupEventListeners`, `:42-242`):**</code> | doc mention |
| docs/plans/v6/evidence/phase-00-B-session-state.md:18 | <code>&#124; Session: method switching &#124; Switch QR ↔ phone pairing mid-attempt (`tests/session.test.mjs` + live panel) &#124; BLOCKED &#124; `node_modules/` absent (cannot import `@whiskeysockets/baileys`); no live WA account &#124;</code> | doc mention |
| docs/plans/v6/evidence/phase-00-B-session-state.md:20 | <code>&#124; Session: actual link/sync milestones &#124; Pair device and observe `isNewLogin`, `open`, `handleConnectionOpen`, post-open events &#124; BLOCKED &#124; No real WA account or Android device; Baileys source/types not installed &#124;</code> | doc mention |
| docs/plans/v6/evidence/phase-00-B-session-state.md:263 | <code>2. **HYPOTHESIS — Baileys / WhatsApp post-open protocol sync lag:**</code> | doc mention |
| docs/plans/v6/evidence/phase-00-B-session-state.md:264 | <code>   - Even after `connection: &quot;open&quot;` and `handleConnectionOpen()`, WhatsApp may still deliver queued offline notifications, app-state patches, LID mappings, or Signal session handshakes (especially on a newly paired companion). This is UNVERIFIED without installing `@whiskeysockets/baileys@7.0.2` and capturing a live WhatsApp device trace.</code> | doc mention |
| docs/plans/v6/evidence/phase-00-B-session-state.md:272 | <code>- **Guarantees:** The Baileys WebSocket authenticated and transitioned its connection state to `&quot;open&quot;` (`src/core/events.js:100-107`, `src/core/session.js:1061`); `sock.user` is populated for `resolveOwnerSocketIds` (`src/core/connection.js:227-253`).</code> | doc mention |
| docs/plans/v6/evidence/phase-00-B-session-state.md:275 | <code>  - Completion of WhatsApp offline-notification drain, contact/LID push, or group roster push. Note `src/config/baileys.config.js:71-72` sets `syncFullHistory: false` and `shouldSyncHistoryMessage: () =&gt; false`, so Levix deliberately disables full history sync.</code> | doc mention |
| docs/plans/v6/evidence/phase-00-B-session-state.md:277 | <code>### 4.2 Baileys 7.0.2 sync / pending-notification events</code> | doc mention |
| docs/plans/v6/evidence/phase-00-B-session-state.md:279 | <code>- **NOT VERIFIABLE WITHOUT INSTALL.** `node_modules/` is absent (`ls -la node_modules` failed as expected) and no Baileys `.d.ts` or upstream source is checked into this repository (`git ls-files &#124; grep -i baileys` returns only `src/config/baileys.config.js`, `src/diagnostics/baileysLog.cjs`, `tests/baileys-log.test.mjs`).</code> | doc mention |
| docs/plans/v6/evidence/phase-00-B-session-state.md:280 | <code>- Repo code confirms only the events currently subscribed in `src/core/events.js:100-231` plus `sock.ev.isBuffering?.()` (`src/core/events.js:262`), and `connection.update` fields `{ connection, lastDisconnect, qr, isNewLogin }` (`src/core/session.js:1045`). Whether Baileys 7.0.2 (or candidate 7.1.0) emits `receivedPendingNotifications` on `connection.update` reliably across first-link and reconnect when `syncFullHistory: false` MUST be verified after Phase 01 install and device trace. **Initial sync completion is NOT currently observable in Levix; do not fabricate a completion event or percentage.**</code> | doc mention |
| docs/plans/v6/evidence/phase-00-B-session-state.md:300 | <code>&#124; `connection.update` `{ qr }` (QR mode: code ready; pairing mode: stanza ready to request code) &#124; Baileys event &#124; `src/core/session.js:1047,1065-1084` &#124; CONFIRMED-OBSERVABLE &#124;</code> | doc mention |
| docs/plans/v6/evidence/phase-00-B-session-state.md:301 | <code>&#124; `sock.requestPairingCode(phone)` resolved &#124; Baileys RPC &#124; `src/core/session.js:1106-1116` &#124; CONFIRMED-OBSERVABLE &#124;</code> | doc mention |
| docs/plans/v6/evidence/phase-00-B-session-state.md:302 | <code>&#124; `connection.update` `{ isNewLogin: true }` &#124; Baileys event &#124; `src/core/session.js:1052-1059` &#124; CONFIRMED-OBSERVABLE &#124;</code> | doc mention |
| docs/plans/v6/evidence/phase-00-B-session-state.md:303 | <code>&#124; `creds.update` satisfying `isLinkedCreds(creds)` (`me.id` + (`registered !== false` \&#124;\&#124; `account`)) &#124; Baileys event + Levix predicate &#124; `src/core/events.js:127`, `src/utils/linkedCreds.cjs:17-20` &#124; CONFIRMED-OBSERVABLE &#124;</code> | doc mention |
| docs/plans/v6/evidence/phase-00-B-session-state.md:304 | <code>&#124; `connection.update` `{ connection: &quot;open&quot; }` &#124; Baileys event &#124; `src/core/events.js:101`, `src/core/session.js:1061` &#124; CONFIRMED-OBSERVABLE &#124;</code> | doc mention |
| docs/plans/v6/evidence/phase-00-B-session-state.md:307 | <code>&#124; `sock.ev.isBuffering()` transitions to `false` &#124; Baileys event-buffer API &#124; `src/core/events.js:262` &#124; CONFIRMED-OBSERVABLE (in code; exact timing vs WA sync UNVERIFIED) &#124;</code> | doc mention |
| docs/plans/v6/evidence/phase-00-B-session-state.md:308 | <code>&#124; `connection.update` `{ receivedPendingNotifications: true }` &#124; Baileys event (candidate) &#124; Not referenced in repo &#124; UNVERIFIED (NOT VERIFIABLE WITHOUT INSTALL) &#124;</code> | doc mention |
| docs/plans/v6/evidence/phase-00-B-session-state.md:309 | <code>&#124; `messaging-history.set` / app-state sync completion &#124; Baileys event (disabled by `syncFullHistory: false`) &#124; `src/config/baileys.config.js:71-72` &#124; UNVERIFIED (NOT VERIFIABLE WITHOUT INSTALL; history sync disabled) &#124;</code> | doc mention |
| docs/plans/v6/evidence/phase-00-B-session-state.md:403 | <code>       - Use `&quot;initializing&quot;` (not `&quot;synchronizing&quot;`) unless Phase 01 verifies a real Baileys sync-completion signal.</code> | doc mention |
| docs/plans/v6/evidence/phase-00-B-session-state.md:474 | <code>- `node_modules/` is absent, so Baileys 7.0.2 (and candidate 7.1.0) `connection.update` / `receivedPendingNotifications` behavior is UNVERIFIED until Phase 01 installs dependencies and inspects upstream types/source.</code> | doc mention |
| docs/plans/v6/evidence/phase-00-B-session-state.md:480 | <code>Complete Phase 01 (Baileys verification + clean install) first so `connection.update` / `receivedPendingNotifications` behavior in the target Baileys version can be verified against real types/source; then execute Phase 02 using the minimal additive snapshot extension in §7.</code> | doc mention |
| docs/plans/v6/evidence/phase-00-B-session-state.md:5 | <code>- **Scope and exclusions:** Read-only code audit of session state machine, Baileys-to-UI event path (web + Android + headless/CLI), pairing-label mismatch, readiness signals, locale coverage, stale-attempt handling, and Phase 02 proposal. No source/config/dependency/Android edits; no installs, downloads, builds, or runtime tests.</code> | doc mention |
| docs/plans/v6/evidence/phase-00-B-session-state.md:9 | <code>  - **HYPOTHESIS (WhatsApp/Baileys post-open sync lag):** Post-open server sync/offline notification drain may delay real message usability beyond `connection: &quot;open&quot;`; UNVERIFIED because `node_modules/` is absent and no real WhatsApp trace was run.</code> | doc mention |
| docs/plans/v6/evidence/phase-00-C-reaction-status.md:141 | <code>HYPOTHESIS: Baileys echoes `options.messageId` as `reaction.key.id`. The wrapper comment states that intent (`src/core/socket.js:155-159`). The provenance fixture checks text sends, not a live Baileys reaction echo (`tests/reaction-provenance.test.mjs:121-146`). Installed Baileys was not readable. `node_modules` is absent. If the echo id differs, `reactions.js:130` misses and the notify path above admits it.</code> | doc mention |
| docs/plans/v6/evidence/phase-00-C-reaction-status.md:288 | <code>&#124; real device reaction / reconnect &#124; authorized handset and WhatsApp account &#124; BLOCKED &#124; no device, no account, no Baileys install in this worktree &#124;</code> | doc mention |
| docs/plans/v6/evidence/phase-00-C-reaction-status.md:326 | <code>- HYPOTHESIS: Baileys may echo a reaction id other than `options.messageId`. Unverified. `node_modules` absent.</code> | doc mention |
| docs/plans/v6/evidence/phase-00-C-reaction-status.md:66 | <code>&#124; Dedicated `messages.reaction` during history &#124; HYPOTHESIS for Baileys; CONFIRMED for the code &#124; `observeReactions` does not read an upsert type (`src/automation/reactions.js:545-551`). A non-linked actor skips the notify enforce (`src/automation/reactions.js:172-177`). If the original is already cached and the timestamp is fresh, that event can claim. No test covers a non-linked history reaction against a live original. Whether Baileys emits history on `messages.reaction` was not checked. `node_modules` is absent. &#124; — &#124;</code> | doc mention |
| docs/plans/v6/prompts/00-planning.md:8 | <code>2. Inventory every Baileys reference, package/lock, previous patch and install/build/packaging paths (npm, Android, SEA, Docker, Plus). Current reviewed main pins 7.0.2 and lacks the old patch script; npm latest observed 7.1.0. Verify registry, tag, upstream changelog, provenance and breaking changes now. Determine whether patch removal is already complete; preserve 405 application-level recovery.</code> | doc mention |
| docs/plans/v6/prompts/00-planning.md:9 | <code>3. Trace session state from Baileys events to session snapshot, routes, panel, native home/notification and all locales. Identify precise cause of pair-code/QR mismatch; distinguish sync from actual readiness and name observable signals. Do not assume full history sync.</code> | doc mention |
| docs/plans/v6/prompts/01-baileys.md:1 | <code># Codex prompt — Phase 01: upstream Baileys, no patches</code> | doc mention |
| docs/plans/v6/prompts/01-baileys.md:5 | <code>- Verify the exact latest stable `@whiskeysockets/baileys` release and registry provenance (`npm view @whiskeysockets/baileys dist-tags --json`, inspect the target metadata and upstream releases/migration guide). Reviewed main is 7.0.2 with old patch script absent; latest observed 7.1.0 on 2026-12-06. Re-check rather than assume. Pin exact verified release and regenerate lockfile using repo Node/npm policy. Review transitive dependency changes including libsignal; no blanket npm update.</code> | doc mention |
| docs/plans/v6/prompts/02-session.md:7 | <code>1. Identify authoritative connection events and Levix initialization milestones for the installed Baileys version. Model method and stage independently; use additive compatible snapshot fields where practical. Stages: requesting code, awaiting code, awaiting QR, linking, synchronizing/initializing, ready, reconnecting, stopped, error/logged-out. Never claim full history sync or fake progress. If sync is not observable, use truthful initialization label.</code> | doc mention |
| docs/plans/v6/prompts/05-performance.md:3 | <code>Work in Levix after Phases 01–04 approval, using Phase 00 baseline. Read AGENTS.md and quality gates. Target real idle energy reduction without reducing delivery reliability. Inspect `LevixHostService.kt`, HostBattery/HostNetwork/NodeRuntime, Android native and panel lifecycle, Baileys reconnect, scheduler, SQLite/logging and media scans.</code> | doc mention |
| docs/plans/v6/QUALITY-GATES.md:13 | <code>&#124; Baileys &#124; exact version/lockfile; clean install; unmodified dependency; QR + code + existing session; retryable 405 preserves auth; upstream breaking changes; send/receive/media, LID/PN, reactions, reconnect and logout &#124;</code> | doc mention |
| docs/plans/v6/README.md:20 | <code>&#124; prompts/01-baileys.md &#124; Latest upstream Baileys and patch-free builds &#124;</code> | doc mention |
| docs/plans/v6/ROADMAP.md:22 | <code>&#124; 01 &#124; Baileys upstream &#124; 00 &#124; Exact latest vetted pin, no local dependency mutation &#124;</code> | doc mention |
| docs/plans/v6/ROADMAP.md:9 | <code>&#124; 5.1.0 (P0) &#124; Upstream Baileys; session UX; reaction reliability; progress reactions; power/resource efficiency; targeted UI improvements &#124; Stable connection, safe automation, verified build matrix and real-device regression/energy evidence &#124;</code> | doc mention |
| frontend/src/i18n/translations.ts:2484 | <code>    proxyDesc: &quot;توجيه اتصالات Baileys إلى واتساب عبر بروكسي خارجي لتجاوز قيود الشبكة أو الحظر&quot;,</code> | localization string |
| frontend/src/i18n/translations.ts:2711 | <code>    connectionLogLevelDesc: &quot;كمية ما يكتبه Baileys وطبقة الشبكة في Node في سجل التشخيص المنقّح، الذي لا يغادر الجهاز إلا إذا أرفقته بتقرير عطل أو ملاحظات. يُطبَّق عند بدء الجلسة التالية. مستوى Trace يسجل كل إطار ويملأ الحد اليومي 5 ميجابايت بسرعة.&quot;,</code> | localization string |
| frontend/src/i18n/translations.ts:4421 | <code>    proxyDesc: &quot;Encaminhe o tráfego Baileys do WhatsApp por um proxy HTTP ou SOCKS5 para contornar restrições&quot;,</code> | localization string |
| frontend/src/i18n/translations.ts:4648 | <code>    connectionLogLevelDesc: &quot;Quanto o Baileys e a camada de rede do Node gravam no log de depuração higienizado, que só sai do dispositivo quando você o anexa a um relatório de falha ou feedback. Aplica-se no próximo início de sessão. Trace registra cada frame do protocolo e preenche rápido o limite diário de 5 MB.&quot;,</code> | localization string |
| frontend/src/i18n/translations.ts:539 | <code>  proxyDesc: &quot;Route Baileys WhatsApp traffic through an HTTP or SOCKS5 proxy to bypass restrictions&quot;,</code> | localization string |
| frontend/src/i18n/translations.ts:6357 | <code>    proxyDesc: &quot;Enruta el tráfico de WhatsApp de Baileys a través de un proxy HTTP o SOCKS5 para evitar restricciones&quot;,</code> | localization string |
| frontend/src/i18n/translations.ts:6584 | <code>    connectionLogLevelDesc: &quot;Cuánto escriben Baileys y la capa de red de Node en el registro de depuración depurado, que solo sale del dispositivo cuando lo adjuntas a un informe de fallo o a comentarios. Se aplica en el próximo inicio de sesión. Traza registra cada trama del protocolo y llena rápido el límite diario de 5 MB.&quot;,</code> | localization string |
| frontend/src/i18n/translations.ts:766 | <code>  connectionLogLevelDesc: &quot;How much Baileys and Node's network layer write to the sanitized debug log, which leaves the device only when you attach it to a crash report or feedback. Applies on the next session start. Trace records every protocol frame and fills the 5 MB daily cap fast.&quot;,</code> | localization string |
| frontend/src/views/plus/plusUiLogic.ts:401 | <code>  baileysVersion: &quot;7.0.0&quot;,</code> | reference |
| i18n/ar/bot/core.json:5 | <code>  &quot;status.report&quot;: &quot;*🤖 حالة البوت 🤖*\n\n*⏰ وقت التشغيل:* {uptime}\n*📊 استخدام الذاكرة:* {memoryMb} MB\n*🟢 إصدار Node.js:* {nodeVersion}\n*📚 إصدار Baileys:* v{baileysVersion}\n*💻 نظام التشغيل:* {platform}\n*💿 إصدار نظام التشغيل:* {osRelease}\n*🎞️ ffmpeg (الصور المصغرة):* {ffmpegLine}&quot;,</code> | localization string |
| i18n/ar/bot/core.json:64 | <code>  &quot;status.debugBaileys&quot;: &quot;Baileys: {version}&quot;,</code> | localization string |
| i18n/ar/bot/tools.json:64 | <code>  &quot;shortlink.usageHint&quot;: &quot;أرسل الرابط الذي تريد اختصاره، أو اعمل رد على رسالة تحتوي رابطًا.\n\n*مثال:*\n`!shortlink https://github.com/WhiskeySockets/Baileys`&quot;,</code> | localization string |
| i18n/ar/dashboard.json:535 | <code>  &quot;proxyDesc&quot;: &quot;توجيه اتصالات Baileys إلى واتساب عبر بروكسي خارجي لتجاوز قيود الشبكة أو الحظر&quot;,</code> | localization string |
| i18n/ar/dashboard.json:762 | <code>  &quot;connectionLogLevelDesc&quot;: &quot;كمية ما يكتبه Baileys وطبقة الشبكة في Node في سجل التشخيص المنقّح، الذي لا يغادر الجهاز إلا إذا أرفقته بتقرير عطل أو ملاحظات. يُطبَّق عند بدء الجلسة التالية. مستوى Trace يسجل كل إطار ويملأ الحد اليومي 5 ميجابايت بسرعة.&quot;,</code> | localization string |
| i18n/en/bot/core.json:5 | <code>  &quot;status.report&quot;: &quot;*🤖 Bot Status 🤖*\n\n*⏰ Uptime:* {uptime}\n*📊 Memory:* {memoryMb} MB\n*🟢 Node.js:* {nodeVersion}\n*📚 Baileys:* v{baileysVersion}\n*💻 OS:* {platform}\n*💿 OS release:* {osRelease}\n*🎞️ ffmpeg (thumbnails):* {ffmpegLine}&quot;,</code> | localization string |
| i18n/en/bot/core.json:64 | <code>  &quot;status.debugBaileys&quot;: &quot;Baileys: {version}&quot;,</code> | localization string |
| i18n/en/bot/tools.json:64 | <code>  &quot;shortlink.usageHint&quot;: &quot;Send the link you want to shorten, or reply to a message containing one.\n\n*Example:*\n`!shortlink https://github.com/WhiskeySockets/Baileys`&quot;,</code> | localization string |
| i18n/en/dashboard.json:535 | <code>  &quot;proxyDesc&quot;: &quot;Route Baileys WhatsApp traffic through an HTTP or SOCKS5 proxy to bypass restrictions&quot;,</code> | localization string |
| i18n/en/dashboard.json:762 | <code>  &quot;connectionLogLevelDesc&quot;: &quot;How much Baileys and Node's network layer write to the sanitized debug log, which leaves the device only when you attach it to a crash report or feedback. Applies on the next session start. Trace records every protocol frame and fills the 5 MB daily cap fast.&quot;,</code> | localization string |
| i18n/es-419/bot/core.json:5 | <code>  &quot;status.report&quot;: &quot;*🤖 Estado del bot 🤖*\n\n*⏰ Tiempo activo:* {uptime}\n*📊 Memoria:* {memoryMb} MB\n*🟢 Node.js:* {nodeVersion}\n*📚 Baileys:* v{baileysVersion}\n*💻 SO:* {platform}\n*💿 Versión del SO:* {osRelease}\n*🎞️ ffmpeg (miniaturas):* {ffmpegLine}&quot;,</code> | localization string |
| i18n/es-419/bot/core.json:64 | <code>  &quot;status.debugBaileys&quot;: &quot;Baileys: {version}&quot;,</code> | localization string |
| i18n/es-419/bot/tools.json:65 | <code>  &quot;shortlink.usageHint&quot;: &quot;Envía el enlace que quieres acortar, o responde a un mensaje que tenga uno.\n\n*Ejemplo:*\n`!shortlink https://github.com/WhiskeySockets/Baileys`&quot;,</code> | localization string |
| i18n/es-419/dashboard.json:535 | <code>  &quot;proxyDesc&quot;: &quot;Enruta el tráfico de WhatsApp de Baileys a través de un proxy HTTP o SOCKS5 para evitar restricciones&quot;,</code> | localization string |
| i18n/es-419/dashboard.json:762 | <code>  &quot;connectionLogLevelDesc&quot;: &quot;Cuánto escriben Baileys y la capa de red de Node en el registro de depuración depurado, que solo sale del dispositivo cuando lo adjuntas a un informe de fallo o a comentarios. Se aplica en el próximo inicio de sesión. Traza registra cada trama del protocolo y llena rápido el límite diario de 5 MB.&quot;,</code> | localization string |
| i18n/pt-BR/bot/core.json:5 | <code>  &quot;status.report&quot;: &quot;*🤖 Status do bot 🤖*\n\n*⏰ Tempo ativo:* {uptime}\n*📊 Memória:* {memoryMb} MB\n*🟢 Node.js:* {nodeVersion}\n*📚 Baileys:* v{baileysVersion}\n*💻 SO:* {platform}\n*💿 Versão do SO:* {osRelease}\n*🎞️ ffmpeg (miniaturas):* {ffmpegLine}&quot;,</code> | localization string |
| i18n/pt-BR/bot/core.json:64 | <code>  &quot;status.debugBaileys&quot;: &quot;Baileys: {version}&quot;,</code> | localization string |
| i18n/pt-BR/bot/tools.json:65 | <code>  &quot;shortlink.usageHint&quot;: &quot;Envie o link que você quer encurtar ou responda a uma mensagem que tenha um.\n\n*Exemplo:*\n`!shortlink https://github.com/WhiskeySockets/Baileys`&quot;,</code> | localization string |
| i18n/pt-BR/dashboard.json:535 | <code>  &quot;proxyDesc&quot;: &quot;Encaminhe o tráfego Baileys do WhatsApp por um proxy HTTP ou SOCKS5 para contornar restrições&quot;,</code> | localization string |
| i18n/pt-BR/dashboard.json:762 | <code>  &quot;connectionLogLevelDesc&quot;: &quot;Quanto o Baileys e a camada de rede do Node gravam no log de depuração higienizado, que só sai do dispositivo quando você o anexa a um relatório de falha ou feedback. Aplica-se no próximo início de sessão. Trace registra cada frame do protocolo e preenche rápido o limite diário de 5 MB.&quot;,</code> | localization string |
| package-lock.json:14 | <code>        &quot;@whiskeysockets/baileys&quot;: &quot;7.0.2&quot;,</code> | lock pin / resolution |
| package-lock.json:1472 | <code>    &quot;node_modules/@whiskeysockets/baileys&quot;: {</code> | lock pin / resolution |
| package-lock.json:1473 | <code>      &quot;version&quot;: &quot;7.0.2&quot;,</code> | lock pin / resolution |
| package-lock.json:1474 | <code>      &quot;resolved&quot;: &quot;https://registry.npmjs.org/@whiskeysockets/baileys/-/baileys-7.0.2.tgz&quot;,</code> | lock pin / resolution |
| package-lock.json:1475 | <code>      &quot;integrity&quot;: &quot;sha512-rOIDM2G8wY2G4Y7KgDDTMzIAXt+9dPYWSK/wxqH41WhoslM6W8IFpgpF8N4vpuJd2Dw+Yyok4Xwjj+d404QEcg==&quot;,</code> | lock pin / resolution |
| package-lock.json:1476 | <code>      &quot;hasInstallScript&quot;: true,</code> | lock install-script flag |
| package-lock.json:1482 | <code>        &quot;libsignal&quot;: &quot;^6.0.1&quot;,</code> | lock Baileys dependency |
| package-lock.json:1488 | <code>        &quot;protobufjs&quot;: &quot;^7.6.5&quot;,</code> | lock Baileys dependency |
| package-lock.json:1489 | <code>        &quot;whatsapp-rust-bridge&quot;: &quot;0.5.4&quot;,</code> | lock Baileys dependency |
| package-lock.json:1512 | <code>    &quot;node_modules/@whiskeysockets/baileys/node_modules/pino&quot;: {</code> | lock pin / resolution |
| package-lock.json:1534 | <code>    &quot;node_modules/@whiskeysockets/baileys/node_modules/thread-stream&quot;: {</code> | lock pin / resolution |
| package-lock.json:2952 | <code>      &quot;version&quot;: &quot;6.0.1&quot;,</code> | lock transitive version |
| package-lock.json:2953 | <code>      &quot;resolved&quot;: &quot;https://registry.npmjs.org/libsignal/-/libsignal-6.0.1.tgz&quot;,</code> | lock transitive resolution |
| package.json:32 | <code>    &quot;baileys&quot;,</code> | package keyword |
| package.json:47 | <code>    &quot;@whiskeysockets/baileys&quot;: &quot;7.0.2&quot;,</code> | pin |
| package.json:65 | <code>    &quot;@whiskeysockets/baileys&quot;: true,</code> | legitimate install-script allowlist |
| README.md:244 | <code>- **Baileys v7** for the WhatsApp protocol engine, LID support, and phone pairing codes.</code> | doc mention |
| README.md:33 | <code>&gt; Levix uses [Baileys](https://github.com/WhiskeySockets/Baileys), an unofficial</code> | doc mention |
| src/db/store.cjs:969 | <code>// --- LID &lt;-&gt; phone number (Baileys v7) ---</code> | runtime reference |
| tests/baileys-log.test.mjs:1 | <code>// Baileys' records in the debug log.</code> | test reference |
| tests/baileys-log.test.mjs:13 | <code>const dataDir = useTempDataDir(&quot;levix-baileys-log&quot;);</code> | test reference |
| tests/baileys-log.test.mjs:15 | <code>const { createBaileysLogger, shape } = require(&quot;./src/diagnostics/baileysLog.cjs&quot;);</code> | test import / reference |
| tests/baileys-log.test.mjs:22 | <code>const log = createBaileysLogger(&quot;trace&quot;);</code> | test reference |
| tests/baileys-log.test.mjs:3 | <code>// Baileys logs protocol nodes, the paired account and pushName updates. The</code> | test reference |
| tests/baileys-log.test.mjs:7 | <code>// also pin that nothing Baileys logs lands in combined.log.</code> | test reference |
| tests/baileys-log.test.mjs:78 | <code>ok(&quot;records are tagged&quot;, file.includes('&quot;module&quot;:&quot;baileys&quot;'));</code> | test reference |
| tests/baileys-log.test.mjs:80 | <code>section(&quot;Baileys never writes the operational logs&quot;);</code> | test reference |
| tests/baileys-log.test.mjs:83 | <code>ok(&quot;combined.log has no baileys record&quot;, !text.includes('&quot;module&quot;:&quot;baileys&quot;'));</code> | test reference |
| tests/cli.test.mjs:134 | <code>    /node_modules\/(@whiskeysockets&#124;baileys&#124;express&#124;socket\.io&#124;ejs&#124;node-cron&#124;fluent-ffmpeg&#124;ffmpeg-static)/.test(</code> | test reference |
| tests/cli.test.mjs:84 | <code>    /node_modules\/(@whiskeysockets&#124;baileys&#124;express&#124;socket\.io&#124;ejs&#124;node-cron&#124;qrcode)/.test(path),</code> | test reference |
| tests/connection-owner-name.test.mjs:330 | <code>section(&quot;Baileys buffers offline owner upserts while credentials escape the buffer&quot;);</code> | test reference |
| tests/connection-owner-name.test.mjs:403 | <code>      &quot;a candidate is discarded at 30 seconds even on Baileys' auto-flush&quot;,</code> | test reference |
| tests/connection-owner-name.test.mjs:7 | <code>import { makeEventBuffer } from &quot;@whiskeysockets/baileys&quot;;</code> | runtime import / test |
| tests/connection.test.mjs:11 | <code>// The real session creates a fake Baileys socket and never contacts WhatsApp.</code> | test reference |
| tests/connection.test.mjs:112 | <code>  equal(&quot;no Baileys socket was created&quot;, count(levix.output, SOCKET_MARKER), 0);</code> | test reference |
| tests/connection.test.mjs:33 | <code>// The line src/core/socket.js logs the moment a Baileys socket is constructed.</code> | test reference |

## 2. Patch-removal proof

Search terms checked: `patch-package`, `patchedDependencies`, `postinstall`, `prepare`, `preinstall`, `postinstall patch`, `postinstall mutation`, `version rewrite`, `patchedDependencies`, `scripts/patch-baileys-version.mjs`, `patch-baileys-version`, `.patch`, `.diff`, `patch`, `diff`, `fork`, `forked`, `vendored`, `node_modules`, any `writeFile`, `writeFileSync`, `appendFile`, `rename`, `copy`, `cp`, `mv`, `tee`, `npm rebuild`, `npm install`, `npm ci`, `npm update`, `npm pack`, `npm publish`, `prepack`, `prepare`, `postinstall`. Unrelated `prepareDatabase`, SQLite `.prepare`, `prepare*`, `format`, `check:fix`, generated-doc `build`, app `format`, i18n generated output are not dependency rewriting. `format`, `check:fix`, `docs:build`, `i18n:build`, `build:frontend`, `build-brand-assets` are not Baileys patching.

| Search / hit | File:line | Verdict | Reason |
|---|---|---|---|
| old `scripts/patch-baileys-version.mjs` | `CHANGELOG.md:11`; `docs/plans/v6/ARCHITECTURE.md:7`; `scripts/` listing; `find` + `git ls-files` checks | **ALREADY GONE** | No current `scripts/patch-baileys-version.mjs`; no tracked or untracked file; no reference in `package.json`, `package-lock.json`, `scripts`, `.github`, `Dockerfile`, SEA, Android, `deploy`, or `docs` except stale/history mentions. Git read-only `git log -S` shows removal in `79e77df`, but current proof is current tree + scans. |
| `patch-package` | no matching `package.json`, `package-lock.json`, `scripts`, `.github`, `Dockerfile`, `deploy`, `docs`, `*.md` hit; only search instruction `docs/plans/v6/prompts/01-baileys.md:6` | **ALREADY GONE** | No patch-package dependency or invocation; no patch directory. |
| `patchedDependencies` | no matching `package.json`, `package-lock.json`, repo source/scripts/CI/Docker/Android hit; only search instruction `docs/plans/v6/prompts/01-baileys.md:6` | **ALREADY GONE** | No npm `patchedDependencies`. |
| repo `postinstall` hook | `package.json` no `scripts.postinstall`; `package.json` `scripts` `package.json:6-28`; no matching scripts/CI/Docker/Android hit; stale `CHANGELOG.md:11`; historical `docs/plans/v5/PHASE-07.5-GROUP-E2EE-REPORT.md:490-493`; historical `docs/plans/v5/PHASE-07.5-E2EE-REMEDIATION-RESULTS.md:98-102` | **ALREADY GONE** repo hook; **OBSOLETE** stale references | No Levix postinstall. `docs/plans/v5` history not active machinery. `postinstall` words in `docs/plans/v6` are negations / required search. |
| repo `preinstall` hook | `package.json` no `scripts.preinstall`; no matching scripts/CI/Docker/Android hit | **ALREADY GONE** | No Levix preinstall. |
| repo `prepare` hook | `package.json` no `scripts.prepare`; `package.json` has `prepack`, not `prepare` `package.json:21`; no install hook in scripts/CI/Docker/Android | **ALREADY GONE** repo install hook; **LEGITIMATE** `prepack` | `prepack` runs `npm run build:frontend`, not patching. `prepack` in tests using `npm pack --ignore-scripts` `tests/package.test.mjs:15-19`. |
| writes into `node_modules` / rewrites dependency file | `scripts/build-frontend.mjs:17-35`; `scripts/build-sea.mjs` reads `node_modules`, not writes dependency source; Android copies `node_modules`, not patches; Docker copies `node_modules`, not patches; `.github/workflows/sync-v201-lock.yml:18-21`; `scripts/validate-*` temp dirs | **LEGITIMATE** | `scripts/build-frontend.mjs` runs `npm ci` / `npm install` into `frontend/node_modules`, which populates but does not patch an existing dependency; `npm ci` root/frontend in Docker/CI/Android installs unmodified deps; Android copies/prunes staging; `sync-v201-lock` checks lock drift. No script opens Baileys source for editing. |
| SEA transforms | `scripts/build-sea.mjs:248-263`; `scripts/build-sea.mjs:223-246`; `scripts/build-sea.mjs:90-124` | **LEGITIMATE** | `unwrapCreateRequire` transforms Levix `src/*.js` in memory; generated Levix `_manifest`; `stubFfmpegStatic`; no Baileys `node_modules` source rewrite. |
| vendored / forked Baileys | no `vendor`, `third_party`, `fork`, `.gitmodules`, tracked `node_modules`, `baileys-upstream`, `baileys-patches` repo files; lock `resolved` registry `package-lock.json:1474`; historical external references `docs/plans/v5/PHASE-07.5-E2EE-REMEDIATION-RESULTS.md:83-101`, `docs/plans/v5/PHASE-07.5-E2EE-REMEDIATION-RESULTS.md:195` | **ALREADY GONE** repo; **LEGITIMATE** historical doc | Historical report mentions external `~/Documents/levix-wt/baileys-upstream`, archived patches, upstream PR discussion; not current repo patching. No custom fork in `package.json`. |
| `.patch` / `.diff` | `find` no match; `git ls-files '*.patch' '*.diff'` no match; no match in docs/scripts/CI/Docker/Android except search wording `docs/plans/v6/prompts/01-baileys.md:6` | **ALREADY GONE** | No patch artifact. |
| `npm install` / `npm ci` | `package.json`, `.github/workflows/ci.yml`, `.github/workflows/release.yml`, `.github/workflows/sync-v201-lock.yml`, `Dockerfile`, `scripts/build-frontend.mjs`, `scripts/validate-tarball.mjs`, `scripts/validate-docker.sh`, `android/scripts/stage-levix-app.sh`, `deploy/install.sh` | **LEGITIMATE** | Installation/copying unmodified Baileys; no postinstall patch. Android uses `--ignore-scripts` in `stage-levix-app.sh`; Android CI pre-installs separately. Docker / release / desktop don't add patch. `sync-v201-lock` uses `npm install --package-lock-only --ignore-scripts`, then `git diff`. `scripts/build-frontend` would need network/cache if run; not run here. |
| `.github/workflows/sync-v201-lock.yml` | `.github/workflows/sync-v201-lock.yml:18-21` | **LEGITIMATE** | `npm install --package-lock-only --ignore-scripts` + `git diff --exit-code -- package-lock.json`; lock consistency check; does not check installed Baileys bytes; no patch. |
| `package.json` `allowScripts` | `package.json:64-70`; `tests/package.test.mjs:132-137` | **LEGITIMATE** | Permits Baileys own `hasInstallScript`, plus esbuild/ffmpeg-static/protobufjs etc.; no repo patch script. Contents BLOCKED pending install. |
| `package-lock` `hasInstallScript` | `package-lock.json:1472-1477`; `package-lock.json:2237-2243`; `package-lock.json:2422-2427`; `package-lock.json:3457-3462` | **LEGITIMATE** | Baileys/protobufjs + esbuild/ffmpeg-static dependency install scripts; not Levix patch. Baileys script contents not readable; patch-removal proof covers repo, not Baileys internals. |
| `CHANGELOG.md:11` | `CHANGELOG.md:3-12` | **OBSOLETE** stale | Old `5.0.3` line says `npm install` writes WhatsApp Web version into Baileys bundled default + old `scripts/patch-baileys-version.mjs`; contradicted by current `5.0.4`, source, tests, no patch. Safe to correct stale wording in Phase 01; not delete history blindly. |
| `CHANGELOG.md:10` | `CHANGELOG.md:8-11` | **OBSOLETE** stale relative to current | Historical `5.0.3` says version read before each connection; current `5.0.4` says Baileys bundled + no patch. |
| `docs/plans/v5/PHASE-07.5-GROUP-E2EE-REPORT.md:490-493` | `docs/plans/v5/PHASE-07.5-GROUP-E2EE-REPORT.md:490-493` | **OBSOLETE** stale reference / **LEGITIMATE** history | Historical `postinstall patch`; says Android `npm ci --ignore-scripts`, release `npm ci`, no patch proposed. Actual Android flag `--ignore-scripts`; actual Android `stage` `npm ci --omit=dev --ignore-scripts`; cited Android line `:81` stale vs current `:94`. No active patch. |
| `docs/plans/v5/PHASE-07.5-E2EE-REMEDIATION-RESULTS.md:100-102` | `docs/plans/v5/PHASE-07.5-E2EE-REMEDIATION-RESULTS.md:100-102` | **LEGITIMATE** historical / no active patch | Says no postinstall patching; pinned fork only if owner approves; Android `--ignore-scripts`. No current fork. |
| `docs/plans/v5/PHASE-07.5-E2EE-REMEDIATION-RESULTS.md:83-101` | `docs/plans/v5/PHASE-07.5-E2EE-REMEDIATION-RESULTS.md:83-101` | **LEGITIMATE** historical | Says Baileys changes local not pushed; external `baileys-upstream`, `baileys-patches`, upstream PRs; no repo `.patch`; no shipped patch in current Levix. |
| `Dockerfile` | `Dockerfile:6`, `Dockerfile:10-36`; `.dockerignore`; historical removed `.dockerignore` line in `79e77df` | **ALREADY GONE** Baileys patch; **LEGITIMATE** `node_modules` copy | `Dockerfile:6` says Node patch, not Baileys patch. No Baileys `COPY scripts/patch...`; no Baileys-specific `COPY`; `node_modules` copy from `npm ci`. `79e77df` removed `.dockerignore` Baileys patch context; current scan no patch. |
| Android staging | `android/scripts/stage-levix-app.sh`; `android/app/build.gradle.kts`; `.github/workflows/ci.yml`; `.github/workflows/release.yml`; `.gitignore` | **ALREADY GONE** | `npm ci --ignore-scripts`, not postinstall patching; generated `levix-app.zip` not committed; Baileys copied unmodified except unrelated `sharp`, `@img`, `*.node`, etc pruning `android/scripts/stage-levix-app.sh:100-111`. Historical docs `CHANGELOG`, `docs/plans/v5`, `docs/plans/v6/prompts/01-baileys.md` only mention patch-removal checks. |
| SEA / release / installer | `scripts/build-sea.mjs`; `scripts/validate-sea.mjs`; `scripts/validate-tarball.mjs`; `package.json`; `.github/workflows/*`; `scripts/build-release-installer.mjs`; `scripts/publish-installer.sh`; `scripts/deploy-installer.sh`; `deploy/install.sh` | **ALREADY GONE** Baileys patch; **LEGITIMATE** build/install | No version rewrite; no patch package; no postinstall Baileys patch; no stale artifact in repo. `scripts/build-release-installer.mjs` only checks generated installer shape. `scan-public-artifacts` checks private Plus, not Baileys. |
| `docs/plans/v6` | `docs/plans/v6/ARCHITECTURE.md:7`, `docs/plans/v6/ARCHITECTURE.md:19`, `docs/plans/v6/prompts/01-baileys.md`, `docs/plans/v6/prompts/00-planning.md`, `docs/plans/v6/QUALITY-GATES.md:13`, `docs/plans/v6/evidence/*` | **ALREADY GONE** / search instructions | Current pack records old patch absent; asks verify; no patch machinery added. Sibling untracked reports included. |
| `src/` runtime compatibility adapters | `src/core/connection.js`; `src/core/session.js`; `src/core/socket.js`; `src/core/proxy.js`; `src/diagnostics/baileysLog.cjs`; `src/auth/*`; `src/utils/recentMessageCache.esm.js`; `src/utils/groupMetadataCache.cjs`; `src/utils/linkPreview.cjs` | **LEGITIMATE** | 405 handling, retry/auth preservation, session recovery, log redaction, proxy transport, media validation, caches, generated message IDs; not Baileys patching. `docs/plans/v6/ARCHITECTURE.md:19`. |

**Patch-removal result:** CONFIRMED complete for Levix repo: old patch script/fork/`.patch`/`.diff`, `patch-package`, `patchedDependencies`, `postinstall`, `preinstall`, `prepare`, Baileys version rewrite, Baileys `node_modules` mutation are absent; no Docker / SEA / Android / release / installer remnant; no stale active reference except stale `CHANGELOG.md:11`, `CHANGELOG.md:10`, historical v5 notes, `frontend/src/views/plus/plusUiLogic.ts:401`, and stale comments `src/config/baileys.config.js:18`, `src/config/baileys.config.js:50`, `src/handlers/group.handler.js:23`, `src/core/proxy.js:5`, `src/db/store.cjs:992`, `src/core/events.js:244`. Baileys' **own** `hasInstallScript` remains `BLOCKED` pending inspection; cannot claim Baileys internally patch-free from lockfile alone. `docs/plans/v6/prompts/01-baileys.md:6`.

**Incidental stale Baileys version / provenance references:** `frontend/src/views/plus/plusUiLogic.ts:401` sample `7.0.0`; `docs/plans/v5` historical `7.0.0-rc14`, `rc14`, `rc10`, `v4.9.2`, old `package.json:46`, `docs/plans/v6/evidence/phase-00-B-session-state.md` `CONFIRMED` + hypothesis separation; current `docs/plans/v6/ARCHITECTURE.md:8` `7.1.0` observed `2026-12-06` not re-verified. `src/config/baileys.config.js:18`, `src/config/baileys.config.js:50`, `src/handlers/group.handler.js:23`, `src/core/proxy.js:5`, `src/db/store.cjs:992`, `src/core/events.js:244`, `tests/welcome-participants.test.mjs:1`, `tests/welcome-participants.test.mjs:3`, `tests/welcome-participants.test.mjs:48` contain `rc10`, `rc14`, or `Baileys v7`, not version pin; verify against installed Baileys `7.0.2` in Phase 01.

## 3. WhatsApp Web version handling

**CONFIRMED:** Levix relies on Baileys' bundled WhatsApp Web version. It does not supply `version`, does not call `fetchLatestWaWebVersion`, does not call `fetchLatestBaileysVersion`, does not read `src/core/waVersion.js`, does not patch Baileys `lib/Defaults`, `lib/Utils/generics`, or `lib/Defaults/baileys-version.json`, and does not fetch `https://web.whatsapp.com/sw.js`. No `version` key in `getBaileysConfig()` `src/config/baileys.config.js:43-72`; `makeWASocket` receives `auth: state` + `config` `src/core/socket.js:222-230`; `src/core/session.js` adds no `version`. `config.browser` chooses QR vs pairing browser, not WhatsApp Web version `src/config/baileys.config.js:38-44`. `msgRetryCounterCache`, `userDevicesCache`, `callOfferCache`, `placeholderResendCache`, `getMessage`, `syncFullHistory`, etc do not affect version `src/config/baileys.config.js:18-32`, `src/config/baileys.config.js:50-72`. `src/core/socket.js` proxy hooks `agent`, `fetchAgent`, `options.dispatcher` `src/core/socket.js:214-224`; no version hook.

**CONFIRMED test source:** `tests/low-data.test.mjs` check `history sync stays off...` + `Baileys supplies the WhatsApp Web version`, `!Object.hasOwn(config,"version")`, `tests/low-data.test.mjs:20-32`. `tests/photo-proxy.test.mjs` section `Baileys selects its bundled WhatsApp Web version`, `proxied and direct sockets omit a version override`, `tests/photo-proxy.test.mjs:100-104`. `tests/retry-message-cache`, `tests/session`, `tests/connection` fake sockets test Levix, not Baileys version. Tests not run here because `node_modules` absent `src/utils/logger.cjs` etc; `node tests/session.test.mjs` fails `Cannot find package '@whiskeysockets/baileys'`, exit `1`.

**CONFIRMED current docs:** `CHANGELOG.md:3-6`, current `5.0.4`, says Baileys `7.0.2`, bundled WhatsApp Web version, no patch. `AGENTS.md:430-432`, says bundled version; if WhatsApp responds `405`, pairing remains for later Baileys update. `docs/plans/v6/ARCHITECTURE.md:10`, `docs/plans/v6/QUALITY-GATES.md:13`, `docs/plans/v6/prompts/01-baileys.md` require preserve no-patch + verify transport/version negotiation + 405.

**CONFLICT recorded:** repo instruction `AGENTS.md:577` says `getMessage` is at line 94 in `src/config/baileys.config.js`, but actual `getMessage` is `src/config/baileys.config.js:63-70`. No repo instruction file changed.

**Flag `CHANGELOG.md:11` stale.** Exact current text `CHANGELOG.md:11`: `- \`npm install\` writes the current WhatsApp Web version into Baileys' bundled default (\`scripts/patch-baileys-version.mjs\`, shipped in the package). Offline, the install continues and Levix still reads the version on each connection.` No `scripts/patch-baileys-version.mjs` `CHANGELOG.md` + scan; no `postinstall` `package.json`; no version read `src/config/baileys.config.js`, `src/core/socket.js`, `src/core/session.js`; current `CHANGELOG.md:6`. It is historical `5.0.3` (`CHANGELOG.md:8`) contradicted by `5.0.4`. Do not present it as current behavior. `CHANGELOG` repo itself says line stale per task.

**CONFIRMED `src/core/waVersion.js` removed / absent;** no `waVersion`, `fetchLatest`, `version` match in current `src/config`, `src/core`, `src`. Removed in Git read-only history `79e77df`, but current citations are current files. Current `CHANGELOG.md:6` says removal. `src/core/socket.js:212-230` has no `version`. No Levix `version` argument from panel or settings; `src/routes/dashboard.api.esm.js`, `src/config/settings.cjs` no Baileys Web version setting found; scan requirement `docs/plans/v6/prompts/01-baileys.md:6`.

**BLOCKED actual version value.** Baileys package not installed; `node_modules` absent; cannot read Baileys `lib/Defaults`, `lib/Utils/generics`, `lib/Defaults/baileys-version.json`, `package.json`, upstream changelog, or generated package artifact. Cannot name current numeric WhatsApp Web version. Package version `@whiskeysockets/baileys` `7.0.2` is **not** WhatsApp Web version `package.json:47`, `package-lock.json:1473`. No network `npm view`, `npm ci`, `npm install`, web fetch, or WhatsApp connection run.

## 4. 405 and auth-preservation surface

### 4.1 Core disconnect classification

| File:line | What it implements / depends on |
|---|---|
| `src/core/connection.js:1-129` | `classifyDisconnect`, terminal vs recoverable, verdict fields, disconnect reasons, logs |
| `src/core/connection.js:12` | `DisconnectReason` from `@whiskeysockets/baileys`; re-exported `src/core/session.js:1557-1558` |
| `src/core/connection.js:50-57` | `CONNECTION_FAILURE_405=405`; comment WhatsApp `<failure reason="405">`; Baileys doesn't name it; not retry hammering; terminal waits for person |
| `src/core/connection.js:67-79` | `DisconnectReason.loggedOut` `401`; `loggedOut=true`; `terminal=true`; `restartRequired=false`; `reason=logged_out`; only case stored credentials genuinely dead |
| `src/core/connection.js:82-94` | `CONNECTION_FAILURE_405`; `terminal=true`; `loggedOut=false`; `restartRequired=false`; `reason=connection_failure`; `label=refused by WhatsApp (405)`; **credentials untouched**; pairing left alone; try start later |
| `src/core/connection.js:96-105` | `DisconnectReason.forbidden` `403`; terminal; `loggedOut=false`; no reconnect; not logout |
| `src/core/connection.js:107-119` | `DisconnectReason.restartRequired` `515`; recoverable; `restartRequired=true`; login handshake; not failed pairing |
| `src/core/connection.js:121-129` | default recoverable `connection_closed`; `terminal=false`; `loggedOut=false`; `restartRequired=false`; schedule retry |
| `src/core/connection.js:132-166` | `describeCloseError`; safe diagnostics `statusCode`, `payload`, `data`, `cause`, `stack`; no message content; logs not credential clearing |
| `src/core/connection.js:176-217` | `handleConnectionOpen`; separate from disconnect; restarts schedules; restores account; no 405 clearing |
| `AGENTS.md:416-432` | authoritative terminal table; `405` credentials untouched; `401` clears; `403` untouched; `515` recoverable; `440` recoverable; Baileys enum note; bundled version; preserve pairing on 405 |
| `docs/plans/v6/ARCHITECTURE.md:10`, `docs/plans/v6/prompts/01-baileys.md:6`, `docs/plans/v6/QUALITY-GATES.md:13`, `docs/plans/v6/QUALITY-GATES.md:30-32` | Phase 01 no-regression requirements: keep 405 classification, retry/backoff, auth-preservation, `retryable 405 preserves auth`, `auth loss/405 regression`; don't reintroduce patch |
| `src/core/session.js:303-345` | constructor `clearCredentials`, `clearDirectory`, `retryDelaysMs`, `isLinked`, proxy; `clearCredentials` default `store.authClearAll`; comment disconnected 403/405/unlink can unlink; no implicit clear on construction |
| `src/core/session.js:385-431` | snapshot `attempt`, `maxAttempts`, `nextRetryAt`, `canStart`, `canUnlink`, `linked`, `reason`, `detail`, `lastDisconnect`; `canUnlink` false only `LOGGED_OUT` / in-progress / shutdown; comment 403/405 dead credentials; `canUnlink` on terminal no-live-socket |
| `src/core/session.js:450-490` | offline pauses retries, no credential clearing; online resets attempt; `start` after offline; not 405-specific |
| `src/core/session.js:502-549` | `start`, paired session skips pairing, cancels retry, resets attempt, `#open`, no credential clearing; incomplete unlink refusal |
| `src/core/session.js:556-579` | `stop` cancels retry, clears QR, no `authClearAll`; keeps pairing; cancels pending retries; incomplete unlink protection |
| `src/core/session.js:635-722` | `logout` / `#runLogout`; separate explicit unlink; wipe regardless `sock.logout()` failure; `advanceAccountEpoch`; `fence`; `detach`; `sock.logout`; `sock.end`; `#wipeCredentials`; `#finishUnlink`; `clearDirectory`; `auth:unlink-pending` |
| `src/core/session.js:739-752` | `shutdown`; cancels retry; no logged-out wipe; keeps credentials; clears QR; no reconnect |
| `src/core/session.js:758-882` | `#open`; no credential clearing; `createSocket`; `isPaired`; attach listeners; QR/pairing state; proxy; `generation`; `#pairing`; no `version` |
| `src/core/session.js:895-928` | `#onHandshakeRejected`; WebSocket HTTP rejection; synthetic `error.output.statusCode`; `sock.end(error)`; ordinary close; no direct clearing; HTTP `401/407` here are proxy handshake, not WhatsApp `DisconnectReason` `401`; proxy rejected `407`, `403`, `405`, etc routed to `classifyDisconnect` by synthetic status code; app policy preserved |
| `src/core/session.js:917-984` | `#fence`, `#detach`; dispose reaction + event listeners; remove `connection.update` + `creds.update`; stop writes to cleared/next auth state |
| `src/core/session.js:1041-1084` | `#onConnectionUpdate`, `#onQr`, QR + pairing-code paths; `S.WAITING_FOR_QR`; no credential clearing; pairing intent; `requestPairingCode` |
| `src/core/session.js:1086-1130` | `requestPairingCode`, `S.WAITING_FOR_QR`, `pairing_code`, `S.ERROR`, no credential clearing |
| `src/core/session.js:1132-1151` | `#onOpen`, reset attempt, clear QR, `S.CONNECTED`, `handleConnectionOpen`; no credential clearing |
| `src/core/session.js:1153-1204` | `#onClose`, status extraction `lastDisconnect.error.output.statusCode`, socket teardown, `classifyDisconnect`, offline `PAUSED`, logs |
| `src/core/session.js:1206` | `if (verdict.loggedOut) return this.#handleLoggedOut(verdict, closedSocket);` |
| `src/core/session.js:1207-1217` | `verdict.terminal` `S.DISCONNECTED`, **405** `reason=connection_failure`, no `#wipeCredentials`, no `clearDirectory`, no `loggedOut`, no `advanceAccountEpoch`, clear QR + pairing only; includes 403/forbidden; details + code info; no `process.exit` |
| `src/core/session.js:1219-1231` | unpaired pairing attempt closes before scanned; clear QR; `S.DISCONNECTED`; no retry; no credential clearing except QR; pairing attempt `#pairing=false` |
| `src/core/session.js:1233` | recoverable closes `#scheduleRetry(verdict)` |
| `src/core/session.js:1236-1264` | `#handleLoggedOut`; `advanceAccountEpoch`; `fence`; `detach`; `#wipeCredentials(clearAll)`; `#clearQr`; `#cancelRetry`; `#attempt=0`; `#stopJobs`; `#finishUnlink`; `reason=logged_out`; `S.LOGGED_OUT`; failed `#failUnlink` |
| `src/core/session.js:1266-1364` | pending unlink marker; `#incompleteUnlink`; `#unlinkPending`; `#refuseIncompleteUnlink`; `#failUnlink`; `#dropUnlinkMarker`; `#wipeCredentials`; `clearDirectory`; `#finishUnlink`; failed credential wipe `S.ERROR reason=unlink_incomplete`; no `S.LOGGED_OUT` until cleanup done; `S.LOGGED_OUT` not set if `wiped=false`; `clearCredentials` chooses live `clearAll` vs `store.authClearAll`; marker `auth:unlink-pending` `bot_settings` |
| `src/core/session.js:1439-1505` | `#scheduleRetry`, `RETRY_SCHEDULE_MS`, `retryDelaysMs`, `#attempt`, `#retryTimer`, `#nextRetryAt`, `S.RETRY_EXHAUSTED`, `S.RECONNECTING`, `setTimeout`, `#open`, `#cancelRetry`, `#shuttingDown`, `#loggingOut`, `#starting`, no `unref`, no `process.exit`, no credential clearing |
| `src/core/session.js:1507-1513` | `#cancelRetry`, `clearTimeout`, `#nextRetryAt=null` |
| `src/core/session.js:1527-1539` | `#clearQr`, `deleteQrCode`, in-memory QR + pairing code, `qr_cleared`, `pairing_code_cleared`; QR not `baileys_auth` |
| `src/core/session.js:93-128` | `clearAccountScopedState`, unlink account boundary; no panel password / recovery email; called `#finishUnlink`; no call on 405 terminal |
| `src/core/session.js:182-216` | `SESSION_STATES`, `S`, `BUSY_STATES`, `NETWORK_RESUME_STATES`; `LOGGED_OUT`, `DISCONNECTED`, `RETRY_EXHAUSTED`, `RETRY_EXHAUSTED`; `S.PAUSED` |
| `src/config/constants.js:8-19` | `RETRY_DELAY_MS`, `MAX_RETRIES`, `RETRY_SCHEDULE_MS`, formula `5000*(index+1)`, frozen |
| `src/core/events.js:42-127` | `setupEventListeners`, `connection.update`, `creds.update`, `saveCreds`, `onConnectionUpdate`, `onHandshakeRejected`, `unexpected-response`, disposer, `isLive`, `fence`, no retry classification here |
| `src/core/events.js:126-127` | `creds.update` listener calls `saveCreds` |
| `src/bootstrap/core.js:33-115` | `bootstrapCore`, `recoverPendingUnlink`, `sessionStartupPolicy`, startup no resume while unlink pending, `clearQr`, constructs `WhatsAppSession`, `clearCredentials` default, scheduler wiring, `authRead("creds")`; no 405 retry logic; `stopScheduledJobs`, `initializeScheduledJobs`; no socket creation except `session.start` |
| `src/index.js:94-119`, `src/index.js:172-179` | headless `logged_out`, `retry_exhausted`, `disconnected`, `error`, `retry_exhausted`, `surrender`; not credential clearing; process can be restarted by supervisor; panel not called. `disconnected` `405` in headless eventually surrender after terminal; no auth wipe. `surrender` process exit headless, distinct from session retry exhaustion not process exit. `src/core/session.js` itself no `process.exit`. |
| `src/routes/dashboard.api.esm.js:1884-1949`, `src/routes/dashboard.api.esm.js:1951-1995` | session start/reconnect/stop/network routes; `logout` `POST /dashboard/api/bot/logout`, no live socket required; `canUnlink`; `UNLINK_NOT_STARTED`; `session.logout`; no direct `authClearAll`; explicit operator action; comment 403/405 terminal no clearing but unlink can clear |
| `src/routes/dashboard.api.esm.js` | no other 405-specific credential branch; route relies `classifyDisconnect` + `session`. |
| `src/auth/use-database-auth-state.js` | full |

### 4.2 Credential clearing implementation

| File:line | What it implements |
|---|---|
| `src/auth/use-database-auth-state.js:1-15` | `initAuthCreds`, `createAuthStorage`, `fencedError`, `AUTH_STORE_FENCED`, Baileys shape notes |
| `src/auth/use-database-auth-state.js:46-49` | `useDatabaseAuthState`, SQLite default / memory option |
| `src/auth/use-database-auth-state.js:52-89` | `saveCreds` + key helpers; `readData`, `writeData`, `removeData`; `initAuthCreds`; `writeData("creds")`; in-memory `creds`; swallowed read/write helper errors noted; keys `get/set` separate rejects |
| `src/auth/use-database-auth-state.js:91-120` | `fenced`, `fence`, `keys.get`, `keys.set`, `storage.apply`, `collectKeyEntries`, fenced checks; no clear on recoverable close |
| `src/auth/use-database-auth-state.js:124-137` | `saveCreds`, `state.creds`, `writeData("creds")`, fenced no-op, failed save logging |
| `src/auth/use-database-auth-state.js:139-154` | `clearAll`, `fence=true`, `storage.clearAll`, failed wipe rejects, fence stays; no `state.creds=...`; session `#fence` + `#detach` protects memory |
| `src/auth/auth-storage.cjs:1-38` | BufferJSON `serialize`, `deserialize`, `encodeEntry`, null/undefined delete; Baileys Buffer round trip; `baileys_auth` |
| `src/auth/auth-storage.cjs:40-77` | memory backend `clearAll`, atomic `apply`, null delete |
| `src/auth/auth-storage.cjs:79-109` | SQLite `authRead`, `authWrite`, `authRemove`, `authApply`, `clearAll -> authClearAll`, vault sealed payloads |
| `src/auth/auth-storage.cjs:112-117` | backend factory `sqlite`, `memory`; unknown rejects |
| `src/db/store.cjs:2026-2047` | Baileys auth `authRead`, `authWrite`, upsert; vault `seal` / `open`; `baileys_auth` |
| `src/db/store.cjs:2049-2051` | `authRemove`, `DELETE FROM baileys_auth WHERE key=?` |
| `src/db/store.cjs:2053-2060` | `authClearAll`, `BEGIN IMMEDIATE`, `DELETE FROM baileys_auth`, rollback on `SQLITE_FULL` / `SQLITE_BUSY`; pending marker outside transaction |
| `src/db/store.cjs:2062-2075` | `UNLINK_PENDING_KEY=auth:unlink-pending`, `isUnlinkPending`, `markUnlinkPending`, `clearUnlinkPending`, `bot_settings` |
| `src/db/store.cjs:2078-2092` | `authApply`, per-entry null delete / `authWrite`, atomic transaction, rollback; no logs key/payload; Baileys null delete note |
| `src/db/store.cjs:2094-2104` | `hasCredentials`, `isPairedSession`, `isLinkedCreds`, `me.id`, `registered`, `account`; not called for 405 clearing |
| `src/db/store.cjs:302-323` | `advanceAccountEpoch`, `clearWhatsAppDirectory`, account-derived tables, reaction state, group data, roles, LID mapping, moderation; `clearWhatsAppDirectory`, `clearGroupDirectory`, `clearGroupSettings`, `clearUserMetadata`, `clearLidMappings`, `clearAllModerationFlags` |
| `src/db/store.cjs:310-313` | `accountEpoch`, `advanceAccountEpoch`, in-flight account work invalidation |
| `src/db/store.cjs:952-964` | `saveQrCode`, `deleteQrCode`, `qr_codes`; separate QR clearing |
| `src/db/db.cjs:193-195` | `baileys_auth` table, `key`, `value`, no expiry; credentials + session keys |
| `src/db/copy.cjs:6` | `baileys_auth`, `qr_codes` secret tables excluded from backups/copy; not clearing live credentials |
| `src/backup/content.cjs`, `src/backup/create.cjs`, `src/backup/activation.cjs`, `src/backup/restore.cjs`, `src/backup/recovery.cjs`, `src/backup/jobs.cjs` | backup exclusions and account activation; no 405 clearing; `logged_out` included as stopped state in `jobs.cjs`; no logged-out event handling in backup itself; not conflated with Baileys logged-out. `src/backup/activation.cjs` `advanceAccountEpoch`, account reset, `reaction:enabled=false`, schedules, restore; no credential clearing in 405 path. |
| `src/config/vault.cjs`, `src/config/secrets.cjs`, `src/config/paths.cjs`, `src/db/store.cjs` | install-local AES-256-GCM vault for `baileys_auth` + keys; sealed at rest; clearing rows removes sealed data; no patch. Source `src/config/vault.cjs`. |
| `src/utils/storage.cjs`, `src/utils/storage.esm.js`, `src/utils/storage-hub.*` | storage re-exports; `authClearAll`, `advanceAccountEpoch`, `isUnlinkPending`, `markUnlinkPending`, `clearUnlinkPending`, `authRead`, `authWrite`, `authRemove`, `authApply`, QR; `clearAuthState` `src/utils/storage.esm.js:53`. `storage-hub` AI history; `clearAccountScopedState` uses `deleteAllChatHistories`. |
| `src/core/session.js` `#clearQr`, `src/bootstrap/core.js`, `src/db/store.cjs` | QR + pairing code clearing; boot `deleteQrCode`; `#clearQr` also called on `stop`, `#onOpen`, `#onClose`, `#failUnlink`, `#finishUnlink`, shutdown, terminal; `deleteQrCode` removes `qr_codes`; no QR `baileys_auth`. |

### 4.3 Logged-out handling consumers

| File:line | What depends on logged-out / terminal |
|---|---|
| `src/core/session.js:32`, `src/core/session.js:192`, `src/core/session.js:385-431`, `src/core/session.js:1206`, `src/core/session.js:1236-1364`, `src/core/session.js:1557-1558` | session `S.LOGGED_OUT`, `logged_out`, `canStart`, `canUnlink`, `linked`, `terminal`, `S.DISCONNECTED` 405, `S.RETRY_EXHAUSTED`; `DisconnectReason` re-export |
| `src/core/connection.js:68-93`, `src/core/connection.js:121-129` | `loggedOut`, `CONNECTION_FAILURE_405`, `forbidden`, `restartRequired`, `reason`, `label`, `detail`; verdict `terminal`, `loggedOut`, `restartRequired` |
| `src/index.js:172-179` | headless `logged_out`, `retry_exhausted`, `disconnected`, `error`; no reconnect logic itself; `surrender`; `logged_out` tells supervisor restart but credentials were wiped; process exit only headless `surrender`, `session` no `process.exit`. |
| `src/routes/dashboard.api.esm.js:1884-1995` | `sessionState`, `session.start`, `session.reconnect`, `session.stop`, `session.setInternetOnline`, `session.logout`, `canUnlink`, `POST /dashboard/api/bot/logout`, `POST /dashboard/api/bot/session/*`; no implicit logout on 405. |
| `frontend/src/views/ConnectionView.tsx`, `frontend/src/components/ConnectedAccountCard.tsx`, `frontend/src/utils/accountCardState.ts`, `frontend/src/hooks/useSocket.ts`, `android/...` | panel/native consumers render `state`, `reason`, `detail`, `canStart`, `canUnlink`, `linked`, `terminal`, `retry`, QR / pairing; Connection view `unlink`; logged_out rendering; no credential logic in frontend. Source includes `frontend/src/views/ConnectionView.tsx`, `frontend/src/components/ConnectedAccountCard.tsx`, `frontend/src/utils/accountCardState.ts`, `frontend/src/hooks/useSocket.ts`; actual lines not re-audited in Task A. Sibling `docs/plans/v6/evidence/phase-00-B-session-state.md:1-474`. |
| `src/extensions/host.cjs` | `accountReset` accepts `"logged_out"`, `"restore"`, `"unlink"` `src/extensions/host.cjs:415-424`; `clearAccountScopedState` calls `host.accountReset("unlink")` `src/core/session.js:126-127`; no Baileys credential rewrite. |
| `scheduler.cjs`, `src/utils/memory.cjs`, `src/stickers/library.cjs`, `src/db/store.cjs`, `src/utils/recentMessageCache.esm.js`, `src/automation/reactions.js`, `src/commands/gemini.cjs`, `src/db/store.cjs` | account cleanup on logged out/unlink; schedules paused; memory/sticker/AI/reaction/message/cache cleanup; no 405 calls. `clearAccountScopedState` `src/core/session.js:93-128`. |

### 4.4 Tests covering 405 / retry / logged out / credential preservation

**Test runner shape:** `tests/run.mjs` runs every `tests/*.test.mjs`, per-process, injected temp dirs, no network fixture `tests/fixtures/no-external-network.cjs`, `tests/run.mjs:1-101`. `tests/session.test.mjs:1-115` uses fake Baileys sockets, no network/phone/Baileys, injected `clearAll`, `clearDirectory`, `retryDelaysMs`, `isLinked`, `checkConsent`, `paired`, `closedWith`. Suite not runnable here due missing `node_modules`; test source read.

| Test file | Test name / section | Lines | What it checks |
|---|---|---|---|
| `tests/session.test.mjs` | `the retry schedule is 5/10/15/20/25 seconds, staged and linear` | `tests/session.test.mjs:119-134` | `RETRY_SCHEDULE_MS`, `MAX_RETRIES=5`, exact `[5000,10000,15000,20000,25000]`, frozen, each `+5000`, linear not exponential |
| `tests/session.test.mjs` | `an authenticated session reconnects on its own` | `tests/session.test.mjs:291-325` | paired session; recoverable `connectionClosed`; `RECONNECTING`; attempt `1`; first wait ~5s; only one socket; `stop` cancels retry |
| `tests/session.test.mjs` | `…in order, and only one at a time, until it gives up` | `tests/session.test.mjs:327-380` | shrunken ladder; attempts in order; only one retry; eventual `RETRY_EXHAUSTED`; `canStart`; no socket after exhaustion; no `process.exit`; real `[5000,10000,15000,20000,25000]` separately asserted |
| `tests/session.test.mjs` | `a successful open clears the counter` | `tests/session.test.mjs:485-511` | `attempt` reset `0`; next failure attempt `1`; connected again |
| `tests/session.test.mjs` | `a replaced socket cannot reach back` | `tests/session.test.mjs:513-545` | stale close cannot schedule on replaced socket; stale QR ignored; no extra socket |
| `tests/session.test.mjs` | `terminal closes: logged out` | `tests/session.test.mjs:547-576` | `DisconnectReason.loggedOut`; `S.LOGGED_OUT`; `cleared=1`; QR clean; can start; no automatic reconnect; manual start; separate `clearDirectory` called by `#finishUnlink`, not shown in `cleared` check; auth fence tests check `clearDirectory`. |
| `tests/session.test.mjs` | `terminal closes: 405` | `tests/session.test.mjs:578-605` | `CONNECTION_FAILURE_405`; `S.DISCONNECTED`; `cleared=0`; reason `connection_failure`; no automatic reconnect; can start; no retry; **pairing left alone** |
| `tests/session.test.mjs` | `classifying a close` | `tests/session.test.mjs:607-637` | `loggedOut terminal && loggedOut`; `DisconnectReason.loggedOut===401`; `CONNECTION_FAILURE_405===405`; `405 terminal`; **`405 never credential wipe`**; `not logged out`; `403 terminal`; `not logout`; `515 recoverable restart_required`; `connectionClosed`, `connectionLost`, `badSession`, `unavailableService`, `undefined` recoverable; forbidden terminal no logout |
| `tests/session.test.mjs` | `unlinking from the panel` | `tests/session.test.mjs:639-662` | `logout`; `sock.loggedOut=1`; `cleared=1`; `S.LOGGED_OUT`; no live socket; no reconnect; `clearDirectory` account cleanup runs `#finishUnlink` after `authClearAll`; separate auth-fence test checks `clearAll`. |
| `tests/session.test.mjs` | `unlinking works when there is no socket to unlink through` | `tests/session.test.mjs:679-735` | `CONNECTION_FAILURE_405`; no socket; `canUnlink`; `socketClear + storeClear`; `S.LOGGED_OUT`; `clearCredentials`; `clearAll`; no socket case; stopped case; store-level wipe; **403/405 terminal no clear, explicit unlink clears**; `CONNECTION_FAILURE_405` `cleared=0` in `terminal closes: 405`. |
| `tests/session.test.mjs` | `unlink keeps staged account data pending` | `tests/session.test.mjs:664-677` | pending account data not wiped by removing pending marker incorrectly; `#finishUnlink`. |
| `tests/session.test.mjs` | `auth fence closes before clearing credentials and on socket teardown, without affecting reconnect` | `tests/session.test.mjs:994-1065` | fence before `clearAll` + `clearDirectory`; logout + `DisconnectReason.loggedOut`; reconnect not blocked; `#fence`; `#detach`. |
| `tests/session.test.mjs` | `logout closes reaction automation before it waits for the socket` | `tests/session.test.mjs:1301-1332` | reaction intake disposed before `sock.logout`; no reconnect. |
| `tests/session.test.mjs` | `logout advances accountEpoch before its first await` | `tests/session.test.mjs:1333-1348` | epoch advance ordering. |
| `tests/session.test.mjs` | `a logged-out close advances accountEpoch before clearAll` | `tests/session.test.mjs:1349-1369` | `advanceAccountEpoch` before `clearAll`, fence order, no write restore. |
| `tests/session.test.mjs` | `work started after the first epoch advance writes nothing after the wipe` | `tests/session.test.mjs:1370-1468` | in-flight work cannot rewrite cleared auth/account data; `clearAccountScopedState advances the epoch again`. |
| `tests/session.test.mjs` | `a failed credential wipe is not a successful unlink` | `tests/session.test.mjs:1629-1830` | `#wipeCredentials` failure `#failUnlink`; `S.ERROR reason=unlink_incomplete`; no `S.LOGGED_OUT`; pending marker; no `clearDirectory`; retry uses store wipe; `clearCredentials` failure. |
| `tests/session.test.mjs` | `account cleanup failure keeps unlink pending until a successful retry` | `tests/session.test.mjs:1830-1920` | `clearDirectory` failure; `clearUnlinkPending`; pending marker; successful retry; `S.LOGGED_OUT`. |
| `tests/session.test.mjs` | `boot retries account cleanup with already empty credentials` | `tests/session.test.mjs:1920-1974` | `recoverPendingUnlink`; already empty credentials; `clearAll` not needed; retry `clearCredentials`; `retryWipe`. |
| `tests/session.test.mjs` | `concurrent logout calls share one credential wipe` | `tests/session.test.mjs:1974-2004` | concurrent `logout`; one `#wipeCredentials`; `#loggingOut`. |
| `tests/session.test.mjs` | `a logged-out close that cannot delete credentials stays unlink_incomplete` | `tests/session.test.mjs:2004-2038` | `DisconnectReason.loggedOut`; failed `authClearAll`; `S.ERROR reason=unlink_incomplete`; pending marker. |
| `tests/session.test.mjs` | `a marker write failure after a WhatsApp 401 is retried after restart` | `tests/session.test.mjs:2189-2246` | `DisconnectReason.loggedOut`; `markUnlinkPending` failure; restart `recoverPendingUnlink`; failed boot cleanup; retry. `401`, not 405. |
| `tests/session.test.mjs` | `a marker write failure leaves manual unlink unstarted across restart` | `tests/session.test.mjs:2038-2120` | `markUnlinkPending` failure; no `advanceAccountEpoch`, no `fence`, no server logout, no credentials deleted; restart retry; `S.ERROR`. |
| `tests/session.test.mjs` | `marker read failures refuse start and boot recovery without deleting data` | `tests/session.test.mjs:2153-2189` | `isUnlinkPending` read error; refuse start; boot recovery; no `authClearAll`; no delete. |
| `tests/session.test.mjs` | `manual unlink saves intent before epoch advance, fencing and server logout` | `tests/session.test.mjs:2120-2153` | ordering `markUnlinkPending` -> `advanceAccountEpoch` -> fence -> `sock.logout`; marker first; teardown. |
| `tests/session.test.mjs` | `the unlink route returns 503 when manual unlink could not start` | `tests/session.test.mjs:2246-2264`, `src/routes/dashboard.api.esm.js:1969-1995`. | `UNLINK_NOT_STARTED`; `503`; route. Connection route test `tests/connection.test.mjs`. CI not run. |
| `tests/auth-keystore-contract.test.mjs` | `Baileys commit retry` | `tests/auth-keystore-contract.test.mjs:276-321` | transient failure commits; retries; persistent rejects; `addTransactionCapability`; storage transaction; no silent swallow. |
| `tests/auth-keystore-contract.test.mjs` | `clearAll rejects a failed wipe and keeps the fence` | `tests/auth-keystore-contract.test.mjs:570-595` | `SQLITE_FULL`; `fence`; no credentials deleted; no rewrite; `clearAll` rejects. |
| `tests/auth-keystore-contract.test.mjs` | `authClearAll rolls back and leaves rows when the delete aborts` | `tests/auth-keystore-contract.test.mjs:597-627` | `authClearAll` rollback; `baileys_auth` rows preserved on `SQLITE_FULL`; pending marker; successful later clear; `clearUnlinkPending`. |
| `tests/auth-keystore-contract.test.mjs` | `pending Baileys commitWithRetry after fence writes nothing into cleared or next account state` | `tests/auth-keystore-contract.test.mjs:491-568` | `addTransactionCapability`; `maxCommitRetries`; pending key writes; unlink during retry; `fence`; old account not restored; next account safe. |
| `tests/auth-keystore-contract.test.mjs` | `fence() rejects keys.set and keys.get, writes nothing, and makes saveCreds a log-once no-op`; `clearAll rejects a failed wipe and keeps the fence` | `tests/auth-keystore-contract.test.mjs:383-490`, `tests/auth-keystore-contract.test.mjs:570-595`. | fence ordering; `clearAll` rejected wipe keeps fence; `keys.get` / `keys.set` / `saveCreds` blocked; no storage calls. `clearDirectory` ordering is covered in `tests/session.test.mjs`. |
| `tests/bootstrap-unlink.test.mjs` | `bootstrapCore survives pending-unlink read failure without resume`; `...write failure...`; `...wipe failure...` | `tests/bootstrap-unlink.test.mjs:1-68`, test names generated `bootstrapCore survives pending-unlink ${mode} failure without resume` `mode=read/write/wipe` | no socket; no `start`; `S.ERROR`; `reason=unlink_incomplete`; no linked; no unlink clear; pending marker; failed credentials preserved. |
| `tests/connection.test.mjs` | `unlink does not need a live connection` | `tests/connection.test.mjs:186-201` | `POST /dashboard/api/bot/logout` no live socket; `CONNECTION_FAILURE_405`, `403`, comment; `canUnlink`; `S.LOGGED_OUT`; `canStart`; no `canUnlink`. `CONNECTION_FAILURE_405` panel comment. |
| `tests/connection.test.mjs` | `Stop puts it back, and does not take the panel with it`; `starting Levix does not start WhatsApp`; `Start creates exactly one socket, even from three clicks at once` | `tests/connection.test.mjs:110-185`, `tests/connection.test.mjs:143-173` | stop/start no credential clearing; no socket before consent; session states; no panel break. |
| `tests/session-consent.test.mjs` | `start waits before creating a socket or touching credentials` | `tests/session-consent.test.mjs:80-91` | no socket; `credentials untouched`; `clears=0`. |
| `tests/session-consent.test.mjs` | `stop, shutdown, and logout cancel consent polling` | `tests/session-consent.test.mjs:185-195` | consent timer; logout cleanup ordering; no 405. |
| `tests/retry-message-cache.test.mjs` | `session.logout() clears recent messages via clearAccountScopedState` | `tests/retry-message-cache.test.mjs:619-624`. | recent message cache cleared on logout; not Baileys `baileys_auth`, which `authClearAll` clears. Source read; test not run. |
| `tests/persistence.test.mjs` | `baileys auth survives the round trip` | `tests/persistence.test.mjs:40-47`, `tests/persistence.test.mjs:61`, `tests/persistence.test.mjs:105-112`. | Baileys auth Buffer round trip across restart; test not run. Source read; earlier persistence checks `tests/persistence.test.mjs:1-104`. Vault sealing checked separately `tests/storage.test.mjs:296-329`. |
| `tests/storage.test.mjs` | `baileys auth`; `authClearAll` checks | `tests/storage.test.mjs:290-349`, `tests/storage.test.mjs:304`, `tests/storage.test.mjs:319`, `tests/storage.test.mjs:323`, `tests/storage.test.mjs:337`, `tests/storage.test.mjs:349`. | `baileys_auth`, vault sealing, legacy migration, `authClearAll`, `authRead`, `authWrite`, `authRemove`; test not run. |
| `tests/session.test.mjs` + `tests/auth-keystore-contract.test.mjs` + `tests/bootstrap-unlink.test.mjs` + `tests/connection.test.mjs` + `tests/session-consent.test.mjs` | **Phase 01 no-regression selection** | all above | Required tests for 405 no auth wipe; true logged-out; QR + pairing + existing session; reconnect; retry; logout; fence; auth clear; unlink; no patch. BLOCKED no `node_modules`. `docs/plans/v6/prompts/01-baileys.md:8`. |

**Other retry/backoff uses outside session:** `src/utils/recentMessageCache.esm.js` retry cache (not reconnect backoff); Baileys own retry caches `src/config/baileys.config.js`; scheduler retries / jobs not WhatsApp reconnect; `src/core/connection.js` `GROUP_SYNC_TTL_MS`; group sync retry on next connection, not retry ladder; AI retries / `@google/genai`, `aiProviders`, `updateCheck`, `providerUrl`, `fetch`, Gemini `isMissingUploadEndpoint`, etc not Baileys connection backoff. `@whiskeysockets/baileys` `DisconnectReason.connectionReplaced` `440` `AGENTS.md:405-409`, `src/core/connection.js` default recoverable; bounded session ladder applies. `DisconnectReason.restartRequired` `515`. `DisconnectReason.loggedOut` `401`. `CONNECTION_FAILURE_405`.

## 5. Real gate commands

Gate statuses: **PASS**, **FAIL**, **NOT RUN**, **BLOCKED**. `Runnable` values **YES / NO-needs-install / NO-needs-network / NO-needs-device**. Current workstation checked `node_modules` absent, `frontend/node_modules` absent, no network, Node `v24.19.0`, no Android device; no Gradle/Docker run; `Docker` executable present but daemon not checked; `shellcheck` not found; `ANDROID_HOME` unset; cached SDK platforms may exist but staged runtime/NDK not checked. `java`, `zip`, `docker`, `sqlite3` found in some cached/PATH locations; irrelevant without remaining prerequisites. `.node-version` `24.22.2` vs local `v24.19.0`; npm `9.2.0`. `package.json` engines Node `>=24 <25`.

### 5.1 Package scripts (`package.json:6-28`)

| Gate | Exact command | Defined at | What CI job runs it | Runnable here no network no node_modules | Result on this workstation | Reason / evidence |
|---|---|---|---|---|---|---|
| start | `npm start` → `node bin/levix.js` | `package.json:7`; `bin/levix.js`; `package.json` `bin` `package.json:88-90`. | no CI `start`; CI uses checkout + validate. | NO-needs-install | NOT RUN | no node_modules; would boot real app if installed; no network/WhatsApp. |
| dev | `npm run dev` → `nodemon bin/levix.js` | `package.json:8`. | none. | NO-needs-install | NOT RUN | `nodemon` missing; no need. |
| test | `npm test` → `node tests/run.mjs`; tested command `node tests/run.mjs`. | `package.json:9`; `tests/run.mjs:1-101`. | `ci` job `tests`, `.github/workflows/ci.yml:17-30`, `npm test` `.github/workflows/ci.yml:28`; release calls CI `.github/workflows/release.yml:73-76`. | NO-needs-install | **BLOCKED** | Ran `node tests/run.mjs`; exit `1`; first verbatim `Cannot find module 'pino'`; 182 test files. `node_modules` absent. §6. |
| lint | `npm run lint` → `biome lint`. | `package.json:10`. | `ci` `tests`, `.github/workflows/ci.yml:30`. | NO-needs-install | NOT RUN | `biome` missing. Not run due no install; no network. |
| format | `npm run format` → `biome format --write .`. | `package.json:11`. | none. | NO-needs-install | NOT RUN | `biome` missing; would rewrite; audit read-only. |
| check | `npm run check` → `biome check .`. | `package.json:12`. | none in `.github/workflows`; `docs/plans/v6/QUALITY-GATES.md:22` lists `npm run check`, but actual CI runs `npm run lint` `.github/workflows/ci.yml:30`. | NO-needs-install | NOT RUN | `biome` missing. Conflict recorded. |
| check:fix | `npm run check:fix` → `biome check --write .`. | `package.json:13`. | none. | NO-needs-install | NOT RUN | `biome` missing; would rewrite; read-only audit. |
| i18n:build | `npm run i18n:build` → `node scripts/i18n.mjs build`. | `package.json:14`; `scripts/i18n.mjs`. | `i18n:check`, not `i18n:build`, `.github/workflows/ci.yml:31`. | YES | NOT RUN `build`; **PASS** separately `node scripts/i18n.mjs check`. | check output `i18n check passed`, review warnings for `pt-BR`/`es-419`, exit `0`. Build not run because read-only; `i18n:build` would rewrite generated files. |
| i18n:check | `npm run i18n:check` → `node scripts/i18n.mjs check`. | `package.json:15`. | `ci` `tests`, `.github/workflows/ci.yml:31`. | YES | **PASS** | `node scripts/i18n.mjs check`; `i18n check passed`; warnings `review pt-BR/dashboard sha256`, `review pt-BR/gateway`, `review es-419/dashboard`, `review es-419/gateway`, `review pt-BR/bot/ai`, `review es-419/bot/ai`; no install/network. |
| docs:build | `npm run docs:build` → `node scripts/build-ai-docs.mjs build`. | `package.json:16`. | `docs:check`, not `docs:build`, `.github/workflows/ci.yml:32`. | YES | NOT RUN `build`; **PASS** separately `node scripts/build-ai-docs.mjs check`. | no external service; build not run read-only; `docs:build` would rewrite generated file. |
| docs:check | `npm run docs:check` → `node scripts/build-ai-docs.mjs check`. | `package.json:17`. | `ci` `tests`, `.github/workflows/ci.yml:32`. | YES | **PASS** | `Documentation index check: PASS`. |
| brand:assets | `npm run brand:assets` → `node scripts/build-brand-assets.mjs`. | `package.json:18`. | none. | NO-needs-install | NOT RUN | `sharp` dev dependency missing; would rewrite public brand assets; read-only. |
| build | `npm run build` → `npm run build:frontend`. | `package.json:19`. | none under `npm run build`; actual CI `npm run build:frontend` / `npm pack`; `docs/plans/v6/QUALITY-GATES.md:22` lists `npm run build`. | NO-needs-install | NOT RUN | `scripts/build-frontend.mjs:17-35` runs `npm ci`, then `npm install`, if `frontend/node_modules` absent; forbidden here. Conflict recorded. |
| build:frontend | `npm run build:frontend` → `node scripts/build-frontend.mjs`. | `package.json:20`. | `ci` `package` `.github/workflows/ci.yml:51-56`, `sea` `.github/workflows/ci.yml:85-95`, `android` `.github/workflows/ci.yml:137-138`, `release` `.github/workflows/release.yml`, `android/scripts/stage-levix-app.sh:22-25`. | NO-needs-install | NOT RUN | would auto-install `frontend/node_modules`; no network/node_modules; not run. |
| prepack | `prepack` → `npm run build:frontend`. | `package.json:21`. | `package` `npm pack` `.github/workflows/ci.yml:60-67`, `npm run validate:tarball`, `npm pack`; `package` `npm run validate:tarball` `.github/workflows/ci.yml:56`; release `npm publish`. | NO-needs-install | NOT RUN | `npm pack --dry-run --ignore-scripts` **PASS** separate `node tests/package.test.mjs`, not `prepack`. Real `prepack` not run. |
| build:sea | `npm run build:sea` → `node scripts/build-sea.mjs`. | `package.json:22`; `scripts/build-sea.mjs`. | `ci` `sea` `.github/workflows/ci.yml:87`; `release` `binaries` `.github/workflows/release.yml:172`. | NO-needs-install | NOT RUN | `esbuild`, `postject`, `frontend/node_modules`, generated assets; Node pinned `24.22.2`, local `24.19.0`; `scripts/build-sea.mjs:40-60`. |
| validate:tarball | `npm run validate:tarball` → `node scripts/validate-tarball.mjs`. | `package.json:23`; `scripts/validate-tarball.mjs`. | `ci` `package`, `.github/workflows/ci.yml:56`. | NO-needs-install | NOT RUN | `npm pack`, `npm install`, `prepack`, runtime package, registry/cache, `frontend/node_modules`, temp local recovery server. No network/cache. |
| validate:sea | `npm run validate:sea` → `node scripts/validate-sea.mjs`. | `package.json:24`. | `ci` `sea` `.github/workflows/ci.yml:95`; `release` `binaries` `.github/workflows/release.yml:174`. | NO-needs-install | NOT RUN | requires `build/levix[.exe]`, SEA bundle, no network external but artifact + node_modules build prerequisites. |
| validate:docker | `npm run validate:docker` → `bash scripts/validate-docker.sh`. | `package.json:25`; `scripts/validate-docker.sh`. | `ci` `docker` `.github/workflows/ci.yml:98-123`; release separate image `.github/workflows/release.yml`. | NO-needs-install | NOT RUN | Docker executable present but no Docker daemon check/run; image pulls/build `npm ci`, no node_modules inside container without network/cache; Docker daemon required. `scripts/validate-docker.sh:59-66`, `:72-88`. |
| validate:recovery | `npm run validate:recovery` → `node --disable-warning=MODULE_TYPELESS_PACKAGE_JSON scripts/validate-recovery-contract.mjs`. | `package.json:26`. | no CI match in `.github/workflows`; package script only. | NO-needs-install | NOT RUN | requires separate `levix-ui` checkout at `PRODUCTION_REVISION`, installed dependencies, `levix-ui` revision + clean tree; fake SMTP/network sockets but no external network; `scripts/validate-recovery-contract.mjs`. |
| scan:public | `npm run scan:public` → `node scripts/scan-public-artifacts.mjs`. | `package.json:27`. | `ci` `package` npm tarball `.github/workflows/ci.yml:60-67`, `ci` `sea` `.github/workflows/ci.yml:91-92`, `ci` `docker` `.github/workflows/ci.yml:119-123`, `ci` `android` `.github/workflows/ci.yml:203-204`. | YES | **PASS** local `public` scan; artifact scans **BLOCKED** | `node scripts/scan-public-artifacts.mjs public` output `ok public ...`; CI scans `.tgz`, SEA `build`, Docker tar, `levix-app.zip`; needs built artifacts. `scripts/scan-public-artifacts.mjs:1-15`, `scripts/scan-public-artifacts.mjs:782-800`. Separate `node tests/public-artifact-scan.test.mjs` **PASS** `CHECKS 45 0`. |

### 5.2 `package.json` gates not CI + tests runnable offline

| Gate | Command | Defined | CI | Runnable | Result |
|---|---|---|---|---|---|
| Package completeness | `node tests/package.test.mjs`. | `tests/package.test.mjs`. | inside `npm test`. | YES | **PASS** `CHECKS 62 0`; uses `npm pack --dry-run --json --ignore-scripts`, not network `tests/package.test.mjs:15-19`. |
| Public artifact scan tests | `node tests/public-artifact-scan.test.mjs`. | `tests/public-artifact-scan.test.mjs`. | inside `npm test`. | YES | **PASS** `CHECKS 45 0`. |
| Zip tree tests | `node tests/zip-tree.test.mjs`. | `tests/zip-tree.test.mjs`. | inside `npm test`. | YES | **PASS** `CHECKS 139 0`. |
| i18n generated check | `node scripts/i18n.mjs check`. | `scripts/i18n.mjs`. | `npm run i18n:check`. | YES | **PASS** warnings + `i18n check passed`. |
| Docs generated check | `node scripts/build-ai-docs.mjs check`. | `scripts/build-ai-docs.mjs`. | `npm run docs:check`. | YES | **PASS**. |

### 5.3 CI `tests` job (`.github/workflows/ci.yml:17-37`)

| Gate | Exact command | Defined at `.github/workflows/ci.yml` | What CI job runs it | Runnable here? | Result |
|---|---|---|---|---|---|
| Install | `npm ci`. | `:26`. | `tests`. | NO-needs-install unless cached | NOT RUN | no node_modules; no network; forbidden. `package-lock`. |
| Tests | `npm test`. | `:28`. | `tests`. | NO-needs-install | BLOCKED tested `node tests/run.mjs`. | missing `pino`, Baileys, express, ffmpeg-static, etc. |
| Lint | `npm run lint`. | `:30`. | `tests`. | NO-needs-install | NOT RUN | `biome`. |
| i18n | `npm run i18n:check`. | `:31`. | `tests`. | YES tested. | PASS. |
| Docs | `npm run docs:check`. | `:32`. | `tests`. | YES tested. | PASS. |
| Shell scripts | `shellcheck deploy/install.sh scripts/publish-installer.sh scripts/deploy-installer.sh scripts/validate-docker.sh`. | `:36-37`. | `tests`. | NO-needs-install | NOT RUN | `shellcheck` not installed. `bash -n` not run as replacement. |
| `shellcheck` repo rules | CI `shellcheck` shellcheck version from runner. | `.github/workflows/ci.yml`; no repo pin. | `tests`. | NO-needs-install | BLOCKED local. | see above. |

### 5.4 CI `package` job (`.github/workflows/ci.yml:39-67`)

| Gate | Exact command | Defined | CI job | Runnable | Result |
|---|---|---|---|---|---|
| install root + frontend | `npm ci`; `npm --prefix frontend ci`. | `:51-52`. | `package`. | NO-needs-install. | NOT RUN. |
| validate tarball | `npm run validate:tarball`. | `:56`. | `package`. | NO-needs-install. | NOT RUN. |
| scan npm tarball | `set -euo pipefail; out="$RUNNER_TEMP/levix-tarball-scan"; rm -rf "$out"; mkdir -p "$out"; npm pack --pack-destination "$out" > /dev/null; node scripts/scan-public-artifacts.mjs "$out"/*.tgz`. | `:60-67`. | `package`. | NO-needs-install; **scan-only** `node scripts/scan-public-artifacts.mjs <tarball>` YES if tarball exists. | BLOCKED pending `npm pack`. local `public` scan PASS not equivalent. |

### 5.5 CI `sea` job (`.github/workflows/ci.yml:69-96`)

| Gate | Exact command | Defined | CI job `sea` matrix `ubuntu-latest`, `macos-latest`, `windows-latest` | Runnable | Result |
|---|---|---|---|---|---|
| install | `npm ci`; `npm --prefix frontend ci`. | `:85-86`. | `sea`. | NO-needs-install. | NOT RUN. |
| build | `npm run build:sea`. | `:87`. | `sea`. | NO-needs-install. | NOT RUN. |
| scan | `node scripts/scan-public-artifacts.mjs build`. | `:91-92`. | `sea`. | NO-needs-install; built `build`. | NOT RUN. |
| validate | `npm run validate:sea`. | `:95`. | `sea`. | NO-needs-install. | NOT RUN. |

### 5.6 CI `docker` job (`.github/workflows/ci.yml:98-123`)

| Gate | Exact command | Defined | CI job `docker`. | Runnable | Result |
|---|---|---|---|---|---|
| validate + scan + scan image | `set -e; bash scripts/validate-docker.sh; ...`; `docker save levix-validate:local -o "$RUNNER_TEMP/levix-image.tar"; node scripts/scan-public-artifacts.mjs "$RUNNER_TEMP/levix-image.tar"`. | `:106-123`. | `docker`. | NO-needs-install. | NOT RUN. |
| `scripts/validate-docker.sh` exits `2` if Docker missing/daemon unreachable; CI treats `2` as error | `scripts/validate-docker.sh:59-66`, `.github/workflows/ci.yml:110-117`. | `docker`. | NO-needs-device. | NOT RUN. |

### 5.7 Android Gradle (`android/build.gradle.kts`, `android/app/build.gradle.kts`, `android/gradle`, `android/scripts`, `android/settings.gradle.kts`)

| Gate | Exact command | Defined at | CI job | Runnable here no network no node_modules | Result |
|---|---|---|---|---|---|
| `stageLevixApp` | `./gradlew stageLevixApp`; normally triggered `./gradlew ...` via `preBuild`. | `android/app/build.gradle.kts:285-319`, `:349-353`. | `android`; `preBuild`. | NO-needs-install; SDK/Gradle + runtime + staging + `node_modules`/npm cache + frontend cache. | NOT RUN. | `stage-levix-app.sh`. |
| Stage app | `bash android/scripts/stage-levix-app.sh`. | `android/scripts/stage-levix-app.sh`. | `stageLevixApp`. | NO-needs-install. | NOT RUN. | `npm ci`, `npm run build:frontend`, production node_modules; output zip. |
| Unit tests | `cd android && ./gradlew :app:testDebugUnitTest --stacktrace`. | `.github/workflows/ci.yml:176-178`. | `android`. | NO-needs-install; SDK/Gradle + Java 17 + staged runtime/FFmpeg + npm/frontend cache + node_modules. | NOT RUN. | no Gradle run. |
| Debug APKs | `cd android && ./gradlew :app:assembleDebug --stacktrace`. | `.github/workflows/ci.yml:179-181`. | `android`. | NO-needs-install; SDK/NDK + Gradle + Java + runtime + staging. | NOT RUN. | no Android device required for assembly; no run performed. |
| Release APKs + AAB debug key | `cd android && ./gradlew :app:assembleRelease :app:bundleRelease --stacktrace`. | `.github/workflows/ci.yml:182-184`. | `android`. | NO-needs-install; SDK/NDK + Gradle + Java + runtime + staging; signing debug key. | NOT RUN. | no Android device required for assembly; no run performed. |
| Release APKs | `cd android && ./gradlew :app:assembleRelease`. | `.github/workflows/release.yml:253-259`. | `release` `apk`. | NO-needs-install; keystore + SDK + runtime + caches. | NOT RUN. | no secrets. |
| Release APKs + AAB scan etc | Release `.github/workflows/release.yml` CI release `apk`, not AAB; CI `bundleRelease`. | `.github/workflows/release.yml`. | `apk`; `release`. | NO-needs-install; keystore. | NOT RUN. | release has no AAB per `.github/workflows/release.yml` comment `.github/workflows/release.yml:16-18`. |
| `check` / `build` standard Gradle tasks | `cd android && ./gradlew :app:check`; `cd android && ./gradlew :app:build`. | `android/app/build.gradle.kts`; Android Gradle plugin standard tasks; no explicit repo task. | none explicitly; `check` may run unit checks; `build` assembles + checks. | NO-needs-install; SDK + Gradle + runtime + staging. | NOT RUN. | repo CI uses explicit tasks. |
| `ensureDebugKeystore` | `./gradlew ensureDebugKeystore`. | `android/app/build.gradle.kts:324-347`; `preBuild` `:349-353`. | `preBuild`; `assembleRelease` / `bundleRelease` if no custom keystore. | NO-needs-install; `java` keytool required. | NOT RUN. | can create `~/.android/debug.keystore`, so not run in read-only audit. |
| `stageLevixApp` checks | Gradle checks `libnode.so`, `libffmpeg.so`, runtime stamps, FFmpeg `libwebp`, `libwebp_anim`, Node `24.22.x` pinned version from `termux-packages.lock`. | `android/app/build.gradle.kts:23-148`, `android/scripts/fetch-node-android.sh`, `android/scripts/node-runtime.lock`, `android/scripts/termux-packages.lock`. | `android`. | NO-needs-install; staged artifacts. | NOT RUN. | no staged runtime found on checked paths. |
| Fetch runtime + FFmpeg | `bash android/scripts/fetch-node-android.sh`. | `android/scripts/fetch-node-android.sh`; `.github/workflows/ci.yml:174-175`. | `android`. | NO-needs-install. | NOT RUN. | downloads pinned `levix-node-runtime-24.22.1...` `android/scripts/node-runtime.lock`, builds FFmpeg; forbidden. |
| Scan Android zip | `node scripts/scan-public-artifacts.mjs android/app/src/main/assets/levix-app.zip`. | `.github/workflows/ci.yml:203-204`. | `android`. | NO-needs-install; generated zip. | NOT RUN. | currently absent; `.gitignore`. |
| R8 evidence | `set -euo pipefail; mapping=...; test -s; unzip -p ... > android-r8.json; node -e 'JSON.parse(...)'; cat`. | `.github/workflows/ci.yml:185-193`. | `android`. | NO-needs-install; built AAB + `zip`, `unzip`. | NOT RUN. | no Android device; no AAB. `zip` found; `unzip` not checked. |
| Size report | `node scripts/size-report.mjs --lock package-lock.json --baseline ... --json ... android/...`. | `.github/workflows/ci.yml:237-247`. | `android`. | NO-needs-install; built artifacts. | NOT RUN. | `size-report`; no artifact. |
| Android Gradle setup | Java `17`, SDK API `36`, NDK, SDK licenses, `pkg-config`. | `.github/workflows/ci.yml:139-173`. | `android`. | NO-needs-install. | NOT RUN. | no Gradle. |
| Android versions | `compileSdk=36`, `minSdk=29`, `targetSdk=36`, `versionCode=86`, `versionName=5.0.4`, ARM64 `arm64-v8a`, ARMv7 `armeabi-v7a`, Node `24.22.1`, Gradle `8.11.1`, AGP `8.10.1`, Kotlin `2.3.21`. | `android/app/build.gradle.kts:160-211`, `android/app/build.gradle.kts:269-283`, `android/build.gradle.kts`, `android/gradle/wrapper/gradle-wrapper.properties`, `android/scripts/node-runtime.lock`, `android/scripts/termux-packages.lock`. | `android`. | facts only. | CONFIRMED reading; NOT RUN. | no Android device. |

### 5.8 Release workflow (`.github/workflows/release.yml`)

| Gate | Exact command | Defined at | CI job | Runnable | Result |
|---|---|---|---|---|---|
| verify version | `tag="${GITHUB_REF_NAME#v}"; package_version="$(node -p "require('./package.json').version")"; ...; sed -n 's/^ *versionName = "\(.*\)"$/\1/p' android/app/build.gradle.kts`. | `.github/workflows/release.yml:43-69`. | `verify-version`. | YES logic if no Git write/network, but no tag context here. | NOT RUN. | no release. |
| CI called | `uses: ./.github/workflows/ci.yml`. | `.github/workflows/release.yml:73-76`. | `ci`. | NO-needs-install. | NOT RUN. | reuses full CI incl Android + artifacts. |
| npm publish | `npm view "levix-bot@${version}" version --json`; `npm publish --provenance --access public`; prerelease `--tag`. | `.github/workflows/release.yml:91-109`. | `npm`. | NO-needs-install. | NOT RUN. | no owner approval; no `NPM_TOKEN`. |
| Docker image | `docker build-push-action`, `docker/login-action`, `docker save`, scan `docker` + image; `docker-compose`. | `.github/workflows/release.yml:111-144`, `.github/workflows/ci.yml`. | `image`. | NO-needs-install. | NOT RUN. | no Docker daemon + registry approval. |
| Binaries | `npm run build:sea`; `npm run validate:sea`; `mv`; upload `levix-linux-x64`, `levix-macos-arm64`, `levix-windows-x64.exe`. | `.github/workflows/release.yml:146-184`. | `binaries`. | NO-needs-install. | NOT RUN. | matrix. |
| APK | `./gradlew :app:assembleRelease`; `cp ... arm64 ... armv7`. | `.github/workflows/release.yml:184-271`. | `apk`. | NO-needs-install. | NOT RUN. | keystore `LEVIX_KEYSTORE_*`; no secrets. |
| Build installer + checksums | `node scripts/build-release-installer.mjs "$TAG"`; `sha256sum levix-* > SHA256SUMS.txt`; `sha256sum -c`. | `.github/workflows/release.yml:294-315`. | `publish-release`. | **`node scripts/build-release-installer.mjs` YES if no Git network; checksums YES if files** | NOT RUN. | no artifacts. |
| Scan installer + shell | `shellcheck ...`; `bash -n "dist/levix-${{ steps.release.outputs.tag }}-install.sh"`. | `.github/workflows/release.yml:391-395`. | `installer`. | `bash -n` YES if generated; `shellcheck` NO-needs-install. | NOT RUN. | no `shellcheck`. |
| Deploy installer | `bash scripts/deploy-installer.sh ...`. | `.github/workflows/release.yml:397-409`. | `installer`. | NO-needs-network; secrets. | NOT RUN. | no owner approval. |
| `scripts/publish-installer.sh`, `scripts/deploy-installer.sh`, `scripts/build-release-installer.mjs` | see `package` CI + release `installer`; `scripts/publish-installer.sh`, `scripts/deploy-installer.sh`. | `scripts`. | `release`. | varies. | NOT RUN. | no public writes. |

### 5.9 `sync-v201-lock` workflow (`.github/workflows/sync-v201-lock.yml`)

| Gate | Exact command | Defined at | CI job `lockfile`. | Runnable | Result |
|---|---|---|---|---|---|
| verify lock sync | `npm install --package-lock-only --ignore-scripts`; `git diff --exit-code -- package-lock.json`. | `.github/workflows/sync-v201-lock.yml:18-21`. | `lockfile`, `workflow_dispatch`. | NO-needs-network; `npm install --package-lock-only` rewrites `package-lock` before checking diff; cannot run read-only / no network. | NOT RUN. | `--ignore-scripts`; lockfile only; no Baileys patch; `--no-audit` / `--no-fund` not set. **Not run to protect read-only + no network.** |

### 5.10 Supported build matrix / runtime versions

| Area | Supported / pinned | Evidence | Confidence |
|---|---|---|---|
| Node.js | `>=24 <25`, official `24.22.2`, local `v24.19.0`, `.node-version`, no component moves to Node 26. SEA `SEA_NODE_MAJOR=24`, checks pinned patch warning. | `package.json:79-80`, `.node-version:1`, `scripts/build-sea.mjs:40-60`, `AGENTS.md`, `Dockerfile`. | CONFIRMED repo; local version checked. |
| npm / package | npm `9.2.0` local mismatch noted, repo no `packageManager`, lockfile v3; `npm ci`; no network installs run. | `package-lock.json:4`, `package.json`; local `npm --version`. | CONFIRMED local; repo npm version not pinned. |
| Linux / desktop | CI `ubuntu-latest`; release Linux x64; desktop SEA Linux/macOS/Windows; self-hosted Linux/desktop; Docker slim `node:24.22.2`. | `.github/workflows/ci.yml`, `.github/workflows/release.yml`, `Dockerfile`. | CONFIRMED. |
| macOS | SEA `macos-latest`, release `macos-arm64`. | `.github/workflows/ci.yml:69-96`, `.github/workflows/release.yml:146-184`. | CONFIRMED. |
| Windows | SEA `windows-latest`, release `windows-x64`. | `.github/workflows/ci.yml:69-96`, `.github/workflows/release.yml:146-184`, `scripts/build-sea.mjs`. | CONFIRMED. |
| Docker | Node slim `24.22.2`, volume `/data`, replicas `1`, exposed `3001`, user `node`, `LEVIX_DATA_DIR=/data`, no Docker checks run. | `Dockerfile`, `docker-compose.yml`, `scripts/validate-docker.sh`. | CONFIRMED repo; BLOCKED run. |
| Android | API `36`, min `29`, Java `17`, ARM64 + ARMv7, Node `24.22.1`, FFmpeg, embedded Baileys `7.0.2`, `levix-app.zip`, Kotlin + Compose/AndroidX; no real device. | `android`, `package`. | CONFIRMED repo; BLOCKED run. Android embedded Baileys pin source `package.json`, `package-lock`, `android/scripts/stage...`. |
| Android Node version | `levix-node-runtime-24.22.1-android.tar.xz`, `node-runtime.lock`, Termux `nodejs-lts` `24.22.1`, `supportedNodeMajor=24`, pinned `nodejs-lts` version check `24.22.1`, `nodejs-lts` refuses non-Node24. | `android/scripts/node-runtime.lock`, `android/scripts/termux-packages.lock`, `android/app/build.gradle.kts`. | CONFIRMED repo; artifact not checked. |
| Levix version | `5.0.4`, `versionName=5.0.4`, `versionCode=86`, package name `levix-bot`, CLI `levix`. | `package.json`, `android/app/build.gradle.kts`. | CONFIRMED. |
| Baileys | `@whiskeysockets/baileys` exact `7.0.2`, `libsignal` `6.0.1`, Baileys `DisconnectReason`, `Browsers`, `initAuthCreds`, `BufferJSON`, `makeWASocket`, `proto`, `download*`, `delay`. | `package`, source. | CONFIRMED pin; runtime BLOCKED. |

## 6. Test status

**Command:** `node tests/run.mjs` (package `npm test` `package.json:9`; runner `tests/run.mjs`). **Platform:** Linux workstation; Node `v24.19.0`; npm `9.2.0`; commit `009bbd9c508505b73da689b304944e62f15862b5`; date `2026-12-09`; no network; no `node_modules`; no `frontend/node_modules`. **Result:** **BLOCKED**, not PASS. **Exit code:** `1` (`EXIT_CODE=1`; initial harness `Exit code: 1`).

**Test file count.** `ls tests/*.test.mjs | wc -l` output **`182`**. Total matching test files `182` `tests/run.mjs:23-26` reads `tests/*.test.mjs` directory entries ending `.test.mjs`. `node tests/run.mjs` runs all `182` files when no `only` filter `tests/run.mjs:22-38`. Test count printed by incomplete run **not** a verified total checks-only baseline; output `14247 checks · 6 failed · 129 file(s) crashed`, but `129` files crashed due missing dependencies + conditions, so printed `14247 checks`, `6 failed`, `129 file(s) crashed`, `6 failed` are observed output `tests/run.mjs:33-36`, `tests/run.mjs:67-77`, `tests/run.mjs:89-91`, **not** valid full-suite PASS counts.

**Exact first error verbatim.** Command `node tests/run.mjs`; first failing test file `account-profile-panel.test.mjs`; first error block copied verbatim (no output content rewriting; only code fence added):

```text
node:internal/modules/cjs/loader:1517
  const err = new Error(message);
              ^

Error: Cannot find module 'pino'
Require stack:
- /home/abdo/Documents/levix/.claude/worktrees/hopeful-pascal-d0659b/src/utils/logger.cjs
- /home/abdo/Documents/levix/.claude/worktrees/hopeful-pascal-d0659b/src/db/store.cjs
- /home/abdo/Documents/levix/.claude/worktrees/hopeful-pascal-d0659b/package.json
    at Module._resolveFilename (node:internal/modules/cjs/loader:1517:15)
    at wrapResolveFilename (node:internal/modules/cjs/loader:1071:27)
    at defaultResolveImplForCJSLoading (node:internal/modules/cjs/loader:1095:10)
    at resolveForCJSWithHooks (node:internal/modules/cjs/loader:1122:12)
    at Module._load (node:internal/modules/cjs/loader:1294:5)
    at wrapModuleLoad (node:internal/modules/cjs/loader:255:19)
    at Module.require (node:internal/modules/cjs/loader:1617:12)
    at require (node:internal/modules/helpers:153:16)
    at Object.<anonymous> (/home/abdo/Documents/levix/.claude/worktrees/hopeful-pascal-d0659b/src/utils/logger.cjs:3:14)
    at Module._compile (node:internal/modules/cjs/loader:1872:14) {
  code: 'MODULE_NOT_FOUND',
  requireStack: [
    '/home/abdo/Documents/levix/.claude/worktrees/hopeful-pascal-d0659b/src/utils/logger.cjs',
    '/home/abdo/Documents/levix/.claude/worktrees/hopeful-pascal-d0659b/src/db/store.cjs',
    '/home/abdo/Documents/levix/.claude/worktrees/hopeful-pascal-d0659b/package.json'
  ]
}

Node.js v24.19.0
```

**Shell exit output verbatim.** `EXIT_CODE=1`.

**Reason suite BLOCKED.** No `node_modules`, `pino`, `@whiskeysockets/baileys`, `express`, `ffmpeg-static`, etc.; cannot test real code; `node_modules` must remain absent; no `npm install`, `npm ci`, `npx`, network, build, Gradle, Docker. Full output shows other files `ok`, and some `FAILED` output in incomplete run; first error is verbatim above; not all failed checks can be separated from missing-install failures.

**Separately runnable checks that DID run** (no install/network; read-only; Linux; Node `v24.19.0`; commit; date `2026-12-09`):
| Gate | Command | Result | Counts / output |
|---|---|---|---|
| package | `node tests/package.test.mjs` | **PASS** | `CHECKS 62 0`. |
| public artifact scan | `node tests/public-artifact-scan.test.mjs` | **PASS** | `CHECKS 45 0`. |
| zip tree | `node tests/zip-tree.test.mjs` | **PASS** | `CHECKS 139 0`. |
| i18n | `node scripts/i18n.mjs check` | **PASS** | `i18n check passed`; review `sha256` warnings `pt-BR/dashboard`, `pt-BR/gateway`, `es-419/dashboard`, `es-419/gateway`, `pt-BR/bot/ai`, `es-419/bot/ai`. |
| docs | `node scripts/build-ai-docs.mjs check` | **PASS** | `Documentation index check: PASS`. |
| scan public smoke | `node scripts/scan-public-artifacts.mjs public` | **PASS** | `ok public (directory, 17 entries, 335.6 KiB)`. |
| session Baileys probe | `node tests/session.test.mjs`; `node tests/session.test.mjs` output saved. | **BLOCKED** | `Cannot find package '@whiskeysockets/baileys' imported from .../src/core/session.js`; `ERR_MODULE_NOT_FOUND`; exit `1`. `EXIT_CODE=1`. |

**Baileys-specific source tests read but not run:** `tests/session.test.mjs`, `tests/connection.test.mjs`, `tests/session-consent.test.mjs`, `tests/session-startup-policy.test.mjs`, `tests/bootstrap-unlink.test.mjs`, `tests/photo-proxy.test.mjs`, `tests/low-data.test.mjs`, `tests/retry-message-cache.test.mjs`, `tests/auth-keystore-contract.test.mjs`, `tests/persistence.test.mjs`, `tests/storage.test.mjs`, `tests/reaction-*`, `tests/signal-session-inspect.test.mjs`, `tests/baileys-log.test.mjs`, `tests/v49-upgrade.test.mjs`. `tests/baileys-log.test.mjs` does not import Baileys but full suite runner blocked in other files; runnable check not individually claimed.

## 7. Branch and PR state

No network fetch. No PR list from GitHub; **BLOCKED** pending network + owner authorization; `git branch -a` local/remote refs already fetched are read only. `git log`, `git branch`, `git status`, `git ls-files`, `git check-ignore`, `git branch --merged`, `git log origin/main..branch`, `git show`, `git log -S` run read-only. `docs/plans/v6` itself `docs/plans/v6/README.md`.

**Current HEAD.** `009bbd9c508505b73da689b304944e62f15862b5`; current branch `claude/hopeful-pascal-d0659b`; base main `009bbd9` `docs/plans/v6/README.md`; base main full `009bbd9c508505b73da689b304944e62f15862b5`.

**`git log --oneline -15` verbatim at audit start:**

```text
009bbd9 Merge pull request #199 from Abdodiab2005/dependabot/npm_and_yarn/npm-minor-patch-6cb187ef56
7a78031 chore(deps): bump the npm-minor-patch group across 1 directory with 5 updates
e7aba0a Merge pull request #198 from Abdodiab2005/release/5.0.4
79e77df Prepare Levix 5.0.4 with Baileys 7.0.2
f032e2a Merge pull request #196 from Abdodiab2005/release/5.0.3
6fe01b2 chore(release): prepare Levix 5.0.3
252cb45 Merge pull request #194 from Abdodiab2005/ccr-68b77dda-4r0cvr
000f061 Merge pull request #195 from Abdodiab2005/fix/docker-baileys-postinstall-context
dff3f9f fix(docker): include Baileys postinstall script in build context
90f3f52 Patch Baileys' bundled version on npm install; fix audited deps
becb102 Fetch the live WhatsApp Web version to stop 405 closes
c2e467e Merge pull request #193 from Abdodiab2005/release/5.0.2
9a77305 chore(release): prepare Levix 5.0.2
443924f fix(android): enable R8 release code optimization (#192)
ff4a4ea Merge pull request #178 from Abdodiab2005/dependabot/npm_and_yarn/npm-minor-patch-6cb187ef56
```

**`git branch -a` verbatim at audit start:**

```text
* claude/hopeful-pascal-d0659b
+ docs/milestone-data-actions
  feat/v501-autoreply-decisions
  feat/v501-autoreply-scope
  feat/v501-core-screens
  feat/v501-design-contract
  feat/v501-plus-ui
  feat/v501-reaction-editor
  fix/v501-reaction-commands
  fix/v501-thought-signature
  integration/v501
+ main
  release/5.0.1
  release/5.0.2
  release/5.0.3
+ release/5.0.4
  remotes/origin/HEAD -> origin/main
  remotes/origin/dependabot/github_actions/actions-minor-patch-321546ba53
  remotes/origin/dependabot/npm_and_yarn/npm-minor-patch-0eccd7bdb5
  remotes/origin/dependabot/npm_and_yarn/npm-minor-patch-6cb187ef56
  remotes/origin/fix/android-r8-release-optimization
  remotes/origin/main
  remotes/origin/next/5.1.0
  remotes/origin/release/5.0.3
  remotes/origin/release/5.0.4
```

In `git branch -a`, `+` means the branch is checked out in another worktree.

**`git status --short` at audit start verbatim:**

```text
?? docs/plans/v6/
```

**Docs plan tracked state.** `docs/plans/v6/` is **untracked**, not tracked. `git ls-files docs/plans/v6` output empty; `git check-ignore` no output; `git status --short` `?? docs/plans/v6/`. Current report `docs/plans/v6/evidence/phase-00-A-baseline-deps.md`. Existing untracked sibling `docs/plans/v6/evidence/phase-00-B-session-state.md`, `docs/plans/v6/evidence/phase-00-C-reaction-status.md` included in scans. `docs/plans/v6` pack itself untracked. `docs/plans/v6/README.md:1`, `docs/plans/v6/ROADMAP.md:1`, `docs/plans/v6/ARCHITECTURE.md:1`, `docs/plans/v6/QUALITY-GATES.md:1`, `docs/plans/v6/prompts/00-planning.md:1`. No tracked changes at audit start.

### Branches that look like unlanded v5.0.x release or fix work

| Branch | Class | Verification | Confidence |
|---|---|---|---|
| `release/5.0.1` | local `release/5.0.x`; release work | `git branch --merged origin/main` shows merged. No `origin/release/5.0.1`, but merged locally. No commits ahead check run for local `release/5.0.1`; name-pattern match. | CONFIRMED name; merged check `git branch --merged origin/main`. |
| `release/5.0.2` | local `release/5.0.x`; release work | `git branch --merged origin/main` shows merged. | CONFIRMED name + merged check. |
| `release/5.0.3` | local `release/5.0.x`; release work | `git branch --merged origin/main` shows merged; `origin/release/5.0.3` remote merged; `git log origin/main..origin/release/5.0.3` no output. | CONFIRMED. |
| `release/5.0.4` | local + `origin/release/5.0.4` `release/5.0.x`; release work | `git branch --merged origin/main` shows `release/5.0.4` + `origin/release/5.0.4`; `git log origin/main..origin/release/5.0.4` no output; local `release/5.0.4` checked out in another worktree `+`. | CONFIRMED. |
| `origin/release/5.0.3` | remote `release/5.0.x`; release work | `git branch -a`; `git branch -a --merged origin/main`; no output `git log origin/main..origin/release/5.0.3`. | CONFIRMED. |
| `origin/release/5.0.4` | remote `release/5.0.x`; release work | `git branch -a`; `git branch -a --merged origin/main`; no output `git log origin/main..origin/release/5.0.4`. | CONFIRMED. |
| `origin/release/5.0.1` | not listed | no matching `origin/release/5.0.1`. | ALREADY GONE. |
| `origin/release/5.0.2` | not listed | no matching `origin/release/5.0.2`. | ALREADY GONE. |
| `feat/v501-*` | name `v501`, likely v5.0.1 feature work; **not** `v5.0.x` exactly | `feat/v501-autoreply-decisions`, `feat/v501-autoreply-scope`, `feat/v501-core-screens`, `feat/v501-design-contract`, `feat/v501-plus-ui`, `feat/v501-reaction-editor`; `git branch -a --merged origin/main` shows merged. `docs/plans/v5/RELEASE-5.0.1-PLAN.md`. | CONFIRMED name + merged. |
| `fix/v501-*` | name `v501`, likely v5.0.1 fix work | `fix/v501-reaction-commands`, `fix/v501-thought-signature`; merged into origin/main; `docs/plans/v5/RELEASE-5.0.1-PLAN.md`. | CONFIRMED name + merged. |
| `integration/v501` | integration `v501` | merged into origin/main. | CONFIRMED name + merged. |
| `docs/milestone-data-actions` | docs work, not v5.0.x name | merged into origin/main. | name match / merged. |
| `origin/fix/android-r8-release-optimization` | remote fix work | `git branch -a`; `git branch -a --merged origin/main` absent; `git log origin/main..origin/fix/android-r8-release-optimization` lists `326477f fix(android): enable R8 release optimization and retain build evidence`, `a8bbdaf fix(android): avoid ABI split resource shrinking bundle conflict`. | CONFIRMED **unlanded fix work**; not v5.0.x name. |
| `origin/next/5.1.0` | next release `5.1.0`, not v5.0.x | `git branch -a`; `git branch -a --merged origin/main` absent. | name match / not v5.0.x. |
| `fix/docker-baileys-postinstall-context`, `fix/docker-baileys-postinstall-context`, `fix/docker-baileys-postinstall-context` | historical commits | `git log` has `000f061` / `dff3f9f`; not in `git branch -a` list; commit `dff3f9f` name `fix(docker): include Baileys postinstall script in build context`, historical and removed currently. | CONFIRMED history; no branch. |
| `fix/docker-baileys-postinstall-context` | branch check | no matching branch in `git branch -a`. | NOT RUN / ALREADY GONE as branch. |
| `claude/hopeful-pascal-d0659b`, `main`, `origin/main`, `release/*`, `feat/*`, `fix/*` | current / other | full `git branch -a` output above. | CONFIRMED. |

**Pending PRs.** No GitHub PR API / `gh pr list`, no network; only local remote-tracking branches and merge checks. BLOCKED. `docs/plans/v6/prompts/00-planning.md:7` says pending PRs check requires verification. `docs/plans/v6/README.md:1`. Baileys-related historical commits `dff3f9f`, `90f3f52`, `becb102`, `79e77df`, `000f061`, `f032e2a`, `e7aba0a`, `f032e2a`, `f032e2a` in `git log`; current `79e77df` removes patch per read-only `git show`. Not proof PRs unmerged; commits shown in current main log.

## 8. Blocking prerequisites for Phase 01

- **Install:** owner approval + `npm ci` on Node `24.22.2`, offline npm cache or permitted network; verify Baileys `@whiskeysockets/baileys@7.0.2`, lock integrity, official registry provenance, transitive `libsignal`, `protobufjs`, `whatsapp-rust-bridge`, `ws`, `sharp`, no modifications to installed Baileys; separately `npm --prefix frontend ci`; repo + frontend `node_modules`; `esbuild`, `postject`, `biome`, `shellcheck`, Docker/SEA tools as needed.
- **Node/toolchain:** local Node `v24.19.0`, repo `.node-version` `24.22.2`, package `>=24 <25`; local npm `9.2.0`; no repo `packageManager`; install Node `24.22.2` or approved Node 24 patch, align npm per repo policy; no Node 26; no fix performed.
- **Network:** permission to reach npm registry + GitHub upstream releases/migration + registry provenance; verify `docs/plans/v6/prompts/01-baileys.md`, `docs/plans/v6/ARCHITECTURE.md` observed `7.1.0` on `2026-12-06`; no `npm view`, no network calls made. Network also required for real WhatsApp tests + any Docker images / Gradle caches not already cached.
- **Baileys verification:** read installed Baileys `7.0.2` source + types; check bundled WhatsApp Web version path `lib/Defaults`, `lib/Utils/generics`, `lib/Defaults/baileys-version.json`, `package.json`; verify no patch; compare clean `npm ci` checksums + `npm ci --ignore-scripts` checksums; inspect `hasInstallScript`; run `tests/session.test.mjs`, `tests/photo-proxy.test.mjs`, `tests/low-data.test.mjs`, `tests/auth-keystore-contract.test.mjs`, `tests/retry-message-cache.test.mjs`, `tests/reaction-intake.test.mjs`, `tests/reaction-engine.test.mjs`, `tests/signal-session-inspect.test.mjs`, `tests/persistence.test.mjs`, QR + pairing + existing session + retryable 405 preserves auth + true logout + reconnect + logout + PN/LID + inbound/outbound/media + reactions.
- **Real WhatsApp:** owner-authorized dedicated test account, no production credentials, network, actual QR + pairing code + existing session + reconnect + logged-out + retryable `405` + no auth wipe + real sending/receiving/media + logout; real WhatsApp Web version value only from live test, not inferred.
- **Android:** real Android device (ARM64 + ARMv7 if possible), authorized test account, Android SDK API 36, NDK, Java 17, Gradle `8.11.1`, `fetch-node-android.sh`, staged `libnode.so`, `libffmpeg.so`, FFmpeg `libwebp`, `libwebp_anim`, runtime stamps, keystore for release, caches; no Gradle / staging run.
- **Other artifacts:** built npm tarball, SEA `build/levix[.exe]`, Docker daemon + image + `levix-validate:local`, `docker-compose`, generated `levix-app.zip`, `build` outputs, `shellcheck`, `unzip`, built docs/i18n generated files if checking rebuild, no private `levix-plus`.
- **Decisions:** correct stale `CHANGELOG.md:11`, `CHANGELOG.md:10`, `frontend/src/views/plus/plusUiLogic.ts:401` sample `7.0.0`, `docs/plans/v6` name `docs/plans/v5.1` + `v5.1.0`, stale `rc10`, `rc14`, `v4.9.2`, `7.0.0-rc14`, `7.0.0` sample, actual CI vs `QUALITY-GATES` command conflicts, `scripts/patch-baileys-version.mjs`, any historical docs; verify no patch machinery before Phase 01; preserve `CONNECTION_FAILURE_405`, `classifyDisconnect`, `RETRY_SCHEDULE_MS`, no auth wipe on `405`, `loggedOut` wipe, `#wipeCredentials`, `#handleLoggedOut`, `authClearAll`, `fence`, `clearDirectory`, signal log redaction, session safety; no version bumps in Phase 00.

## Metrics (if applicable)

No runtime, size, test, device, or performance measurements were taken; no metric is claimed. Only observed read-only test output counts in §6. `docs/plans/v6/evidence/TEMPLATE.md:15-19`.

## Visual evidence (if applicable)

No screenshots; no UI/runtime changes; no Android/WebView rendering run. `docs/plans/v6/evidence/TEMPLATE.md:21-23`.

## Remaining risks / blockers

- **BLOCKED:** no `node_modules`, no Baileys source/types, no network, no clean install, no installed version/bundled WhatsApp Web version, no upstream `7.1.0` verification, no real WhatsApp account, no authorized test account, no real QR / pairing / reconnect / logout / `405` / media / LID-PN test.
- **BLOCKED:** full `node tests/run.mjs` exit `1`, first `Cannot find module 'pino'`, `182` test files; no full PASS; incomplete printed `14247 checks · 6 failed · 129 file(s) crashed`, `6 failed`, `129 file(s) crashed`, no causal attribution beyond missing install + other observed incomplete output; no tests added.
- **BLOCKED:** no Gradle, no Android SDK/NDK verification, no staged `libnode.so` / `libffmpeg.so`, no `levix-app.zip`, no Android device, no Java build run, no release keystore; no Android instrumentation.
- **BLOCKED:** no Docker daemon check/run, no Docker image, no SEA build, no npm pack/publish artifact, no `shellcheck`, no network, no private `levix-plus`, no separate `levix-ui`.
- **BLOCKED:** `package-lock` `hasInstallScript=true` cannot be resolved to script contents; no proof Baileys itself doesn't install-time mutate; only proof Levix has no patch.
- **CONFIRMED risk:** `CHANGELOG.md:11`, `CHANGELOG.md:10`, `frontend/src/views/plus/plusUiLogic.ts:401`, `frontend/src/views/plus/plusUiLogic.ts` sample `7.0.0`, `docs/plans/v6`, `QUALITY-GATES`, `rc10`, `rc14`, historical docs inconsistencies. `CHANGELOG.md:11` specifically stale.
- **CONFIRMED scope guard:** no Baileys version change recommended; current pin remains `7.0.2` `package.json:47`; plan-pack `7.1.0` observation `docs/plans/v6/ARCHITECTURE.md:8` not verified; no source / package / lock / Android / config changes; only this report created. `docs/plans/v6/evidence/TEMPLATE.md:1`.

## Next phase recommendation (do not start without owner approval)

Phase 01 Baileys verification + clean install + no-patch + compatibility checks + supported build matrix + artifact scans; preserve 405 + auth preservation + retry + logged-out + session safety + log redaction `docs/plans/v6/prompts/01-baileys.md`. No Phase 01 work started.
