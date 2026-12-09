// Fixed list of Android native runtime licence texts packaged from the pinned
// runtime archive (levix-node-runtime-24.22.1-android.tar.xz). Keeping the
// filenames frozen in code prevents any request parameter from reaching a file
// path when the control panel serves these texts.

const NATIVE_LICENSE_ENTRIES = Object.freeze([
  Object.freeze({
    id: "readme",
    label: "README (native runtime summary)",
    file: "README.md",
  }),
  Object.freeze({
    id: "c-ares",
    label: "c-ares 1.34.9 (MIT)",
    file: "c-ares-1.34.9-LICENSE.md",
  }),
  Object.freeze({
    id: "icu",
    label: "ICU 78.3 (Unicode-3.0)",
    file: "icu-78.3-LICENSE",
  }),
  Object.freeze({
    id: "libcxx",
    label: "libc++ 30 (Apache-2.0 WITH LLVM-exception)",
    file: "libcxx-llvm-9f872551-LICENSE.TXT",
  }),
  Object.freeze({
    id: "nodejs",
    label: "Node.js 24.22.1 (MIT)",
    file: "nodejs-24.22.1-LICENSE",
  }),
  Object.freeze({
    id: "openssl",
    label: "OpenSSL 3.6.5 (Apache-2.0)",
    file: "openssl-3.6.5-LICENSE.txt",
  }),
  Object.freeze({
    id: "sqlite",
    label: "SQLite 3.54.1 (blessing)",
    file: "sqlite-3.54.1-LICENSE.md",
  }),
  Object.freeze({
    id: "zlib",
    label: "zlib 1.3.2 (Zlib)",
    file: "zlib-1.3.2-LICENSE",
  }),
]);

const NATIVE_LICENSE_FILES = Object.freeze(NATIVE_LICENSE_ENTRIES.map((entry) => entry.file));

module.exports = {
  NATIVE_LICENSE_ENTRIES,
  NATIVE_LICENSE_FILES,
};
