#!/usr/bin/env bash
# Fetch the Android Node.js 24 runtime and stage it for jniLibs.
#
# Stages one directory per ABI under $CACHE/node-runtime:
#   arm64-v8a/     from the aarch64 half of the runtime archive
#   armeabi-v7a/   from the arm half of the runtime archive
# and the upstream native licence texts under $CACHE/node-runtime-licenses/.
#
# Termux is not required on the phone — only the ELF files are packaged into
# the APK. The default path downloads the one archive pinned in
# node-runtime.lock, checks its sha256 and size, and extracts it with
# node-runtime-archive.py. That archive is the only source of the Android
# Node runtime: this path never contacts Termux and never falls back to
# another Node. FFmpeg is built from source per ABI by build-ffmpeg-android.sh.
#
# Usage:
#   fetch-node-android.sh [abi ...]              # default: arm64-v8a armeabi-v7a
#   LEVIX_ANDROID_ABIS="arm64-v8a" ...           # same list via env (what Gradle reads)
#   fetch-node-android.sh --print-stamp <abi>    # print the stamp, stage nothing
#   fetch-node-android.sh --check-pins [file]    # validate a pin file offline, stage nothing
#   fetch-node-android.sh --update-pins          # refresh pins from Termux, stage nothing
#   fetch-node-android.sh --build-archive [dir]  # build the runtime archive, stage nothing
#
# Each staged runtime gets a stamp (node-runtime/<abi>/.levix-stamp) naming
# the recipes it was built from; Gradle recomputes it and refuses to package a
# runtime whose stamp is missing or different. See runtime_stamp() below.
#
# Google Play requires every 64-bit ELF to be 16 KB page aligned when the app
# targets API 35+, so the script verifies arm64-v8a and fails the build
# otherwise: segment alignment, a RELRO region that does not share a 16 KB
# page with writable data, and an NDK of r28 or newer (older ones get the
# RELRO layout wrong, and Play warns about them). 32-bit ABIs are exempt.
set -euo pipefail

SCRIPTS="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

CACHE="${LEVIX_NODE_CACHE:-$HOME/.cache/levix-android}"
BASE="https://packages.termux.dev/apt/termux-main"
PATCH="$CACHE/bin/patchelf"
PATCHELF_SHA256="ce84f2447fb7a8679e58bc54a20dc2b01b37b5802e12c57eece772a6f14bf3f0"
PATCHELF_BIN_SHA256="b699cb82300dfd08ea6c895d8829b46bea970cfa737fa34188d8256ca89404e5"
PATCHELF_URL="https://github.com/NixOS/patchelf/releases/download/0.18.0/patchelf-0.18.0-x86_64.tar.gz"
# Everything Node links against; must cover every DT_NEEDED of the node
# binary (verified below) apart from Bionic's own libc/libm/libdl.
PACKAGES_NEED=(nodejs-lts libc++ openssl c-ares libicu libsqlite zlib)
NATIVE_LICENSE_FILES=(
  README.md
  c-ares-1.34.9-LICENSE.md
  icu-78.3-LICENSE
  libcxx-llvm-9f872551-LICENSE.TXT
  nodejs-24.22.1-LICENSE
  openssl-3.6.5-LICENSE.txt
  sqlite-3.54.1-LICENSE.md
  zlib-1.3.2-LICENSE
)
PIN_FILE="$SCRIPTS/termux-packages.lock"
SUPPORTED_NODE_MAJOR=24

# ABI -> Termux repository architecture
termux_arch() {
  case "$1" in
    arm64-v8a) echo aarch64 ;;
    armeabi-v7a) echo arm ;;
    *) echo "unknown ABI: $1 (expected arm64-v8a or armeabi-v7a)" >&2; return 1 ;;
  esac
}

# The stamp written into every staged runtime as $RUNTIME_STAMP_FILE.
# node-runtime/<abi>/ is only rebuilt when this script runs, and Gradle
# packages whatever is there — so a recipe change (FFmpeg gaining libwebp)
# used to ship the binaries staged before it, silently. The stamp records the
# recipes that produced the directory: the first 16 hex characters of each
# input's sha256 (the same key build-ffmpeg-android.sh caches its build under).
# android/app/build.gradle.kts recomputes it from the repo and fails the build
# when it is missing or different. RUNTIME_STAMP_FILE, RUNTIME_STAMP_INPUTS and
# the line format must match runtimeStampFile / runtimeStampInputs there;
# tests/android-runtime-stamp.test.mjs holds the two sides together.
# termux-packages.lock, node-runtime.lock and node-runtime-archive.py are
# inputs with the scripts: a pin change or an extractor change has to restage,
# or the runtime built from the previous recipe stays in the APK.
RUNTIME_STAMP_FILE=".levix-stamp"
RUNTIME_STAMP_INPUTS=(build-ffmpeg-android.sh fetch-node-android.sh termux-packages.lock node-runtime.lock node-runtime-archive.py)

