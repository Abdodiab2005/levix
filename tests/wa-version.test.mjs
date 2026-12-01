// The WhatsApp Web version a socket announces.
//
// A pinned version goes stale and WhatsApp closes the socket with 405, the
// close classifyDisconnect() treats as terminal. src/core/waVersion.js reads
// the live version instead. These checks pin its cache, its fallbacks and its
// use of the proxy's dispatcher. No network: the fetch is injected.

import { equal, finish, ok, section } from "./harness.mjs";

const { resetWaVersionCache, resolveWaVersion } = await import("../src/core/waVersion.js");

const HOUR_MS = 60 * 60 * 1000;
const logger = { info() {}, warn() {} };
const join = (version) => version.join(".");

function fakeFetch(...answers) {
  const calls = [];
  const fetchVersion = async (options) => {
    calls.push(options);
    return answers[Math.min(calls.length, answers.length) - 1];
  };
  return { calls, fetchVersion };
}

section("a fetched version is used and reused for an hour");

{
  resetWaVersionCache();
  let clock = 0;
  const now = () => clock;
  const { calls, fetchVersion } = fakeFetch(
    { version: [2, 3000, 100], isLatest: true },
    { version: [2, 3000, 200], isLatest: true },
  );
  const options = { logger, fetchVersion, now };

  equal("first open uses the fetched version", join(await resolveWaVersion(options)), "2.3000.100");
  ok("the fetch carries a timeout signal", calls[0].signal instanceof AbortSignal);
  equal("a direct connection passes no dispatcher", "dispatcher" in calls[0], false);

  clock = HOUR_MS - 1;
  equal("a retry inside the hour reuses it", join(await resolveWaVersion(options)), "2.3000.100");
  equal("without fetching again", calls.length, 1);

  clock = HOUR_MS;
  equal("after an hour it fetches again", join(await resolveWaVersion(options)), "2.3000.200");
}

section("a failed fetch falls back without caching the failure");

{
  resetWaVersionCache();
  let clock = 0;
  const now = () => clock;
  const { fetchVersion } = fakeFetch(
    { version: [2, 3000, 100], isLatest: true },
    { version: [2, 3000, 1], isLatest: false, error: new Error("offline") },
  );
  await resolveWaVersion({ logger, fetchVersion, now });
  clock = HOUR_MS;
  equal(
    "a failure after a success reuses the last fetched version",
    join(await resolveWaVersion({ logger, fetchVersion, now })),
    "2.3000.100",
  );
}

{
  resetWaVersionCache();
  const warnings = [];
  const { calls, fetchVersion } = fakeFetch(
    { version: [2, 3000, 1], isLatest: false, error: new Error("offline") },
    { version: [2, 3000, 100], isLatest: true },
  );
  const options = { logger: { info() {}, warn: (line) => warnings.push(line) }, fetchVersion };

  equal(
    "with nothing fetched, Baileys' default is used",
    join(await resolveWaVersion(options)),
    "2.3000.1",
  );
  ok("and the warning names the cause", warnings[0]?.includes("offline"), warnings[0]);
  equal("the next open tries again", join(await resolveWaVersion(options)), "2.3000.100");
  equal("two fetches in total", calls.length, 2);
}

section("with a proxy, the request takes the proxy's dispatcher");

{
  resetWaVersionCache();
  const dispatcher = { proxy: true };
  const { calls, fetchVersion } = fakeFetch({ version: [2, 3000, 100], isLatest: true });
  await resolveWaVersion({ logger, dispatcher, fetchVersion });
  equal("the dispatcher reaches the fetch", calls[0].dispatcher, dispatcher);
}

finish();
