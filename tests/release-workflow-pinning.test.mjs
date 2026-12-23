// A release tag is mutable: it can be moved to other code after the push
// started the run. Every checkout in the release workflow therefore pins the
// immutable event commit SHA (github.sha), so a tag moved mid-run cannot
// change what a job builds or publishes (security audit F-e60305e10c).
// The reusable ci.yml workflow is called by ref, not checkout input; its own
// checkouts are covered by workflow-pinning.test.mjs only for token hygiene.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { equal, finish, ok, ROOT, section } from "./harness.mjs";

const text = readFileSync(join(ROOT, ".github", "workflows", "release.yml"), "utf8");
const lines = text.split("\n");

section("release checkouts pin the immutable event commit");
let checkouts = 0;
for (let index = 0; index < lines.length; index += 1) {
  const line = lines[index];
  if (!/uses:\s*actions\/checkout@/.test(line)) continue;
  checkouts += 1;
  // Collect the step's `with:` block that follows the uses line.
  const step = [];
  const indent = line.search(/\S/) + (line.trim().startsWith("- ") ? 2 : 0);
  for (let at = index + 1; at < lines.length; at += 1) {
    const next = lines[at];
    if (next.trim() && next.search(/\S/) < indent) break;
    if (next.trim().startsWith("- ") && next.search(/\S/) <= indent - 2) break;
    step.push(next);
  }
  ok(
    `release.yml:${index + 1} checks out github.sha, not the mutable tag`,
    step.some((next) => /^\s+ref:\s*\$\{\{\s*github\.sha\s*\}\}\s*$/.test(next)),
  );
}
ok("the release workflow checks out code", checkouts >= 5);

finish();
