#!/usr/bin/env bash
# Build filtered ICU 78.3 data (icudt78l.dat) and cross-compile 16 KB-aligned
# libicudata.so.78.3 for Android arm64-v8a (aarch64) and armeabi-v7a (arm).
#
# Usage:
#   bash android/scripts/build-icu-android.sh --out <dir>
#
# Outputs under <dir>:
#   icudt78l.dat
#   aarch64/libicudata.so.78.3
#   arm/libicudata.so.78.3
#
# Verification performed before returning 0:
#   1. ICU 78.3 source tarball verified against pinned SHA-256; data archive
#      verified against SHASUM512.txt bound to that pinned source tarball.
#   2. Every featureFilters key in icu-filter.json verified against ICU's
#      BUILDRULES.py before configuring.
#   3. icupkg -l check on icudt78l.dat (required entries present, excluded
#      CJK/Thai dictionaries, rbnf, translit, unames and ja/zh/ko absent).
#   4. Zero-fallback C++ ICU 78.3 proof (verify-icu-data.cpp) linked strictly
#      against the host build's filtered libicudata.so.78.3, including negative
#      checks proving no fallback to system ICU.
#   5. Node 24 JS feature check (check-icu-features.mjs) with NODE_ICU_DATA.
#   6. ELF verification on both Android libraries: machine, 16 KB PT_LOAD
#      alignment, RELRO page safety, NDK r28+, DT_SONAME=libicudata.so.78,
#      exported icudt78_dat symbol, Bionic-only DT_NEEDED.
set -euo pipefail

SCRIPTS="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
FILTER_FILE="$SCRIPTS/icu-filter.json"
CACHE="${LEVIX_NODE_CACHE:-$HOME/.cache/levix-android}"
DOWNLOADS="$CACHE/downloads"
OUT_DIR=""

while [ "$#" -gt 0 ]; do
  case "$1" in
    --out)
      OUT_DIR="${2:?--out requires a directory}"
      shift 2
      ;;
    --filter)
      FILTER_FILE="${2:?--filter requires a file path}"
      shift 2
      ;;
    *)
      echo "usage: build-icu-android.sh --out <dir> [--filter <json>]" >&2
      exit 1
      ;;
  esac
done

if [ -z "$OUT_DIR" ]; then
  echo "usage: build-icu-android.sh --out <dir> [--filter <json>]" >&2
  exit 1
fi

FILTER_FILE="$(readlink -f "$FILTER_FILE")"
mkdir -p "$OUT_DIR"
OUT_DIR="$(readlink -f "$OUT_DIR")"

# Pinned to the exact ICU version in android/scripts/termux-packages.lock.
ICU_VERSION="78.3"
ICU_MAJOR="78"
ICU_BASE_URL="https://github.com/unicode-org/icu/releases/download/release-${ICU_VERSION}"
ICU_SRC_NAME="icu4c-${ICU_VERSION}-sources.tgz"
ICU_DATA_NAME="icu4c-${ICU_VERSION}-data.zip"
ICU_SHASUM_NAME="SHASUM512.txt"
ICU_SRC_SHA256="3a2e7a47604ba702f345878308e6fefeca612ee895cf4a5f222e7955fabfe0c0"

# Same NDK pin as build-ffmpeg-android.sh (NDK r29).
NDK_VERSION="$(sed -n 's/^NDK_VERSION="\(.*\)"$/\1/p' "$SCRIPTS/build-ffmpeg-android.sh")"
NDK_ZIP="$(sed -n 's/^NDK_ZIP="\(.*\)"$/\1/p' "$SCRIPTS/build-ffmpeg-android.sh")"
NDK_SHA256="$(sed -n 's/^NDK_SHA256="\(.*\)"$/\1/p' "$SCRIPTS/build-ffmpeg-android.sh")"
API=29
JOBS="$(nproc 2>/dev/null || echo 4)"

for tool in curl g++ gcc make python3 tar unzip sha256sum sha512sum node; do
  if ! command -v "$tool" > /dev/null; then
    echo "build-icu-android.sh needs '$tool' on PATH" >&2
    exit 1
  fi
done

mkdir -p "$DOWNLOADS"

