#!/usr/bin/env bash
# Pack Levix source and production node_modules into assets/levix-app.zip.
# Dependencies are installed from the lockfile into a separate directory.
# The archive is byte-reproducible.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
ASSETS="$ROOT/android/app/src/main/assets"
OUT="$ASSETS/levix-app.zip"
STAGE="${LEVIX_NODE_CACHE:-$HOME/.cache/levix-android}/levix-app-stage"
PROD="${LEVIX_NODE_CACHE:-$HOME/.cache/levix-android}/levix-app-prod"

rm -rf "$STAGE"
mkdir -p "$STAGE" "$ASSETS"

copy_tree() {
  local src="$1" dest="$2"
  mkdir -p "$(dirname "$dest")"
  cp -a "$src" "$dest"
}

if [ -d "$ROOT/frontend" ]; then
  echo "Building React frontend for Android app..."
  ( cd "$ROOT" && npm run build:frontend )
fi

DASHBOARD="$ROOT/public/dashboard"

# Every /dashboard/assets file either HTML entry pulls in, as a path under public/.
dashboard_assets() {
  grep -oh '/dashboard/assets/[A-Za-z0-9._-]*' "$DASHBOARD/index.html" "$DASHBOARD/gateway.html" | sort -u
}

# The panel is a Vite build: index.html carries no styling of its own and only
# links hashed asset files. A missing or half-finished frontend build packages
# an APK whose control panel renders with no CSS at all, which is invisible
# until someone installs it — so refuse to build one here.
if [ ! -f "$DASHBOARD/index.html" ]; then
  echo "missing $DASHBOARD/index.html — the frontend build did not produce a dashboard" >&2
  exit 1
fi
if [ ! -f "$DASHBOARD/gateway.html" ]; then
  echo "missing $DASHBOARD/gateway.html — the frontend build did not produce a gateway" >&2
  exit 1
fi

if ! grep -q '/dashboard/assets/[A-Za-z0-9._-]*\.css' "$DASHBOARD/index.html"; then
  echo "$DASHBOARD/index.html links no stylesheet — refusing to package a styleless panel" >&2
  exit 1
fi
if ! grep -q '/dashboard/assets/[A-Za-z0-9._-]*\.css' "$DASHBOARD/gateway.html"; then
  echo "$DASHBOARD/gateway.html links no stylesheet — refusing to package a styleless gateway" >&2
  exit 1
fi

for ref in $(dashboard_assets); do
  if [ ! -f "$ROOT/public$ref" ]; then
    echo "missing $ROOT/public$ref, referenced by the dashboard — stale build output?" >&2
    exit 1
  fi
done

copy_tree "$ROOT/bin" "$STAGE/bin"
copy_tree "$ROOT/src" "$STAGE/src"
copy_tree "$ROOT/public" "$STAGE/public"
# THIRD-PARTY-NOTICES.md travels with the app because the APK bundles an
# LGPL-2.1 ffmpeg, and the obligation is to deliver the notice with the
# distribution. tests/dependency-licences.test.mjs fails if this line loses it.
cp -a "$ROOT/app.cjs" "$ROOT/scheduler.cjs" "$ROOT/package.json" "$ROOT/LICENSE" \
  "$ROOT/THIRD-PARTY-NOTICES.md" "$STAGE/"
cp -a "$ROOT/android/host-boot.mjs" "$STAGE/boot.mjs"

if [ -n "${LEVIX_EXTENSIONS_DIR:-}" ]; then
  plus_index="$LEVIX_EXTENSIONS_DIR/levix-plus/index.cjs"
  if [ ! -f "$plus_index" ]; then
    echo "LEVIX_EXTENSIONS_DIR is set but $plus_index is not a regular file" >&2
    exit 1
  fi
  if [ -n "$(find "$LEVIX_EXTENSIONS_DIR/levix-plus" -type l)" ]; then
    echo "symlinks found in $LEVIX_EXTENSIONS_DIR/levix-plus, refusing to stage" >&2
    exit 1
  fi
  copy_tree "$LEVIX_EXTENSIONS_DIR/levix-plus" "$STAGE/extensions/levix-plus"
