# Third-party notices

Levix is MIT (see [LICENSE](LICENSE)). It distributes other people's code in
four artifacts, and some of that code is copyleft. This file is the notice
those licences ask for, and it names where to get the corresponding source.

`tests/dependency-licences.test.mjs` fails if a copyleft package enters the
tree without an entry here, so this file cannot quietly fall out of date.

## What ships where

| artifact | copyleft components |
|---|---|
| npm tarball | `@img/sharp-libvips-*` (LGPL-3.0-or-later); `ffmpeg-static` (GPL-3.0-or-later, **optional**) |
| Docker image | `@img/sharp-libvips-linux-*` (LGPL-3.0-or-later); Debian's `ffmpeg` (GPL-2.0-or-later) |
| SEA executable | `@img/sharp-libvips-*` (LGPL-3.0-or-later). No ffmpeg: it uses the host's |
| Android APK / AAB | `libffmpeg.so`, built from source (LGPL-2.1-or-later). No sharp, no libvips |

`npm ci --omit=optional` installs no `ffmpeg-static`, so that tree carries no
GPL-3.0 package at all. Levix then runs whatever `ffmpeg` is on PATH, or the
binary named in Settings → Media → ffmpeg path.

## libvips, and the LGPL

`sharp` (Apache-2.0) loads libvips as a shared library at runtime. Levix needs
it: `!group setpp` calls Baileys' `updateProfilePicture`, which resizes through
`generateProfilePicture`, which needs sharp or jimp. Nothing is statically
linked and nothing is modified, which is the use the LGPL permits.

`@img/sharp-libvips-<platform>` is a prebuilt bundle of 28 native libraries.
These are the ones under the LGPL, at the versions in the package's
`versions.json`:

| library | version | terms |
|---|---|---|
| libvips | 8.18.8 | LGPLv3 |
| glib | 2.91.0 | LGPLv3 |
| pango | 1.58.2 | LGPLv3 |
| librsvg | 2.63.4 | LGPLv3 |
| libheif | 1.23.7 | LGPLv3 |
| libexif | 0.6.26 | LGPLv3 |
| fribidi | 1.0.18 | LGPLv3 |
| proxy-libintl | 0.5 | LGPLv3 |

Use under LGPLv3 is via the "any later version" clause of LGPLv2 or LGPLv2.1.
The remaining 20 libraries in that bundle are permissive (MIT, BSD, zlib,
libpng, freetype, fontconfig, libtiff) except `cairo`, which is MPL-1.1. The
full table is in the package's own `README.md`, and
`node_modules/@img/sharp-libvips-<platform>/versions.json` is the version of
record for whatever you installed.

**Source**: <https://github.com/lovell/sharp-libvips>, at the tag matching the
installed package version, which carries the build scripts and the exact
upstream versions. libvips itself is at <https://github.com/libvips/libvips>.

**Relinking**: sharp loads libvips through a normal dynamic link. To use your
own build, install `sharp` against a system libvips
(`npm i sharp --build-from-source` with `pkg-config` finding your libvips), or
replace the shared library in
`node_modules/@img/sharp-libvips-<platform>/lib/`.

## ffmpeg

Levix runs ffmpeg as a separate executable, with `spawn`. It is never linked
into the process and no ffmpeg code is part of Levix, which is mere
aggregation rather than a combined work. `src/utils/thumbnail.cjs` resolves
which binary, in this order: the `ffmpeg_path` setting, `LEVIX_FFMPEG_PATH`,
`FFMPEG_PATH`, Android's bundled `libffmpeg.so`, a system `ffmpeg` on PATH,
then the `ffmpeg-static` binary. The npm package is an optional dependency, so
an install without it resolves to whatever the system provides.

### npm, optional

