// Status posts: who receives one, what is refused, and what is sent. The socket
// is a fake; nothing here talks to WhatsApp.

import { EventEmitter } from "node:events";
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { equal, finish, ok, require, section, useTempDataDir } from "./harness.mjs";

const dir = useTempDataDir("status-post");
const storage = require("./src/utils/storage.cjs");
const scheduler = require("./scheduler.cjs");
const statusPost = require("./src/messaging/statusPost.cjs");
const { parseAudience, resolveAudience, prepareStatusMedia, buildStatusPost } = statusPost;

const pn = (digits) => `${digits}@s.whatsapp.net`;
const SELF = pn("201000000001");
const ALICE = pn("201111111111");
const BOB = pn("201222222222");
const CAROL = pn("201333333333");

const BOOK = [
  { id: ALICE, name: "Alice" },
  { id: BOB, name: "Bob" },
  // A LID record whose phone number WhatsApp has mapped, and one it has not.
  { id: "900001@lid", name: "Carol" },
  { id: "900002@lid", name: "Dan" },
  { id: SELF, name: "Me" },
  // A push name without an address-book name, and a removed contact.
  { id: pn("201444444444"), notify: "Stranger" },
  { id: pn("201555555555") },
];

function fakeSock({ book = BOOK, blocked = [], lids = {}, onBlocklist } = {}) {
  const ev = new EventEmitter();
  const sock = {
    user: { id: "201000000001:7@s.whatsapp.net" },
    ev,
    sent: [],
    resets: [],
    authState: { keys: { set: async (data) => sock.resets.push(data) } },
    async resyncAppState(collections) {
      sock.collections = collections;
      ev.emit("contacts.upsert", book);
    },
    async fetchBlocklist() {
      onBlocklist?.();
      if (blocked instanceof Error) throw blocked;
      return blocked;
    },
    signalRepository: {
      lidMapping: {
        getPNForLID: async (lid) => (lid === "900001@lid" ? "201333333333:0@s.whatsapp.net" : null),
        getLIDsForPNs: async (pns) =>
          pns.filter((p) => lids[p]).map((p) => ({ pn: p, lid: lids[p] })),
      },
    },
    async sendMessage(jid, content, options) {
      options?.deliveryGuard?.assert();
      sock.sent.push({ jid, content, options });
    },
  };
  return sock;
}

const codeOf = async (fn) => {
  try {
    await fn();
    return "no error";
  } catch (error) {
    return error.code ?? error.message;
  }
};
const sorted = (list) => [...list].sort().join();

section("audience validation");
equal(
  "an unknown mode",
  await codeOf(() => parseAudience({ mode: "x" })),
  "STATUS_AUDIENCE_INVALID",
);
equal("no audience at all", await codeOf(() => parseAudience()), "STATUS_AUDIENCE_INVALID");
equal(
  "'all' with names is refused, not widened",
  await codeOf(() => parseAudience({ mode: "all", jids: [ALICE] })),
  "STATUS_AUDIENCE_INVALID",
);
for (const mode of ["except", "only"]) {
  equal(
    `an empty '${mode}' list`,
    await codeOf(() => parseAudience({ mode, jids: [] })),
    "STATUS_AUDIENCE_EMPTY",
  );
  equal(
    `an unmapped LID in '${mode}'`,
    await codeOf(() => parseAudience({ mode, jids: ["900009@lid"] })),
    "STATUS_AUDIENCE_UNRESOLVED",
  );
  equal(
    `a group in '${mode}'`,
    await codeOf(() => parseAudience({ mode, jids: ["120363@g.us"] })),
    "STATUS_AUDIENCE_UNRESOLVED",
  );
}
storage.storeLidPnMapping("900003@lid", BOB);
equal(
  "a verified LID becomes its phone JID",
  parseAudience({ mode: "only", jids: ["900003@lid"] }).jids[0],
  BOB,
);

