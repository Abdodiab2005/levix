// The postinstall step (scripts/patch-baileys-version.mjs) writes the live
// WhatsApp Web version into Baileys' bundled default, so a fallback never
// announces a version WhatsApp refuses with 405. It must never fail an
// install. No network: the fetch is injected.

import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { equal, finish, ok, section } from "./harness.mjs";

const { parseRevision, patchBaileysVersion } = await import("../scripts/patch-baileys-version.mjs");

const log = console.log;
console.log = () => {};

function bundle(revision) {
  const root = mkdtempSync(join(tmpdir(), "levix-baileys-"));
  mkdirSync(join(root, "lib/Defaults"), { recursive: true });
  mkdirSync(join(root, "lib/Utils"), { recursive: true });
  writeFileSync(join(root, "lib/Defaults/index.js"), `const version = [2, 3000, ${revision}];\n`);
  writeFileSync(
    join(root, "lib/Utils/generics.js"),
    `const baileysVersion = [2, 3000, ${revision}];\n`,
  );
  return root;
}
const read = (root, file) => readFileSync(join(root, file), "utf8");

section("the live version replaces the bundled one");

{
  const root = bundle(1043857760);
  await patchBaileysVersion({ root, fetchVersion: async () => 1056653580 });
  ok("Defaults/index.js", read(root, "lib/Defaults/index.js").includes("[2, 3000, 1056653580]"));
  ok("Utils/generics.js", read(root, "lib/Utils/generics.js").includes("[2, 3000, 1056653580]"));
  rmSync(root, { recursive: true, force: true });
}

section("a newer bundled version and a failed fetch leave Baileys alone");

{
  const root = bundle(1056653580);
  await patchBaileysVersion({ root, fetchVersion: async () => 1043857760 });
  ok("a newer number is kept", read(root, "lib/Defaults/index.js").includes("1056653580"));
  let threw = false;
  try {
    await patchBaileysVersion({
      root,
      fetchVersion: async () => {
        throw new Error("offline");
      },
    });
  } catch {
    threw = true;
  }
  equal("an offline install does not throw", threw, false);
  rmSync(root, { recursive: true, force: true });
}

section("sw.js parsing");

equal(
  "client_revision is read",
  parseRevision('JSON.parse("{\\"client_revision\\":1056653580}")'),
  1056653580,
);

console.log = log;
finish();
