# Levix — one container, one volume, nothing else.
#
# Debian slim rather than Alpine on purpose: ffmpeg-static ships a glibc binary
# and would not run on musl, so the thumbnails would silently stop working.

# Official images run the Node patch pinned in .node-version (ADR-001);
# tests/node-version-policy.test.mjs keeps the two equal.
ARG NODE_VERSION=24.22.2

FROM node:${NODE_VERSION}-slim AS deps
WORKDIR /app

# Only the manifests first, so a code change doesn't re-download the tree.
COPY package.json package-lock.json ./
# The postinstall writes the live WhatsApp Web version into Baileys.
COPY scripts/patch-baileys-version.mjs ./scripts/patch-baileys-version.mjs
RUN npm ci --omit=dev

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
COPY package.json ./
COPY bin ./bin
COPY src ./src
COPY public ./public
COPY --from=frontend-builder /app/public/dashboard ./public/dashboard
COPY app.cjs scheduler.cjs ./

# The database, the WhatsApp session, the memory files, the logs.
RUN mkdir -p /data && chown -R node:node /data
VOLUME ["/data"]

USER node
EXPOSE 3001

# No health check on the HTTP port: the panel answers before WhatsApp is
# linked, so it would report healthy for a bot that is not actually paired.
CMD ["node", "bin/levix.js"]
