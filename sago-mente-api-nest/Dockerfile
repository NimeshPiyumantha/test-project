# syntax=docker/dockerfile:1
#
# Build context is the polyrepo PARENT (sago-mente-nest/) — the @sago/* packages
# are consumed as local tarballs in sibling folders. Build with:
#
#   docker build -f sago-mente-api-nest/Dockerfile -t sago-api sago-mente-nest/
#
# Once @sago/* publish to GitHub Packages, drop the two sibling COPYs, add an
# .npmrc read-only token, and the context collapses back to this folder.

FROM node:20-alpine AS deps
WORKDIR /app/sago-mente-api-nest
COPY sago-contracts/sago-contracts-1.0.0.tgz /app/sago-contracts/
COPY sago-security/sago-security-1.0.0.tgz /app/sago-security/
COPY sago-mente-api-nest/package.json sago-mente-api-nest/package-lock.json ./
RUN npm ci --no-audit --no-fund

FROM node:20-alpine AS builder
WORKDIR /app/sago-mente-api-nest
COPY sago-contracts/sago-contracts-1.0.0.tgz /app/sago-contracts/
COPY sago-security/sago-security-1.0.0.tgz /app/sago-security/
COPY --from=deps /app/sago-mente-api-nest/node_modules ./node_modules
COPY sago-mente-api-nest/ ./
RUN npm run build
RUN npm prune --omit=dev

FROM node:20-alpine AS runner
WORKDIR /app
RUN apk add --no-cache --upgrade libcrypto3 libssl3

ENV NODE_ENV=production
ENV PORT=4000
ENV HOST=0.0.0.0

RUN rm -rf /usr/local/lib/node_modules/npm /usr/local/bin/npm /usr/local/bin/npx
RUN addgroup -S app && adduser -S app -G app

COPY --from=builder /app/sago-mente-api-nest/package.json ./
COPY --from=builder /app/sago-mente-api-nest/node_modules ./node_modules
COPY --from=builder /app/sago-mente-api-nest/dist ./dist

USER app
EXPOSE 4000

CMD ["node", "dist/main"]