runtime_stamp() {
  local abi="$1" input
  echo "levix-runtime-stamp 1"
  echo "abi $abi"
  for input in "${RUNTIME_STAMP_INPUTS[@]}"; do
    echo "$input $(sha256sum "$SCRIPTS/$input" | cut -c1-16)"
  done
}

# One checker for the lock: offline validation, the rows the stager
# downloads, and the rewrite --update-pins does from the Termux indexes.
# The heredoc is quoted, so the Termux base URL and the supported major
# are passed in the environment rather than expanded into the program.
pins() {
  LEVIX_TERMUX_BASE="$BASE" LEVIX_NODE_MAJOR="$SUPPORTED_NODE_MAJOR" python3 - "$@" <<'PY'
import os
import re
import sys
import tempfile

ARCHES = ("aarch64", "arm")
SHA_RE = re.compile(r"^[0-9a-f]{64}$")
NODE_MAJOR = os.environ["LEVIX_NODE_MAJOR"]
HEADER = """# Termux packages the Android Node runtime is built from (ADR-001).
# These are the Termux packages the runtime archive is built from
# (--build-archive). A default build downloads the archive pinned in
# node-runtime.lock instead. Refresh with
#   bash android/scripts/fetch-node-android.sh --update-pins
# which refuses a nodejs-lts that is not Node 24, then rebuild the archive.
#
# arch package version sha256 url
"""


def upstream(version):
    # Drop an N: epoch and a trailing -N Termux revision.
    version = version.split(":", 1)[-1]
    return re.sub(r"-\d+$", "", version)


def parse_lock(path):
    rows = []
    problems = []
    with open(path, encoding="utf-8") as fh:
        for lineno, raw in enumerate(fh, 1):
            line = raw.strip()
            if not line or line.startswith("#"):
                continue
            fields = line.split()
            if len(fields) != 5:
                problems.append(f"{path}:{lineno}: expected 5 fields, got {len(fields)}")
                continue
            arch, package, version, sha, url = fields
            rows.append(
                {
                    "line": lineno,
                    "arch": arch,
                    "package": package,
                    "version": version,
                    "sha256": sha,
                    "url": url,
                }
            )
    return rows, problems


def row_problems(rows, need, label):
    """Rules for a list of pin rows. Returns problem lines and writes nothing."""
    problems = []
    need_list = list(need)
    need_set = set(need_list)
    by_arch = {arch: {} for arch in ARCHES}
    for row in rows:
        arch = row["arch"]
        package = row["package"]
        sha = row["sha256"]
        url = row["url"]
        line = row.get("line")
        where = f"{label}:{line}" if line else f"{label}: {arch} {package}"
        if arch not in ARCHES:
            problems.append(f"{where}: arch {arch} is not aarch64 or arm")
        if package not in need_set:
            problems.append(f"{where}: package {package} is not in the need list")
        if SHA_RE.fullmatch(sha) is None:
            problems.append(f"{where}: sha256 is not 64 lowercase hex")
        name = url.rsplit("/", 1)[-1]
        if not url.startswith("https://") or not name.endswith(f"_{arch}.deb"):
            problems.append(
                f"{where}: url must start with https:// and end with _{arch}.deb"
            )
        if arch in ARCHES:
            slot = by_arch[arch]
            if package in slot:
                problems.append(f"{where}: duplicate {package} for {arch}")
            else:
                slot[package] = row
    for arch in ARCHES:
        for package in need_list:
            if package not in by_arch[arch]:
                problems.append(f"{label}: missing {package} for {arch}")
    node_versions = {}
    for arch in ARCHES:
        row = by_arch[arch].get("nodejs-lts")
        if row is None:
            continue
        ver = upstream(row["version"])
        if ver.split(".", 1)[0] != NODE_MAJOR:
            problems.append(
                f"{label}: nodejs-lts {ver} for {arch} is not Node {NODE_MAJOR}"
            )
        node_versions[arch] = ver
    if (
        "aarch64" in node_versions
        and "arm" in node_versions
        and node_versions["aarch64"] != node_versions["arm"]
    ):
        problems.append(
            "{lock}: aarch64 and arm pin different nodejs-lts versions "
            "({aarch} vs {arm})".format(
                lock=label,
                aarch=node_versions["aarch64"],
                arm=node_versions["arm"],
            )
        )
    return problems


def cmd_check(lockfile, need):
    rows, problems = parse_lock(lockfile)
    problems.extend(row_problems(rows, need, lockfile))
    if problems:
        for problem in problems:
            print(problem, file=sys.stderr)
        sys.exit(1)
    ver = next(
        upstream(row["version"])
        for row in rows
        if row["arch"] == "aarch64" and row["package"] == "nodejs-lts"
    )
    print(
        "Pins OK: nodejs-lts {ver} for aarch64 and arm, {n} pinned files".format(
            ver=ver, n=len(rows)
        )
    )


def cmd_rows(lockfile, arch):
    rows, problems = parse_lock(lockfile)
    if problems:
        for problem in problems:
            print(problem, file=sys.stderr)
        sys.exit(1)
    for row in rows:
        if row["arch"] == arch:
            print("{sha} {url}".format(sha=row["sha256"], url=row["url"]))


def cmd_node_version(lockfile, arch):
    rows, problems = parse_lock(lockfile)
    if problems:
        for problem in problems:
            print(problem, file=sys.stderr)
        sys.exit(1)
    for row in rows:
        if row["arch"] == arch and row["package"] == "nodejs-lts":
            print(upstream(row["version"]))
            return
    print("{path}: no nodejs-lts row for {arch}".format(path=lockfile, arch=arch), file=sys.stderr)
    sys.exit(1)


def parse_index(path):
    """First record per package name, same walk as the old resolver."""
    seen = {}
    rec = {}

    def flush():
        name = rec.get("Package")
        if name and name not in seen:
            seen[name] = dict(rec)

    with open(path, encoding="utf-8") as fh:
        for line in fh:
            line = line.rstrip("\n")
            if not line:
                flush()
                rec = {}
                continue
            if ": " in line:
                key, value = line.split(": ", 1)
                rec.setdefault(key, value)
        flush()
    return seen


def write_atomic(path, text):
    directory = os.path.dirname(os.path.abspath(path)) or "."
    fd, tmp = tempfile.mkstemp(prefix=".termux-packages.lock.", dir=directory)
    try:
        with os.fdopen(fd, "w", encoding="utf-8", newline="\n") as fh:
            fh.write(text)
        os.replace(tmp, path)
    except BaseException:
        if os.path.exists(tmp):
            os.unlink(tmp)
        raise


def cmd_update(lockfile, index_aarch64, index_arm, need):
    indexes = {
        "aarch64": parse_index(index_aarch64),
        "arm": parse_index(index_arm),
    }
    missing = []
    for arch in ARCHES:
        for package in need:
            rec = indexes[arch].get(package)
            if (
                rec is None
                or not rec.get("Filename")
                or not rec.get("Version")
                or not rec.get("SHA256")
            ):
                missing.append("{pkg} for {arch}".format(pkg=package, arch=arch))
    if missing:
        print("missing Termux packages: " + ", ".join(missing), file=sys.stderr)
        sys.exit(1)
    offered = {}
    for arch in ARCHES:
        ver = upstream(indexes[arch]["nodejs-lts"]["Version"])
        offered[arch] = ver
        if ver.split(".", 1)[0] != NODE_MAJOR:
            print(
                "Termux offers nodejs-lts {ver} for {arch}, which is not Node {major}. "
                "The Android build stays on the current pins.".format(
                    ver=ver, arch=arch, major=NODE_MAJOR
                ),
                file=sys.stderr,
            )
            sys.exit(1)
    if offered["aarch64"] != offered["arm"]:
        print(
            "Termux offers nodejs-lts {aarch} for aarch64 and {arm} for arm. "
            "The Android build stays on the current pins.".format(
                aarch=offered["aarch64"], arm=offered["arm"]
            ),
            file=sys.stderr,
        )
        sys.exit(1)
    base = os.environ["LEVIX_TERMUX_BASE"].rstrip("/")
    new_rows = []
    for arch in ARCHES:
        for package in need:
            rec = indexes[arch][package]
            filename = rec["Filename"].lstrip("/")
            new_rows.append(
                {
                    "arch": arch,
                    "package": package,
                    "version": rec["Version"],
                    "sha256": rec["SHA256"].strip().lower(),
                    "url": base + "/" + filename,
                }
            )
    # Same rules as `check`. A bad index must not replace the lock on disk.
    problems = row_problems(new_rows, need, lockfile)
    if problems:
        for problem in problems:
            print(problem, file=sys.stderr)
        sys.exit(1)
    old = {}
    if os.path.exists(lockfile):
        old_rows, _problems = parse_lock(lockfile)
        for row in old_rows:
            old[(row["arch"], row["package"])] = row
    body = [HEADER.rstrip("\n")]
    changes = []
    for row in new_rows:
        arch = row["arch"]
        package = row["package"]
        version = row["version"]
        sha = row["sha256"]
        url = row["url"]
        body.append("{arch} {pkg} {ver} {sha} {url}".format(
            arch=arch, pkg=package, ver=version, sha=sha, url=url
        ))
        prev = old.get((arch, package))
        if prev is None:
            changes.append("added {arch} {pkg} {ver}".format(arch=arch, pkg=package, ver=version))
        elif prev["version"] != version:
            changes.append(
                "changed {arch} {pkg} {old} -> {new}".format(
                    arch=arch, pkg=package, old=prev["version"], new=version
                )
            )
        elif prev["sha256"] != sha or prev["url"] != url:
            changes.append(
                "changed {arch} {pkg} {ver} sha256 or url".format(
                    arch=arch, pkg=package, ver=version
                )
            )
    write_atomic(lockfile, "\n".join(body) + "\n")
    if changes:
        for line in changes:
            print(line)
    else:
        print("pins unchanged")


command = sys.argv[1]
if command == "check":
    cmd_check(sys.argv[2], sys.argv[3:])
elif command == "rows":
    cmd_rows(sys.argv[2], sys.argv[3])
elif command == "node-version":
    cmd_node_version(sys.argv[2], sys.argv[3])
elif command == "update":
    cmd_update(sys.argv[2], sys.argv[3], sys.argv[4], sys.argv[5:])
else:
    print("unknown pins command: {cmd}".format(cmd=command), file=sys.stderr)
    sys.exit(1)
PY
}

