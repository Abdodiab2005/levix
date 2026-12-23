// Boots the real control panel — app.cjs, the real routes, the real database —
// and prints the URL it is listening on. Everything WhatsApp is left out: no
// socket, no pairing, no network. That boundary is deliberate and the tests
// that use this say so.
//
// Used as a child process because app.cjs is a singleton: one process can only
// ever hold one trust-proxy configuration, and the setup boundary has to be
// tested under several.
//
//   node tests/fixtures/server.mjs --data <dir> [--trust 1] [--host 0.0.0.0] [--routes]

import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("../..", import.meta.url));
const require = createRequire(`${ROOT}/package.json`);

function arg(name, fallback = null) {
  const index = process.argv.indexOf(`--${name}`);
  return index !== -1 && process.argv[index + 1] ? process.argv[index + 1] : fallback;
}
const has = (name) => process.argv.includes(`--${name}`);

const dataDir = arg("data");
if (!dataDir) {
  console.error("--data is required");
  process.exit(1);
}
process.env.LEVIX_DATA_DIR = dataDir;

// Written before app.cjs is loaded: it reads the proxy and bind settings once,
// at import. The default bind matches the socket the fixture listens on below.
const fixtureSettings = require(`${ROOT}/src/config/settings.cjs`);
const trust = arg("trust");
if (trust !== null) fixtureSettings.set("trust_proxy", trust);
fixtureSettings.set("bind_address", arg("host", "127.0.0.1"));
const assetRoot = arg("asset-root");
if (assetRoot) require(`${ROOT}/src/config/paths.cjs`).setAssetRoot(assetRoot);

const { app, server, dashboardJson, requireLoginApi, noStore, installFinalHandlers } =
  require(`${ROOT}/app.cjs`);

if (has("routes")) {
  const dashboardApi = (await import(`${ROOT}/src/routes/dashboard.api.esm.js`)).default;
  const stickerApi = await import(`${ROOT}/src/routes/stickers.api.esm.js`);
  const reactionsApi = await import(`${ROOT}/src/routes/reactions.api.esm.js`);
  const { loadCommands } = await import(`${ROOT}/src/handlers/command.handler.js`);
  await loadCommands();
  app.use(
    "/dashboard/api",
    requireLoginApi,
    noStore,
    stickerApi.jsonUnlessStickerUpload(dashboardJson),
    stickerApi.default,
    reactionsApi.default,
    dashboardApi,
  );
}

installFinalHandlers();

const host = arg("host", "127.0.0.1");
server.listen(0, host, () => {
  // What Express ended up trusting — a test needs this to check that a real
  // reverse-proxy deployment still resolves req.ip correctly.
  console.log(`TRUSTPROXY ${JSON.stringify(app.get("trust proxy") ?? null)}`);
  // The setup code is per process and printed on the server's console in
  // production; a test that claims the panel through this fixture needs it.
  console.log(`SETUPCODE ${require(`${ROOT}/src/config/secrets.cjs`).getSetupCode()}`);
  // A wildcard bind is reachable on loopback; report the address to connect to.
  const connect = host === "0.0.0.0" || host === "::" ? "127.0.0.1" : host;
  // The parent waits for this line.
  console.log(`LISTENING ${connect}:${server.address().port}`);
});

process.on("SIGTERM", () => process.exit(0));
