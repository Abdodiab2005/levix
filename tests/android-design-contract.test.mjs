// Static guard: enforce the C · Today design contract across Android native XML and Kotlin UI.
import { readdirSync, readFileSync, statSync } from "node:fs";
import { basename, join, relative } from "node:path";
import { equal, finish, ok, ROOT, section } from "./harness.mjs";

const ANDROID_MAIN = join(ROOT, "android/app/src/main");
const RES_DIR = join(ANDROID_MAIN, "res");
const JAVA_DIR = join(ANDROID_MAIN, "java");

function walk(dir, ext, out = []) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) walk(full, ext, out);
    else if (!ext || entry.name.endsWith(ext)) out.push(full);
  }
  return out;
}

const read = (file) => readFileSync(file, "utf8");
const rel = (file) => relative(ROOT, file).replace(/\\/g, "/");

/**
 * Minimal strict XML well-formedness check (comments, declarations, balanced tags, quoted attrs).
 */
function checkXmlWellFormed(xml) {
  for (const comment of xml.matchAll(/<!--([\s\S]*?)-->/g)) {
    if (comment[1].includes("--") || comment[1].endsWith("-")) {
      return "XML comment contains illegal '--'";
    }
  }
  const cleaned = xml
    .replace(/^\uFEFF/, "")
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/<\?[\s\S]*?\?>/g, "");
  const stack = [];
  const tagRe = /<(\/?)([A-Za-z_][\w.:-]*)((?:\s+[^<>]*?)?)(\/?)>/g;
  let lastIndex = 0;
  let match;
  while ((match = tagRe.exec(cleaned)) !== null) {
    const between = cleaned.slice(lastIndex, match.index);
    if (between.includes("<") || between.includes(">")) {
      return `stray angle bracket near offset ${match.index}`;
    }
    lastIndex = tagRe.lastIndex;
    const [, closing, name, attrs, selfClosing] = match;
    if (closing && selfClosing) return `malformed tag <${name}/>`;
    if (closing) {
      if (attrs.trim()) return `closing tag </${name}> has attributes`;
      const top = stack.pop();
      if (top !== name) return `mismatched closing tag </${name}> (expected </${top ?? "none"}>)`;
    } else {
      // Verify attribute tokens are well-formed key="value" or key='value' pairs.
      const attrStrip = attrs.replace(
        /\s+[A-Za-z_][\w.:-]*\s*=\s*(?:"[^"]*"|'[^']*')/g,
        "",
      );
      if (attrStrip.trim() !== "") return `invalid attributes in <${name}>: ${attrStrip.trim()}`;
      if (!selfClosing) stack.push(name);
    }
  }
  const tail = cleaned.slice(lastIndex);
  if (tail.includes("<") || tail.includes(">")) return "unclosed tag at end of file";
  if (stack.length > 0) return `unclosed tags: ${stack.join(", ")}`;
  return null;
}

function parseAndroidColors(file) {
  const map = new Map();
  const xml = read(file).replace(/<!--[\s\S]*?-->/g, "");
  for (const m of xml.matchAll(/<color\s+name="([^"]+)">([^<]+)<\/color>/g)) {
    map.set(m[1], m[2].trim().toUpperCase());
  }
  return map;
}

function parseCssBlock(css, selector) {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = css.match(new RegExp(`${escaped}\\s*\\{([^}]+)\\}`, "m"));
  if (!match) throw new Error(`Missing CSS selector ${selector}`);
  const decls = {};
  for (const line of match[1].split(";")) {
    const colon = line.indexOf(":");
    if (colon === -1) continue;
    decls[line.slice(0, colon).trim()] = line.slice(colon + 1).trim().toUpperCase();
  }
  return decls;
}

function srgbToLinear(c8) {
  const c = c8 / 255;
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}

