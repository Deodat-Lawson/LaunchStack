# syntax=docker/dockerfile:1

# The marketing site, containerized so a self-hosted deployment can serve its
# own front door instead of pointing users at launchstack.app. apps/web builds
# from its own Dockerfile; this one exists alongside it.
#
# Node only builds here. `next build` writes a static export (out/), and the
# image that ships is Caddy plus those files: no Node process, no node_modules.

FROM node:20-alpine AS base
ENV PNPM_HOME="/pnpm"
ENV PATH="$PNPM_HOME:$PATH"
RUN corepack enable && corepack prepare pnpm@10.15.1 --activate
WORKDIR /app

# ── Dependencies ─────────────────────────────────────────────────────
# pnpm resolves the whole workspace from the lockfile, so every member's
# manifest has to be present even though only landing is installed. Keep this
# list in step with the workspace — scripts/ci/check-dockerfile-manifests.mjs
# fails the build if it drifts.
FROM base AS deps
COPY pnpm-workspace.yaml package.json pnpm-lock.yaml .pnpmfile.cjs ./
COPY patches ./patches/
COPY packages/runtime/package.json ./packages/runtime/
COPY packages/scheduler/package.json ./packages/scheduler/
COPY packages/evidence/package.json ./packages/evidence/
COPY packages/store/package.json ./packages/store/
COPY packages/llm/package.json ./packages/llm/
COPY packages/conversion/package.json ./packages/conversion/
COPY packages/indexing/package.json ./packages/indexing/
COPY packages/retrieval/package.json ./packages/retrieval/
COPY packages/orchestration/package.json ./packages/orchestration/
COPY packages/editing/package.json ./packages/editing/
COPY packages/collab/package.json ./packages/collab/
COPY packages/simulation/package.json ./packages/simulation/
COPY packages/engine/package.json ./packages/engine/
COPY packages/schema-generator/package.json ./packages/schema-generator/
COPY packages/tools/package.json ./packages/tools/
COPY packages/design-tokens/package.json ./packages/design-tokens/
COPY packages/document-conversion-engine/package.json ./packages/document-conversion-engine/
COPY packages/google-drive/package.json ./packages/google-drive/
COPY pipelines/package.json ./pipelines/
COPY apps/web/package.json ./apps/web/
COPY apps/landing/package.json ./apps/landing/
RUN --mount=type=cache,id=pnpm,target=/pnpm/store \
    pnpm install --frozen-lockfile --filter @launchstack/landing...

# ── Builder ──────────────────────────────────────────────────────────
FROM deps AS builder
COPY tsconfig.base.json ./
COPY packages/design-tokens ./packages/design-tokens
COPY apps/landing ./apps/landing
ENV NEXT_TELEMETRY_DISABLED=1
# NEXT_PUBLIC_* values are written into the exported HTML and scripts at build
# time, and nothing reads the environment after that: changing an origin means
# rebuilding. Without these args every self-hosted build linked "Sign in" to
# the hosted app.launchstack.app.
ARG NEXT_PUBLIC_SITE_URL=""
ARG NEXT_PUBLIC_APP_URL=""
ENV NEXT_PUBLIC_SITE_URL=$NEXT_PUBLIC_SITE_URL
ENV NEXT_PUBLIC_APP_URL=$NEXT_PUBLIC_APP_URL
RUN pnpm --filter @launchstack/landing build

# ── Runner ───────────────────────────────────────────────────────────
# The exported files behind Caddy on :3001 (URL rules in ./Caddyfile). The tag
# is the one docker-compose.prod.yml's edge proxy runs, so a host that serves
# the stack already has every layer but the site itself. The base image's own
# command starts Caddy with /etc/caddy/Caddyfile.
FROM caddy:2 AS runner
COPY apps/landing/Caddyfile /etc/caddy/Caddyfile
COPY --from=builder /app/apps/landing/out /srv
EXPOSE 3001