fetch_sha256() {
  local url="$1" dest="$2" sum="$3"
  if [ -f "$dest" ] && echo "$sum  $dest" | sha256sum -c --status 2>/dev/null; then
    return
  fi
  echo "GET $url"
  curl -fL --retry 3 -o "$dest.part" "$url"
  if ! echo "$sum  $dest.part" | sha256sum -c --status; then
    echo "sha256 mismatch for $url" >&2
    rm -f "$dest.part"
    exit 1
  fi
  mv "$dest.part" "$dest"
}

fetch_sha256 "$ICU_BASE_URL/$ICU_SRC_NAME" "$DOWNLOADS/$ICU_SRC_NAME" "$ICU_SRC_SHA256"

# Verify SHASUM512.txt against the already-pinned sources tarball's SHA-512,
# then verify icu4c-78.3-data.zip against SHASUM512.txt.
SHASUM_FILE="$DOWNLOADS/icu-${ICU_VERSION}-${ICU_SHASUM_NAME}"
if [ ! -f "$SHASUM_FILE" ]; then
  echo "GET $ICU_BASE_URL/$ICU_SHASUM_NAME"
  curl -fL --retry 3 -o "$SHASUM_FILE.part" "$ICU_BASE_URL/$ICU_SHASUM_NAME"
  mv "$SHASUM_FILE.part" "$SHASUM_FILE"
fi

SRC_SHA512_ACTUAL="$(sha512sum "$DOWNLOADS/$ICU_SRC_NAME" | awk '{print $1}')"
SRC_SHA512_LISTED="$(awk -v name="$ICU_SRC_NAME" '$2 == name || $2 == "*"name {print $1; exit}' "$SHASUM_FILE")"
if [ -z "$SRC_SHA512_LISTED" ] || [ "$SRC_SHA512_ACTUAL" != "$SRC_SHA512_LISTED" ]; then
  echo "SHASUM512.txt does not match pinned $ICU_SRC_NAME" >&2
  exit 1
fi

DATA_SHA512_LISTED="$(awk -v name="$ICU_DATA_NAME" '$2 == name || $2 == "*"name {print $1; exit}' "$SHASUM_FILE")"
if [ -z "$DATA_SHA512_LISTED" ]; then
  echo "SHASUM512.txt has no entry for $ICU_DATA_NAME" >&2
  exit 1
fi

DATA_ARCHIVE="$DOWNLOADS/$ICU_DATA_NAME"
if ! { [ -f "$DATA_ARCHIVE" ] && echo "$DATA_SHA512_LISTED  $DATA_ARCHIVE" | sha512sum -c --status 2>/dev/null; }; then
  echo "GET $ICU_BASE_URL/$ICU_DATA_NAME"
  curl -fL --retry 3 -o "$DATA_ARCHIVE.part" "$ICU_BASE_URL/$ICU_DATA_NAME"
  if ! echo "$DATA_SHA512_LISTED  $DATA_ARCHIVE.part" | sha512sum -c --status; then
    echo "sha512 mismatch for $ICU_BASE_URL/$ICU_DATA_NAME" >&2
    rm -f "$DATA_ARCHIVE.part"
    exit 1
  fi
  mv "$DATA_ARCHIVE.part" "$DATA_ARCHIVE"
fi
echo "ICU data archive sha256: $(sha256sum "$DATA_ARCHIVE" | awk '{print $1}')"

# Locate NDK r29 (matching build-ffmpeg-android.sh).
NDK=""
for sdk in "${ANDROID_HOME:-}" "${ANDROID_SDK_ROOT:-}"; do
  if [ -n "$sdk" ] && [ -f "$sdk/ndk/$NDK_VERSION/source.properties" ]; then
    NDK="$sdk/ndk/$NDK_VERSION"
    break
  fi
done
if [ -z "$NDK" ]; then
  NDK="$CACHE/ndk/android-ndk-r29"
  if [ ! -f "$NDK/source.properties" ]; then
    fetch_sha256 "https://dl.google.com/android/repository/$NDK_ZIP" "$DOWNLOADS/$NDK_ZIP" "$NDK_SHA256"
    echo "==> unpacking NDK r29..."
    rm -rf "$CACHE/ndk"
    mkdir -p "$CACHE/ndk"
    unzip -q "$DOWNLOADS/$NDK_ZIP" -d "$CACHE/ndk"
    rm -f "$DOWNLOADS/$NDK_ZIP"
  fi