if [ "${1:-}" = "--print-stamp" ]; then
  termux_arch "${2:?usage: fetch-node-android.sh --print-stamp <abi>}" > /dev/null
  runtime_stamp "$2"
  exit 0
fi

if [ "${1:-}" = "--check-pins" ]; then
  pins check "${2:-$PIN_FILE}" "${PACKAGES_NEED[@]}"
  exit 0
fi

if [ "${1:-}" = "--update-pins" ]; then
  tmp="$(mktemp -d)"
  trap 'rm -rf "$tmp"' EXIT
  curl -fsSL "$BASE/dists/stable/main/binary-aarch64/Packages" -o "$tmp/Packages-aarch64"
  curl -fsSL "$BASE/dists/stable/main/binary-arm/Packages" -o "$tmp/Packages-arm"
  pins update "$PIN_FILE" "$tmp/Packages-aarch64" "$tmp/Packages-arm" "${PACKAGES_NEED[@]}"
  pins check "$PIN_FILE" "${PACKAGES_NEED[@]}"
  exit 0
fi

if [ "${1:-}" = "--build-archive" ]; then
  python3 "$SCRIPTS/node-runtime-archive.py" build \
    --lock "$PIN_FILE" \
    --debs "$CACHE/termux-debs" \
    --licenses "$CACHE/license-sources" \
    --out "${2:-$CACHE/runtime-archive}"
  exit 0