section("audience resolution");
{
  const sock = fakeSock();
  const all = await resolveAudience({ mode: "all" }, sock);
  equal("all: contacts and self", sorted(all), sorted([ALICE, BOB, CAROL, SELF]));
  equal("the contacts collection is read", sock.collections.join(), "critical_unblock_low");
  equal("from a snapshot", sock.resets[0]["app-state-sync-version"].critical_unblock_low, null);
  equal("no listener is left", sock.ev.listenerCount("contacts.upsert"), 0);
  equal(
    "except",
    sorted(await resolveAudience({ mode: "except", jids: [ALICE] }, sock)),
    sorted([BOB, CAROL, SELF]),
  );
  equal(
    "only",
    sorted(await resolveAudience({ mode: "only", jids: [ALICE] }, sock)),
    sorted([ALICE, SELF]),
  );
  equal(
    "'only' a number that is not a contact",
    await codeOf(() => resolveAudience({ mode: "only", jids: [pn("201999999999")] }, sock)),
    "STATUS_AUDIENCE_EMPTY",
  );
  equal(
    "'except' everyone",
    await codeOf(() => resolveAudience({ mode: "except", jids: [ALICE, BOB, CAROL] }, sock)),
    "STATUS_AUDIENCE_EMPTY",
  );
}
equal(
  "no contacts from the phone",
  await codeOf(() => resolveAudience({ mode: "all" }, fakeSock({ book: [] }))),
  "STATUS_CONTACTS_UNAVAILABLE",
);
equal(
  "no socket",
  await codeOf(() => resolveAudience({ mode: "all" }, null)),
  "STATUS_CONTACTS_UNAVAILABLE",
);
equal(
  "an unreadable blocklist",
  await codeOf(() => resolveAudience({ mode: "all" }, fakeSock({ blocked: new Error("offline") }))),
  "STATUS_BLOCKLIST_UNAVAILABLE",
);
equal(
  "a blocked phone number is left out",
  sorted(await resolveAudience({ mode: "all" }, fakeSock({ blocked: [ALICE] }))),
  sorted([BOB, CAROL, SELF]),
);
equal(
  "a blocked LID: only contacts proven different stay",
  sorted(
    await resolveAudience(
      { mode: "all" },
      fakeSock({ blocked: ["800001@lid"], lids: { [ALICE]: "800001@lid", [BOB]: "800002@lid" } }),
    ),
  ),
  sorted([BOB, SELF]),
);

section("the contact sync is not activity");
storage.saveUserMetadata({ jid: ALICE, phone: "201111111111" });
const seenBefore = storage.getUserMetadata(ALICE).lastSeen;
await new Promise((resolve) => setTimeout(resolve, 5));
storage.applyContactRecord({ id: ALICE, name: "Alice" });
equal("last seen is kept", storage.getUserMetadata(ALICE).lastSeen, seenBefore);
storage.applyContactRecord({ id: BOB, name: "Bob" });
equal("a new contact was never seen", storage.getUserMetadata(BOB).lastSeen, 0);

section("media");
const out = join(dir, "media", "schedules");
const { ffmpegPath } = require("./src/utils/thumbnail.cjs");
const { spawnSync } = require("node:child_process");
const make = (name, args) => {
  const file = join(dir, name);
  const r = spawnSync(ffmpegPath(), ["-hide_banner", "-loglevel", "error", "-y", ...args, file]);
  if (r.status !== 0) throw new Error(String(r.stderr));
  return readFileSync(file);
};
const prep = (options) =>
  prepareStatusMedia({ fileName: "f", target: join(out, "prepared"), ...options });
