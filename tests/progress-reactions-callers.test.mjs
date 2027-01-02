import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { equal, finish, ok, ROOT, require, section, useTempDataDir } from "./harness.mjs";

useTempDataDir("levix-progress-callers");
const settings = require("./src/config/settings.cjs");
const { PHASES } = require("./src/utils/progressReaction.cjs");
const { phaseForCalls } = require("./src/services/aiTools.cjs");
const { geminiProgressOptions } = require("./src/commands/gemini.cjs");
const { timing } = await import("../src/utils/sendBotMessage.esm.js");
timing.sleep = async () => {};
settings.set("bot_min_delay_ms", 0);
settings.set("bot_max_delay_ms", 0);
settings.set("bot_language", "en");

function source(path) {
  return readFileSync(join(ROOT, path), "utf8");
}
function commandFiles(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    return entry.isDirectory() ? commandFiles(path) : entry.name.endsWith(".cjs") ? [path] : [];
  });
}
const expected = {
  "gemini.cjs": ["thinking", "geminiConditional"],
  "group/add.cjs": ["membership"],
  "group/members.cjs": ["membership"],
  "group/setpp.cjs": ["converting"],
  "pack.cjs": ["converting"],
  "prayer.cjs": ["searching"],
  "send.cjs": ["downloading"],
  "shortlink.cjs": ["shortening"],
  "sticker.cjs": ["converting"],
  "stt.cjs": ["transcribing"],
  "toimage.cjs": ["converting"],
  "translate.cjs": ["translating"],
  "tts.cjs": ["speaking"],
  "weather.cjs": ["searching"],
  "restart.cjs": [null],
  "stopbot.cjs": [null],
};
section("C1: every command status has its required phase");
let starts = 0;
const found = new Set();
for (const path of commandFiles(join(ROOT, "src/commands"))) {
  const name = relative(join(ROOT, "src/commands"), path).replaceAll("\\", "/");
  const calls = [...readFileSync(path, "utf8").matchAll(/\bcreateStatus\([\s\S]*?\);/g)];
  if (!calls.length) continue;
  found.add(name);
  starts += calls.length;
  ok(`C1: ${name} is in the caller table`, Object.hasOwn(expected, name));
  equal(`C1: ${name} count`, calls.length, expected[name]?.length);
  for (const [index, match] of calls.entries()) {
    const want = expected[name]?.[index];
    const literal = match[0].match(/\bphase\s*:\s*["']([^"']+)["']/)?.[1];
    if (want === "geminiConditional") {
      ok(
        "C1: gemini chat uses the live setting seam",
        /\.\.\.geminiProgressOptions\(\)/.test(match[0]),
      );
    } else if (want == null) {
      ok(`C1: ${name} stays text`, !/\bphase\s*:/.test(match[0]));
    } else {
      equal(`C1: ${name} site ${index + 1}`, literal, want);
      ok(`C1: ${name} site ${index + 1} is known`, Object.hasOwn(PHASES, literal));
    }
  }
}
equal("C1: total starts", starts, 17);
for (const name of Object.keys(expected)) ok(`C1: ${name} exists`, found.has(name));

section("C2: first known tool phase wins");
equal(
  "C2: first known tool",
  phaseForCalls([{ name: "unknown" }, { name: "calculate" }, { name: "web_search" }]),
  "calculating",
);
equal("C2: unknown tools", phaseForCalls([{ name: "unknown" }]), "thinking");
equal("C2: empty calls", phaseForCalls([]), "thinking");
// TOOLS / TOOL_PHASE coverage is already pinned by P19 in progress-reactions.test.mjs.

