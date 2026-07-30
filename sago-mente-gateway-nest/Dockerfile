# syntax=docker/dockerfile:1
#
# sago-gateway has NO @sago/* dependencies, so — unlike the other services — its
# build context is THIS directory. Standard single-context multi-stage build:
#
#   docker build -t sago-gateway sago-mente-gateway-nest/

# ── deps ────────────────────────────────────────────────────────────────────
FROM node:20-alpine AS deps
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund

# ── builder ─────────────────────────────────────────────────────────────────
FROM node:20-alpine AS builder
WORKDIR /app
COPY --from=deps /app/node_modules ./node_modules
COPY . .
RUN npm run build
RUN npm prune --omit=dev

# ── runner ── minimal, non-root, no npm/shell tooling in the final image ─────
FROM node:20-alpine AS runner
WORKDIR /app
RUN apk add --no-cache --upgrade libcrypto3 libssl3

ENV NODE_ENV=production
ENV PORT=8080
ENV HOST=0.0.0.0

RUN rm -rf /usr/local/lib/node_modules/npm /usr/local/bin/npm /usr/local/bin/npx
RUN addgroup -S app && adduser -S app -G app

COPY --from=builder /app/package.json ./
COPY --from=builder /app/node_modules ./node_modules
COPY --from=builder /app/dist ./dist

USER app
EXPOSE 8080

# Liveness/readiness are on /__gateway/health and /__gateway/ready.
CMD ["node", "dist/main"]
