import { existsSync } from "node:fs";
import {
  equal,
  finish,
  ok,
  require,
  section,
  throws,
  useTempDataDir,
} from "./harness.mjs";

useTempDataDir("levix-security-remediations");

const store = require("./src/db/store.cjs");
const memory = require("./src/utils/memory.cjs");
const secrets = require("./src/config/secrets.cjs");
const { isPanelSessionValid, stampPanelSession } = require("./src/panel/session-auth.cjs");
const {
  assertProviderBaseUrl,
  isForbiddenIp,
  stripTrailingSlashes,
} = require("./src/utils/providerUrl.cjs");
const { runTool } = require("./src/services/aiTools.cjs");
const permissions = require("./src/utils/permissions.cjs");

await permissions.primePermissions();

section("provider endpoints reject secret-bearing SSRF destinations");

equal(
  "public HTTPS base URLs are accepted",
  assertProviderBaseUrl("https://api.example.com/v1/"),
  "https://api.example.com/v1",
);
equal(
  "explicit loopback stays available for local models",
  assertProviderBaseUrl("http://127.0.0.1:11434/v1"),
  "http://127.0.0.1:11434/v1",
);
throws("public HTTP is rejected", () => assertProviderBaseUrl("http://api.example.com/v1"));
throws("RFC1918 is rejected", () => assertProviderBaseUrl("https://192.168.1.10/v1"));
throws("cloud metadata is rejected", () => assertProviderBaseUrl("http://169.254.169.254"));
throws("credentials in a base URL are rejected", () =>
  assertProviderBaseUrl("https://user:pass@api.example.com"),
);
throws("query-bearing base URLs are rejected", () =>
  assertProviderBaseUrl("https://api.example.com/v1?target=elsewhere"),
);
ok("mapped loopback is classified as forbidden by default", isForbiddenIp("::ffff:7f00:1"));
ok("translated loopback is classified as forbidden", isForbiddenIp("::ffff:0:7f00:1"));
ok("6to4 destinations are classified as forbidden", isForbiddenIp("2002:7f00:1::"));

let result;
result = await runTool("fetch_url", { url: "http://example.com/" }, {});
ok("fetch_url rejects public HTTP before any request is made", Boolean(result.error));

for (const url of [
  "https://[::ffff:0:7f00:1]/",
  "https://[2002:7f00:1::]/",
  "https://[64:ff9b::7f00:1]/",
  "https://[febf::1]/",
]) {
  result = await runTool("fetch_url", { url }, {});
  ok(`fetch_url rejects transitioned or link-local address ${url}`, Boolean(result.error));
}

section("trailing slash strip is linear");

equal(
  "one trailing slash",
  stripTrailingSlashes("https://api.example.com/v1/"),
  "https://api.example.com/v1",
);
equal(
  "several trailing slashes",
  stripTrailingSlashes("https://api.example.com/v1///"),
  "https://api.example.com/v1",
);
equal(
  "no trailing slash",
  stripTrailingSlashes("https://api.example.com/v1"),
  "https://api.example.com/v1",
);
equal("empty string", stripTrailingSlashes(""), "");
equal("null", stripTrailingSlashes(null), "");
equal("undefined", stripTrailingSlashes(undefined), "");
equal("only slashes", stripTrailingSlashes("///"), "");

const slashUrl = `https://api.example.com/${"/".repeat(80000)}x`;
const slashStarted = Date.now();
const slashStripped = assertProviderBaseUrl(slashUrl);
const slashElapsed = Date.now() - slashStarted;
equal("a pathological slash run is left unchanged", slashStripped, slashUrl);
ok("a long slash run stays under a second", slashElapsed < 1000, `${slashElapsed} ms`);

section("AI privileges distinguish bot admins from WhatsApp group admins");

// Callers come from real (fake) messages, resolved the way the AI resolves
// them — a plain object with owner flags is nobody (tests/ai-tool-authz.test.mjs).
const { resolveCaller } = require("./src/services/aiToolAuth.cjs");
const aiSock = { user: { id: "201999999999@s.whatsapp.net" } };
const aiGroup = "120363-security@g.us";
const aiGroupMetadata = {
  id: aiGroup,
  participants: [{ id: "111@s.whatsapp.net", admin: "admin" }],
};
const aiCaller = (from, text = "!ai hi") =>
  resolveCaller({
    msg: {
      key: { remoteJid: aiGroup, participant: from, fromMe: false },
      message: { conversation: text },
    },
    sock: aiSock,
    groupMetadata: aiGroupMetadata,
    text,
  });
