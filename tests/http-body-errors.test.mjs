// A request body the client got wrong is the client's error. The body parsers
// run before the login and origin checks, so these must not reach the
// size-capped error log: anyone could fill it and rotate real failures out.

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { equal, finish, ok, section, startServer, useTempDataDir } from "./harness.mjs";

const dataDir = useTempDataDir("levix-body-errors");
const errorLog = join(dataDir, "logs", "error.log");
const logged = () => (existsSync(errorLog) ? readFileSync(errorLog, "utf8") : "");

section("invalid JSON from a stranger");
const server = await startServer({ dataDir, routes: true });
try {
  const before = logged();
  for (const path of ["/login", "/setup", "/reset/confirm", `/${"x".repeat(2000)}`]) {
    const response = await fetch(`${server.base}${path}`, {
      method: "POST",
      headers: { "content-type": "application/json", "sec-fetch-site": "same-origin" },
      body: "{not json",
    });
    equal(`${path.slice(0, 30)}: 400`, response.status, 400);
    equal(
      `${path.slice(0, 30)}: says what was wrong`,
      (await response.json()).error,
      "Invalid request body",
    );
  }
  const api = await fetch(`${server.base}/dashboard/api/settings`, {
    method: "POST",
    headers: { "content-type": "application/json", "sec-fetch-site": "same-origin" },
    body: "{not json",
  });
  equal("the dashboard API refuses a stranger before reading the body", api.status, 401);
  await new Promise((resolve) => setTimeout(resolve, 300));
  equal("the error log did not grow", logged(), before);
  ok("the long path is nowhere in the error log", !logged().includes("x".repeat(200)));
} finally {
  server.stop();
}

finish();
