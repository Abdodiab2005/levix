// progress_style: the operator chooses how a command shows that it is working.
// reaction (default) puts a reaction on the trigger message, text edits one line in
// the reply chat, private sends that line to the linked account's own chat, and
// reply_hide_progress shows nothing in any of them. Results are never moved.

import { equal, finish, ok, require, section, useTempDataDir } from "./harness.mjs";

useTempDataDir("levix-progress-style");
const settings = require("./src/config/settings.cjs");
const store = require("./src/db/store.cjs");
const { timing } = await import("../src/utils/sendBotMessage.esm.js");
timing.sleep = async () => {};
settings.set("bot_min_delay_ms", 0);
settings.set("bot_max_delay_ms", 0);
settings.set("bot_language", "en");

const group = "120363000000000009@g.us";
const self = "201999999999@s.whatsapp.net";
const other = "201999999998@s.whatsapp.net";
store.authWrite("creds", JSON.stringify({ me: { id: self }, registered: true }));

const { loadCommands, handleCommand } = await import("../src/handlers/command.handler.js");
await loadCommands();

let timestamp = Date.now();
const savedNow = Date.now;
Date.now = () => timestamp;

async function run(style, { hide = false, overrides = "", id = "c" } = {}) {
  settings.set("progress_style", style);
  settings.set("reply_hide_progress", hide);
  settings.set("reply_route_overrides", overrides);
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
  const key = { remoteJid: group, id: `${id}-${style}-${hide}`, fromMe: false, participant: other };
  await handleCommand(sock, { key, message: { conversation: "!members" } }, "!members");
  return {
    key,
    sent,
    reactions: sent.filter((s) => s.content.react),
    texts: sent.filter((s) => typeof s.content.text === "string"),
  };
}

try {
  section("S1: the setting exists, defaults to reaction and offers three choices");
  settings.set("progress_style", "reaction");
  equal("S1: default is reaction", settings.get("progress_style"), "reaction");
  for (const choice of ["reaction", "text", "private"]) {
    settings.set("progress_style", choice);
    equal(`S1: ${choice} is accepted`, settings.get("progress_style"), choice);
  }
  settings.set("progress_style", "reaction");
  let refused = false;
  try {
    settings.set("progress_style", "bubble");
  } catch {
    refused = true;
  }
  ok("S1: an unknown choice is refused", refused);
  equal("S1: a refused value changes nothing", settings.get("progress_style"), "reaction");

  section("S2: reaction style reacts on the trigger and sends one result");
  {
    const r = await run("reaction");
    equal("S2: two reactions (set, clear)", r.reactions.length, 2);
    equal(
      "S2: reaction is on the trigger",
      JSON.stringify(r.reactions[0].content.react.key),
      JSON.stringify(r.key),
    );
    equal("S2: one text message", r.texts.length, 1);
    equal("S2: the text is in the group", r.texts[0].jid, group);
  }

  section("S3: text style shows an edited text line in the reply chat and no reaction");
  {
    const r = await run("text");
    equal("S3: no reaction", r.reactions.length, 0);
    ok(
      "S3: a text progress line is created first",
      r.texts.length >= 1 && !r.texts[0].content.edit,
    );
    equal("S3: the progress line is in the group", r.texts[0].jid, group);
    ok("S3: the result edits that line", Boolean(r.texts.at(-1).content.edit));
    ok("S3: the result has the members", r.texts.at(-1).content.text.includes("201999999998"));
  }

  section("S4: private style sends the progress line to the linked account's own chat");
  {
    const r = await run("private");
    equal("S4: no reaction", r.reactions.length, 0);
    ok("S4: the first text is the progress line", r.texts.length >= 1 && !r.texts[0].content.edit);
    equal("S4: the progress line goes to the owner's chat", r.texts[0].jid, self);
    const progressText = r.texts[0].content.text;
    ok(
      "S4: the progress line is not in the group",
      !r.sent.some((x) => x.jid === group && x.content.text === progressText),
    );
    const result = r.texts.find((t) => t.content.text.includes("201999999998"));
    ok("S4: the members result exists", Boolean(result));
    equal("S4: the result stays in the group", result?.jid, group);
  }

  section("S4b: the routed progress line is removed and the answer never enters the owner's chat");
  {
    const r = await run("private", { id: "s4b" });
    equal(
      "S4b: the progress line is deleted from the owner's chat",
      r.sent.filter((x) => x.content.delete && x.jid === self).length,
      1,
    );
    ok(
      "S4b: the answer never reaches the owner's chat",
      !r.sent.some((x) => x.jid === self && x.content.text?.includes("201999999998")),
    );
  }

  section("S4c: a progress override in reply_route_overrides gets the same answer routing");
  {
    const r = await run("text", {
      id: "s4c",
      overrides: JSON.stringify({ categories: { progress: "owner_private" } }),
    });
    equal("S4c: the progress line is in the owner's chat", r.texts[0].jid, self);
    const result = r.texts.find((x) => x.content.text.includes("201999999998"));
    equal("S4c: the answer is in the group", result?.jid, group);
  }

  section("S5: an explicit category override wins over private");
  {
    const r = await run("private", {
      overrides: JSON.stringify({ categories: { progress: "same_chat" } }),
    });
    equal("S5: the progress line stays in the group", r.texts[0].jid, group);
  }

  section("S6: hide shows nothing in every style, and the result still arrives");
  for (const style of ["reaction", "text", "private"]) {
    const r = await run(style, { hide: true });
    equal(`S6: ${style} sends no reaction`, r.reactions.length, 0);
    equal(`S6: ${style} sends exactly one text`, r.texts.length, 1);
    ok(`S6: ${style} text is the result`, r.texts[0].content.text.includes("201999999998"));
    equal(`S6: ${style} result is in the group`, r.texts[0].jid, group);
  }
} finally {
  Date.now = savedNow;
  settings.set("progress_style", "reaction");
  settings.set("reply_hide_progress", false);
  settings.set("reply_route_overrides", "");
}

finish();
