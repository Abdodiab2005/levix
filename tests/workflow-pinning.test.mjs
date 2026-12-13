// Every third-party action runs with the job's secrets and token. A tag can be
// moved to other code after review; a commit SHA cannot. The version comment
// lets Dependabot keep proposing updates.

import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { equal, finish, ok, ROOT, section } from "./harness.mjs";

const dir = join(ROOT, ".github", "workflows");
const files = readdirSync(dir).filter((name) => /\.ya?ml$/.test(name));

section("third-party actions are pinned to a commit");
let external = 0;
for (const name of files) {
  const lines = readFileSync(join(dir, name), "utf8").split("\n");
  lines.forEach((line, index) => {
    const use = /^\s*(?:-\s*)?uses:\s*(\S+)(.*)$/.exec(line);
    if (!use || use[1].startsWith("./")) return;
    external += 1;
    ok(
      `${name}:${index + 1} ${use[1].split("@")[0]} is pinned with its version`,
      /^[\w.-]+\/[\w./-]+@[0-9a-f]{40}$/.test(use[1]) && /^\s+# v\d+\.\d+\.\d+\s*$/.test(use[2]),
    );
  });
}
ok("the workflows use third-party actions", external > 0);

section("checkout never leaves the token in .git/config");
for (const name of files) {
  const lines = readFileSync(join(dir, name), "utf8").split("\n");
  lines.forEach((line, index) => {
    if (!/uses:\s*actions\/checkout@/.test(line)) return;
    const step = [];
    const indent = line.search(/\S/) + (line.trim().startsWith("- ") ? 2 : 0);
    for (let at = index + 1; at < lines.length; at += 1) {
      const next = lines[at];
      if (next.trim() && next.search(/\S/) < indent) break;
      if (next.trim().startsWith("- ") && next.search(/\S/) <= indent - 2) break;
      step.push(next);
    }
    equal(
      `${name}:${index + 1} sets persist-credentials: false`,
      step.some((text) => /^\s+persist-credentials:\s*false\s*$/.test(text)),
      true,
    );
  });
}

finish();
