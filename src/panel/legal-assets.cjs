// Reads THIRD-PARTY-NOTICES.md and native-licenses texts at require time and
// exports pre-serialized JSON responses.

const fs = require("node:fs");
const { assetPath } = require("../config/paths.cjs");
const { NATIVE_LICENSE_ENTRIES } = require("../config/native-licenses.cjs");

function loadNotices() {
  try {
    const content = fs.readFileSync(assetPath("THIRD-PARTY-NOTICES.md"), "utf8");
    return Object.freeze({
      status: 200,
      body: JSON.stringify({ success: true, content }),
    });
  } catch (error) {
    if (error?.code === "ENOENT" || error?.code === "ENOTDIR") {
      return Object.freeze({
        status: 404,
        body: JSON.stringify({ success: false, error: "Third-party notices not found" }),
      });
    }
    return Object.freeze({
      status: 500,
      body: JSON.stringify({ success: false, error: "Internal server error" }),
    });
  }
}

function loadNativeLicenses() {
  const dir = assetPath("native-licenses");
  let stat;
  try {
    stat = fs.statSync(dir);
  } catch (error) {
    if (error?.code === "ENOENT" || error?.code === "ENOTDIR") {
      return Object.freeze({
        status: 200,
        body: JSON.stringify({ success: true, available: false, files: [] }),
      });
    }
    return Object.freeze({
      status: 500,
      body: JSON.stringify({ success: false, error: "Internal server error" }),
    });
  }

  if (!stat.isDirectory()) {
    return Object.freeze({
      status: 200,
      body: JSON.stringify({ success: true, available: false, files: [] }),
    });
  }

  const files = [];
  for (const entry of NATIVE_LICENSE_ENTRIES) {
    try {
      const content = fs.readFileSync(assetPath("native-licenses", entry.file), "utf8");
      files.push({ id: entry.id, label: entry.label, file: entry.file, content });
    } catch (error) {
      if (error?.code === "ENOENT" || error?.code === "ENOTDIR") {
        return Object.freeze({
          status: 404,
          body: JSON.stringify({
            success: false,
            error: `Native runtime licence missing: ${entry.file}`,
          }),
        });
      }
      return Object.freeze({
        status: 500,
        body: JSON.stringify({ success: false, error: "Internal server error" }),
      });
    }
  }

  return Object.freeze({
    status: 200,
    body: JSON.stringify({ success: true, available: true, files }),
  });
}

const notices = loadNotices();
const nativeLicenses = loadNativeLicenses();

module.exports = Object.freeze({
  notices,
  nativeLicenses,
});