function contrastRatio(hex1, hex2) {
  const lum = (hex) => {
    const r = Number.parseInt(hex.slice(1, 3), 16);
    const g = Number.parseInt(hex.slice(3, 5), 16);
    const b = Number.parseInt(hex.slice(5, 7), 16);
    return 0.2126 * srgbToLinear(r) + 0.7152 * srgbToLinear(g) + 0.0722 * srgbToLinear(b);
  };
  const l1 = lum(hex1);
  const l2 = lum(hex2);
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}

const xmlFiles = [join(ANDROID_MAIN, "AndroidManifest.xml"), ...walk(RES_DIR, ".xml")];
const ktFiles = walk(JAVA_DIR, ".kt");

// --- 1. XML well-formedness ------------------------------------------------
section("every Android XML file parses as well-formed XML");
const xmlErrors = [];
for (const file of xmlFiles) {
  const err = checkXmlWellFormed(read(file));
  if (err) xmlErrors.push(`${rel(file)}: ${err}`);
}
equal("all Android XML files are well-formed", xmlErrors.join("; "), "");

// --- 2. Zero raw hex outside colors.xml ------------------------------------
section("zero raw hex colors outside res/values*/colors.xml");
const rawHexRe = /#[0-9a-fA-F]{3,8}\b/g;
const colorCatalogs = new Set([
  "android/app/src/main/res/values/colors.xml",
  "android/app/src/main/res/values-night/colors.xml",
]);
const nonColorXml = xmlFiles.filter(
  (file) =>
    !colorCatalogs.has(rel(file)) &&
    !rel(file).includes("/strings.xml") &&
    !rel(file).includes("/res/xml/"),
);
const hexViolations = [];
for (const file of nonColorXml) {
  const body = read(file).replace(/<!--[\s\S]*?-->/g, "");
  for (const m of body.matchAll(rawHexRe)) {
    hexViolations.push(`${rel(file)}:${m[0]}`);
  }
}
equal("no raw hex in layouts, themes, styles, color selectors, or drawables", hexViolations.join(", "), "");

const ktHexViolations = [];
for (const file of ktFiles) {
  const code = read(file)
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/\/\/.*$/gm, "");
  if (/Color\.parseColor\s*\(/.test(code)) {
    ktHexViolations.push(`${rel(file)}:Color.parseColor`);
  }
}
equal("no Color.parseColor in Kotlin sources", ktHexViolations.join(", "), "");