fi

pins check "$PIN_FILE" "${PACKAGES_NEED[@]}"

# The one runtime archive. A lock with any other shape is a hard error.
# Nothing in this path contacts Termux or downloads another Node.
RUNTIME_LOCK="$SCRIPTS/node-runtime.lock"
runtime_count=0
runtime_file=""
runtime_sha=""
runtime_size=""
runtime_url=""
while IFS= read -r runtime_line || [ -n "${runtime_line:-}" ]; do
  case "$runtime_line" in
    ""|\#*) continue ;;
  esac
  runtime_count=$((runtime_count + 1))
  if [ "$runtime_count" -gt 1 ]; then
    printf '%s\n' "$RUNTIME_LOCK: expected exactly one data row" >&2
    exit 1
  fi
  runtime_rest=""
  read -r runtime_file runtime_sha runtime_size runtime_url runtime_rest <<< "$runtime_line"
  if [ -n "$runtime_rest" ] || [ -z "$runtime_file" ] || [ -z "$runtime_sha" ] \
    || [ -z "$runtime_size" ] || [ -z "$runtime_url" ]; then
    printf '%s\n' "$RUNTIME_LOCK: expected 4 fields (file sha256 size url)" >&2
    exit 1
  fi
done < "$RUNTIME_LOCK"
if [ "$runtime_count" -ne 1 ]; then
  printf '%s\n' "$RUNTIME_LOCK: expected exactly one data row, got $runtime_count" >&2
  exit 1
