// The control panel, end to end, against a real database.
//
// Everything up to the pairing boundary: first run, password, session, the
// dashboard API, the recovery paths through the UI. WhatsApp itself is NOT
// exercised here — no socket is opened — so a green run here means "the panel
// works", not "pairing works". Pairing is verified by hand and by
// scripts/validate-sea.mjs starting a real process.

import { equal, finish, httpClient, ok, section, startServer, useTempDataDir } from "./harness.mjs";
import { gatewayAssets, gatewayState } from "./fixtures/gateway-assets.mjs";

const dataDir = useTempDataDir("levix-panel");
const assets = gatewayAssets();
assets.fallback();
const { saveSchedule } = await import("../src/utils/storage.esm.js");
saveSchedule({
  id: "panel-weekly",
  type: "recurring",
  targetJid: "120363@g.us",
  message: "weekly report",
  cronString: "30 18 * * 5",
  status: "active",
  creatorJid: "201000000000@s.whatsapp.net",
  lastRunAt: 123456,
  lastDeliveryStatus: "failed",
  lastError: "offline",
});
const server = await startServer({ dataDir, trust: "", routes: true, assetRoot: assets.root });
const http = httpClient(server.base);

try {
  section("first run: there is nothing to log into yet");

  let res = await http.call("/");
  ok("the root redirects to setup", res.status === 302 && res.headers.get("location") === "/setup");

  res = await http.call("/setup");
  equal("the setup page renders", res.status, 200);
  ok("a local first run is not asked for a code", !(await res.text()).includes("Setup code"));
  assets.react();
  try {
    res = await http.call("/setup");
    const react = gatewayState(await res.text());
    equal("React local first run is setup", react?.page, "setup");
    equal("React local first run needs no code", react?.needsCode, false);
    equal("React local first run has no error", react?.error, null);
  } finally {
    assets.fallback();
  }

  res = await http.call("/dashboard/api/stats");
  equal("the API is locked before there is a password", res.status, 401);
  equal(
    "operational log reads require login",
    (await http.call("/dashboard/api/logs")).status,
    401,
  );
  equal(
    "operational log clearing requires login",
    (await http.call("/dashboard/api/logs", { method: "DELETE" })).status,
    401,
  );

  section("browser origin boundary");

  res = await http.form(
    "/setup",
    { password: "a-good-password", confirm: "different-one" },
    { origin: "null", "sec-fetch-site": "same-origin" },
  );
  equal("Chrome's same-origin Origin:null form reaches validation", res.status, 400);

  res = await http.form(
    "/setup",
    { password: "a-good-password", confirm: "different-one" },
    { origin: "null", "sec-fetch-site": "cross-site" },
  );
  equal("Origin:null from a cross-site navigation is rejected", res.status, 403);

  res = await http.form(
    "/setup",
    { password: "a-good-password", confirm: "different-one" },
    { origin: server.base },
  );
  equal("an exact same-origin Origin header reaches validation", res.status, 400);

  res = await http.form(
    "/setup",
    { password: "a-good-password", confirm: "different-one" },
    { origin: "https://example.invalid", "sec-fetch-site": "cross-site" },
  );
  equal("a foreign browser origin is rejected", res.status, 403);

  section("password validation");

  res = await http.form("/setup", { password: "short", confirm: "short" });
  equal("a short password is refused", res.status, 400);

  res = await http.form("/setup", { password: "a-good-password", confirm: "different-one" });
  equal("a mismatched confirmation is refused", res.status, 400);

  res = await http.form("/setup", { password: "a-good-password", confirm: "a-good-password" });
  equal("a good password is accepted and signs us in", res.status, 303);

  res = await http.call("/setup");
  ok("setup closes once claimed", res.status === 302 && res.headers.get("location") === "/");

  section("signed in");

  res = await http.call("/dashboard/api/stats");
  const { stats, success } = await res.json();
  ok("stats answer", res.status === 200 && success);
  ok("counters are numbers", typeof stats.totalGroups === "number");
  ok("every command is loaded", stats.commandCount > 30);
  ok("the data directory is reported", typeof stats.dataDir === "string");

  section("operational log read and persistent clear API");
  const logFs = await import("node:fs");
  const logPath = await import("node:path");
  const combinedLog = logPath.join(dataDir, "logs", "combined.log");
  const errorLog = logPath.join(dataDir, "logs", "error.log");
  const otherLog = logPath.join(dataDir, "logs", "keep.log");
  logFs.appendFileSync(
    combinedLog,
    `${JSON.stringify({ time: Date.now(), level: 40, msg: "route log marker" })}\n`,
  );
  logFs.writeFileSync(errorLog, "old error marker\n");
  logFs.writeFileSync(otherLog, "unrelated diagnostic");
  res = await http.call("/dashboard/api/logs");
  equal("authenticated log read exists", res.status, 200);
  equal("log response is not cached", res.headers.get("cache-control"), "no-store");
  ok(
    "real stored log reaches the dashboard",
    (await res.json()).logs.some(
      (entry) => entry.msg === "route log marker" && entry.level === "warn",
    ),
  );
  res = await http.call("/dashboard/api/logs", {
    method: "DELETE",
    headers: { origin: "https://foreign.invalid", "sec-fetch-site": "cross-site" },
  });
  equal("foreign origin cannot clear authenticated logs", res.status, 403);
  ok(
    "rejected clear preserves entries",
    logFs.readFileSync(combinedLog, "utf8").includes("route log marker"),
  );
  res = await http.call("/dashboard/api/logs", { method: "DELETE" });
  equal("authenticated clear succeeds", res.status, 200);
  equal("combined log is cleared on disk", logFs.statSync(combinedLog).size, 0);
  equal("error log is cleared on disk", logFs.statSync(errorLog).size, 0);
  equal(
    "unrelated log file stays intact",
    logFs.readFileSync(otherLog, "utf8"),
    "unrelated diagnostic",
  );
  equal(
    "refresh cannot restore cleared logs",
    (await (await http.call("/dashboard/api/logs")).json()).logs.length,
    0,
  );
  logFs.appendFileSync(
    combinedLog,
    `${JSON.stringify({ time: Date.now(), level: 30, msg: "fresh after clear" })}\n`,
  );
  equal(
    "later log entries remain visible",
    (await (await http.call("/dashboard/api/logs")).json()).logs[0]?.msg,
    "fresh after clear",
  );

  const { commands } = await (await http.call("/dashboard/api/commands")).json();
  ok("the command catalog is served", commands.length > 30);

  const { settings } = await (await http.call("/dashboard/api/settings")).json();
  ok("settings are listed", settings.length > 10);
  ok("the removed REST API key is gone", !settings.some((s) => s.key === "secret_api_key"));
  ok(
    "the port is marked restart-required",
    settings.some((s) => s.key === "port" && s.restart === true),
  );
  ok("no setting still claims to come from .env", !settings.some((s) => s.source === "env"));

  res = await http.json(
    "/dashboard/api/settings",
    { key: "gemini_model", value: "gemini-x" },
    "PATCH",
  );
  equal("a setting can be changed", res.status, 200);

  section("model discovery API");

  res = await http.json("/dashboard/api/ai/models", { provider: "openai" });
  const openaiModels = await res.json();
  equal("openai models without a key still answers", res.status, 200);
  ok("openai discovery without a key is not live", openaiModels.live === false);
  ok("openai discovery without a key asks for a key", openaiModels.requiresApiKey === true);
  ok("openai seed models are returned as recommendations", openaiModels.models.length > 0);
  ok(
    "seed models are not labelled live",
    openaiModels.models.every((m) => m.live !== true && m.isRecommendedSeed),
  );

  res = await http.json("/dashboard/api/ai/models", { provider: "anthropic" });
  const anthropicModels = await res.json();
  ok("anthropic discovery without a key is not live", anthropicModels.live === false);
  ok("anthropic seed models exist", anthropicModels.models.length > 0);

  res = await http.json("/dashboard/api/ai/models", { provider: "gemini" });
  const geminiModels = await res.json();
  ok("gemini discovery without a key is not live", geminiModels.live === false);
  ok("gemini seed models exist", geminiModels.models.length > 0);
  ok(
    "gemini seeds exclude embeddings and live models",
    geminiModels.models.every((m) => !/embed|live|vector|native-audio/i.test(m.id)),
  );

  res = await http.json(
    "/dashboard/api/settings",
    { key: "ai_provider", value: "openai" },
    "PATCH",
  );
  equal("provider can switch to openai", res.status, 200);
  res = await http.json(
    "/dashboard/api/settings",
    { key: "openai_model", value: "gpt-6-astra" },
    "PATCH",
  );
  equal("switching to GPT-6 Astra succeeds", res.status, 200);

  res = await http.json(
    "/dashboard/api/settings",
    { key: "ai_vision_enabled", value: true },
    "PATCH",
  );
  equal("vision can be enabled on GPT-6 Astra", res.status, 200);
  let described = (await res.json()).settings;
  equal(
    "GPT-6 Astra allows vision",
    described.find((s) => s.key === "ai_vision_enabled")?.value,
    true,
  );

  res = await http.json("/dashboard/api/settings", { key: "ai_stt_enabled", value: true }, "PATCH");
  equal("STT toggle request is accepted", res.status, 200);
  described = (await res.json()).settings;
  equal(
    "GPT-6 Astra rejects enabling STT",
    described.find((s) => s.key === "ai_stt_enabled")?.value,
    false,
  );

  const schedulePayload = await (await http.call("/dashboard/api/schedules")).json();
  ok("schedules are listed", schedulePayload.success);
  equal("schedule times name their timezone", schedulePayload.timezone, "Africa/Cairo");
  equal(
    "recurring schedules are human-readable",
    schedulePayload.schedules[0].when,
    "Every Friday at 18:30 (Africa/Cairo)",
  );
  equal("delivery failures reach the panel", schedulePayload.schedules[0].lastError, "offline");
  ok(
    "Arabic when is returned for the panel",
    String(schedulePayload.schedules[0].whenAr || "").includes("الجمعة"),
  );
  equal(
    "an unnamed group schedule reports nameSource none",
    schedulePayload.schedules[0].targetNameSource,
    "none",
  );
  equal(
    "the legacy Group label stays on that schedule",
    schedulePayload.schedules[0].targetLabel,
    "Group",
  );

  res = await http.json("/dashboard/api/schedules", {
    targetJid: "201555555555@s.whatsapp.net",
    message: "morning",
    type: "recurring",
    recurrence: { kind: "daily", time: "09:00" },
    targetName: "Mona Hassan",
  });
  equal("a structured recurrence is accepted", res.status, 200);
  const created = await res.json();
  equal("cronString is persisted from the recurrence", created.schedule.cronString, "0 9 * * *");
  equal("when is English", created.schedule.when, "Daily at 09:00 (Africa/Cairo)");
  equal("whenAr is Arabic", created.schedule.whenAr, "يومياً الساعة 09:00 (Africa/Cairo)");
  equal("picked name is stored as savedName", created.schedule.savedName, "Mona Hassan");
  equal("a saved name reports nameSource saved", created.schedule.targetNameSource, "saved");
  equal("phone is shown", created.schedule.phone, "+201555555555");
  ok("no LID in the label", !String(created.schedule.targetLabel).includes("@"));

  res = await http.json("/dashboard/api/schedules", {
    targetJid: "201666666666@s.whatsapp.net",
    message: "nope",
    type: "recurring",
    recurrence: { kind: "weekly", time: "09:00", weekdays: [] },
  });
  equal("empty weekdays are rejected before the cap", res.status, 400);

  res = await http.json("/dashboard/api/schedules", {
    targetJid: "201666666666@s.whatsapp.net",
    message: "compat",
    type: "recurring",
    cronString: "0 8 * * 1",
  });
  equal("raw cronString remains accepted for old callers", res.status, 200);
  const compat = await res.json();
  equal("compat cronString is persisted", compat.schedule.cronString, "0 8 * * 1");

  res = await http.call("/dashboard/api/schedules/missing/retry", { method: "POST" });
  equal("retry requires a live WhatsApp connection", res.status, 409);

  section("a scheduled message can carry one file");

  const recipients = await (await http.call("/dashboard/api/recipients")).json();
  const mona = recipients.recipients.find((r) => r.phone === "+201555555555");
  equal(
    "a contact is offered by its phone JID, digits only",
    mona?.id,
    "201555555555@s.whatsapp.net",
  );
  equal("that contact reports nameSource saved", mona?.nameSource, "saved");
  ok(
    "no recipient id carries the '+' of the phone label",
    recipients.recipients.every((r) => !String(r.id).startsWith("+")),
  );

  // The three-job cap is full; make room.
  res = await http.call(`/dashboard/api/schedules/${compat.schedule.id}`, { method: "DELETE" });
  equal("a schedule is deleted to make room", res.status, 200);

  const { existsSync, readdirSync } = await import("node:fs");
  const { join } = await import("node:path");
  const scheduleMediaDir = join(dataDir, "media", "schedules");
  const mediaFiles = () => (existsSync(scheduleMediaDir) ? readdirSync(scheduleMediaDir) : []);
  const voiceForm = (fields) => {
    const form = new FormData();
    for (const [key, value] of Object.entries(fields)) form.set(key, value);
    form.set("file", new Blob([Buffer.from("ID3 fake mp3")], { type: "audio/mpeg" }), "note.mp3");
    return form;
  };

  res = await http.call("/dashboard/api/schedules", {
    method: "POST",
    body: voiceForm({
      targetJid: "201777777777@s.whatsapp.net",
      type: "recurring",
      recurrence: JSON.stringify({ kind: "weekly", time: "09:00", weekdays: [] }),
    }),
  });
  equal("an invalid job with a file is refused", res.status, 400);
  equal("and leaves no orphaned file behind", mediaFiles().length, 0);

  res = await http.call("/dashboard/api/schedules", {
    method: "POST",
    body: voiceForm({
      targetJid: "+201777777777@s.whatsapp.net",
      message: "listen to this",
      type: "recurring",
      recurrence: JSON.stringify({ kind: "daily", time: "10:00" }),
    }),
  });
  equal("a job with a file is accepted as multipart", res.status, 200);
  const withMedia = (await res.json()).schedule;
  equal("the '+' never reaches the stored JID", withMedia.targetJid, "201777777777@s.whatsapp.net");
  equal("an mp3 is delivered as audio", withMedia.media?.kind, "audio");
  equal("the file name is kept", withMedia.media?.fileName, "note.mp3");
  ok("the bytes are stored under the job id", mediaFiles().includes(withMedia.id));

  res = await http.call(`/dashboard/api/schedules/${withMedia.id}`, { method: "DELETE" });
  equal("the job with a file is deleted", res.status, 200);
  ok("its file goes with it", !mediaFiles().includes(withMedia.id));

  section("status schedules");

  const status = (fields, file) => {
    const form = new FormData();
    const all = {
      targetJid: "status@broadcast",
      type: "recurring",
      recurrence: JSON.stringify({ kind: "daily", time: "10:00" }),
      audience: JSON.stringify({ mode: "all" }),
      ...fields,
    };
    for (const [key, value] of Object.entries(all)) form.set(key, value);
    if (file) form.set("file", new Blob([file.bytes], { type: file.type }), file.name);
    return http.call("/dashboard/api/schedules", { method: "POST", body: form });
  };
  const png = {
    bytes: Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
      "base64",
    ),
    type: "image/png",
    name: "dot.png",
  };
  const mp3 = { bytes: Buffer.from("ID3 fake mp3"), type: "audio/mpeg", name: "note.mp3" };
  const refusedAs = async (label, response, code) => {
    equal(label, response.status, 400);
    equal(`${label}: reason`, (await response.json()).error, code);
  };

  await refusedAs(
    "a status without a file",
    await status({ message: "x" }),
    "STATUS_MEDIA_REQUIRED",
  );
  await refusedAs(
    "an empty audience",
    await status({ audience: JSON.stringify({ mode: "only", jids: [] }) }, png),
    "STATUS_AUDIENCE_EMPTY",
  );
  await refusedAs(
    "a broken audience",
    await status({ audience: "{" }, png),
    "STATUS_AUDIENCE_INVALID",
  );
  await refusedAs("voice with text", await status({ message: "x" }, mp3), "STATUS_VOICE_TEXT");
  res = await status({}, mp3);
  equal("a file that cannot be converted", res.status, 400);
  ok("is refused with the reason", (await res.json()).error.startsWith("STATUS_MEDIA_"));
  equal("no refused upload leaves a file", mediaFiles().length, 0);

  res = await status(
    { audience: JSON.stringify({ mode: "except", jids: ["201777777777@s.whatsapp.net"] }) },
    png,
  );
  equal("an image status is saved", res.status, 200);
  const posted = (await res.json()).schedule;
  equal("shown as status", posted.targetKind, "status");
  equal("with the mode", posted.audience.mode, "except");
  equal("and a count", posted.audience.count, 1);
  ok("without the audience numbers", !JSON.stringify(posted).includes("201777777777"));
  equal("stored as JPEG", posted.media.mimeType, "image/jpeg");
  ok("under the job id", mediaFiles().includes(posted.id));
  await http.call(`/dashboard/api/schedules/${posted.id}`, { method: "DELETE" });

  res = await http.call("/dashboard/api/status/contacts");
  equal("contacts need a connection", res.status, 409);

  section("changing the panel password");

  res = await http.json("/dashboard/api/security/password", {
    current: "wrong",
    next: "another-good-one",
  });
  equal("the wrong current password is refused", res.status, 401);

  res = await http.json("/dashboard/api/security/password", {
    current: "a-good-password",
    next: "tiny",
  });
  equal("a short new password is refused", res.status, 400);

  res = await http.json("/dashboard/api/security/password", {
    current: "a-good-password",
    next: "another-good-one",
  });
  equal("the password changes", res.status, 200);

  section("sessions");

  equal("logout succeeds", (await http.call("/logout", { method: "POST" })).status, 303);
  equal("the API is locked again", (await http.call("/dashboard/api/stats")).status, 401);

  equal(
    "the old password no longer works",
    (await http.form("/login", { password: "a-good-password" })).status,
    401,
  );
  equal(
    "the new password does",
    (await http.form("/login", { password: "another-good-one" })).status,
    303,
  );
  equal("the QR page is reachable", (await http.call("/qr")).status, 200);

  section("guessing is throttled");

  for (let i = 0; i < 6; i += 1) await http.form("/login", { password: "nope" });
  equal(
    "the right password is refused once the limit is hit",
    (await http.form("/login", { password: "another-good-one" })).status,
    429,
  );

  section("everything else");

  equal("an unknown path is a JSON 404", (await http.call("/nothing-here")).status, 404);
} finally {
  server.stop();
}

finish();
