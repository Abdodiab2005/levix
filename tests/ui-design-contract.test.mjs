// Static guard: enforce control-panel design system contract across views, gateway, and components.
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { equal, finish, ok, ROOT, section, useTempDataDir } from "./harness.mjs";

useTempDataDir("ui-design-contract");

const allowlistPath = join(ROOT, "tests/fixtures/ui-design-allowlist.json");
const allowlist = JSON.parse(readFileSync(allowlistPath, "utf8"));

function walk(dir, out = []) {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) walk(full, out);
    else if (name.endsWith(".ts") || name.endsWith(".tsx")) out.push(full);
  }
  return out;
}

function stripComments(source) {
  return source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:\\])\/\/.*$/gm, "$1");
}

// Everything the panel ships, except the generated translations.
const files = walk(join(ROOT, "frontend/src")).filter(
  (file) => !relative(ROOT, file).replace(/\\/g, "/").startsWith("frontend/src/i18n/"),
);

section("design system contracts and exports exist");
ok("scanned files exist under frontend/src", files.length > 0);

const barrelContent = readFileSync(join(ROOT, "frontend/src/components/ui/index.ts"), "utf8");
ok("barrel exports StatTile", barrelContent.includes("StatTile"));
ok("barrel exports ListRow", barrelContent.includes("ListRow"));
ok("barrel exports Callout", barrelContent.includes("Callout"));

const readmeContent = readFileSync(join(ROOT, "frontend/src/components/ui/README.md"), "utf8");
ok("README has Design contract section", readmeContent.includes("## Design contract"));
ok(
  "README defines typography scale",
  readmeContent.includes("Typography scale and heading hierarchy"),
);
ok("README defines colour tokens", readmeContent.includes("Colour tokens and semantic colours"));
ok(
  "README defines radii and elevation",
  readmeContent.includes("Radii, elevation, and card surfaces"),
);
ok(
  "README defines spacing and breakpoints",
  readmeContent.includes("Spacing, page padding, grid, and breakpoints"),
);
ok("README defines button hierarchy", readmeContent.includes("Button hierarchy"));
ok("README defines save patterns", readmeContent.includes("SaveField vs useDirtyForm"));
ok(
  "README defines dialogs and bottom sheets",
  readmeContent.includes("Dialogs, bottom sheets, overflow menus"),
);
ok(
  "README defines system states",
  readmeContent.includes("Loading, empty, error, success, disabled states"),
);
ok("README defines RTL and bidi", readmeContent.includes("RTL/LTR and bidi"));
ok(
  "README defines navigation and headers",
  readmeContent.includes("Navigation, tabs, toolbars, page headers"),
);
ok("README defines accessibility", readmeContent.includes("Accessibility"));
ok("README defines content density rules", readmeContent.includes("Content density rules"));
ok("README has PR checklist", readmeContent.includes("PR checklist"));
ok("README documents StatTile", readmeContent.includes("### StatTile"));
ok("README documents ListRow", readmeContent.includes("### ListRow"));
ok("README documents Callout", readmeContent.includes("### Callout"));
ok("README states the DRY rule", readmeContent.includes("## DRY and enforcement"));

// Every occurrence is counted per file, rule and exact matched text. An allowlist
// entry names that triple and the exact count it covers, so one more violation in
// an allowlisted file still fails, and a fixed one forces the entry to shrink.
const found = new Map();
function checkViolation(relPath, rule, matchedText, lineNum) {
  const key = `${relPath}\u0000${rule}\u0000${matchedText}`;
  const entry = found.get(key) || { file: relPath, rule, matched: matchedText, lines: [] };
  entry.lines.push(lineNum);
  found.set(key, entry);
}

section("static scan: design contract enforcement");

// Rules patterns
const hexPattern = /#[0-9a-fA-F]{3,8}(?![0-9a-fA-F])/g;
const palettePattern =
  /\b(?:text|bg|border)-(?:red|slate|gray|zinc|neutral|stone|blue|green|yellow|amber|orange|pink|purple|indigo|rose|teal|cyan|sky|violet|fuchsia|lime|emerald)-\d{2,3}(?:\/\d+)?\b/g;
