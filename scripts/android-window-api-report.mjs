// Lists the places in a release APK that reach the window APIs Android 15
// deprecates for edge-to-edge, with their original names from R8's mapping.
//
//   node scripts/android-window-api-report.mjs <dexdump> <mapping.txt> <apk>
//
// Play Console names these call sites by their obfuscated names
// ("starts in o.f.a"). dexdump -d disassembles every classes*.dex in the APK;
// each matching instruction is reported with its enclosing method, and the
// mapping turns that method back into the source methods R8 compiled into it,
// inlined library code included. Report only: library code (Material's
// bottom sheet) still references these APIs behind its own API-level checks.

import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

const LAYOUT_PARAMS = "Landroid/view/WindowManager$LayoutParams;";
const CUTOUT_FIELD = `${LAYOUT_PARAMS}.layoutInDisplayCutoutMode:I`;
// WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_* values.
const CUTOUT_MODES = { 0: "DEFAULT", 1: "SHORT_EDGES", 2: "NEVER", 3: "ALWAYS" };

/** `La/b$c;` to `a.b$c`. */
function javaName(descriptor) {
  return descriptor.replace(/^L/, "").replace(/;$/, "").replaceAll("/", ".");
}

/**
 * Deprecated-API sites in `dexdump -d` text: [{ api, className, method }].
 * Cutout writes are reported only when the stored value is a constant other
 * than ALWAYS, or cannot be read from the method.
 */
export function findWindowApiSites(text) {
  const sites = [];
  let className = null;
  let method = null;
  let constants = new Map();
  for (const line of text.split("\n")) {
    const owner = /^\s+#\d+\s+: \(in (L[^;]+;)\)$/.exec(line);
    if (owner) {
      className = javaName(owner[1]);
      method = null;
      constants = new Map();
      continue;
    }
    const name = /^\s+name\s+: '([^']+)'$/.exec(line);
    if (name && className && method === null) {
      method = name[1];
      continue;
    }
    if (!method) continue;
    const constant = /\|[0-9a-f]+: const(?:\/4|\/16)? (v\d+), #int (-?\d+)/.exec(line);
    if (constant) {
      constants.set(constant[1], Number(constant[2]));
      continue;
    }
    const call =
      /\|[0-9a-f]+: invoke-\w+(?:\/range)? \{[^}]*\}, Landroid\/view\/Window;\.(setStatusBarColor|setNavigationBarColor):/.exec(
        line,
      );
    if (call) {
      sites.push({ api: `android.view.Window.${call[1]}`, className, method });
      continue;
    }
    const put = /\|[0-9a-f]+: iput (v\d+), v\d+, (\S+)/.exec(line);
    if (put && put[2] === CUTOUT_FIELD) {
      const value = constants.get(put[1]);
      if (value === 3) continue;
      const mode =
        value === undefined ? "a computed value" : (CUTOUT_MODES[value] ?? `value ${value}`);
      sites.push({ api: `layoutInDisplayCutoutMode = ${mode}`, className, method });
    }
  }
  return sites;
}

/**
 * Obfuscated class name to { original, methods: Map<obfuscated method name,
 * Set<original method>> }. Methods inlined from another class keep their
 * qualified names, which is how library code shows up inside an app class.
 */
export function parseMapping(text) {
  const classes = new Map();
  let current = null;
  for (const line of text.split("\n")) {
    if (!line || line.startsWith("#")) continue;
    const cls = /^(\S+) -> (\S+):$/.exec(line);
    if (cls) {
      current = { original: cls[1], methods: new Map() };
      classes.set(cls[2], current);
      continue;
    }
    if (!current) continue;
    const member = /^\s+(?:[\d:]+:)?\S+ ([\w$.<>]+)\(.*\)(?::[\d:]+)? -> ([\w$<>]+)$/.exec(line);
    if (!member) continue;
    const original = member[1].includes(".") ? member[1] : `${current.original}.${member[1]}`;
    const set = current.methods.get(member[2]) ?? new Set();
    set.add(original);
    current.methods.set(member[2], set);
  }
  return classes;
}

/** Original names for one site; the obfuscated name when the mapping has none. */
export function retrace(site, classes) {
  const entry = classes.get(site.className);
  if (!entry) return [`${site.className}.${site.method}`];
  const methods = entry.methods.get(site.method);
  return methods?.size ? [...methods].sort() : [`${entry.original}.${site.method}`];
}

export function report(sites, classes) {
  const lines = ["## Deprecated edge-to-edge window APIs in the release dex", ""];
  if (!sites.length) {
    lines.push("None found.");
    return lines.join("\n");
  }
  lines.push("| API | dex method | source methods (R8 mapping) |", "| --- | --- | --- |");
  const seen = new Set();
  for (const site of sites) {
    const key = `${site.api}|${site.className}.${site.method}`;
    if (seen.has(key)) continue;
    seen.add(key);
    lines.push(
      `| ${site.api} | ${site.className}.${site.method} | ${retrace(site, classes).join("<br>")} |`,
    );
  }
  return lines.join("\n");
}

function main([dexdump, mapping, apk]) {
  if (!dexdump || !mapping || !apk) {
    throw new Error(
      "Usage: node scripts/android-window-api-report.mjs <dexdump> <mapping.txt> <apk>",
    );
  }
  const text = execFileSync(dexdump, ["-d", apk], { encoding: "utf8", maxBuffer: 1 << 30 });
  console.log(report(findWindowApiSites(text), parseMapping(readFileSync(mapping, "utf8"))));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2));
}