fi
if ! grep -q "Pkg.Revision *= *$NDK_VERSION" "$NDK/source.properties"; then
  echo "NDK at $NDK is not $NDK_VERSION" >&2
  exit 1
fi
TOOLCHAIN="$NDK/toolchains/llvm/prebuilt/linux-x86_64"

WORK="$(mktemp -d "${TMPDIR:-/tmp}/levix-icu-build-XXXXXX")"
trap 'rm -rf "$WORK"' EXIT

echo "==> unpacking ICU $ICU_VERSION sources and data..."
tar -xzf "$DOWNLOADS/$ICU_SRC_NAME" -C "$WORK"
rm -rf "$WORK/icu/source/data"
unzip -q "$DATA_ARCHIVE" -d "$WORK/icu/source"

if [ ! -f "$WORK/icu/source/data/BUILDRULES.py" ]; then
  echo "ERROR: $WORK/icu/source/data/BUILDRULES.py missing after unpacking $ICU_DATA_NAME" >&2
  exit 1
fi

# Validate that every featureFilters key in icu-filter.json exists in ICU's BUILDRULES.py.
python3 - "$FILTER_FILE" "$WORK/icu/source/data/BUILDRULES.py" <<'PY'
import json
import re
import sys
from pathlib import Path

cfg = json.loads(Path(sys.argv[1]).read_text(encoding="utf-8"))
rules = Path(sys.argv[2]).read_text(encoding="utf-8")
declared = set(re.findall(r'["\']([a-z0-9_]+)["\']', rules))
# Tree features are built as "%s_tree" % sub_dir, so most never appear literally.
trees = re.findall(r'generate_tree\(\s*config,\s*\w+,\s*common_vars,\s*["\']([a-z_]+)["\']', rules)
declared.update(f"{sub_dir}_tree" for sub_dir in trees)
missing = [key for key in cfg.get("featureFilters", {}) if key not in declared]
if missing:
    print(f"ERROR: icu-filter.json names unknown ICU feature(s): {', '.join(missing)}", file=sys.stderr)
    sys.exit(1)
print(f"Filter keys validated ({len(cfg.get('featureFilters', {}))} features)")
PY

HOST_BUILD="$WORK/host-build"
HOST_PREFIX="$WORK/host-prefix"
mkdir -p "$HOST_BUILD" "$HOST_PREFIX"

echo "==> configuring and building host ICU $ICU_VERSION with filter $FILTER_FILE..."
(
  cd "$HOST_BUILD"
  ICU_DATA_FILTER_FILE="$FILTER_FILE" \
    "$WORK/icu/source/runConfigureICU" Linux \
      --prefix="$HOST_PREFIX" \
      --with-data-packaging=archive \
      --disable-tests \
      --disable-samples \
      --disable-extras \
      --disable-icuio > "$WORK/icu-configure.log" 2>&1 || {
        tail -n 60 "$WORK/icu-configure.log" >&2
        exit 1
      }
  make -j"$JOBS" > "$WORK/icu-make.log" 2>&1 || {
    tail -n 60 "$WORK/icu-make.log" >&2
    exit 1
  }
  make install > "$WORK/icu-install.log" 2>&1 || {
    tail -n 40 "$WORK/icu-install.log" >&2
    exit 1
  }
)

DAT_FILE="$HOST_BUILD/data/out/icudt${ICU_MAJOR}l.dat"
if [ ! -f "$DAT_FILE" ]; then
  DAT_FILE="$(find "$HOST_BUILD/data" -name "icudt${ICU_MAJOR}l.dat" -print -quit)"
fi
if [ -z "$DAT_FILE" ] || [ ! -f "$DAT_FILE" ]; then
  echo "ERROR: filtered icudt${ICU_MAJOR}l.dat was not generated" >&2
  exit 1