// --- 3. Token parity with frontend/src/index.css ---------------------------
section("Android light and night tokens mirror frontend/src/index.css");
const cssClean = read(join(ROOT, "frontend/src/index.css")).replace(/\/\*[\s\S]*?\*\//g, "");
const cssDark = parseCssBlock(cssClean, ":root");
const cssLight = parseCssBlock(cssClean, '[data-theme="light"]');
const androidLight = parseAndroidColors(join(RES_DIR, "values/colors.xml"));
const androidDark = parseAndroidColors(join(RES_DIR, "values-night/colors.xml"));

const tokenPairs = [
  ["levix_bg", "--bg"],
  ["levix_bg_soft", "--bg-soft"],
  ["levix_rail", "--rail"],
  ["levix_panel", "--panel"],
  ["levix_panel_raised", "--panel-raised"],
  ["levix_panel_hover", "--panel-hover"],
  ["levix_selected", "--selected"],
  ["levix_border", "--line"],
  ["levix_border_soft", "--line-soft"],
  ["levix_stroke", "--stroke"],
  ["levix_text", "--text"],
  ["levix_text_muted", "--muted"],
  ["levix_text_faint", "--faint"],
  ["levix_blue", "--color-brand-blue"],
  ["levix_blue_deep", "--color-brand-blue-deep"],
  ["levix_cyan", "--brand-cyan"],
  ["levix_purple", "--color-brand-purple"],
  ["levix_ok", "--ok"],
  ["levix_warn", "--warn"],
  ["levix_danger", "--danger"],
  ["levix_danger_fill", "--danger-fill"],
  ["levix_info", "--info"],
];

for (const [androidName, cssVar] of tokenPairs) {
  equal(`light ${androidName} matches ${cssVar}`, androidLight.get(androidName), cssLight[cssVar]);
  equal(`dark ${androidName} matches ${cssVar}`, androidDark.get(androidName), cssDark[cssVar]);
}
for (const [androidName, cssVar] of [
  ["levix_mark_start", "--brand-mark-start"],
  ["levix_mark_mid", "--brand-mark-mid"],
  ["levix_mark_end", "--brand-mark-end"],
]) {
  equal(`light ${androidName} matches ${cssVar}`, androidLight.get(androidName), cssDark[cssVar]);
  equal(`dark ${androidName} matches ${cssVar}`, androidDark.get(androidName), cssDark[cssVar]);
}

// --- 4. Contrast checks on Android tokens ----------------------------------
section("Android semantic tokens meet WCAG AA contrast");
for (const [themeName, palette] of [
  ["light", androidLight],
  ["dark", androidDark],
]) {
  for (const surface of ["levix_bg", "levix_panel", "levix_panel_raised"]) {
    for (const fg of ["levix_text", "levix_text_muted", "levix_text_faint", "levix_cyan", "levix_ok", "levix_warn", "levix_danger", "levix_info"]) {
      const ratio = contrastRatio(palette.get(fg), palette.get(surface));
      ok(`${themeName}: ${fg} on ${surface} (${ratio.toFixed(2)}:1 >= 4.5)`, ratio >= 4.5);
    }
  }
  for (const [fg, bg] of [
    ["levix_on_solid", "levix_blue"],
    ["levix_on_solid", "levix_blue_deep"],
    ["levix_on_solid", "levix_danger_fill"],
    ["levix_on_warn", "levix_warn"],
    ["levix_ok", "levix_ok_soft"],
    ["levix_warn", "levix_warn_soft"],
    ["levix_danger", "levix_danger_soft"],
    ["levix_info", "levix_info_soft"],
    ["btn_disabled_text", "btn_disabled_bg"],
  ]) {
    const ratio = contrastRatio(palette.get(fg), palette.get(bg));
    ok(`${themeName}: ${fg} on ${bg} (${ratio.toFixed(2)}:1 >= 4.5)`, ratio >= 4.5);
  }
  const strokeRatio = contrastRatio(palette.get("levix_stroke"), palette.get("levix_panel"));
  ok(`${themeName}: levix_stroke on levix_panel (${strokeRatio.toFixed(2)}:1 >= 3.0)`, strokeRatio >= 3.0);
}

// --- 5. RTL logical attributes & touch target floor ------------------------
section("layouts use logical RTL attributes and 48dp touch floors");
const layoutFiles = walk(join(RES_DIR, "layout"), ".xml");
const physicalAttrRe =
  /\bandroid:(?:layout_marginLeft|layout_marginRight|paddingLeft|paddingRight|drawableLeft|drawableRight|layout_alignParentLeft|layout_alignParentRight|layout_toLeftOf|layout_toRightOf)=|\bandroid:gravity="[^"]*\b(?:left|right)\b/;
const physicalViolations = [];
const smallTouchViolations = [];
for (const file of layoutFiles) {
  const xml = read(file).replace(/<!--[\s\S]*?-->/g, "");
  if (physicalAttrRe.test(xml)) {
    physicalViolations.push(rel(file));
  }
  for (const m of xml.matchAll(/<[^>]*(?:ImageButton|Button)\b([^>]*)>/g)) {
    const attrs = m[1];
    for (const dim of attrs.matchAll(/android:layout_(?:width|height)="(\d+)dp"/g)) {
      if (Number(dim[1]) < 48) {
        smallTouchViolations.push(`${rel(file)}:${dim[0]}`);
      }
    }
  }
}
equal("no physical left/right layout attributes in layouts", physicalViolations.join(", "), "");
equal("no Button/ImageButton declares a dimension below 48dp", smallTouchViolations.join(", "), "");

