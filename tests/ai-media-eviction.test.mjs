// The shared media rate-limit map must never let stuck senders starve the
// rest: busy slots expire too, once their operation cannot plausibly still
// be running (security audit F-79b0174d91).

import { equal, finish, ok, require, section, useTempDataDir } from "./harness.mjs";

useTempDataDir("levix-ai-media-eviction");
const settings = require("./src/config/settings.cjs");
const permissions = require("./src/utils/permissions.cjs");
await permissions.primePermissions();
settings.set("bot_min_delay_ms", 0);
settings.set("bot_max_delay_ms", 0);
// The 1s tool timeout makes the abandoned operations' deadline timers fire
// immediately; the underlying action never resolves, which is exactly the
// "stuck sender" state this test needs.
settings.set("ai_tool_timeout_ms", 1000);
const { withMediaLimit } = require("./src/services/aiMedia.cjs");
const { resolveCaller } = require("./src/services/aiToolAuth.cjs");

async function callerFor(jid) {
  const msg = {
    key: { remoteJid: jid, id: "evict", fromMe: false },
    message: { conversation: "process this" },
  };
  const sock = {
    async sendPresenceUpdate() {},
    async sendMessage(_jid, _content) {
      return { key: { id: "sent", remoteJid: _jid } };
    },
  };
  return resolveCaller({ msg, sock, text: "process this" });
}

section("1000 stuck senders do not starve the next sender forever (F-79b0174d91)");

{
  const realNow = Date.now;
  let now = realNow();
  Date.now = () => now;
  try {
    // 1000 distinct senders, each with one operation that never finishes.
    for (let i = 0; i < 1000; i++) {
      const caller = await callerFor(`206000000${String(i).padStart(3, "0")}@s.whatsapp.net`);
      void withMediaLimit(caller, () => new Promise(() => {})).catch(() => {});
    }
    // Let the 1ms deadline timers fire so no timer keeps the process alive;
    // the abandoned actions stay busy in the map either way.
    await new Promise((resolve) => setTimeout(resolve, 1200));

    const nextCaller = await callerFor("206999999999@s.whatsapp.net");
    let busy = null;
    try {
      await withMediaLimit(nextCaller, async () => "x");
    } catch (error) {
      busy = error;
    }
    ok(
      "a full map refuses new senders while the slots are fresh",
      busy?.message === "MEDIA_BUSY",
      busy ? String(busy.message) : "no error",
    );

    // The tool timeout is capped at 120s; past 240s the busy slot can only
    // be a stuck sender, and the map evicts it.
    now += 240_001;
    equal(
      "the next sender gets in once the stuck slots are stale",
      await withMediaLimit(nextCaller, async () => "done"),
      "done",
    );
  } finally {
    Date.now = realNow;
  }
}

finish();