fi
if [[ ! "$runtime_sha" =~ ^[0-9a-f]{64}$ ]]; then
  printf '%s\n' "$RUNTIME_LOCK: sha256 is not 64 lowercase hex" >&2
  exit 1
fi
if [[ ! "$runtime_size" =~ ^[0-9]+$ ]]; then
  printf '%s\n' "$RUNTIME_LOCK: size is not numeric" >&2
  exit 1
fi
if [[ "$runtime_url" != https://* ]]; then
  printf '%s\n' "$RUNTIME_LOCK: url does not start with https://" >&2
  exit 1
fi
runtime_node="$(pins node-version "$PIN_FILE" aarch64)"
runtime_expected="levix-node-runtime-${runtime_node}-android.tar.xz"
if [ "$runtime_file" != "$runtime_expected" ]; then
  printf '%s\n' "$RUNTIME_LOCK: file is $runtime_file, expected $runtime_expected" >&2
  exit 1
fi
mkdir -p "$CACHE/runtime-archive"
ARCHIVE="$CACHE/runtime-archive/$runtime_file"
if [ -f "$ARCHIVE" ] && [ "$(sha256sum "$ARCHIVE" | cut -c1-64)" = "$runtime_sha" ]; then
  echo "reuse $ARCHIVE"
else
  echo "GET $runtime_url"
  if ! curl -fL --retry 3 -o "$ARCHIVE.part" "$runtime_url"; then
    rm -f "$ARCHIVE.part"
    printf '%s\n' "Download failed: $runtime_url" >&2
    printf '%s\n' "The archive is the only source of the Android Node runtime." >&2
    printf '%s\n' "See \"Rebuilding the runtime archive\" in ANDROID.md." >&2
    exit 1
  fi
  runtime_have="$(sha256sum "$ARCHIVE.part" | cut -c1-64)"
  runtime_bytes="$(wc -c < "$ARCHIVE.part" | tr -d '[:space:]')"
  runtime_bad=0
  if [ "$runtime_have" != "$runtime_sha" ]; then
    printf '%s\n' "sha256 mismatch for $runtime_url" >&2
    printf '%s\n' "expected $runtime_sha" >&2
    printf '%s\n' "actual   $runtime_have" >&2
    runtime_bad=1
  fi
  if [ "$runtime_bytes" != "$runtime_size" ]; then
    printf '%s\n' "size mismatch for $runtime_url" >&2
    printf '%s\n' "expected $runtime_size" >&2
    printf '%s\n' "actual   $runtime_bytes" >&2
    runtime_bad=1
  fi
  if [ "$runtime_bad" -ne 0 ]; then
    rm -f "$ARCHIVE.part"
    exit 1
  fi
  mv "$ARCHIVE.part" "$ARCHIVE"
fi

if [ "$#" -gt 0 ]; then
  ABIS=("$@")
else
  ABIS=($(echo "${LEVIX_ANDROID_ABIS:-arm64-v8a armeabi-v7a}" | tr ',' ' '))
fi

mkdir -p "$CACHE/bin"

# A cached binary is reused only when its sha256 matches. Any other file is
# replaced from the pinned tarball, whose sha256 is checked before the binary's.
ensure_patchelf() {
  local tmp found bin_have
  if [ -f "$PATCH" ] && [ "$(sha256sum "$PATCH" | cut -c1-64)" = "$PATCHELF_BIN_SHA256" ]; then
    if [ ! -x "$PATCH" ]; then
      chmod +x "$PATCH"
    fi
    return 0
  fi
  echo "Downloading patchelf..." >&2
  tmp="$(mktemp -d)"
  if ! curl -fsSL -o "$tmp/patchelf.tgz" "$PATCHELF_URL"; then
    echo "patchelf download failed: $PATCHELF_URL" >&2
    rm -rf "$tmp"
    exit 1
  fi
  if [ "$(sha256sum "$tmp/patchelf.tgz" | cut -c1-64)" != "$PATCHELF_SHA256" ]; then
    echo "patchelf 0.18.0 tarball sha256 mismatch" >&2
    echo "expected $PATCHELF_SHA256" >&2
    echo "actual   $(sha256sum "$tmp/patchelf.tgz" | cut -c1-64)" >&2
    rm -rf "$tmp"
    exit 1
  fi
  tar -xzf "$tmp/patchelf.tgz" -C "$tmp"
  found="$(find "$tmp" -type f -name patchelf -print -quit)"
  if [ -z "$found" ]; then
    echo "patchelf tarball contains no patchelf binary" >&2
    rm -rf "$tmp"
    exit 1
  fi
  bin_have="$(sha256sum "$found" | cut -c1-64)"
  if [ "$bin_have" != "$PATCHELF_BIN_SHA256" ]; then
    echo "patchelf binary sha256 mismatch" >&2
    echo "expected $PATCHELF_BIN_SHA256" >&2
    echo "actual   $bin_have" >&2
    rm -rf "$tmp"
    exit 1
  fi
  cp "$found" "$PATCH.part"
  mv "$PATCH.part" "$PATCH"
  chmod +x "$PATCH"
  rm -rf "$tmp"
}

run_patchelf() {
  ensure_patchelf
  "$PATCH" "$@"
}

ensure_patchelf

# Stage the 8 verified native licence texts from the same pinned archive so
# stage-levix-app.sh copies them into assets/native-licenses/ and levix-app.zip.
LICENSES_DIR="$CACHE/node-runtime-licenses"
echo "==> staging native runtime licences into $LICENSES_DIR"
rm -rf "$LICENSES_DIR"
python3 "$SCRIPTS/node-runtime-archive.py" extract-licenses \
  --lock "$PIN_FILE" \
  --archive "$ARCHIVE" \
  --dest "$LICENSES_DIR"
for license_file in "${NATIVE_LICENSE_FILES[@]}"; do
  if [ ! -f "$LICENSES_DIR/$license_file" ] || [ -L "$LICENSES_DIR/$license_file" ] || [ ! -s "$LICENSES_DIR/$license_file" ]; then
    echo "ERROR: missing native runtime licence $LICENSES_DIR/$license_file" >&2
    exit 1
  fi
done

# Which library files each Termux package contributes. Globbed per arch so a
# soname bump upstream (libicu .so.78 -> .so.79, openssl .so.3 -> .so.4 ...)
# needs no change here — the new name is discovered and rewritten automatically.
# stage_globs() is the staging source of truth. GLOB_PATTERNS in
# node-runtime-archive.py must list the same patterns.
stage_globs() {
  case "$1" in
    libc++) echo "lib/libc++_shared.so" ;;
    c-ares) echo "lib/libcares.so*" ;;
    libsqlite) echo "lib/libsqlite3.so*" ;;
    openssl) echo "lib/libcrypto.so* lib/libssl.so*" ;;
    libicu) echo "lib/libicui18n.so* lib/libicuuc.so* lib/libicudata.so*" ;;
    zlib) echo "lib/libz.so*" ;;
  esac
}