// --- 6. Resource and ID referential integrity ------------------------------
section("every resource and ID referenced in Kotlin and XML exists");
const declared = {
  id: new Set(),
  layout: new Set(),
  drawable: new Set(),
  color: new Set(),
  dimen: new Set(),
  style: new Set(),
  attr: new Set(),
  string: new Set(),
  plurals: new Set(),
  animator: new Set(),
  font: new Set(),
};

for (const file of walk(RES_DIR, null)) {
  const r = rel(file);
  const name = basename(file).replace(/\.[^.]+$/, "");
  if (/\/res\/layout[^/]*\//.test(r)) declared.layout.add(name);
  if (/\/res\/drawable[^/]*\//.test(r)) declared.drawable.add(name);
  if (/\/res\/color[^/]*\//.test(r)) declared.color.add(name);
  if (/\/res\/animator[^/]*\//.test(r)) declared.animator.add(name);
  if (/\/res\/font[^/]*\//.test(r)) declared.font.add(name);
  if (!file.endsWith(".xml")) continue;
  const xml = read(file).replace(/<!--[\s\S]*?-->/g, "");
  for (const m of xml.matchAll(/@\+id\/([A-Za-z_]\w*)/g)) declared.id.add(m[1]);
  if (/\/res\/values[^/]*\//.test(r)) {
    for (const m of xml.matchAll(/<color\s+name="([^"]+)"/g)) declared.color.add(m[1]);
    for (const m of xml.matchAll(/<dimen\s+name="([^"]+)"/g)) declared.dimen.add(m[1]);
    for (const m of xml.matchAll(/<style\s+name="([^"]+)"/g)) declared.style.add(m[1]);
    for (const m of xml.matchAll(/<attr\s+name="([^"]+)"/g)) declared.attr.add(m[1]);
    for (const m of xml.matchAll(/<string\s+name="([^"]+)"/g)) declared.string.add(m[1]);
    for (const m of xml.matchAll(/<plurals\s+name="([^"]+)"/g)) declared.plurals.add(m[1]);
  }
}

const missingKtRefs = [];
for (const file of ktFiles) {
  const code = read(file)
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/\/\/.*$/gm, "");
  for (const m of code.matchAll(/\b(?<!android\.)R\.(id|layout|drawable|color|dimen|style|attr|string|plurals)\.([A-Za-z_]\w*)/g)) {
    const [, kind, rawName] = m;
    const key = kind === "style" ? rawName.replaceAll("_", ".") : rawName;
    const exists =
      declared[kind].has(rawName) ||
      (kind === "style" && [...declared.style].some((s) => s.replaceAll(".", "_") === rawName));
    if (!exists) missingKtRefs.push(`${rel(file)}:R.${kind}.${key}`);
  }
}
equal("every Kotlin R.* reference exists in res/", missingKtRefs.join(", "), "");

const missingXmlRefs = [];
for (const file of xmlFiles) {
  const xml = read(file).replace(/<!--[\s\S]*?-->/g, "");
  for (const m of xml.matchAll(/@(color|dimen|drawable|style|animator|font|string)\/([A-Za-z_][\w.]*)/g)) {
    const [, kind, name] = m;
    if (kind === "style" && /^(Widget\.(Material3|AppCompat)|Theme\.Material3|ThemeOverlay\.Material3|ShapeAppearance\.Material3|MaterialAlertDialog\.Material3)/.test(name)) {
      continue;
    }
    if (!declared[kind].has(name)) {
      missingXmlRefs.push(`${rel(file)}:@${kind}/${name}`);
    }
  }
}
equal("every XML @resource reference exists in res/", missingXmlRefs.join(", "), "");

// --- 7. AVD target integrity & reduced-motion guards -----------------------
section("AVD targets match vector groups and motion respects system setting");
const avdErrors = [];
for (const file of walk(join(RES_DIR, "drawable"), ".xml")) {
  const xml = read(file);
  if (!xml.includes("<animated-vector")) continue;
  const vectorMatch = xml.match(/android:drawable="@drawable\/([^"]+)"/);
  if (!vectorMatch) {
    avdErrors.push(`${rel(file)}: missing android:drawable`);
    continue;
  }
  const vectorFile = join(RES_DIR, "drawable", `${vectorMatch[1]}.xml`);
  const vectorXml = read(vectorFile);
  const vectorNames = new Set([...vectorXml.matchAll(/android:name="([^"]+)"/g)].map((m) => m[1]));
  for (const target of xml.matchAll(/<target[^>]*android:name="([^"]+)"/g)) {
    if (!vectorNames.has(target[1])) {
      avdErrors.push(`${rel(file)}: target "${target[1]}" missing from ${vectorMatch[1]}.xml`);
    }
  }
}
equal("every AVD target exists in its vector drawable", avdErrors.join("; "), "");

for (const name of ["ui/Motion.kt", "PanelActivity.kt"]) {
  const src = read(join(JAVA_DIR, "net/leviro/levix", name));
  ok(`${name} checks ValueAnimator.areAnimatorsEnabled()`, src.includes("ValueAnimator.areAnimatorsEnabled()"));
}
for (const name of ["MainActivity.kt", "SettingsActivity.kt", "CoachMarkOverlay.kt", "ui/PowerButton.kt"]) {
  const src = read(join(JAVA_DIR, "net/leviro/levix", name));
  ok(`${name} routes animations through Motion`, /\bMotion\.(enabled|riseIn)\b/.test(src));
}

section("native screens use shared LevixHeader outside scrolling content");
for (const [layout, scroller] of [
  ["activity_main.xml", "ScrollView"],
  ["activity_settings.xml", "ScrollView"],
  ["activity_media_hub.xml", "androidx.recyclerview.widget.RecyclerView"],
]) {
  // Tags start their own line, so a tag named inside a comment does not match.
  const xml = read(join(RES_DIR, "layout", layout));
  const headerAt = xml.search(/^\s*<net\.leviro\.levix\.ui\.LevixHeader\b/m);
  const scrollAt = xml.search(new RegExp(`^\\s*<${scroller.replaceAll(".", "\\.")}\\b`, "m"));
  ok(`${layout} declares LevixHeader`, headerAt !== -1);
  ok(`${layout} places LevixHeader outside ${scroller}`, headerAt !== -1 && scrollAt !== -1 && headerAt < scrollAt);
}

// --- 8. Arabic typography & docs contract ----------------------------------
section("Arabic typography safety and design-system docs");
const arStyles = read(join(RES_DIR, "values-ar/styles.xml"));
ok("values-ar/styles.xml zeros eyebrow letterSpacing", /<item name="android:letterSpacing">0<\/item>/.test(arStyles));
ok("values-ar/dimens.xml exists", statSync(join(RES_DIR, "values-ar/dimens.xml")).isFile());
ok(
  "values-v31/themes.xml configures platform splash screen",
  read(join(RES_DIR, "values-v31/themes.xml")).includes("windowSplashScreenAnimatedIcon"),
);
ok(
  "frontend/src/components/ui/README.md documents Android native UI rules",
  read(join(ROOT, "frontend/src/components/ui/README.md")).includes("## Android native UI"),
);

// --- 9. Style inheritance ----------------------------------------------------
// aapt2 gives a dotted style name without `parent` its prefix as the parent,
// and fails the build when no style has that name.
section("Android style inheritance");
const declarations = walk(RES_DIR, ".xml")
  .filter((file) => basename(join(file, "..")).startsWith("values"))
  .flatMap((file) => [
    ...read(file)
      .replace(/<!--[\s\S]*?-->/g, "")
      .matchAll(/<style\s+name="([^"]+)"([^>]*)>/g),
  ]);
const styleNames = new Set(declarations.map((m) => m[1]));
const orphans = declarations
  .filter(([, name, attrs]) => name.includes(".") && !attrs.includes("parent="))
  .map(([, name]) => name)
  .filter((name) => !styleNames.has(name.slice(0, name.lastIndexOf("."))));
equal("every implicit style parent exists", orphans.join(", "), "");

finish();
