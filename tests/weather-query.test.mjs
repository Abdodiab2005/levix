// !weather builds its upstream URL from an attacker-controlled city name.
// The query string must survive injection attempts untouched (security audit
// F-47795121cf).

import { equal, finish, ok, require, section, useTempDataDir } from "./harness.mjs";

useTempDataDir("levix-weather-query");

const settings = require("./src/config/settings.cjs");
settings.set("bot_language", "en");

const weather = require("./src/commands/weather.cjs");

section("the city cannot reshape the query string (F-47795121cf)");

{
  const url = weather.weatherApiUrl("Cairo &appid=stolen#x", "real-key");
  const parsed = new URL(url);
  equal("the injected appid stays a query value", parsed.searchParams.get("q"), "Cairo &appid=stolen#x");
  equal("the real appid is not overridden", parsed.searchParams.get("appid"), "real-key");
  equal("appid appears exactly once", parsed.searchParams.getAll("appid").length, 1);
  equal("units survives", parsed.searchParams.get("units"), "metric");
  ok("no fragment was injected", !url.includes("#"));
}

{
  const url = weather.weatherApiUrl("New York", "key with + and &");
  const parsed = new URL(url);
  equal("an ordinary city round-trips", parsed.searchParams.get("q"), "New York");
  equal("a special-character key round-trips", parsed.searchParams.get("appid"), "key with + and &");
}

finish();