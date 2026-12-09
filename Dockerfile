# Levix — one container, one volume, nothing else.
#
# Debian slim rather than Alpine on purpose: the glibc base is what the npm
# tree expects, and Debian keeps a patched ffmpeg in its own archive.
#
# ffmpeg comes from Debian, not from the `ffmpeg-static` npm package. That
# package has shipped the same binary since 2024 (ffmpeg 7.0.2, built
# `--enable-gpl --enable-version3`) and its last release was 5.3.0, so every
# ffmpeg fix since is missing from it. ffmpeg decodes media that any group
# member can send (`!sticker`, outbound thumbnails), so a long-running server
# wants the version its distribution keeps patched. Debian trixie carries the
# 7.1 branch with security backports, built `--enable-gpl` without
# `--enable-version3`, which is GPL-2.0-or-later rather than GPL-3.0, with
# Debian's own source offer. The npm package is removed from the image, so
# `ffmpegBin()` in src/utils/thumbnail.cjs ends at `ffmpeg` on PATH and no
# unpatched copy ships inside the image. No new environment variable: the
# operator still overrides the binary with the `ffmpeg_path` setting.

# Official images run the Node patch pinned in .node-version (ADR-001);
# tests/node-version-policy.test.mjs keeps the two equal.
ARG NODE_VERSION=24.22.2

FROM node:${NODE_VERSION}-slim AS deps
WORKDIR /app

# Only the manifests first, so a code change doesn't re-download the tree.
COPY package.json package-lock.json ./
RUN npm ci --omit=dev

FROM node:${NODE_VERSION}-slim AS frontend-builder
WORKDIR /app
COPY frontend/package.json frontend/package-lock.json ./frontend/
RUN cd frontend && npm ci
COPY frontend ./frontend
RUN cd frontend && npm run build

FROM node:${NODE_VERSION}-slim
WORKDIR /app

# Debian's ffmpeg, kept patched by Debian. No recommends: the bot needs the
# binary and its codec libraries, not the X11 and desktop tree that comes with
# the full recommendation set.
RUN apt-get update \
 && apt-get install -y --no-install-recommends ffmpeg \
 && rm -rf /var/lib/apt/lists/*

ENV NODE_ENV=production
# The one environment variable the bot reads: where the volume is mounted.
ENV LEVIX_DATA_DIR=/data

COPY --from=deps /app/node_modules ./node_modules
# The whole package, not just its binary: require("ffmpeg-static") then throws,
# ffmpegBin() reads null for it, and the chain ends at ffmpeg on PATH even if
# FFMPEG_PATH is unset.
RUN rm -rf ./node_modules/ffmpeg-static
COPY package.json ./
COPY bin ./bin
COPY src ./src
COPY public ./public
COPY --from=frontend-builder /app/public/dashboard ./public/dashboard
COPY app.cjs scheduler.cjs ./
# The LGPL and GPL notices for libvips and Debian's ffmpeg, which this image
# distributes. The obligation is to deliver them with the distribution.
COPY LICENSE THIRD-PARTY-NOTICES.md ./

# The database, the WhatsApp session, the memory files, the logs.
RUN mkdir -p /data && chown -R node:node /data
VOLUME ["/data"]

USER node
EXPOSE 3001

# No health check on the HTTP port: the panel answers before WhatsApp is
# linked, so it would report healthy for a bot that is not actually paired.
CMD ["node", "bin/levix.js"]
