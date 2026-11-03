# One image for every role: setup (migrations and seed), api, worker and web.
# Build arg NPM_REGISTRY switches the npm registry (e.g. https://registry.npmmirror.com in mainland China).
FROM node:24-trixie-slim AS base
WORKDIR /app
# pg_dump for the optional database backups (Debian's client matches the PostgreSQL 17 server in compose).
RUN apt-get update \
 && apt-get install -y --no-install-recommends postgresql-client ca-certificates \
 && rm -rf /var/lib/apt/lists/*

FROM base AS check
ARG NPM_REGISTRY=
# Build identity. This context has no .git (see .dockerignore), so the commit cannot be discovered inside
# the image: scripts/release.sh passes these, and they are stamped into /app/BUILD_INFO.json below.
ARG GIT_COMMIT=unknown
ARG GIT_BRANCH=unknown
ARG BUILD_TIME=unknown
ARG APP_VERSION=0.0.0
ARG BUILD_DIRTY=0
COPY package.json package-lock.json ./
COPY apps/api/package.json apps/api/
COPY apps/web/package.json apps/web/
COPY apps/worker/package.json apps/worker/
COPY packages/backend/package.json packages/backend/
COPY packages/contracts/package.json packages/contracts/
COPY industry/package.json industry/
COPY site/package.json site/
COPY modules/customer-access/package.json modules/customer-access/
RUN npm ci --no-audit --no-fund ${NPM_REGISTRY:+--registry=$NPM_REGISTRY}
COPY . .
FROM check AS build
ARG GIT_COMMIT=unknown
ARG GIT_BRANCH=unknown
ARG BUILD_TIME=unknown
ARG APP_VERSION=0.0.0
ARG BUILD_DIRTY=0
RUN npm run build -w @yuanjian/web && npm prune --omit=dev --no-audit --no-fund
# The image's own identity, read by packages/backend/src/operations/release.ts and reported by /api/health.
RUN APP_VERSION="${APP_VERSION}" GIT_COMMIT="${GIT_COMMIT}" GIT_BRANCH="${GIT_BRANCH}" BUILD_TIME="${BUILD_TIME}" BUILD_DIRTY="${BUILD_DIRTY}" \
    node -e 'const fs=require("node:fs");const e=process.env;fs.writeFileSync("/app/BUILD_INFO.json",JSON.stringify({version:e.APP_VERSION,commit:e.GIT_COMMIT,branch:e.GIT_BRANCH,builtAt:e.BUILD_TIME,dirty:e.BUILD_DIRTY==="1"},null,2)+"\n")'

FROM base
ENV NODE_ENV=production
COPY --from=build --chown=node:node /app /app
RUN mkdir -p /data && chown node:node /data
USER node
EXPOSE 3000
CMD ["node", "apps/web/server.ts"]