equal(
  "a document is refused",
  await codeOf(() => prep({ bytes: Buffer.from("x"), mimeType: "application/pdf" })),
  "STATUS_MEDIA_UNSUPPORTED_TYPE",
);
equal(
  "voice takes no text",
  await codeOf(() => prep({ bytes: Buffer.from("x"), mimeType: "audio/mpeg", caption: "hi" })),
  "STATUS_VOICE_TEXT",
);
if (spawnSync(ffmpegPath(), ["-version"]).status !== 0) {
  console.log("    SKIP  ffmpeg is not available");
} else {
  const long = make("long.wav", ["-f", "lavfi", "-i", "sine=duration=100"]);
  equal(
    "over 90 seconds without a selection",
    await codeOf(() => prep({ bytes: long, mimeType: "audio/wav" })),
    "STATUS_MEDIA_TOO_LONG",
  );
  const trimmed = await prep({
    bytes: long,
    mimeType: "audio/wav",
    start: "5",
    duration: "3",
  });
  equal("the selected part is kept", trimmed.seconds, 3);
  equal("as voice", trimmed.mimeType, "audio/ogg; codecs=opus");
  ok("written to the target", existsSync(join(out, "prepared")));
  equal(
    "no temporary folder is left",
    readdirSync(join(dir, "media")).filter((n) => n.startsWith("status-")).length,
    0,
  );
  const built = buildStatusPost({ message: "", media: trimmed }, Buffer.from("x"));
  ok("sent as a voice note", built.content.ptt === true && built.content.waveform.length === 64);
}

section("scheduled delivery");
const mediaFor = (audience) => ({
  kind: "image",
  mimeType: "image/jpeg",
  fileName: "p.jpg",
  audience,
});
function saveStatus(id, audience) {
  const file = scheduler.scheduleMediaPath(id);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, "jpeg");
  return storage.saveSchedule({
    id,
    type: "once",
    date: new Date(Date.now() + 60_000).toISOString(),
    targetJid: "status@broadcast",
    message: "hello",
    status: "failed",
    media: mediaFor(audience),
  });
}
const cron = require("node-cron");
async function deliver(id, sock) {
  const real = cron.schedule;
  cron.schedule = () => ({ stop() {} });
  try {
    scheduler.initializeScheduledJobs(sock);
  } finally {
    cron.schedule = real;
  }
  return scheduler.retryScheduledJob(sock, id);
}

{
  saveStatus("s1", { mode: "except", jids: [BOB] });
  equal("the audience is stored", storage.getSchedule("s1").media.audience.jids[0], BOB);
  const sock = fakeSock();
  const result = await deliver("s1", sock);
  ok("sent", result.ok, result.error);
  equal("one post", sock.sent.length, 1);
  const [post] = sock.sent;
  equal("to status", post.jid, "status@broadcast");
  equal("with the resolved list", sorted(post.options.statusJidList), sorted([ALICE, CAROL, SELF]));
  equal("the text is the caption, without a header", post.content.caption, "hello");
}
{
  saveStatus("s2", { mode: "only", jids: [pn("201999999999")] });
  const sock = fakeSock();
  const result = await deliver("s2", sock);
  equal("an empty audience fails the job", result.error, "STATUS_AUDIENCE_EMPTY");
  equal("nothing is sent", sock.sent.length, 0);
  equal("the reason is stored", storage.getSchedule("s2").lastError, "STATUS_AUDIENCE_EMPTY");
}
{
  saveStatus("s3", undefined);
  const sock = fakeSock();
  const result = await deliver("s3", sock);
  equal("a job without an audience is refused", result.error, "STATUS_AUDIENCE_INVALID");
  equal("nothing is sent without one", sock.sent.length, 0);
}
{
  saveStatus("s4", { mode: "all", jids: [] });
  const sock = fakeSock({ onBlocklist: () => storage.advanceAccountEpoch() });
  const result = await deliver("s4", sock);
  equal("an account change while resolving stops the post", result.reason, "stale");
  equal("nothing leaves for the new account", sock.sent.length, 0);
  equal("and the job is not marked", storage.getSchedule("s4").lastDeliveryStatus, null);
}

section("unlink");
storage.clearWhatsAppDirectory();
equal("the audience is removed", storage.getSchedule("s1").media.audience, undefined);
equal("the rest of the job stays", storage.getSchedule("s1").media.kind, "image");

finish();
