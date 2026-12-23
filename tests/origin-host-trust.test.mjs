// A DNS-rebinding page makes the victim's browser send its own domain in BOTH
// the Host and the Origin header, and the pair matches itself — so the Origin
// check used to pass and the page could mutate the panel (security audit
// F-b003d71ab9). Host only vouches for a same-Host Origin when it names the
// loopback interface or an operator-configured domain.

import { request } from "node:http";
import { equal, finish, require, section, startServer, useTempDataDir } from "./harness.mjs";

const dataDir = useTempDataDir("levix-origin-host-trust");
const { isAllowedOrigin } = require("./app.cjs");
const settings = require("./src/config/settings.cjs");

section("a DNS-rebinding Host/Origin pair does not vouch for itself");

equal(
  "the rebinding pair is rejected",
  isAllowedOrigin("http://rebound.example:3001", "rebound.example:3001"),
  false,
);
equal(
  "the rebinding pair without a port is rejected",
  isAllowedOrigin("http://rebound.example", "rebound.example"),
  false,
);
equal(
  "an https rebinding pair is rejected",
  isAllowedOrigin("https://rebound.example", "rebound.example"),
  false,
);
equal(
  "a name that merely looks loopback is rejected",
  isAllowedOrigin("http://localhost.evil.test:3001", "localhost.evil.test:3001"),
  false,
);

section("a loopback Host still vouches for its own Origin");

equal("localhost pair allowed", isAllowedOrigin("http://localhost:3001", "localhost:3001"), true);
equal("127.0.0.1 pair allowed", isAllowedOrigin("http://127.0.0.1:3001", "127.0.0.1:3001"), true);
equal("[::1] pair allowed", isAllowedOrigin("http://[::1]:3001", "[::1]:3001"), true);
equal(
  "no Origin means no browser to protect",
  isAllowedOrigin(undefined, "anything.example"),
  true,
);
equal(
  "a mismatched Origin never matches the Host",
  isAllowedOrigin("http://evil.test:3001", "localhost:3001"),
  false,
);

section("an operator-configured host vouches for its own Origin");

settings.set("public_domain", "bot.example.com");
equal(
  "public_domain https pair allowed",
  isAllowedOrigin("https://bot.example.com", "bot.example.com"),
  true,
);
equal(
  "public_domain http pair allowed",
  isAllowedOrigin("http://bot.example.com", "bot.example.com"),
  true,
);
equal(
  "public_domain does not vouch for another host",
  isAllowedOrigin("https://other.example", "other.example"),
  false,
);
settings.set("public_domain", "");

settings.set("dashboard_origin", "https://dash.example.com");
equal(
  "dashboard_origin is allowed from any Host",
  isAllowedOrigin("https://dash.example.com", "panel.internal:3001"),
  true,
);
equal(
  "the dashboard_origin host vouches for its own Origin",
  isAllowedOrigin("https://dash.example.com", "dash.example.com"),
  true,
);
settings.set("dashboard_origin", "");

section("the mutation gate rejects the rebinding request end to end");

const server = await startServer({ dataDir, trust: "", routes: true });
try {
  const port = new URL(server.base).port;

  function rawPost(path, headers) {
    return new Promise((resolve, reject) => {
      const req = request({ hostname: "127.0.0.1", port, path, method: "POST", headers }, (res) => {
        res.resume();
        resolve(res.statusCode);
      });
      req.on("error", reject);
      req.end();
    });
  }

  const rebindingHost = `rebound.example:${port}`;
  equal(
    "a rebinding Host+Origin mutation is rejected",
    await rawPost("/logout", { host: rebindingHost, origin: `http://${rebindingHost}` }),
    403,
  );
  equal(
    "same-origin metadata still passes the gate (Fetch-Metadata checks kept intact)",
    await rawPost("/logout", {
      host: rebindingHost,
      origin: `http://${rebindingHost}`,
      "sec-fetch-site": "same-origin",
    }),
    303,
  );
  equal(
    "a loopback Host+Origin mutation is accepted",
    await rawPost("/logout", { host: `127.0.0.1:${port}`, origin: server.base }),
    303,
  );
} finally {
  server.stop();
}

finish();