section("C3: all four AI updates carry phases");
for (const [file, expression] of [
  ["aiAgent.cjs", "calls"],
  ["aiProviders.cjs", "parsed.calls"],
]) {
  const text = source(`src/services/${file}`);
  const calls = [...text.matchAll(/status\.update\([^;]+\);/g)].map((m) => m[0]);
  equal(`C3: ${file} has two updates`, calls.length, 2);
  ok(
    `C3: ${file} tool phase`,
    calls.some((s) => s.includes(`phase: phaseForCalls(${expression})`)),
  );
  ok(
    `C3: ${file} answer phase`,
    calls.some((s) => /writingAnswer[\s\S]*phase:\s*["']thinking["']/.test(s)),
  );
}

section("C4: dispatcher preserves reply behavior");
const { loadCommands, handleCommand } = await import("../src/handlers/command.handler.js");
await loadCommands();
const group = "120363000000000009@g.us",
  self = "201999999999@s.whatsapp.net",
  other = "201999999998@s.whatsapp.net";
let timestamp = Date.now();
const savedNow = Date.now;
Date.now = () => timestamp;
async function dispatch(fromMe, hide, id) {
  settings.set("reply_hide_progress", hide);
  const sent = [];
  const sock = {
    user: { id: self },
    async sendPresenceUpdate() {},
    async presenceSubscribe() {},
    async groupMetadata(jid) {
      return {
        id: jid,
        subject: "Test",
        announce: false,
        participants: [{ id: self, admin: "superadmin" }, { id: other }],
      };
    },
    async sendMessage(jid, content, options) {
      sent.push({ jid, content, options });
      timestamp += 1000;
      return { key: { remoteJid: jid, id: `sent-${sent.length}`, fromMe: true } };
    },
  };
  const key = { remoteJid: group, id, fromMe, participant: fromMe ? self : other };
  const msg = { key, message: { conversation: "!members" } };
  await handleCommand(sock, msg, "!members");
  return { sent, key };
}
try {
  for (const [fromMe, hide, label] of [
    [false, false, "other"],
    [true, false, "owner"],
    [false, true, "hidden"],
  ]) {
    const { sent, key } = await dispatch(fromMe, hide, `command-${label}`);
    const reactions = sent.filter((s) => s.content.react);
    const texts = sent.filter((s) => typeof s.content.text === "string");
    equal(`C4: ${label} text result count`, texts.length, 1);
    ok(`C4: ${label} result contains members`, texts[0]?.content.text.includes("201999999998"));
    if (hide) {
      equal("C4: hidden sends no reaction", reactions.length, 0);
    } else {
      equal(`C4: ${label} reaction and clear`, reactions.length, 2);
      equal(`C4: ${label} phase`, reactions[0]?.content.react.text, "👥");
      equal(
        `C4: ${label} target`,
        JSON.stringify(reactions[0]?.content.react.key),
        JSON.stringify(key),
      );
      equal(`C4: ${label} uses progress wrapper`, reactions[0]?.options?.progressReaction, true);
      equal(`C4: ${label} clears`, reactions[1]?.content.react.text, "");
      ok(`C4: ${label} clear precedes result`, sent.indexOf(reactions[1]) < sent.indexOf(texts[0]));
    }
    if (fromMe)
      equal(
        "C4: owner result edits trigger",
        JSON.stringify(texts[0]?.content.edit),
        JSON.stringify(key),
      );
    else equal(`C4: ${label} result is a new message`, texts[0]?.content.edit, undefined);
  }
} finally {
  Date.now = savedNow;
  settings.set("reply_hide_progress", false);
}

section("C5: Gemini setting chooses legacy or reaction mode");
settings.set("ai_progress_text", true);
equal("C5: true uses legacy", JSON.stringify(geminiProgressOptions()), "{}");
settings.set("ai_progress_text", false);
equal(
  "C5: false uses thinking",
  JSON.stringify(geminiProgressOptions()),
  JSON.stringify({ phase: "thinking" }),
);

section("C6: Gemini closes status on early exits");
{
  const text = source("src/commands/gemini.cjs");
  const start = text.indexOf('t("bot.ai.gemini.thinking")');
  const tail = text.slice(start);
  // Linear scan instead of one regex: comment lines inside the finally block
  // are dropped first, then the block must open with the guarded cancel.
  const finallyAt = tail.lastIndexOf("} finally {");
  const block = tail
    .slice(finallyAt)
    .split("\n")
    .filter((line) => !line.trim().startsWith("//"))
    .join(" ")
    .replace(/\s+/g, " ");
  ok(
    "C6: unconditional final cleanup",
    finallyAt >= 0 && block.startsWith("} finally { if (!status.closed) await status.cancel();"),
  );
}
finish();
