# Levix — one container, one volume, nothing else.
#
# Debian slim rather than Alpine on purpose: the glibc base is what the npm
# tree expects, and Debian keeps a patched ffmpeg in its own archive.
#
# ffmpeg does NOT come from the `ffmpeg-static` npm package. That package's
# 5.3.0 carries ffmpeg 7.0.2, built in August 2024, so every fix since is
# missing from it. ffmpeg decodes media any group member can send
# (`!sticker`, outbound thumbnails), which is why the image bakes a
# checksum-pinned 8.1.4 static build instead (the `ffmpeg` stage above) and
# points FFMPEG_PATH at it. The npm package's binary is replaced by a symlink
# to the same file, so `require("ffmpeg-static")` and `ffmpegBin()` in
# src/utils/thumbnail.cjs agree on one executable. A pinned build is patched
# by bumping the two lines in the `ffmpeg` stage; `ffmpegInfo()` reports the
# running version so a stale one is visible rather than silent. THIRD-PARTY-
# NOTICES.md carries its GPL obligations.

# Official images run the Node patch pinned in .node-version (ADR-001);
# tests/node-version-policy.test.mjs keeps the two equal.
ARG NODE_VERSION=24.22.2

# Local ops patch (2026-12-09): FFmpeg security update. The ffmpeg-static npm
# package pins the johnvansickle 7.0.2 build, so bake a checksum-pinned BtbN
# FFmpeg 8.1.4 static build instead and point the bot at it (FFMPEG_PATH).
FROM node:${NODE_VERSION}-slim AS ffmpeg
ADD --checksum=sha256:4bf1e3efffc0880c40e26901d03e1848bdfd8378771546b2a7502fefcc66ba13 https://github.com/FFmpeg-Builds/FFmpeg-Builds/releases/download/autobuild-2026-12-23-12-40/ffmpeg-n8.1.4-43-gfc652537fd-linux64-gpl-8.1.tar.xz /tmp/ffmpeg.tar.xz
RUN apt-get update && apt-get install -y --no-install-recommends xz-utils \
 && rm -rf /var/lib/apt/lists/* \
 && mkdir /tmp/ff && tar -xJf /tmp/ffmpeg.tar.xz -C /tmp/ff --strip-components=1 \
 && install -m 0755 /tmp/ff/bin/ffmpeg /tmp/ff/bin/ffprobe /usr/local/bin/ \
 && /usr/local/bin/ffmpeg -hide_banner -version | head -1

FROM node:${NODE_VERSION}-slim AS deps
WORKDIR /app

# Only the manifests first, so a code change doesn't re-download the tree.
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
# Local ops patch: drop the bundled 7.0.2 binary; the 8.1.4 one is linked in below.
RUN rm -f node_modules/ffmpeg-static/ffmpeg && ln -s /usr/local/bin/ffmpeg node_modules/ffmpeg-static/ffmpeg

FROM node:${NODE_VERSION}-slim AS frontend-builder
WORKDIR /app
COPY frontend/package.json frontend/package-lock.json ./frontend/
RUN cd frontend && npm ci
COPY frontend ./frontend
RUN cd frontend && npm run build

FROM node:${NODE_VERSION}-slim
WORKDIR /app

ENV NODE_ENV=production
# The one environment variable the bot reads: where the volume is mounted.
ENV LEVIX_DATA_DIR=/data

COPY --from=deps /app/node_modules ./node_modules
COPY --from=ffmpeg /usr/local/bin/ffmpeg /usr/local/bin/ffprobe /usr/local/bin/
ENV FFMPEG_PATH=/usr/local/bin/ffmpeg
COPY package.json ./
COPY bin ./bin
COPY src ./src
COPY public ./public
COPY --from=frontend-builder /app/public/dashboard ./public/dashboard
COPY app.cjs scheduler.cjs ./
# The LGPL and GPL notices for libvips and the bundled ffmpeg 8.1.4, which
# this image distributes. The obligation is to deliver them with it.
COPY LICENSE THIRD-PARTY-NOTICES.md ./

# The database, the WhatsApp session, the memory files, the logs.
RUN mkdir -p /data && chown -R node:node /data
VOLUME ["/data"]

USER node
EXPOSE 3001

# No health check on the HTTP port: the panel answers before WhatsApp is
# linked, so it would report healthy for a bot that is not actually paired.
CMD ["node", "bin/levix.js"]