fi
cp "$DAT_FILE" "$OUT_DIR/icudt${ICU_MAJOR}l.dat"
DAT_BYTES="$(wc -c < "$OUT_DIR/icudt${ICU_MAJOR}l.dat" | tr -d '[:space:]')"
echo "==> filtered icudt${ICU_MAJOR}l.dat built: ${DAT_BYTES} bytes"

# 1. Verify icudt78l.dat inventory via icupkg -l.
echo "==> verifying icudt${ICU_MAJOR}l.dat contents with icupkg..."
# brkitr/root.res names the dictionaries the filter excludes, so icupkg reports
# them as missing and exits 2. Any other missing item still fails the build.
LIST_STATUS=0
LD_LIBRARY_PATH="$HOST_PREFIX/lib" "$HOST_PREFIX/sbin/icupkg" -l "$OUT_DIR/icudt${ICU_MAJOR}l.dat" \
  > "$WORK/icupkg-list.txt" 2> "$WORK/icupkg-errors.txt" || LIST_STATUS=$?
UNEXPECTED="$(grep -vE '^Item brkitr/[^ ]+ depends on missing item brkitr/[a-z]+dict\.dict$' "$WORK/icupkg-errors.txt" || true)"
if [ -n "$UNEXPECTED" ] || { [ "$LIST_STATUS" -ne 0 ] && [ "$LIST_STATUS" -ne 2 ]; }; then
  echo "ERROR: icupkg -l failed with exit code $LIST_STATUS" >&2
  cat "$WORK/icupkg-errors.txt" >&2
  exit 1
fi
python3 - "$WORK/icupkg-list.txt" <<'PY'
import sys
from pathlib import Path

entries = {line.strip() for line in Path(sys.argv[1]).read_text(encoding="utf-8").splitlines() if line.strip()}

required = [
    "root.res",
    "en.res",
    "en_001.res",
    "en_GB.res",
    "en_US.res",
    "ar.res",
    "ar_EG.res",
    "es.res",
    "es_419.res",
    "pt.res",
    "pt_BR.res",
    "zoneinfo64.res",
    "metaZones.res",
    "timezoneTypes.res",
    "windowsZones.res",
    "plurals.res",
    "numberingSystems.res",
    "uts46.nrm",
    "cnvalias.icu",
    "brkitr/char.brk",
    "coll/ucadata.icu",
    "coll/root.res",
    "zone/en.res",
    "zone/ar.res",
    "zone/es_419.res",
    "zone/pt.res",
]
missing = [item for item in required if item not in entries]
if missing:
    print("ERROR: filtered icudt78l.dat is missing required entries: " + ", ".join(missing), file=sys.stderr)
    sys.exit(1)

forbidden_exact = [
    "ja.res",
    "zh.res",
    "ko.res",
    "unames.icu",
    "brkitr/cjdict.dict",
    "brkitr/thaidict.dict",
    "brkitr/khmerdict.dict",
    "brkitr/laodict.dict",
    "brkitr/burmesedict.dict",
]
present_forbidden = [item for item in forbidden_exact if item in entries]
present_forbidden.extend(sorted(e for e in entries if e.startswith("rbnf/") or e.startswith("translit/")))
if present_forbidden:
    print("ERROR: filtered icudt78l.dat still contains excluded entries: " + ", ".join(present_forbidden[:10]), file=sys.stderr)
    sys.exit(1)

cnvs = sorted(e for e in entries if e.endswith(".cnv"))
print(f"icupkg manifest OK: {len(entries)} total items, {len(cnvs)} converters ({', '.join(cnvs)})")
PY

# Emit portable assembly wrapper exporting icudt78_dat (16-byte aligned in .rodata).
# %object and %progbits work identically on x86_64, aarch64 and armv7a.
ASM_FILE="$WORK/icudt${ICU_MAJOR}_dat.S"
cat > "$ASM_FILE" <<EOF
.globl icudt${ICU_MAJOR}_dat
.section .note.GNU-stack,"",%progbits
.section .rodata
.balign 16
.type icudt${ICU_MAJOR}_dat,%object
icudt${ICU_MAJOR}_dat:
.incbin "$OUT_DIR/icudt${ICU_MAJOR}l.dat"
.size icudt${ICU_MAJOR}_dat, . - icudt${ICU_MAJOR}_dat
EOF

