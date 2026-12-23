// A same-host reverse proxy with trust_proxy unset relays remote traffic that
// looks direct-local: loopback TCP peer, loopback Host, no forwarding header.
// The first-run setup-code gate and the login throttle's "local" exemption
// must fail closed when the panel listens beyond loopback, or a stranger
// reaches the port before the operator claims it (security audit
// F-ca565c1cd5, F-5b37a82fff, X-151d930868, X-87a40c6623).

import { equal, finish, httpClient, ok, require, section, startServer, useTempDataDir } from "./harness.mjs";

useTempDataDir("levix-setup-code-fail-closed");
const throttle = require("./src/panel/login-throttle.cjs");

function fakeReq({ exposed, remote = "127.0.0.1", host = "127.0.0.1:3001" }) {
  return {
    headers: { host },
    socket: { remoteAddress: remote },
    app: {
      get: (name) => {
        if (name === "trust proxy") return false;
        if (name === "levix panel exposed") return exposed;
        return undefined;
      },
    },
  };
}

section("a loopback-only install keeps its local exemption");

throttle.resetForTest();
const stranger = fakeReq({ exposed: false, remote: "203.0.113.7" });
for (let i = 0; i < throttle.SHARED_ATTEMPTS; i += 1) throttle.recordFailure(stranger);
ok("a stranger's failures saturate the shared budget", throttle.blockedFor(stranger) > 0);
equal(
  "the machine itself is still not blocked by the shared budget",
  throttle.blockedFor(fakeReq({ exposed: false })),
  0,
);

section("an exposed install fails closed: loopback strangers keep the shared budget");

throttle.resetForTest();
const exposedStranger = fakeReq({ exposed: true, remote: "203.0.113.8" });
for (let i = 0; i < throttle.SHARED_ATTEMPTS; i += 1) throttle.recordFailure(exposedStranger);
ok(
  "a loopback-looking request on an exposed panel is blocked by the shared budget",
  throttle.blockedFor(fakeReq({ exposed: true })) > 0,
);

section("the first-run setup gate fails closed on an exposed panel");

const exposed = await startServer({ dataDir: useTempDataDir("levix-setup-exposed"), trust: "", host: "0.0.0.0" });
try {
  ok("the fixture printed its setup code", Boolean(exposed.setupCode));
  const http = httpClient(exposed.base);
  let res = await http.form("/setup", { password: "a-good-password", confirm: "a-good-password" });
  equal("a loopback first run without the code is rejected", res.status, 401);
  res = await http.form("/setup", {
    password: "a-good-password",
    confirm: "a-good-password",
    code: exposed.setupCode,
  });
  equal("the printed code claims the exposed panel", res.status, 303);
} finally {
  exposed.stop();
}

section("a loopback-only install still claims without a code");

const loopback = await startServer({ dataDir: useTempDataDir("levix-setup-loopback"), trust: "" });
try {
  const http = httpClient(loopback.base);
  const res = await http.form("/setup", { password: "a-good-password", confirm: "a-good-password" });
  equal("the documented code-free local claim still works", res.status, 303);
} finally {
  loopback.stop();
}

finish();
