// Simple time formatter (inline replacement for deleted formatTime module)
function formatTime12Hour(time24) {
  const [hours, minutes] = time24.split(":");
  const hour = parseInt(hours);
  const ampm = hour >= 12 ? "PM" : "AM";
  const hour12 = hour % 12 || 12;
  return `${hour12}:${minutes} ${ampm}`;
}

const axios = require("axios");
const logger = require("../utils/logger.cjs");
const settings = require("../config/settings.cjs");
const { t } = require("../utils/i18n.cjs");
const { createStatus } = require("../utils/statusMessage.cjs");

// The one HTTP GET the command performs. Exposed so tests can stub the network.
const http = {
  get: (url, options) => axios.get(url, options),
};

// A hung upstream must not pin the command's promise and its status message
// forever (security audit F-b4bd385789). AlAdhan answers in well under a
// second; ten seconds is already generous.
const PRAYER_TIMEOUT_MS = 10_000;

// AlAdhan's path date is DD-MM-YYYY. Parts are taken in `timeZone` so the
// day is the local day, including just after midnight.
function prayerDate(now, timeZone) {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone,
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
  }).formatToParts(now);
  const value = (type) => parts.find((part) => part.type === type).value;
  return `${value("day")}-${value("month")}-${value("year")}`;
}

function buildPrayerUrl(city, { now = new Date(), timeZone = settings.get("bot_timezone") } = {}) {
  const url = new URL(`https://api.aladhan.com/v1/timingsByCity/${prayerDate(now, timeZone)}`);
  url.searchParams.set("city", city);
  url.searchParams.set("country", "EG");
  url.searchParams.set("state", "Egypt");
  url.searchParams.set("method", "5");
  url.searchParams.set("shafaq", "general");
  url.searchParams.set("tune", "5");
  url.searchParams.set("timezonestring", timeZone);
  url.searchParams.set("calendarMethod", "UAQ");
  return url.toString();
}

module.exports = {
  name: "prayer",
  chat: "all", // This command can be used anywhere
  // The city is asked for in English whatever language you speak, so it says
  // nothing about which language to answer in (see utils/i18n.cjs).
  neutralArgs: true,

  async execute(sock, msg, args) {
    // 2. Check if the user provided a city name
    if (!args || args.length === 0) {
      return await sock.sendMessage(msg.key.remoteJid, {
        text: t("bot.tools.prayer.needCity"),
      });
    }

    // 3. Join the arguments to form the city name (in case it's multi-word like "New York")
    const city = args.join(" ");

    // 4. Today's date in the bot timezone, with the city encoded as a query value.
    const API_URL = buildPrayerUrl(city);

    const status = await createStatus(sock, msg.key.remoteJid, t("bot.tools.prayer.fetching"), {
      replyTo: msg,
      phase: "searching",
    });
    try {
      // 5. We will make the API call using axios. The timeout keeps a hung
      // upstream from pinning the promise (and the status message) forever:
      // a slow or silent api.aladhan.com must land in the catch below
      // (security audit F-b4bd385789).
      const response = await http.get(API_URL, { timeout: PRAYER_TIMEOUT_MS });
      // 6. We will parse the prayer timings from the response data
      const timings = response.data.data.timings;

      // 7. We will format the reply message
      const reply =
        t("bot.tools.prayer.header", { city }) +
        `${t("bot.tools.prayer.fajr")}: ${formatTime12Hour(timings.Fajr)}\n` +
        `${t("bot.tools.prayer.sunrise")}: ${formatTime12Hour(timings.Sunrise)}\n` +
        `${t("bot.tools.prayer.dhuhr")}: ${formatTime12Hour(timings.Dhuhr)}\n` +
        `${t("bot.tools.prayer.asr")}: ${formatTime12Hour(timings.Asr)}\n` +
        `${t("bot.tools.prayer.maghrib")}: ${formatTime12Hour(timings.Maghrib)}\n` +
        `${t("bot.tools.prayer.isha")}: ${formatTime12Hour(timings.Isha)}`;

      // 8. Rewrite the progress line into the times.
      await status.finish(reply);
    } catch (error) {
      logger.error(error.message, "[Error] in Prayer API:");
      // 9. Handle errors, like city not found or API failure
      await status.finish(t("bot.tools.prayer.cityNotFound", { city }));
    }
  },

  // Pure helper and the HTTP seam, kept for tests.
  http,
  buildPrayerUrl,
};
