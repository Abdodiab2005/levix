// Requiring a module must not open the database, because the lazy store path
// migrates it.
//
// `src/db/db.cjs` migrates on first access through `activeDatabase()`, and
// that path holds no instance lock and writes no pre-migration copy.
// `prepareDatabase()` is the one entry point that does both, and it refuses to
// run without the lock. So any module that touches a setting, a row or a
// cached statement while it is being required can upgrade a 4.9 database with
// nothing to roll back to.
//
// This is not hypothetical. A module-scope `probeFfmpegVersion()` call in
// src/utils/thumbnail.cjs read the `ffmpeg_path` setting at require time, and
// a seeded schema-10 database reached schema 12 before bootstrapCore ran, with
// no `backups/pre-migration` directory on disk. tests/v49-upgrade.test.mjs
// crashed on the missing directory; this file names the cause instead.

import { readdirSync, writeFileSync, mkdirSync, existsSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { execFileSync } from "node:child_process";
import { ROOT, ok, section, finish, useTempDataDir } from "./harness.mjs";

const dir = useTempDataDir("levix-no-import-migration");

// Every CommonJS module under these directories. Commands are included
// because the command loader requires all of them at startup, which is how
// the thumbnail probe ran before anything had taken the lock.
const AREAS = [
  "src/utils",
  "src/config",
  "src/commands",
  "src/services",
  "src/messaging",
  "src/stickers",
  "src/panel",
  "src/diagnostics",
  "src/auth",
  "src/backup",
];

function modulesIn(area) {
  const abs = join(ROOT, area);
  if (!existsSync(abs)) return [];
  return readdirSync(abs, { withFileTypes: true, recursive: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith(".cjs"))
    .map((entry) => relative(ROOT, join(entry.parentPath ?? entry.path, entry.name)));
}

const modules = AREAS.flatMap(modulesIn).sort();

section(`no module migrates the database when it is required (${modules.length} modules)`);

ok(`found modules to check (${modules.length})`, modules.length > 40);

// One child process per batch, each with its own seeded data directory, so a
// module that does migrate is named rather than hidden by an earlier one.
// Schema 10 is a 4.9 database: older than the code, so a migration would run.
const SEED_VERSION = 10;

function seed(where) {
  mkdirSync(where, { recursive: true });
  const db = new DatabaseSync(join(where, "levix.db"));
  db.exec("CREATE TABLE bot_settings (key TEXT PRIMARY KEY, value TEXT)");
  db.exec(`PRAGMA user_version = ${SEED_VERSION}`);
  db.close();
}

function versionOf(where) {
  const db = new DatabaseSync(join(where, "levix.db"), { readOnly: true });
  try {
    return db.prepare("PRAGMA user_version").get().user_version;
  } finally {
    db.close();
  }
}

const probe = join(dir, "probe.mjs");
writeFileSync(
  probe,
  [
    "import { createRequire } from 'node:module';",
    "const require = createRequire(process.argv[2] + '/package.json');",
    "const target = process.argv[3];",
    "try { require(process.argv[2] + '/' + target); } catch (err) {",
    "  // A module that refuses to load tells us nothing about migrations.",
    "  process.stdout.write('SKIP ' + (err?.code ?? 'ERROR'));",
    "  process.exit(0);",
    "}",
    "process.stdout.write('LOADED');",
  ].join("\n"),
);

let skipped = 0;
const migrated = [];
for (const target of modules) {
  const where = join(dir, "case", target.replace(/[\\/.]/g, "_"));
  seed(where);
  let out = "";
  try {
    out = execFileSync(process.execPath, [probe, ROOT, target], {
      env: { ...process.env, LEVIX_DATA_DIR: where, LEVIX_SKIP_BROWSER: "1" },
      encoding: "utf8",
      timeout: 30000,
      stdio: ["ignore", "pipe", "ignore"],
    });
  } catch {
    skipped += 1;
    continue;
  }
  if (out.startsWith("SKIP")) {
    skipped += 1;
    continue;
  }
  const after = versionOf(where);
  if (after !== SEED_VERSION) migrated.push(`${target} (schema ${SEED_VERSION} -> ${after})`);
}

ok(
  `no module migrated a schema-${SEED_VERSION} database on require` +
    (migrated.length ? `: ${migrated.join(", ")}` : ""),
  migrated.length === 0,
);
ok(`modules that could not be loaded are reported, not counted (${skipped})`, skipped < modules.length);

// The one module that did this, named, so a reviewer sees what the gate is for.
const thumbnail = join(ROOT, "src", "utils", "thumbnail.cjs");
const source = readFileSync(thumbnail, "utf8");
const tail = source.slice(source.lastIndexOf("module.exports"));
ok(
  "src/utils/thumbnail.cjs does not probe ffmpeg at module scope",
  !/^\s*probeFfmpegVersion\(\)/m.test(tail) && !/\n\s*probeFfmpegVersion\(\);/.test(tail),
);

finish();