fi

# Production dependencies from the lockfile, in a directory of their own.
# The repository install tree is not an input of the archive.
rm -rf "$PROD"
mkdir -p "$PROD"
cp -a "$ROOT/package.json" "$ROOT/package-lock.json" "$PROD/"
(
  cd "$PROD" || exit 1
  # --omit=dev: dev tools never ship.
  # --ignore-scripts: no install script is needed on Android.
  # --no-bin-links: no .bin symlinks.
  # --no-audit --no-fund: skip registry calls the install does not need.
  # --prefer-offline: the npm cache that the repository's own npm ci filled is enough.
  npm ci --omit=dev --ignore-scripts --no-bin-links --no-audit --no-fund --prefer-offline
)

mkdir -p "$STAGE/node_modules"
cp -a "$PROD/node_modules/." "$STAGE/node_modules/"
# Desktop FFmpeg; Android has libffmpeg.so and the loader tolerates its absence.
rm -rf "$STAGE/node_modules/ffmpeg-static"
# Baileys pulls sharp in as a peer dependency; its native parts are linux-x64 binaries that cannot load on Android, and v4.9.2 shipped without them (Baileys falls back when sharp is missing).
rm -rf "$STAGE/node_modules/sharp" "$STAGE/node_modules/@img"
# TypeScript declarations; Node never loads them.
rm -rf "$STAGE/node_modules/@types"
find "$STAGE/node_modules" \( -name '*.d.ts' -o -name '*.d.mts' -o -name '*.d.cts' \) -delete
# Native addons cannot be loaded from filesDir on Android 10+.
find "$STAGE/node_modules" -name '*.node' -delete
# Source maps were excluded before and are not runtime code.
find "$STAGE/node_modules" -name '*.map' -delete
# npm's own cache file.
rm -f "$STAGE/node_modules/.package-lock.json"

node "$ROOT/android/scripts/check-stage-deps.mjs" "$STAGE"

# Consent binds an acceptance to this versionCode. Gradle is the only writer
# of LEVIX_ANDROID_VERSION_CODE. A missing or padded value must not produce an
# archive that would keep an acceptance from another build.
version_code="${LEVIX_ANDROID_VERSION_CODE-}"
if [ -z "$version_code" ]; then
  echo "LEVIX_ANDROID_VERSION_CODE is missing" >&2
  exit 1
fi
if [[ ! "$version_code" =~ ^[1-9][0-9]*$ ]]; then
  echo "LEVIX_ANDROID_VERSION_CODE must be a positive integer without leading zeros" >&2
  exit 1
fi
# Play's ceiling, and the maximum parseBuildInfo accepts. Longer digit strings
# are rejected before the arithmetic test, which cannot hold them.
if [ "${#version_code}" -gt 10 ] || [ "$version_code" -gt 2100000000 ]; then
  echo "LEVIX_ANDROID_VERSION_CODE must be from 1 to 2100000000" >&2
  exit 1
fi
printf '%s\n' '{"schema":1,"platform":"android","versionCode":'"${version_code}"'}' > "$STAGE/levix-build.json"

node "$ROOT/android/scripts/zip-tree.mjs" "$STAGE" "$OUT"

# The panel's HTML, JS and CSS have to be inside the archive the APK ships,
# not merely in the staging tree next to it. `zip -sf` indents each entry, and
# sed both trims that and drains the pipe — piping into `grep -q` instead would
# hand zip a SIGPIPE on the first match and, under pipefail, read as a failure.
listing="$(zip -sf "$OUT" | sed 's/^[[:space:]]*//')"
for ref in /dashboard/index.html /dashboard/gateway.html $(dashboard_assets); do
  if ! grep -qxF "public$ref" <<<"$listing"; then
    echo "$OUT is missing public$ref" >&2
    exit 1
  fi
done
if ! grep -qxF "levix-build.json" <<<"$listing"; then
  echo "$OUT is missing levix-build.json" >&2
  exit 1
fi

ls -lh "$OUT"
echo "Wrote $OUT ($(dashboard_assets | wc -l) dashboard assets verified inside)"
