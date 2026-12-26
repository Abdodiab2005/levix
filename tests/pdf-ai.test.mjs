// Exercise a real command and provider loop without a live account or API.
import { Readable } from "node:stream";
import {
  OPENAI_PATH,
  openaiText,
  openaiToolCall,
  startProviderServer,
} from "./fixtures/provider-server.mjs";
import { equal, finish, ok, require, section, useTempDataDir } from "./harness.mjs";
import { pdf } from "./pdf-fixture.mjs";

useTempDataDir("levix-pdf-ai");
const { inspectPdf } = require("@leviro/toolkit-pdf");
const settings = require("./src/config/settings.cjs");
const runtime = require("./src/config/runtime-config.cjs");
const store = require("./src/db/store.cjs");
const { actorFromMessage } = require("./src/capabilities/actors.cjs");
const { addSelected } = require("./src/capabilities/pdf-inputs.cjs");
const { runTool, TOOLS } = require("./src/services/aiTools.cjs");
const { resolveCaller } = require("./src/services/aiToolAuth.cjs");
await require("./src/utils/permissions.cjs").primePermissions();
const { timing } = await import("../src/utils/sendBotMessage.esm.js");
timing.sleep = async () => {};
settings.set("bot_min_delay_ms", 0);
settings.set("bot_max_delay_ms", 0);
runtime.setPermission("pdf", "MEMBERS");
runtime.setPermission("gemini", "MEMBERS");

const user = "201070000001@s.whatsapp.net";
const other = "201070000002@s.whatsapp.net";
const prompt = "!ai merge my PDFs";
const name = "merge_pdfs";
const epoch = store.accountEpoch();
const sent = [];
const sock = {
  user: { id: "201070000099@s.whatsapp.net" },
  async sendPresenceUpdate() {},
  async sendMessage(jid, content, options) {
    await options?.deliveryGuard?.refresh();
    options?.deliveryGuard?.assert();
    if (content.document) sent.push({ jid, content });
    return { key: { remoteJid: jid, id: "reply" } };
  },
};
const message = (jid) => ({
  key: { id: "request", remoteJid: jid, fromMe: false },
  message: { conversation: prompt },
});
const direct = (jid) =>
  resolveCaller({ msg: message(jid), sock, accountEpoch: epoch, directTextCommand: true });
const inputs = [await pdf(1), await pdf(2)];
async function stage(chat) {
  const actor = actorFromMessage(message(chat), sock);
  for (const bytes of inputs) {
    const added = await addSelected({
      actor,
      chat,
      sock,
      source: "command",
      accountEpoch: epoch,
      document: {
        mimetype: "application/pdf",
        fileLength: bytes.length,
        url: "https://mmg.whatsapp.net/files",
      },
      download: async () => Readable.from([bytes]),
    });
    equal("the sender selected an input", added.status, "ok");
  }
}

section("a model may not select documents, identities or recipients");
equal(
  "the declaration takes no arguments",
  Object.keys(TOOLS[name].declaration.parameters.properties).length,
  0,
);
equal("the backing command is pdf", TOOLS[name].access.command, "pdf");
const caller = await direct(user);
const injectedArgs = {
  actor: { id: user },
  senderId: user,
  chat: user,
  target: other,
  files: ["/not/a/file", "https://example.invalid/fake.pdf"],
  isOwner: true,
  directTextCommand: true,
};
const request = (who, context = {}) =>
  runTool(name, injectedArgs, { caller: who, sock, ...context });
await stage(user);
equal("a copied caller cannot act", (await request({ ...caller })).denied, true);
const automatic = await resolveCaller({ msg: message(user), sock });
equal("an automatic turn cannot use the selection", (await request(automatic)).denied, true);
runtime.setPermission("pdf", "OWNER_ONLY");
equal("revoking access after resolution is effective", (await request(caller)).denied, true);
runtime.setPermission("pdf", "MEMBERS");
runtime.setEnabled("pdf", false);
equal("a disabled PDF command blocks the tool", (await request(caller)).denied, true);
runtime.setEnabled("pdf", true);
const missing = await request(await direct(other));
ok("another sender cannot use the files", missing.error?.includes("!pdf add"));
ok("an aborted turn cannot send", (await request(caller, { signal: AbortSignal.abort() })).error);
equal("refusals sent no files", sent.length, 0);

section("the AI command merges local files through a fake provider and socket");
const fake = await startProviderServer({
  [OPENAI_PATH]: [openaiToolCall([{ name, args: injectedArgs }]), openaiText("Done.")],
});
settings.set("ai_provider", "openai");
settings.set("openai_api_key", "isolated-test-key");
settings.set("openai_base_url", fake.baseUrl);
try {
  const dispatcher = await import("../src/handlers/command.handler.js");
  await dispatcher.loadCommands();
  await dispatcher.handleCommand(sock, message(user), prompt, epoch);
  equal("one document delivered", sent.length, 1);
  equal("the source chat wins over the injected target", sent[0]?.jid, user);
  const bytes = sent[0]?.content.document;
  equal("the output is a real three-page PDF", bytes && (await inspectPdf(bytes)).pageCount, 3);
  const wire = JSON.stringify(fake.requests);
  ok(
    "the model never sees input or output bytes",
    bytes &&
      ![...inputs, bytes].some((file) => wire.includes(file.toString("base64").slice(0, 60))),
  );
  const toolReply = fake.body(OPENAI_PATH, 1)?.messages?.find((entry) => entry.role === "tool");
  equal("only the outcome goes to the model", toolReply?.content, JSON.stringify({ sent: true }));
} finally {
  await fake.stop();
}

section("the source guard is still binding when the file is ready");
await stage(other);
let checks = 0;
const guard = {
  async refresh() {},
  assert() {
    if (++checks > 1) throw Object.assign(new Error("private diagnostic"), { code: "DENIED" });
  },
};
const refused = await request(await direct(other), { deliveryGuard: guard });
ok("authority is checked again after the merge", checks > 1);
equal("a late refusal cannot be reported as delivery", refused.denied, true);
ok("source diagnostics stay private", !JSON.stringify(refused).includes("private diagnostic"));
equal("no file is sent after the refusal", sent.length, 1);
store.advanceAccountEpoch();
equal("the old caller cannot use the new account", (await request(caller)).denied, true);
const delayed = await direct(user);
equal("a delayed AI turn retains its ingress epoch", (await request(delayed)).denied, true);

finish();
