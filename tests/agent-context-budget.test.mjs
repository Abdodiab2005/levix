import { readFileSync } from "node:fs";
import { join } from "node:path";
import { finish, ok, ROOT, section } from "./harness.mjs";

section("agent context budget");
const budgets = [
  ["AGENTS.md", 8 * 1024],
  ["frontend/AGENTS.md", 4 * 1024],
];
for (const [path, limit] of budgets) {
  const bytes = readFileSync(join(ROOT, path)).length;
  ok(`${path}: ${bytes} bytes <= ${limit}`, bytes <= limit);
}

finish();
