// Android edge-to-edge wiring, checked as text: no Gradle, no emulator.
// Every host window goes through SystemBars.applyEdgeToEdge(), and no host
// source reaches the window APIs Android 15 deprecates. The release dex check
// that covers library code runs in CI (scripts/android-window-api-report.mjs);
// its parser is exercised here on fixed dexdump and mapping text.

import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import {
  findWindowApiSites,
  parseMapping,
  report,
  retrace,
} from "../scripts/android-window-api-report.mjs";
import { equal, finish, ok, ROOT, section } from "./harness.mjs";

const SRC = join(ROOT, "android/app/src/main");

function walk(dir, ext) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return walk(path, ext);
    return path.endsWith(ext) ? [path] : [];
  });
}

const read = (path) => readFileSync(path, "utf8");
const kotlin = walk(join(SRC, "java"), ".kt");

section("host sources avoid the deprecated window APIs");

const deprecated = [
  ["Window.setStatusBarColor", /\bstatusBarColor\b|setStatusBarColor/],
  ["Window.setNavigationBarColor", /\bnavigationBarColor\b|setNavigationBarColor/],
  ["LAYOUT_IN_DISPLAY_CUTOUT_MODE_SHORT_EDGES", /SHORT_EDGES/],
  ["androidx.activity enableEdgeToEdge()", /\benableEdgeToEdge\b|SystemBarStyle/],
];
for (const [label, pattern] of deprecated) {
  // SystemBars.kt names the APIs it replaces in its documentation only.
  const users = kotlin
    .filter((file) => !file.endsWith("/SystemBars.kt"))
    .filter((file) => pattern.test(read(file)))
    .map((file) => relative(ROOT, file));
  equal(`no Kotlin source uses ${label}`, users.join(", "), "");
}
const helper = read(join(SRC, "java/net/leviro/levix/SystemBars.kt"));
const code = helper.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");
ok("SystemBars code calls none of them", !deprecated.some(([, pattern]) => pattern.test(code)));
const themes = walk(join(SRC, "res"), ".xml").filter((file) => /\/values[^/]*\//.test(file));
ok(
  "no theme sets the shortEdges cutout mode",
  !themes.some((file) => /windowLayoutInDisplayCutoutMode">\s*shortEdges/.test(read(file))),
);
ok(
  "API 30+ theme sets the always cutout mode",
  /windowLayoutInDisplayCutoutMode">always</.test(read(join(SRC, "res/values-v30/themes.xml"))),
);

section("every activity is edge-to-edge and pads from insets");

const manifest = read(join(SRC, "AndroidManifest.xml"));
const activities = [...manifest.matchAll(/<activity\s+android:name="([^"]+)"/g)].map((m) => m[1]);
ok("manifest declares four activities", activities.length === 4);
const uiActivities = activities.filter((name) => name !== ".ShareTargetActivity");
ok(
  "ShareTargetActivity is a headless trampoline",
  !read(join(SRC, "java/net/leviro/levix/ShareTargetActivity.kt")).includes("setContentView") &&
    read(join(SRC, "java/net/leviro/levix/ShareTargetActivity.kt")).includes("finish()"),
);
for (const name of uiActivities) {
  const file = join(
    SRC,
    "java/net/leviro/levix",
    `${name.replace(/^\./, "").replaceAll(".", "/")}.kt`,
  );
  const source = read(file);
  ok(`${name} applies SystemBars`, source.includes("SystemBars.applyEdgeToEdge(window)"));
  ok(
    `${name} pads from systemBars and displayCutout`,
    /Type\.systemBars\(\) or\s+WindowInsetsCompat\.Type\.displayCutout\(\)/.test(source),
  );
}
const hasTextInput = (name) => {
  const base = name.replace(/^\./, "").replaceAll(".", "/");
  return /EditText|WebView/.test(read(join(SRC, "java/net/leviro/levix", `${base}.kt`)));
};
for (const name of activities.filter(hasTextInput)) {
  const base = name.replace(/^\./, "").replaceAll(".", "/");
  ok(
    `${name} has text input and pads for the keyboard`,
    read(join(SRC, "java/net/leviro/levix", `${base}.kt`)).includes("Type.ime()"),
  );
}
const viewer = read(join(SRC, "java/net/leviro/levix/media/StatusViewer.kt"));
ok(
  "full-screen status viewer pads from insets",
  viewer.includes("setDecorFitsSystemWindows(it, false)") &&
    viewer.includes("Type.displayCutout()"),
);

section("release dex report parser");

const dexdump = `
Class #0            -
  Class descriptor  : 'Lo/f;'
  Virtual methods   -
    #0              : (in Lo/f;)
      name          : 'a'
      type          : '(Landroid/view/Window;)V'
      code          -
000ad4: 1211                                   |0004: const/4 v1, #int 1 // #1
000ad6: 5901 5678                              |0005: iput v1, v0, Landroid/view/WindowManager$LayoutParams;.layoutInDisplayCutoutMode:I // field@5678
    #1              : (in Lo/f;)
      name          : 'b'
      type          : '(Landroid/view/Window;)V'
      code          -
000b04: 1231                                   |0004: const/4 v1, #int 3 // #3
000b06: 5901 5678                              |0005: iput v1, v0, Landroid/view/WindowManager$LayoutParams;.layoutInDisplayCutoutMode:I // field@5678
Class #1            -
  Class descriptor  : 'Lo/g;'
  Direct methods    -
    #0              : (in Lo/g;)
      name          : 'c'
      type          : '(Landroid/view/Window;I)V'
      code          -
000c10: 6e20 1234 1200                         |0000: invoke-virtual {v2, v1}, Landroid/view/Window;.setStatusBarColor:(I)V // method@1234
000c16: 6e20 1235 1200                         |0003: invoke-virtual {v2, v1}, Landroid/view/Window;.setNavigationBarColor:(I)V // method@1235
000c1c: 6e10 1236 0200                         |0006: invoke-virtual {v2}, Landroid/view/Window;.getDecorView:()Landroid/view/View; // method@1236
`;
const mapping = `# compiler: R8
androidx.activity.EdgeToEdgeApi28 -> o.f:
# {"id":"sourceFile","fileName":"EdgeToEdge.kt"}
    1:5:void adjustLayoutInDisplayCutoutMode(android.view.Window):291:295 -> a
    1:5:void setUp(android.view.Window):300:305 -> b
com.google.android.material.bottomsheet.BottomSheetDialog -> o.g:
    1:1:void com.google.android.material.internal.EdgeToEdgeUtils.setStatusBarColor(android.view.Window,int):151:151 -> c
    2:2:void onCreate(android.os.Bundle):139:139 -> c
`;
const sites = findWindowApiSites(dexdump);
equal(
  "finds SHORT_EDGES, both bar colours, and skips ALWAYS",
  sites.map((site) => `${site.api}@${site.className}.${site.method}`).join(" "),
  "layoutInDisplayCutoutMode = SHORT_EDGES@o.f.a android.view.Window.setStatusBarColor@o.g.c android.view.Window.setNavigationBarColor@o.g.c",
);
const classes = parseMapping(mapping);
equal(
  "retraces an obfuscated method",
  retrace(sites[0], classes).join(),
  "androidx.activity.EdgeToEdgeApi28.adjustLayoutInDisplayCutoutMode",
);
equal(
  "retrace keeps inlined library methods",
  retrace(sites[1], classes).join(),
  "com.google.android.material.bottomsheet.BottomSheetDialog.onCreate,com.google.android.material.internal.EdgeToEdgeUtils.setStatusBarColor",
);
equal(
  "unmapped class stays obfuscated",
  retrace({ className: "x.y", method: "z" }, classes).join(),
  "x.y.z",
);
ok("empty report says none found", report([], classes).includes("None found."));

finish();