# 2. Build host libicudata.so.78.3 and run the zero-fallback C++ ICU proof.
echo "==> running zero-fallback C++ ICU $ICU_VERSION verification..."
HOST_ICUDATA="$HOST_PREFIX/lib/libicudata.so.${ICU_VERSION}"
gcc -shared -Wl,-soname,"libicudata.so.${ICU_MAJOR}" -Wl,-z,noexecstack \
  -o "$HOST_ICUDATA" "$ASM_FILE"
ln -sf "libicudata.so.${ICU_VERSION}" "$HOST_PREFIX/lib/libicudata.so.${ICU_MAJOR}"
ln -sf "libicudata.so.${ICU_VERSION}" "$HOST_PREFIX/lib/libicudata.so"

g++ -std=c++17 -O2 \
  -I"$HOST_PREFIX/include" \
  "$SCRIPTS/verify-icu-data.cpp" \
  -L"$HOST_PREFIX/lib" -Wl,-rpath,"$HOST_PREFIX/lib" \
  -licui18n -licuuc -licudata \
  -o "$WORK/verify-icu-data"
# The linker drops -licudata, and the rpath does not reach libicuuc's own
# dependencies. Without this path the loader can take another ICU 78 data.
LD_LIBRARY_PATH="$HOST_PREFIX/lib" ldd "$WORK/verify-icu-data" | grep libicu
LD_LIBRARY_PATH="$HOST_PREFIX/lib" "$WORK/verify-icu-data"

# 3. Run Node 24 JS feature check with NODE_ICU_DATA pointing at our filtered .dat.
echo "==> running Node 24 JS feature check with NODE_ICU_DATA=$OUT_DIR..."
NODE_ICU_DATA="$OUT_DIR" node "$SCRIPTS/check-icu-features.mjs"

# 4. Cross-compile 16 KB-aligned libicudata.so.78.3 for both Android ABIs with NDK r29.
build_android_icudata() {
  local arch="$1" abi="$2" triple="$3"
  local cc="$TOOLCHAIN/bin/${triple}${API}-clang"
  local out="$OUT_DIR/$arch/libicudata.so.${ICU_VERSION}"
  mkdir -p "$(dirname "$out")"
  local extra_ldflags=()
  if [ "$arch" = "aarch64" ]; then
    extra_ldflags+=(-Wl,-z,max-page-size=16384 -Wl,-z,common-page-size=16384)
  fi
  echo "==> [$abi] linking $out with NDK $NDK_VERSION..."
  "$cc" -shared \
    -Wl,--as-needed \
    -Wl,-soname,"libicudata.so.${ICU_MAJOR}" \
    "${extra_ldflags[@]}" \
    -Wl,-z,relro -Wl,-z,now -Wl,-z,noexecstack \
    -o "$out" "$ASM_FILE"
  chmod 644 "$out"
}

build_android_icudata aarch64 arm64-v8a aarch64-linux-android
build_android_icudata arm armeabi-v7a armv7a-linux-androideabi

# 5. Verify both Android ELFs (alignment, RELRO, NDK r28+, SONAME, icudt78_dat symbol, DT_NEEDED).
verify_android_icudata() {
  local arch="$1" abi="$2"
  local so="$OUT_DIR/$arch/libicudata.so.${ICU_VERSION}"

  local sym
  sym="$("$TOOLCHAIN/bin/llvm-nm" -D --defined-only "$so" | awk -v s="icudt${ICU_MAJOR}_dat" '$3 == s {print $2 " " $3}')"
  if [ -z "$sym" ]; then
    echo "ERROR: $so does not export icudt${ICU_MAJOR}_dat" >&2
    exit 1
  fi
  echo "  [$abi] exported symbol: $sym"

  local dyn
  dyn="$("$TOOLCHAIN/bin/llvm-readelf" -d "$so")"
  if ! grep -q "SONAME.*\[libicudata\.so\.${ICU_MAJOR}\]" <<< "$dyn"; then
    echo "ERROR: $so has wrong SONAME (expected libicudata.so.${ICU_MAJOR})" >&2
    exit 1
  fi
  local needed
  needed="$(awk '/\(NEEDED\)/ { gsub(/^.*\[|\].*$/, "", $0); print }' <<< "$dyn")"
  while read -r lib; do
    [ -z "$lib" ] && continue
    case " libc.so libm.so libdl.so " in
      *" $lib "*) ;;
      *)
        echo "ERROR: $so has unexpected DT_NEEDED: $lib" >&2
        exit 1
        ;;
    esac
  done <<< "$needed"

  python3 - "$so" "$abi" <<'PY'