const arbitraryColorPattern = /\b(?:text|bg|border)-\[(?:#|rgb|rgba|hsl|hsla)[^\]]+\]/g;
const physicalPattern =
  /\b(?:ml|mr|pl|pr|left|right|rounded-l|rounded-r|border-l|border-r)-|\btext-(?:left|right)\b/g;
const nativeElementPattern = /<(button|input|select|textarea|dialog|details|summary)\b/g;
const toastMessagePattern = /\btoast\s*\([^)]*\.message\b/g;
const englishFallbackPattern = /\bt\(\s*["'][^"']+["']\s*\)\s*(?:\|\||\?\?)\s*["'`]/g;
const jidTextPattern = /(?<![=$])\{[A-Za-z0-9_$.?]*\.jid\}/g;
const iconButtonNoLabelPattern = /<IconButton\b(?![^>]*\blabel=)[^>]*>/g;

const UTILITY =
  "(?:text|bg|border(?:-[trblxyse])?|ring|outline|fill|stroke|from|via|to|divide|shadow|accent|decoration|caret|placeholder)";
const PALETTE =
  "(?:red|slate|gray|zinc|neutral|stone|blue|green|yellow|amber|orange|pink|purple|indigo|rose|teal|cyan|sky|violet|fuchsia|lime|emerald)";
// Palette classes on the prefixes that palettePattern does not cover.
const otherPalettePattern = new RegExp(
  `(?<![\\w-])(?:ring|outline|fill|stroke|from|via|to|divide|shadow|accent|decoration|caret|placeholder|border-[trblxyse])-${PALETTE}-\\d{2,3}(?:/\\d+)?`,
  "g",
);
const monochromePattern = new RegExp(
  `(?<![\\w-])${UTILITY}-(?:black|white)(?![\\w-])(?:/\\d+)?`,
  "g",
);
const colorFunctionPattern = /(?<![\w[-])(?:rgba?|hsla?|hwb|oklab|oklch|lab|lch)\(\s*[\d.]+/g;
const physicalExtraPattern =
  /(?<![\w-])(?:rounded-(?:tl|tr|bl|br)(?![a-z])|(?:rounded|border)-[lr](?![\w-])|(?:float|clear)-(?:left|right)(?![\w-]))|\b(?:margin|padding|border)(?:Left|Right)\w*\s*:|\btextAlign\s*:\s*["'](?:left|right)["']/g;
const widgetRolePattern =
  /\brole=(?:\{\s*)?["'](?:button|switch|tab|tablist|menu|menuitem|checkbox|radio|radiogroup|dialog|alertdialog|combobox|listbox|option)["']/g;
const focusOverridePattern =
  /(?<![\w-])(?:focus|focus-visible|focus-within):-?(?:ring|outline)[\w[\]./-]*|(?<![\w:-])outline-(?:none|hidden)(?![\w-])/g;
const offScalePattern =
  /(?<![\w-])(?:text-\[\d+(?:\.\d+)?(?:px|rem|em)\]|rounded(?:-[a-z]{1,2})?-(?:3xl(?![\w-])|\[[^\]]+\]))/g;
const decorationPattern =
  /(?<![\w-])(?:drop-)?shadow-(?:sm|md|lg|xl|2xl|inner|\[[^\]]+\])(?![\w-])|(?<![\w-])bg-(?:gradient|linear|radial|conic)-[\w-]+|\b(?:linear|radial|conic)-gradient\(/g;
const fillAsTextPattern = /(?<![\w-])text-brand-blue(?![\w-])(?:\/\d+)?/g;
const deepImportPattern = /\bfrom\s+["'](?:\.{1,2}\/)+(?:components\/)?ui\/(?!index["'])[\w-]+["']/g;
const SHARED_CONTROLS =
  /<(?:Button|IconButton|LinkButton|Input|PasswordInput|Select|Textarea|Toggle|MenuItem)(?![\w])/g;
const smallSizePattern =
  /(?<![\w:-])(?:h|size|min-h)-(?:\d|1[01])(?:\.5)?(?![\w./-])/g;

/** The className value of the tag opening at `start`. Skips JSX nested in other props. */
function ownClassName(source, start) {
  let depth = 0;
  let quote = "";
  let from = -1;
  for (let i = start + 1; i < source.length; i++) {
    const char = source[i];
    if (quote) {
      if (char === quote) {
        quote = "";
        if (from >= 0 && depth === 0) return { text: source.slice(from, i + 1), index: from };
      }
    } else if (char === '"' || char === "'" || char === "`") quote = char;
    else if (char === "{") depth++;
    else if (char === "}") {
      depth--;
      if (from >= 0 && depth === 0) return { text: source.slice(from, i + 1), index: from };
    } else if (depth === 0 && char === ">") return null;
    else if (depth === 0 && source.startsWith("className=", i)) {
      i += "className=".length - 1;
      from = i + 1;
    }
  }
  return null;
}

/** End index (inclusive of `>`) and self-closing flag for a JSX tag starting at `start`. */
function parseJsxTagEnd(source, start) {
  let depth = 0;
  let quote = "";
  for (let i = start + 1; i < source.length; i++) {
    const ch = source[i];
    if (quote) {
      if (ch === "\\") {
        i += 1;
        continue;
      }
      if (ch === quote) quote = "";
    } else if (ch === '"' || ch === "'" || ch === "`") {
      quote = ch;
    } else if (ch === "{") {
      depth += 1;
    } else if (ch === "}") {
      depth = Math.max(0, depth - 1);
    } else if (depth === 0 && ch === ">") {
      let prev = i - 1;
      while (prev > start && /\s/.test(source[prev])) prev -= 1;
      return { end: i, selfClosing: source[prev] === "/" };
    }
  }
  return null;
}

/** Rejects <Card>, <Panel>, or card-variant <Disclosure> nested inside another. */
function findNestedCards(relPath, cleanContent, recordViolation) {
  const tagPattern = /<(\/?)(Card|Panel|Disclosure)(?![\w])/g;
  const stack = [];
  for (const match of cleanContent.matchAll(tagPattern)) {
    const isClose = match[1] === "/";
    const tagName = match[2];
    const parsed = parseJsxTagEnd(cleanContent, match.index);
    if (!parsed) continue;
    if (isClose) {
      const lastIdx = stack.lastIndexOf(tagName);
      if (lastIdx >= 0) stack.splice(lastIdx);
      continue;
    }
    if (tagName === "Disclosure") {
      const tagText = cleanContent.slice(match.index, parsed.end + 1);
      if (/\bvariant=(?:\{\s*)?["']flat["']/.test(tagText)) continue;
    }
    if (stack.length > 0) {
      const lineNum = cleanContent.slice(0, match.index).split("\n").length;
      recordViolation(
        relPath,
        "nested-card",
        `<${tagName}> inside <${stack[stack.length - 1]}>`,
        lineNum,
      );
    }
    if (!parsed.selfClosing) stack.push(tagName);
  }
}

const REPEAT_MIN_CLASSES = 8;
const classToken = /^-?[a-z0-9!*&[\]():_.,/%=>'#-]+$/i;

/** Class strings of eight or more classes that are written more than once. */
function findRepeatedClasses(sources, recordViolation) {
  const seen = new Map();
  for (const [relPath, rawContent] of sources) {
    const clean = stripComments(rawContent);
    for (const match of clean.matchAll(/"([^"\n]*)"|`([^`$]*)`/g)) {
      const tokens = (match[1] ?? match[2]).trim().split(/\s+/);
      if (tokens.length < REPEAT_MIN_CLASSES) continue;
      if (!tokens.every((token) => classToken.test(token))) continue;
      if (tokens.filter((token) => token.includes("-")).length * 2 < tokens.length) continue;
      const key = [...tokens].sort().join(" ");
      const lineNum = clean.slice(0, match.index).split("\n").length;
      seen.set(key, [...(seen.get(key) || []), [relPath, lineNum]]);
    }
  }
  for (const [key, places] of seen) {
    if (places.length < 2) continue;
    for (const [relPath, lineNum] of places) {
      recordViolation(relPath, "repeated-classes", key, lineNum);
    }
  }
}

function scanSource(relPath, rawContent, recordViolation) {
  const shared = relPath.startsWith("frontend/src/components/ui/");
  const cleanContent = stripComments(rawContent);
  const lines = cleanContent.split("\n");

  lines.forEach((line, idx) => {
    const lineNum = idx + 1;

    // Rule a: raw colours
    for (const match of line.matchAll(hexPattern)) {
      recordViolation(relPath, "raw-color", match[0], lineNum);
    }
    for (const match of line.matchAll(palettePattern)) {
      recordViolation(relPath, "raw-color", match[0], lineNum);
    }
    for (const match of line.matchAll(arbitraryColorPattern)) {
      recordViolation(relPath, "raw-color", match[0], lineNum);
    }

    for (const pattern of [otherPalettePattern, monochromePattern, colorFunctionPattern]) {
      for (const match of line.matchAll(pattern)) {
        // The shared library puts white on the saturated fills.
        if (shared && (match[0] === "text-white" || match[0] === "bg-white")) continue;
        recordViolation(relPath, "raw-color", match[0], lineNum);
      }
    }

    // Rule b: physical layout
    for (const pattern of [physicalPattern, physicalExtraPattern]) {
      for (const match of line.matchAll(pattern)) {
        recordViolation(relPath, "physical-layout", match[0], lineNum);
      }
    }

    // Rule c: rules that apply outside components/ui
    if (!shared) {
      for (const [rule, pattern] of [
        ["native-element", nativeElementPattern],
        ["hand-rolled-role", widgetRolePattern],
        ["focus-override", focusOverridePattern],
        ["off-scale", offScalePattern],
        ["decoration", decorationPattern],
        ["fill-as-text", fillAsTextPattern],
        ["deep-import", deepImportPattern],
      ]) {
        for (const match of line.matchAll(pattern)) {
          recordViolation(relPath, rule, match[0], lineNum);
        }
      }
    }

    // Rule e: English fallbacks after translation
    for (const match of line.matchAll(englishFallbackPattern)) {
      recordViolation(relPath, "english-fallback", match[0], lineNum);
    }

    // Rule f: raw WhatsApp identifiers
    for (const match of line.matchAll(jidTextPattern)) {
      recordViolation(relPath, "raw-identifier", match[0], lineNum);
    }
    // JSX text only: a .ts file holds validation patterns, not rendered text.
    const waTextMatch = relPath.endsWith(".tsx")
      ? /(?:>|^)[^<"'`]*@(s\.whatsapp\.net|g\.us|lid)[^<"'`]*(?:<|$)/.exec(line)
      : null;
    if (waTextMatch) {
      recordViolation(relPath, "raw-identifier", `@${waTextMatch[1]}`, lineNum);
    }
  });

  // Rule d: error message in JSX or toast (scanned across lines)
  const jsxErrorPattern =
    /(?:\{|:\s*|=\s*\{?)\s*([A-Za-z0-9_$]*(?:err|error|Error|fail|failure|Failure))\??\s*\.\s*message\s*\}?/g;
  for (const match of cleanContent.matchAll(jsxErrorPattern)) {
    const lineNum = cleanContent.slice(0, match.index).split("\n").length;
    recordViolation(relPath, "error-message", `${match[1]}.message`, lineNum);
  }
  for (const match of cleanContent.matchAll(toastMessagePattern)) {
    const lineNum = cleanContent.slice(0, match.index).split("\n").length;
    recordViolation(relPath, "error-message", match[0].replace(/\s+/g, " "), lineNum);
  }

  // Shared controls keep their touch size (scanned across lines)
  if (!shared) {
    for (const match of cleanContent.matchAll(SHARED_CONTROLS)) {
      const attr = ownClassName(cleanContent, match.index);
      if (!attr) continue;
      for (const size of attr.text.matchAll(smallSizePattern)) {
        const lineNum = cleanContent.slice(0, attr.index + size.index).split("\n").length;
        recordViolation(relPath, "control-size", `${match[0]} ${size[0]}`, lineNum);
      }
    }
  }

  // Rule g: icon-only IconButton without label (scanned across lines)
  const iconButtonTagPattern = /<IconButton\b[\s\S]*?>/g;
  for (const match of cleanContent.matchAll(iconButtonTagPattern)) {
    const tag = match[0];
    if (!/\blabel=/.test(tag)) {
      const lineNum = cleanContent.slice(0, match.index).split("\n").length;
      recordViolation(relPath, "icon-button-label", tag.replace(/\s+/g, " "), lineNum);
    }
  }

  // Rule h: nested Card / Panel
  findNestedCards(relPath, cleanContent, recordViolation);
}

const sources = files.map((file) => [
  relative(ROOT, file).replace(/\\/g, "/"),
  readFileSync(file, "utf8"),
]);
for (const [relPath, rawContent] of sources) {
  scanSource(relPath, rawContent, checkViolation);
}
findRepeatedClasses(sources, checkViolation);

section("violations match the allowlist exactly");
const allowed = new Map(
  allowlist.map((entry) => [`${entry.file}\u0000${entry.rule}\u0000${entry.matched}`, entry]),
);
for (const [key, hit] of found) {
  const entry = allowed.get(key);
  ok(
    `${hit.file}:${hit.lines.join(",")} ${hit.rule} ${JSON.stringify(hit.matched)}`,
    Boolean(entry) && entry.count === hit.lines.length,
    entry
      ? `allowlist covers ${entry.count}, found ${hit.lines.length}`
      : "violation is not allowlisted",
  );
}
for (const [key, entry] of allowed) {
  ok(
    `allowlist entry ${entry.file} [${entry.rule}] ${entry.matched} still matches`,
    found.has(key),
    `stale entry: the violation is gone, delete it (${entry.reason})`,
  );
  ok(`allowlist entry ${entry.file} [${entry.rule}] has a reason`, Boolean(entry.reason));
}

section("proves multiline unlabeled IconButton and multiline {failure.message} are caught");
{
  const tempDir = mkdtempSync(join(tmpdir(), "ui-contract-fixtures-"));
  try {
    const iconButtonFixture = join(tempDir, "UnlabeledButton.tsx");
    writeFileSync(
      iconButtonFixture,
      `export function UnlabeledButton() {\n  return (\n    <IconButton\n      icon={<span />}\n      onClick={() => {}}\n    />\n  );\n}`,
    );

    const errorFixture = join(tempDir, "ErrorDisplay.tsx");
    writeFileSync(
      errorFixture,
      `export function ErrorDisplay({ failure }: { failure: { message: string } }) {\n  return (\n    <div>\n      {\n        failure.message\n      }\n    </div>\n  );\n}`,
    );

    const tempFound = [];
    const recordTemp = (file, rule, matched, line) => {
      tempFound.push({ file, rule, matched, line });
    };

    scanSource("UnlabeledButton.tsx", readFileSync(iconButtonFixture, "utf8"), recordTemp);
    scanSource("ErrorDisplay.tsx", readFileSync(errorFixture, "utf8"), recordTemp);

    const iconHit = tempFound.find(
      (h) => h.file === "UnlabeledButton.tsx" && h.rule === "icon-button-label",
    );
    ok("multiline unlabeled IconButton is caught", Boolean(iconHit));
    equal("unlabeled IconButton caught on line 3", iconHit?.line, 3);

    const errorHit = tempFound.find(
      (h) =>
        h.file === "ErrorDisplay.tsx" &&
        h.rule === "error-message" &&
        h.matched === "failure.message",
    );
    ok("multiline {failure.message} is caught", Boolean(errorHit));
    ok("failure.message line detected", errorHit?.line === 4 || errorHit?.line === 5);
  } finally {
    try {
      rmSync(tempDir, { recursive: true, force: true });
    } catch {}
  }
}

section("each guard catches a planted violation");
{
  const rulesFor = (source, path = "frontend/src/views/Planted.tsx") => {
    const hits = [];
    scanSource(path, source, (_file, rule, matched) => hits.push(`${rule} ${matched}`));
    return hits;
  };
  const planted = [
    ["raw-color bg-black/60", '<div className="bg-black/60" />'],
    ["raw-color ring-red-500", '<div className="ring-red-500" />'],
    ["raw-color rgb(12", 'const dim = "rgb(12, 20, 30)";'],
    ["physical-layout rounded-tl", '<div className="rounded-tl-lg" />'],
    ["physical-layout border-l", '<div className="border-l" />'],
    ["physical-layout marginLeft:", "<div style={{ marginLeft: 4 }} />"],
    ["native-element <details", "<details />"],
    ['hand-rolled-role role="button"', '<div role="button" />'],
    ["focus-override outline-none", '<div className="outline-none" />'],
    ["focus-override focus-visible:ring-2", '<div className="focus-visible:ring-2" />'],
    ["control-size <Button h-8", '<Button\n  onClick={() => go()}\n  className="h-8"\n/>'],
    ["control-size <Input min-h-9", '<Input className={cn("min-h-9", extra)} />'],
    ["off-scale text-[10px]", '<div className="text-[10px]" />'],
    ["off-scale rounded-3xl", '<div className="rounded-3xl" />'],
    ["decoration shadow-lg", '<div className="shadow-lg" />'],
    ["decoration bg-gradient-to-r", '<div className="bg-gradient-to-r" />'],
    ["fill-as-text text-brand-blue", '<div className="text-brand-blue" />'],
    ['deep-import from "../components/ui/button"', 'import { Button } from "../components/ui/button";'],
    ["nested-card <Card> inside <Card>", "<Card><Card /></Card>"],
    ["nested-card <Panel> inside <Card>", "<Card><div><Panel>x</Panel></div></Card>"],
    [
      "nested-card <Disclosure> inside <Card>",
      '<Card><Disclosure summary="a">b</Disclosure></Card>',
    ],
    [
      "nested-card <Card> inside <Disclosure>",
      '<Disclosure summary="a"><Card /></Disclosure>',
    ],
  ];
  for (const [expected, source] of planted) {
    const hits = rulesFor(source);
    ok(`catches ${expected}`, hits.includes(expected), hits.join(", "));
  }
  equal(
    "shared primitives, logical classes and an icon size pass",
    rulesFor(
      'import { Button, Card, Disclosure } from "../components/ui";\n<Button className="w-full ms-2" icon={<X className="size-4" />}>ok</Button>\n<Card onClick={() => go()}><Disclosure variant="flat" summary="x">y</Disclosure></Card><Card>b</Card>\n<div className="rounded-lg border-s text-brand-cyan" />',
    ).join(", "),
    "",
  );
  equal(
    "components/ui may put white on a fill",
    rulesFor('<div className="bg-brand-blue text-white" />', "frontend/src/components/ui/x.tsx")
      .length,
    0,
  );

  const pattern = "flex items-center gap-2 rounded-xl border border-line bg-panel p-3";
  const repeated = [];
  findRepeatedClasses(
    [
      ["a.tsx", `<div className="${pattern}" />`],
      ["b.tsx", `<div className="${pattern}" />`],
    ],
    (file) => repeated.push(file),
  );
  equal("a class string written twice is caught in both files", repeated.join(","), "a.tsx,b.tsx");
}

section("the frontend instructions stay short");
ok(
  "frontend/AGENTS.md is at most 4096 bytes",
  statSync(join(ROOT, "frontend/AGENTS.md")).size <= 4096,
);

finish();
