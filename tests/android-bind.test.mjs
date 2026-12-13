import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { androidPanelSocketPath, panelUrl, resolveBindAddress } from "../src/bootstrap/panel.js";
import { equal, finish, ok } from "./harness.mjs";

const require = createRequire(import.meta.url);
const previous = process.env.LEVIX_ANDROID;
const settings = require("../src/config/settings.cjs");

settings.set("bind_address", "");

process.env.LEVIX_ANDROID = "1";
equal(
  "empty bind is every interface on desktop and unused on Android TCP",
  resolveBindAddress(),
  "0.0.0.0",
);
equal(
  "Android panel URL uses 127.0.0.1, not localhost",
  panelUrl({ port: 3001 }),
  "http://127.0.0.1:3001",
);
ok(
  "Android panel listens on panel.sock",
  androidPanelSocketPath().replaceAll("\\", "/").endsWith("/panel.sock"),
);

settings.set("bind_address", "0.0.0.0");
equal("an explicit bind still wins on Android", resolveBindAddress(), "0.0.0.0");

settings.set("bind_address", "");
if (previous === undefined) delete process.env.LEVIX_ANDROID;
else process.env.LEVIX_ANDROID = previous;

equal("without the Android marker, empty bind is every interface", resolveBindAddress(), "0.0.0.0");

const indexSrc = readFileSync(new URL("../src/index.js", import.meta.url), "utf8");
ok(
  "Android panel bind failure keeps the process up",
  /Panel failed/.test(indexSrc) && /LEVIX_ANDROID === "1"[\s\S]{0,400}Levix ready/.test(indexSrc),
);
ok("desktop panel bind failure still exits", /process\.exit\(1\)/.test(indexSrc));
const terminalQr = indexSrc.slice(indexSrc.indexOf("function attachTerminalQr()"));
ok(
  "Android never prints the pairing QR into stdout, which its host log copies",
  /^function attachTerminalQr\(\) \{[\s\S]{0,300}LEVIX_ANDROID === "1"\) return;[\s\S]{0,200}qrcodeTerminal\.generate/.test(
    terminalQr,
  ),
);

const panelSrc = readFileSync(new URL("../src/bootstrap/panel.js", import.meta.url), "utf8");
ok("Android listen uses the unix socket path", /server\.listen\(androidSock/.test(panelSrc));

const androidMain = readFileSync(
  new URL(
    "../android/app/src/main/java/net/leviro/levix/MainActivity.kt",
    import.meta.url,
  ),
  "utf8",
);
ok("the exported Android launcher cannot start the host through extras", !/EXTRA_AUTOSTART/.test(androidMain));
ok("the exported Android launcher cannot stop the host through extras", !/EXTRA_STOP/.test(androidMain));

const androidBridge = readFileSync(
  new URL(
    "../android/app/src/main/java/net/leviro/levix/PanelBridge.kt",
    import.meta.url,
  ),
  "utf8",
);
const androidHttp = readFileSync(
  new URL(
    "../android/app/src/main/java/net/leviro/levix/PanelHttp.kt",
    import.meta.url,
  ),
  "utf8",
);
ok("the Android JavaScript bridge enforces the loopback URL policy natively", /isLoopback\(url\)/.test(androidBridge));
ok("Android panel redirects are rechecked before the unix-socket request", /isLoopback\(currentUrl\)/.test(androidHttp));

// Any app can send QUICKBOOT_POWERON to the exported receiver. A refused
// foreground start must be caught, or the broadcast crashes the bot's process.
const bootReceiver = readFileSync(
  new URL("../android/app/src/main/java/net/leviro/levix/BootReceiver.kt", import.meta.url),
  "utf8",
);
ok("the boot receiver catches a refused foreground start",
  /try\s*\{\s*LevixHostService\.start\(context\)\s*\}\s*catch\s*\(error:\s*IllegalStateException\)/.test(bootReceiver));

finish();