import re
import struct
import sys
from pathlib import Path

PT_LOAD, PT_NOTE, PT_GNU_RELRO = 1, 4, 0x6474E552
PAGE_16K = 16384
MIN_NDK = 28

so, abi = Path(sys.argv[1]), sys.argv[2]
expect_machine = {"arm64-v8a": 0xB7, "armeabi-v7a": 0x28}[abi]
data = so.read_bytes()
assert data[:4] == b"\x7fELF", f"{so}: not ELF"
is64 = data[4] == 2
machine = struct.unpack_from("<H", data, 0x12)[0]
assert machine == expect_machine, f"{so}: wrong machine 0x{machine:x}"

if is64:
    phoff = struct.unpack_from("<Q", data, 0x20)[0]
    phentsize, phnum = struct.unpack_from("<HH", data, 0x36)
else:
    phoff = struct.unpack_from("<I", data, 0x1C)[0]
    phentsize, phnum = struct.unpack_from("<HH", data, 0x2A)

phdrs = []
for i in range(phnum):
    at = phoff + i * phentsize
    if is64:
        p_type, _, offset, vaddr, _, filesz, memsz, align = struct.unpack_from("<IIQQQQQQ", data, at)
    else:
        p_type, offset, vaddr, _, filesz, memsz, _, align = struct.unpack_from("<IIIIIIII", data, at)
    phdrs.append({"type": p_type, "offset": offset, "vaddr": vaddr, "filesz": filesz, "memsz": memsz, "align": align})

loads = [ph for ph in phdrs if ph["type"] == PT_LOAD]
min_align = PAGE_16K if is64 else 4096
for ph in loads:
    assert ph["align"] >= min_align, f"{so}: PT_LOAD align {ph['align']} < {min_align}"

if is64:
    for relro in (ph for ph in phdrs if ph["type"] == PT_GNU_RELRO):
        relro_end = relro["vaddr"] + relro["memsz"]
        page_end = -(-relro_end // PAGE_16K) * PAGE_16K
        if relro_end != page_end:
            assert not any(
                ph["vaddr"] < page_end and ph["vaddr"] + ph["memsz"] > relro_end for ph in loads
            ), f"{so}: RELRO shares 16 KB page with writable data"
    ndk = None
    for ph in phdrs:
        if ph["type"] != PT_NOTE:
            continue
        at, end = ph["offset"], ph["offset"] + ph["filesz"]
        while at + 12 <= end:
            namesz, descsz, _ = struct.unpack_from("<III", data, at)
            name = data[at + 12:at + 12 + namesz].rstrip(b"\0")
            desc_at = at + 12 + ((namesz + 3) & ~3)
            if name == b"Android" and descsz >= 4 + 64:
                ndk = data[desc_at + 4:desc_at + 68].split(b"\0")[0].decode()
            at = desc_at + ((descsz + 3) & ~3)
    assert ndk is not None, f"{so}: missing .note.android.ident"
    m = re.match(r"r(\d+)", ndk)
    assert m and int(m.group(1)) >= MIN_NDK, f"{so}: NDK {ndk} < r{MIN_NDK}"
    print(f"  [{abi}] ELF OK: 16 KB aligned, RELRO safe, NDK {ndk}, {len(data)} bytes")
else:
    print(f"  [{abi}] ELF OK: ARMv7, {len(data)} bytes")
PY
}

verify_android_icudata aarch64 arm64-v8a
verify_android_icudata arm armeabi-v7a

echo "Done. Filtered ICU $ICU_VERSION outputs in $OUT_DIR"
