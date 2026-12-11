import { spawnSync } from "node:child_process";
import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  rmdirSync,
  statSync,
  truncateSync,
  writeSync,
} from "node:fs";
import { join } from "node:path";
import { equal, finish, ok, require, section, useTempDataDir } from "./harness.mjs";

const dataDir = useTempDataDir("levix-logger-rotation");
const logger = require("./src/utils/logger.cjs");
const combined = join(dataDir, "logs", "combined.log");
const errors = join(dataDir, "logs", "error.log");
const limit = 150 * 1024;
logger.rotationLimits.combined = limit;
logger.rotationLimits.errors = limit;
const contents = (file) => readFileSync(file, "utf8");
const lines = (file) => contents(file).trim().split("\n").filter(Boolean);
const message = (label, i) => `${label}-${i} ${"x".repeat(2048)}`;
const writeUntil = (file, method, label, previous) => {
  for (let i = 0; i < 300; i++) {
    logger[method](message(label, i));
    if (existsSync(file) && contents(file) !== previous) return true;
  }
  return false;
};

section("combined rotation retains complete recent records and replaces its backup");
ok("first rotation occurred", writeUntil(`${combined}.1`, "info", "first"));
ok("live file is below the lowered limit", statSync(combined).size < limit);
ok("backup contains older records", contents(`${combined}.1`).includes("first-0 "));
ok("panel sees recent records", logger.readLogs().some((entry) => entry.msg.startsWith("first-")));
let complete = true;
try {
  for (const line of lines(combined)) JSON.parse(line);
} catch {
  complete = false;
}
ok("live file starts and ends with complete JSON records", complete);
const firstBackup = contents(`${combined}.1`);
ok("second rotation occurred", writeUntil(`${combined}.1`, "info", "second", firstBackup));
ok("second backup contains newer records", contents(`${combined}.1`).includes("second-"));
ok("no second backup is created", !existsSync(`${combined}.2`));

section("error rotation is independent and clear removes backups");
logger.clearLogs();
logger.rotationLimits.combined = 8 * 1024 * 1024;
ok("error rotation occurred", writeUntil(`${errors}.1`, "error", "error"));
ok("error live file is below its limit", statSync(errors).size < limit);
ok("combined did not rotate", !existsSync(`${combined}.1`));
logger.rotationLimits.combined = limit;
ok("combined backup exists too", writeUntil(`${combined}.1`, "info", "combined"));
logger.clearLogs();
ok("combined backup removed", !existsSync(`${combined}.1`));
ok("error backup removed", !existsSync(`${errors}.1`));
logger.error("after clear");
equal("combined still accepts writes", logger.readLogs().at(-1).msg, "after clear");
equal("error still accepts writes", JSON.parse(contents(errors)).msg, "after clear");

section("startup rotates an oversized existing file");
logger.clearLogs();
// A sparse file exercises the production startup limit without allocating 8 MiB of data.
truncateSync(combined, 8 * 1024 * 1024 + 1);
const fd = openSync(combined, "r+");
const record = Buffer.from(`\n${JSON.stringify({ time: 0, level: 30, msg: "startup tail" })}\n`);
writeSync(fd, record, 0, record.length, 8 * 1024 * 1024 + 1 - record.length);
closeSync(fd);
const restarted = spawnSync(process.execPath, ["--input-type=commonjs", "-e", `
  const logger = require(${JSON.stringify(require.resolve("./src/utils/logger.cjs"))});
  console.log(JSON.stringify(logger.readLogs()));
`], { encoding: "utf8", env: { ...process.env, LEVIX_ANDROID: "1" } });
equal("startup process exits successfully", restarted.status, 0);
ok("startup keeps the newest complete record", restarted.stdout.includes("startup tail"));
ok("startup created backup", existsSync(`${combined}.1`));
ok("startup live file is bounded", statSync(combined).size < 8 * 1024 * 1024);

section("rotation failure never reaches the logging caller");
logger.clearLogs();
mkdirSync(`${combined}.1`);
let threw = false;
try {
  for (let i = 0; i < 120; i++) logger.info(message("failure", i));
} catch {
  threw = true;
}
ok("failed backup copy does not throw", !threw);
rmdirSync(`${combined}.1`);
logger.clearLogs();
finish();