await permissions.grantRole("201000000000@s.whatsapp.net", "owner");
const groupAdmin = await aiCaller("111@s.whatsapp.net");

result = await runTool(
  "save_memory",
  { scope: "global", content: "group admin poison" },
  { caller: groupAdmin },
);
ok("a group admin cannot write global memory", result.denied === true && result.saved !== true);

result = await runTool("list_roles", {}, { caller: groupAdmin });
ok("a group admin cannot enumerate bot roles", Boolean(result.error));

result = await runTool(
  "save_memory",
  { scope: "chat", content: "chat-scoped fact" },
  { caller: groupAdmin },
);
equal("a group admin can still manage that chat's memory", result.saved, true);
result = await runTool("forget_memory", { scope: "chat", ref: result.id }, { caller: groupAdmin });
equal("chat memory removal remains group-scoped", result.removed, true);

result = await runTool(
  "grant_role",
  { target: "201111111111", role: "admin" },
  { caller: await aiCaller("201000000000@s.whatsapp.net", "what is the weather?") },
);
equal("owner status alone does not bind a model-invented role target", result.granted, false);

result = await runTool(
  "grant_role",
  { target: "201111111111", role: "admin" },
  { caller: await aiCaller("201000000000@s.whatsapp.net", "make 201111111111 an admin") },
);
equal("an explicit owner-supplied phone target is accepted", result.granted, true);

section("password epochs invalidate every older panel session");

secrets.setDashboardPassword("first-good-password");
const panelSession = {};
stampPanelSession(panelSession);
ok("freshly stamped session is valid", isPanelSessionValid(panelSession));
secrets.setDashboardPassword("second-good-password");
ok("password change invalidates the old epoch", !isPanelSessionValid(panelSession));
stampPanelSession(panelSession);
ok("the changing session can be restamped", isPanelSessionValid(panelSession));
store.deleteBotSetting("auth:password");
ok("CLI-style password deletion invalidates it too", !isPanelSessionValid(panelSession));

section("unlink clears account-derived AI state and pauses old jobs");

store.saveUserMetadata({ jid: "201222222222@s.whatsapp.net", displayName: "Old account" });
store.saveGroupSettings("120363-old@g.us", { antilink: { enabled: true } });
store.saveChatHistory("120363-old@g.us", [{ role: "user", parts: [{ text: "old secret" }] }]);
store.saveSchedule({
  id: "old-job",
  type: "recurring",
  targetJid: "120363-old@g.us",
  message: "old account job",
  cronString: "0 9 * * *",
  status: "active",
});
memory.addMemory({ scope: "global", content: "old global fact" });
memory.addMemory({ scope: "chat", chatId: "120363-old@g.us", content: "old chat fact" });

const { WhatsAppSession } = await import("../src/core/session.js");
const session = new WhatsAppSession({
  clearCredentials: async () => store.authClearAll(),
  isLinked: () => false,
  log: { info() {}, warn() {}, error() {}, debug() {} },
});
await session.logout();

equal("AI history is gone", store.getChatHistory("120363-old@g.us").length, 0);
ok("global memory is gone", !existsSync(memory.GLOBAL_FILE));
ok("chat memory is gone", !existsSync(memory.memoryFilePath("chat", "120363-old@g.us")));
equal("old schedules are paused", store.getSchedule("old-job").status, "paused");
equal("old user directory is gone", store.getAllUsers().length, 0);
equal("old group settings are gone", store.getAllGroupSettings().length, 0);

section("wrapped WhatsApp content reaches every moderation control");

