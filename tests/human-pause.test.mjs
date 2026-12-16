// Tests for persistent per-chat human takeover pause (auto-pause, !stop, !resume).
import { createRequire } from "node:module";
import { equal, finish, ok, section, useTempDataDir } from "./harness.mjs";

useTempDataDir("levix-human-pause");

const require = createRequire(import.meta.url);
const store = require("../src/db/store.cjs");
const humanPause = require("../src/services/humanPause.cjs");
const stopCmd = require("../src/commands/stop.cjs");
const resumeCmd = require("../src/commands/resume.cjs");
const { withLang } = require("../src/utils/i18n.cjs");

const chatId = "201000000001@s.whatsapp.net";

section("timed auto-pause and expiry");
equal("unpaused chat starts false", humanPause.isChatPaused(chatId), false);
humanPause.pauseChat(chatId, 10);
equal("timed pause marks chat paused", humanPause.isChatPaused(chatId), true);
ok(
  "timed pause stores future epoch",
  humanPause.getChatPause(chatId).paused_until > Date.now(),
);

// Expired timed pause lazily clears itself
store.setChatPause(chatId, Date.now() - 1000, "expired");
equal("expired timed pause returns false", humanPause.isChatPaused(chatId), false);
equal("expired row lazily deleted", humanPause.getChatPause(chatId), null);

section("indefinite !stop pause is not downgraded by timed auto-pause");
humanPause.pauseChat(chatId, 0, "manual stop");
equal("indefinite pause is active", humanPause.isChatPaused(chatId), true);
equal(
  "indefinite pause uses INDEFINITE_PAUSE sentinel",
  humanPause.getChatPause(chatId).paused_until,
  store.INDEFINITE_PAUSE,
);

humanPause.pauseChat(chatId, 15);
equal(
  "timed auto-pause does not overwrite indefinite !stop",
  humanPause.getChatPause(chatId).paused_until,
  store.INDEFINITE_PAUSE,
);

humanPause.unpauseChat(chatId);
equal("unpauseChat clears indefinite pause", humanPause.isChatPaused(chatId), false);

section("!stop and !resume commands require fromMe and send localized confirmation");
const sent = [];
const fakeSock = {
  async sendMessage(jid, content) {
    sent.push({ jid, text: content.text });
  },
};

// Non-owner / non-fromMe is ignored
await withLang("en", () =>
  stopCmd.execute(fakeSock, { key: { remoteJid: chatId, fromMe: false } }),
);
equal("!stop ignores non-fromMe message", humanPause.isChatPaused(chatId), false);
equal("!stop sends nothing on non-fromMe", sent.length, 0);

// Owner fromMe pauses indefinitely and replies
await withLang("en", () =>
  stopCmd.execute(fakeSock, { key: { remoteJid: chatId, fromMe: true } }),
);
equal("!stop pauses chat indefinitely", humanPause.getChatPause(chatId)?.paused_until, store.INDEFINITE_PAUSE);
equal("!stop sent 1 reply", sent.length, 1);
ok("!stop English reply mentions !resume", sent[0].text.includes("!resume"));

// !resume clears pause and replies
await withLang("en", () =>
  resumeCmd.execute(fakeSock, { key: { remoteJid: chatId, fromMe: true } }),
);
equal("!resume clears pause", humanPause.isChatPaused(chatId), false);
equal("!resume sent 1 reply", sent.length, 2);

finish();
