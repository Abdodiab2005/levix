// A release tag is mutable: it can be moved to other code after the push
// started the run. Every checkout in the release workflow therefore pins the
// immutable event commit SHA (github.sha), so a tag moved mid-run cannot
// change what a job builds or publishes (security audit F-e60305e10c).
// The reusable ci.yml workflow takes an optional ref input and resolves every
// checkout to it, falling back to the event SHA; release.yml passes github.sha
// so the tested commit is exactly the shipped commit (Phase 2 follow-up).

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

section("the reusable ci workflow tests the commit it is handed");
const ciText = readFileSync(join(ROOT, ".github", "workflows", "ci.yml"), "utf8");
ok("ci.yml accepts a ref input for workflow_call", /workflow_call:\s*\n\s*inputs:\s*\n\s*ref:/.test(ciText));
const ciLines = ciText.split("\n");
const REF_EXPR = /^\s+ref:\s*\$\{\{\s*inputs\.ref != '' && inputs\.ref \|\| github\.sha\s*\}\}\s*$/;
let ciCheckouts = 0;
let pinnedCheckouts = 0;
for (let index = 0; index < ciLines.length; index += 1) {
  const line = ciLines[index];
  if (!/uses:\s*actions\/checkout@/.test(line)) continue;
  ciCheckouts += 1;
  const step = [];
  const indent = line.search(/\S/) + (line.trim().startsWith("- ") ? 2 : 0);
  for (let at = index + 1; at < ciLines.length; at += 1) {
    const next = ciLines[at];
    if (next.trim() && next.search(/\S/) < indent) break;
    if (next.trim().startsWith("- ") && next.search(/\S/) <= indent - 2) break;
    step.push(next);
  }
  // The PR-base baseline checkout deliberately pins github.event...base.sha;
  // every other checkout must resolve through the ref input.
  if (step.some((next) => /ref:\s*\$\{\{\s*github\.event\.pull_request\.base\.sha\s*\}\}/.test(next))) continue;
  if (step.some((next) => REF_EXPR.test(next))) pinnedCheckouts += 1;
}
ok("ci.yml checks out code", ciCheckouts >= 5);
equal("every ci.yml event checkout resolves the ref input", pinnedCheckouts, ciCheckouts - 1);

section("the release hands ci the commit it ships");
const releaseLines = text.split("\n");
let ciCall = -1;
for (let index = 0; index < releaseLines.length; index += 1) {
  if (/uses:\s*\.\/\.github\/workflows\/ci\.yml/.test(releaseLines[index])) ciCall = index;
}
ok("release.yml calls the reusable ci workflow", ciCall >= 0);
const callBlock = [];
for (let at = ciCall + 1; at < releaseLines.length; at += 1) {
  const next = releaseLines[at];
  if (next.trim() && next.search(/\S/) <= 2) break;
  callBlock.push(next);
}
ok(
  "the ci call passes github.sha as ref",
  callBlock.some((next) => /ref:\s*\$\{\{\s*github\.sha\s*\}\}/.test(next)),
);

finish();