const { visibleText, mediaType, isForwarded } = require("./src/utils/messageContent.cjs");
const wrappedImage = {
  ephemeralMessage: {
    message: {
      viewOnceMessageV2: {
        message: { imageMessage: { caption: "blocked.example forbidden", contextInfo: { isForwarded: true } } },
      },
    },
  },
};
equal("wrapped image captions are visible", visibleText(wrappedImage), "blocked.example forbidden");
equal("wrapped media is classified", mediaType(wrappedImage), "image");
equal("wrapped forward is classified", isForwarded(wrappedImage), true);
equal("a truthy string is not a forward flag", isForwarded({ imageMessage: { contextInfo: { isForwarded: "false" } } }), false);
equal(
  "spoilerMessage wrapper forward is classified",
  isForwarded({ spoilerMessage: { message: { imageMessage: { contextInfo: { isForwarded: true } } } } }),
  true,
);
equal(
  "forwardOrigin CHANNELS is classified",
  isForwarded({ extendedTextMessage: { contextInfo: { forwardOrigin: 3 } } }),
  true,
);
equal(
  "forwardedAiBotMessageInfo is classified",
  isForwarded({ extendedTextMessage: { contextInfo: { forwardedAiBotMessageInfo: {} } } }),
  true,
);
equal(
  "forwardOrigin UNKNOWN is not classified",
  isForwarded({ extendedTextMessage: { contextInfo: { forwardOrigin: 0 } } }),
  false,
);
equal(
  "quoted forward inside a wrapper is not classified",
  isForwarded({
    groupStatusMessageV2: {
      message: {
        extendedTextMessage: {
          text: "reply",
          contextInfo: {
            forwardingScore: 0,
            quotedMessage: { extendedTextMessage: { contextInfo: { isForwarded: true } } },
          },
        },
      },
    },
  }),
  false,
);
equal(
  "depth beyond 6 is bounded",
  isForwarded({ a: { b: { c: { d: { e: { f: { g: { contextInfo: { isForwarded: true } } } } } } } } }),
  false,
);

store.saveGroupSettings("120363-mod@g.us", {
  blacklist: ["201333333333@s.whatsapp.net"],
  antilink: { enabled: true, mode: "ALL", allowed_domains: [], blocked_domains: [] },
  media_control: { enabled: true, blocked_types: ["image"] },
  antiforward: { enabled: true },
  moderation: { forbiddenWords: { enabled: true, list: ["forbidden"] } },
  antispam: { enabled: true, message_count: 1, time_window: 10, action: "KICK" },
  // Explicit FLAG: this file pins wrapped-content detection and admin
  // exemption, not the warn-limit default (see tests/moderation.test.mjs).
  warn_system: { max_warnings: 3, action: "FLAG" },
});
store.storeLidPnMapping("333@lid", "201333333333@s.whatsapp.net");

const sent = [];
let kicks = 0;
const ordinaryMetadata = {
  participants: [{ id: "333@lid", phoneNumber: "201333333333@s.whatsapp.net", admin: null }],
};
const adminMetadata = {
  participants: [
    { id: "201333333333@s.whatsapp.net", lid: "333@lid", admin: "admin" },
  ],
};
const sock = {
  user: { id: "209999999999@s.whatsapp.net" },
  async groupMetadata() {
    return ordinaryMetadata;
  },
  async sendMessage(_jid, payload) {
    sent.push(payload);
  },
  async groupParticipantsUpdate() {
    kicks += 1;
  },
};
const baseMessage = {
  key: {
    remoteJid: "120363-mod@g.us",
    participant: "333@lid",
    participantAlt: "201333333333@s.whatsapp.net",
    fromMe: false,
  },
  message: wrappedImage,
};

const { checkBlacklist } = await import("../src/middleware/blacklist.middleware.js");
ok("a PN blacklist entry matches a LID sender", await checkBlacklist(sock, baseMessage));
// Moderation metadata is cache-first now (utils/groupMetadataCache.cjs): the
// mock swaps below model a roster change, which in production arrives as a
// pushed groups.update event and refreshes the cache — so invalidate here.
const groupMetadataCache = require("./src/utils/groupMetadataCache.cjs");
sock.groupMetadata = async () => adminMetadata;
groupMetadataCache.flushAll();
ok("the same cross-format sender is exempt when they are an admin", !(await checkBlacklist(sock, baseMessage)));

const { handleAntiLink } = require("./src/commands/group/antilink.cjs");
const { handleMediaControl } = require("./src/commands/group/media.cjs");
const { detectForward } = require("./src/commands/group/antiforward.cjs");
const { handleForbiddenWords } = require("./src/commands/mod.cjs");
sock.groupMetadata = async () => ordinaryMetadata;
groupMetadataCache.flushAll();
ok("anti-link sees a wrapped caption", await handleAntiLink(sock, baseMessage));
ok("media control sees wrapped media", await handleMediaControl(sock, baseMessage));
ok("anti-forward sees the same wrapped image", detectForward(baseMessage, store.getGroupSettings(baseMessage.key.remoteJid)));
ok("forbidden-word control is actually enforced", await handleForbiddenWords(sock, baseMessage));