# libfoo.so.3 -> libfoo_3.so ; libfoo.so -> libfoo.so
# Android's NativeLibraryHelper ignores anything in lib/<abi>/ that does not
# end in .so, so numeric soname suffixes must be folded into the filename.
sanitize_name() {
  local base="$1"
  if [[ "$base" == *.so ]]; then
    echo "$base"
  else
    echo "${base%%.so*}_${base##*.so.}.so"
  fi
}

verify_elfs() {
  # Checks every staged ELF: right machine for the ABI, and for 64-bit (a
  # Google Play requirement for apps targeting API 35+) that it loads on a
  # 16 KB-page device:
  #   - every PT_LOAD aligned to at least 16 KB;
  #   - PT_GNU_RELRO does not end partway into a 16 KB page that also holds
  #     writable data — the loader's mprotect() rounds out to the page and
  #     would make that data read-only (NDK r27 and older linked this way);
  #   - built with NDK r28+, which is what Play reads from .note.android.ident.
  local runtime="$1" abi="$2"
  python3 - "$runtime" "$abi" <<'PY'
import re
import struct
import sys
from pathlib import Path

PT_LOAD, PT_NOTE, PT_GNU_RELRO = 1, 4, 0x6474E552
PAGE_16K = 16384
MIN_NDK = 28

runtime, abi = Path(sys.argv[1]), sys.argv[2]
expect_machine = {"arm64-v8a": 0xB7, "armeabi-v7a": 0x28}[abi]  # AArch64 / ARM


def program_headers(data, is64):
    if is64:
        phoff = struct.unpack_from("<Q", data, 0x20)[0]
        phentsize, phnum = struct.unpack_from("<HH", data, 0x36)
    else:
        phoff = struct.unpack_from("<I", data, 0x1C)[0]
        phentsize, phnum = struct.unpack_from("<HH", data, 0x2A)
    for i in range(phnum):
        at = phoff + i * phentsize
        if is64:
            p_type, _, offset, vaddr, _, filesz, memsz, align = struct.unpack_from("<IIQQQQQQ", data, at)
        else:
            p_type, offset, vaddr, _, filesz, memsz, _, align = struct.unpack_from("<IIIIIIII", data, at)
        yield {"type": p_type, "offset": offset, "vaddr": vaddr,
               "filesz": filesz, "memsz": memsz, "align": align}


def ndk_version(data, phdrs):
    """The NDK named in .note.android.ident, None when the ELF has no such note."""
    for ph in phdrs:
        if ph["type"] != PT_NOTE:
            continue
        at, end = ph["offset"], ph["offset"] + ph["filesz"]
        while at + 12 <= end:
            namesz, descsz, _ = struct.unpack_from("<III", data, at)
            name = data[at + 12:at + 12 + namesz].rstrip(b"\0")
            desc_at = at + 12 + ((namesz + 3) & ~3)
            if name == b"Android":
                if descsz < 4 + 64:
                    return "(unversioned)"  # old NDKs recorded only the API level
                return data[desc_at + 4:desc_at + 68].split(b"\0")[0].decode() or "unknown"
            at = desc_at + ((descsz + 3) & ~3)
    return None


failures = []
for so in sorted(runtime.glob("*.so")):
    data = so.read_bytes()
    if data[:4] != b"\x7fELF":
        failures.append(f"{so.name}: not an ELF")
        continue
    is64 = data[4] == 2
    machine = struct.unpack_from("<H", data, 0x12)[0]
    if machine != expect_machine:
        failures.append(f"{so.name}: wrong machine 0x{machine:x}")
        continue
    phdrs = list(program_headers(data, is64))
    loads = [ph for ph in phdrs if ph["type"] == PT_LOAD]
    min_align = PAGE_16K if is64 else 4096
    for ph in loads:
        if ph["align"] < min_align:
            failures.append(
                f"{so.name}: PT_LOAD aligned to {ph['align']} < {min_align} "
                f"({'16 KB page size requirement' if is64 else 'page size'})"
            )
            break
    if not is64:
        continue
    for relro in (ph for ph in phdrs if ph["type"] == PT_GNU_RELRO):
        relro_end = relro["vaddr"] + relro["memsz"]
        page_end = -(-relro_end // PAGE_16K) * PAGE_16K
        if relro_end == page_end:
            continue
        if any(ph["vaddr"] < page_end and ph["vaddr"] + ph["memsz"] > relro_end for ph in loads):
            failures.append(
                f"{so.name}: RELRO ends at 0x{relro_end:x}, inside a 16 KB page that also "
                f"holds writable data (crashes on 16 KB-page devices)"
            )
    ndk = ndk_version(data, phdrs)
    if ndk is not None:
        match = re.match(r"r(\d+)", ndk)
        if not match or int(match.group(1)) < MIN_NDK:
            failures.append(f"{so.name}: built with NDK {ndk}; Google Play needs r{MIN_NDK}+ for 16 KB devices")
if failures:
    print("ELF verification failed for " + abi + ":", file=sys.stderr)
    for f in failures:
        print("  " + f, file=sys.stderr)
    sys.exit(1)
print(f"ELF verification passed for {abi}: machine, alignment, RELRO and NDK OK")
PY
}

for ABI in "${ABIS[@]}"; do
  ARCH="$(termux_arch "$ABI")"
  WORKDIR="$CACHE/termux-node24-$ARCH"
  RUNTIME="$CACHE/node-runtime/$ABI"
  mkdir -p "$WORKDIR"

  echo "==> [$ABI] extracting Node runtime archive ($ARCH)..."
  rm -rf "$WORKDIR/root"
  mkdir -p "$WORKDIR/root"
  python3 "$SCRIPTS/node-runtime-archive.py" extract \
    --lock "$PIN_FILE" \
    --archive "$ARCHIVE" \
    --arch "$ARCH" \
    --dest "$WORKDIR/root/data/data/com.termux/files"

  PREFIX="$WORKDIR/root/data/data/com.termux/files/usr"

  copy_real() {
    local src="$1" dest="$2"
    cp -a "$(readlink -f "$src")" "$dest"
    chmod 755 "$dest"
  }

  echo "==> [$ABI] staging $RUNTIME"
  rm -rf "$RUNTIME"
  mkdir -p "$RUNTIME"
  copy_real "$PREFIX/bin/node" "$RUNTIME/libnode.so"

  # process.version is stored as the C string "\0v<version>\0".
  expected_node="$(pins node-version "$PIN_FILE" "$ARCH")"
  python3 - "$RUNTIME/libnode.so" "$expected_node" "$SUPPORTED_NODE_MAJOR" <<'PY'
import sys
path, version, major = sys.argv[1:]
data = open(path, "rb").read()
needle = b"\0v" + version.encode("ascii") + b"\0"
if version.split(".", 1)[0] != major or needle not in data:
    print(f"{path}: expected Node {version} (major {major})", file=sys.stderr)
    sys.exit(1)
PY

  # Stage every dependency library, renaming versioned SONAMEs
  # (libcrypto.so.3 -> libcrypto_3.so) as we go. Renames are keyed by the
  # library's SONAME — the string dependents carry in DT_NEEDED — which can
  # differ from the real filename (Termux ships libicui18n.so.78.3 with
  # SONAME libicui18n.so.78).
  RENAMES="$WORKDIR/renames.txt"
  : > "$RENAMES"
  staged_sources=()
  for pkg in "${PACKAGES_NEED[@]}"; do
    [ "$pkg" = "nodejs-lts" ] && continue
    for glob in $(stage_globs "$pkg"); do
      for src in "$PREFIX"/$glob; do
        [ -f "$src" ] || continue
        real="$(readlink -f "$src")"
        # Skip static archives and files already staged through another glob.
        case "$real" in *.a) continue ;; esac
        already=0
        for seen in "${staged_sources[@]:-}"; do
          [ "$seen" = "$real" ] && already=1 && break
        done
        [ "$already" = "1" ] && continue
        staged_sources+=("$real")
        soname="$(run_patchelf --print-soname "$real" 2>/dev/null || true)"
        if [ -z "$soname" ]; then
          # No SONAME in the ELF (some Termux libs are built without one):
          # dependents reference the plain .so symlink name instead.
          soname="$(basename "$src")"
        fi
        new="$(sanitize_name "$soname")"
        copy_real "$real" "$RUNTIME/$new"
        if [ "$new" != "$soname" ]; then
          run_patchelf --set-soname "$new" "$RUNTIME/$new" < /dev/null
          echo "$soname,$new" >> "$RENAMES"
        fi
      done
    done
  done

  # Rewrite DT_NEEDED entries everywhere so every staged library refers to
  # the renamed files (libssl needs libcrypto, libicuuc needs libicudata,
  # node needs them all). No subprocess may inherit the loop's stdin, or it
  # eats the renames file and later entries are skipped silently.
  for f in "$RUNTIME"/*.so; do
    needed="$(run_patchelf --print-needed "$f" | tr '\n' ' ')"
    while IFS=, read -r old new; do
      [ -z "$old" ] && continue
      case " $needed " in
        *" $old "*)
          run_patchelf --replace-needed "$old" "$new" "$f" < /dev/null
          needed="${needed/ $old / $new }"
          ;;
      esac
    done < "$RENAMES"
  done

  # Every non-system dependency of every staged ELF must now resolve to a
  # file in the runtime directory, or the on-device linker will fail.
  missing=0
  for f in "$RUNTIME"/*.so; do
    # Command substitution keeps patchelf's status. A process substitution
    # would hide a failure and this runtime would still be stamped.
    needed_list="$(run_patchelf --print-needed "$f")"
    while read -r need; do
      # A here-string always yields one read, so an empty list is a blank line.
      [ -z "$need" ] && continue
      case " libc.so libm.so libdl.so " in *" $need "*) continue ;; esac
      if [ ! -f "$RUNTIME/$need" ]; then
        echo "ERROR: $(basename "$f") needs $need but it was not staged" >&2
        missing=1
      fi
    done <<< "$needed_list"
  done
  if [ "$missing" != "0" ]; then
    exit 1
  fi

  # FFmpeg links against Bionic only, so it takes no $ORIGIN runpath: staged
  # after the rewrite, it keeps exactly the segment layout the NDK linked.
  for f in "$RUNTIME"/*; do
    run_patchelf --set-rpath '$ORIGIN' "$f"
  done
  bash "$SCRIPTS/build-ffmpeg-android.sh" "$ABI" "$RUNTIME/libffmpeg.so"

  verify_elfs "$RUNTIME" "$ABI"

  # Last, so a run that stops anywhere above leaves no stamp (the directory
  # was emptied at the start) and Gradle refuses the half-staged runtime.
  runtime_stamp "$ABI" > "$RUNTIME/$RUNTIME_STAMP_FILE"

  echo "==> [$ABI] runtime ready:"
  ls -lh "$RUNTIME" | tail -n +2
  run_patchelf --print-needed "$RUNTIME/libnode.so"
  sha256sum "$RUNTIME"/*.so
done

echo "Done. Runtimes staged under $CACHE/node-runtime for: ${ABIS[*]}"