`ffmpeg-static` 5.3.0 carries `ffmpeg 7.0.2-static` from
<https://johnvansickle.com/ffmpeg/>, configured `--enable-gpl
--enable-version3`, which is **GPL-3.0-or-later**.

**Source**: <https://github.com/eugeneware/ffmpeg-static> for the package;
the binary's own source is the FFmpeg 7.0.2 release at
<https://ffmpeg.org/releases/> and <https://git.ffmpeg.org/ffmpeg.git> at tag
`n7.0.2`, with John Van Sickle's build scripts and configure line reproduced
in `ffmpeg -version`.

### Docker

The image bakes a checksum-pinned static build of **ffmpeg 8.1.4** rather than
installing one from the distribution or using `ffmpeg-static`'s 7.0.2. The
`ffmpeg` stage in `Dockerfile` fetches
`ffmpeg-n8.1.4-43-gfc652537fd-linux64-gpl-8.1.tar.xz` from BtbN's build
repository, now owned by the `FFmpeg-Builds` organisation
(<https://github.com/FFmpeg-Builds/FFmpeg-Builds>, release
`autobuild-2026-12-23-12-40`, 62445508 bytes), verified by `ADD --checksum`
against sha256 `4bf1e3ef…ba13`. `node_modules/ffmpeg-static/ffmpeg` is replaced
by a symlink to it, so every resolution path reaches the same executable.

The asset name says `gpl`, so this is a GPL-configured build: treat it as
**GPL-3.0-or-later** unless `ffmpeg -version` inside the image shows a
configure line without `--enable-version3`. The exact configuration of the
running binary is what governs, and `ffmpeg -hide_banner -version` prints it.

**Source**: <https://git.ffmpeg.org/ffmpeg.git> at commit `fc652537fd`, 43
commits after tag `n8.1.4`, which is the commit the asset name records. The
build scripts and the configure line are in
<https://github.com/FFmpeg-Builds/FFmpeg-Builds>.

`BtbN/FFmpeg-Builds` and `FFmpeg-Builds/FFmpeg-Builds` are the same repository:
GitHub redirects the first to the second after the transfer, and both resolve
to one repository created 2020-09-01. The URL in the Dockerfile is not a
lookalike.

**Keeping it current is manual.** A pinned tarball receives no security
backports, and upstream prunes dated daily releases. When FFmpeg publishes a
fix or this asset expires, update the URL and digest together from the
upstream release metadata. Prefer a retained monthly release when it includes
the required patch. `ffmpegInfo()` in `src/utils/thumbnail.cjs` reports the
running version so a stale binary is visible rather than silent.

### Android

`android/scripts/build-ffmpeg-android.sh` builds ffmpeg 8.1.3 from source with
neither `--enable-gpl` nor `--enable-version3`, which is
**LGPL-2.1-or-later**, with network, devices, ffplay and ffprobe disabled and
protocols limited to `file` and `pipe`.

**Source**: <https://git.ffmpeg.org/ffmpeg.git> at tag `n8.1.3`. The configure
line is in that script, which is in this repository, so the build is
reproducible from the tree.

**Relinking**: the APK ships `libffmpeg.so` per ABI under `lib/<abi>/`. Replace
it with your own LGPL-compatible build of the same soname to relink.

## Android native runtime

Beside `libffmpeg.so` above, the Android APK and AAB ship 10 native shared
libraries for the embedded Node.js runtime and its dynamic dependencies:
`libc++_shared.so`, `libcares.so`, `libcrypto_3.so`, `libicudata_78.so`,
`libicui18n_78.so`, `libicuuc_78.so`, `libnode.so`, `libsqlite3.so`,
`libssl_3.so`, and `libz_1.so`. These arrive as prebuilt Termux packages pinned
by version and SHA-256 in `android/scripts/termux-packages.lock`. All 7
packages are permissive or public domain; none is copyleft.

The full upstream licence texts and `README.md` for all 7 packages ship in the
Android APK and AAB under `assets/native-licenses/` (and inside
`assets/levix-app.zip` under `native-licenses/`), and are readable in the
control panel under About → Native runtime licenses.

**c-ares** (`c-ares` 1.34.9, `libcares.so`): MIT License (**MIT**). Upstream
source: <https://github.com/c-ares/c-ares>.

**libc++** (`libc++` 30, `libc++_shared.so`): Apache License 2.0 with LLVM
Exception (**Apache-2.0 WITH LLVM-exception**). Packaged by Termux from the
Android NDK build of LLVM's `libcxx`. Upstream source:
<https://github.com/llvm/llvm-project>.

**ICU** (`libicu` 78.3, `libicudata_78.so`, `libicui18n_78.so`,
`libicuuc_78.so`): Unicode License v3 (**Unicode-3.0**). Upstream source:
<https://github.com/unicode-org/icu>.

**SQLite** (`libsqlite` 3.54.1, `libsqlite3.so`): dedicated to the public
domain with the SQLite Blessing (**blessing**), as stated at
<https://www.sqlite.org/copyright.html>. Upstream source:
<https://sqlite.org/src> (official Git mirror at
<https://github.com/sqlite/sqlite>).

**Node.js** (`nodejs-lts` 24.22.1, `libnode.so`): MIT License (**MIT**) for
Node.js core. Upstream source: <https://github.com/nodejs/node> at tag
`v24.22.1`. Node.js bundles additional third-party components (including V8,
libuv, llhttp, Brotli, and undici); their complete licences and copyright
notices are in Node.js's upstream `LICENSE` file at
<https://github.com/nodejs/node/blob/v24.22.1/LICENSE>.

**OpenSSL** (`openssl` 1:3.6.5, `libcrypto_3.so`, `libssl_3.so`): Apache
License 2.0 (**Apache-2.0**), which governs OpenSSL from 3.0 onward (replacing
the earlier dual OpenSSL and SSLeay licence). Upstream source:
<https://github.com/openssl/openssl>.

**zlib** (`zlib` 1.3.2, `libz_1.so`): zlib License (**Zlib**). Upstream source:
<https://github.com/madler/zlib> (and <https://zlib.net/>).

## Two packages whose metadata has no SPDX identifier

`npm` reports no usable licence string for these two. Read from the licence
text in each package, they are:

Both use the **deprecated `licenses: [{ type }]` array** instead of a `license`
string. npm's lockfile ignores that array, so `package-lock.json` records no
licence at all for either one.

| package | declares | the LICENSE file is |
|---|---|---|
| `parse-cache-control` 1.0.1 | `licenses: [{ type: "BSD" }]`, no `license` field | **BSD-3-Clause** (Copyright 2012-2014 Walmart and other contributors; carries the "Neither the name … endorse or promote" clause) |
| `qrcode-terminal` 0.12.0 | `licenses: [{ type: "Apache 2.0" }]`, no `license` field | **Apache-2.0** (the full Apache License, Version 2.0, January 2004) |

Both are permissive and neither needs a source offer. They are listed because
an automated licence scan reports them as unknown, and "unknown" in a
distribution is worth a sentence rather than a shrug.

## Rust and WebAssembly

`baileys-core` 0.6.1 is the Rust/WebAssembly Signal core that Baileys 7.2.4
runs on. It is MIT, and it ships its own
`node_modules/baileys-core/THIRD_PARTY_LICENSES.md` with the full text for
every crate it links, 4225 lines of it. That file travels with the package in
the npm tarball and the Docker image; the SEA carries the two `.wasm` modules
and this notice points at the package for the rest.

`libsignal` 7.0.1 is MIT. Version 6.0.1, which Baileys 7.0.2 depended on, was
GPL-3.0; nothing in this project depends on it any more.

## Asking about any of this

Open an issue at <https://github.com/Abdodiab2005/levix/issues>. A request for
the corresponding source of a copyleft component in a released artifact is a
valid issue, and the links above are the answer for every one of them.