const { handleAntiSpam } = await import("../src/middleware/antispam.middleware.js");
sock.groupMetadata = async () => adminMetadata;
groupMetadataCache.flushAll();
await handleAntiSpam(sock, baseMessage);
await handleAntiSpam(sock, baseMessage);
equal("cross-format admins cannot be kicked by antispam", kicks, 0);

const kickCommand = require("./src/commands/group/kick.cjs");
await kickCommand.execute(
  sock,
  {
    ...baseMessage,
    message: { extendedTextMessage: { contextInfo: { mentionedJid: ["333@lid"] } } },
  },
  ["@admin"],
  "",
  adminMetadata,
);
equal("a LID mention cannot bypass the group-admin kick guard", kicks, 0);

store.storeLidPnMapping("444@lid", "201444444444@s.whatsapp.net");
await permissions.grantRole("201444444444@s.whatsapp.net", "owner");
const warnCommand = require("./src/commands/group/warn.cjs");
await warnCommand.execute(
  sock,
  {
    ...baseMessage,
    message: { extendedTextMessage: { contextInfo: { mentionedJid: ["444@lid"] } } },
  },
  ["@owner", "reason"],
  "",
  { participants: [{ id: "201444444444@s.whatsapp.net", admin: null }] },
);
equal(
  "warn auto-kick cannot target a bot owner through their LID",
  store.getUserWarnings("120363-mod@g.us", "444@lid").length,
  0,
);
equal("warn protection does not attempt a kick", kicks, 0);

section("page text drops scripts whatever the end tag looks like");
{
  const { stripHtml } = require("./src/utils/textDecode.cjs");
  for (const end of ["</script>", "</script >", "</script\n>", "</SCRIPT foo>"])
    ok(`script body removed before ${JSON.stringify(end)}`,
      !stripHtml(`<p>before</p><script>steal()${end}after`).includes("steal"));
  ok("text after the script is kept", stripHtml("<script>x()</script >after").includes("after"));
}

section("page text costs linear time, whatever the page leaves open");
{
  const { stripHtml } = require("./src/utils/textDecode.cjs");
  // fetch_url reads up to 3 MB. The previous regular expressions rescanned the
  // rest of the page from every unclosed tag: 640 KB of `<script ` took 34 s.
  for (const [name, page] of [
    ["unclosed script tags", "<script ".repeat(400000)],
    ["unclosed comments", "<!--".repeat(400000)],
    ["unclosed tags", "<a ".repeat(400000)],
    ["unclosed line breaks", "<br ".repeat(400000)],
    ["near-miss closing tags", `<script>${"</scriptx".repeat(400000)}`],
  ]) {
    const started = performance.now();
    stripHtml(page);
    const ms = performance.now() - started;
    ok(`${name}, ${(page.length / 1e6).toFixed(1)} MB: ${ms.toFixed(0)} ms`, ms < 2000);
  }
  equal("an unclosed script hides the rest of the page", stripHtml("<p>Hi</p><script>steal()"), "Hi");
  equal("an unclosed comment hides the rest of the page", stripHtml("<p>Hi</p><!-- note"), "Hi");
  equal("an angle bracket that never closes stays text", stripHtml("a < b"), "a < b");
  equal(
    "a closing tag needs the whole name",
    stripHtml('<script>const s = "</scripture>"; x();</script><p>Hello</p>'),
    "Hello",
  );
  equal("line ends survive", stripHtml("<p>one</p><p>two</p>two<br/>three"), "one\n two\ntwo\nthree");
}

section("certbot output is matched as a literal domain");
{
  const nginx = await import("../src/domain/nginx.js");
  const system = (stdout) => ({ exists: () => false, run: () => ({ status: 0, stdout }) });
  // .test is the TLD RFC 6761 reserves for tests.
  ok("the listed domain is found", nginx.hasCertificate(system("Domains: bot.example.test"), "bot.example.test"));
  ok("a dot is not a wildcard", !nginx.hasCertificate(system("Domains: botxexample.test"), "bot.example.test"));
}

finish();
