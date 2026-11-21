# syntax=docker/dockerfile:1.7
# LaylaFlow — single image, two commands.
#
#   web:    node  .next/standalone/server.js
#   worker: bun   .next/standalone/worker.js
#
# The same image is used for both. `bun run build` already emits
# .next/standalone/server.js (Next.js standalone output) and
# .next/standalone/worker.js (Bun-bundled worker). We copy that directory
# into the runtime image; no build tools are shipped.
#
# Non-root, minimal runtime, no process manager. The orchestrator
# (Docker Compose, k8s, etc.) starts one container per command.

# ─── 1. Build stage ──────────────────────────────────────────────────────
# Bun is used for install + build because the project's build script
# (package.json "build") uses `bun build` for the worker bundle. The
# standalone server is produced by Next.js with output: 'standalone'.
ARG BUN_VERSION=1.3.4
FROM oven/bun:${BUN_VERSION} AS build

WORKDIR /app

# Install dependencies with a frozen lockfile for reproducible builds.
# Bun writes the install cache to node_modules; we copy manifest files
# first to maximise layer reuse when only source files change.
COPY package.json bun.lock ./
RUN bun install --frozen-lockfile

# Copy the rest of the source. .dockerignore prevents node_modules,
# .next, .git, tests, docs and secrets from polluting the layer.
COPY . .

# NEXT_PUBLIC_* values are INLINED into the browser bundle by `next build`, so they must be known
# at build time (they cannot be supplied later at `docker run`). Pass them with --build-arg (the
# compose file does this from your .env). Only public values belong here: never put a secret in an
# ARG, it stays in the image history.
ARG NEXT_PUBLIC_SUPABASE_URL
ARG NEXT_PUBLIC_SUPABASE_ANON_KEY
ARG NEXT_PUBLIC_APP_URL
ARG NEXT_PUBLIC_COMPANY_NAME
ARG NEXT_PUBLIC_SUPPORT_EMAIL
ARG NEXT_PUBLIC_UPGRADE_URL
ARG NEXT_PUBLIC_BILLING_PERIOD_LABEL
ENV NEXT_PUBLIC_SUPABASE_URL=$NEXT_PUBLIC_SUPABASE_URL \
    NEXT_PUBLIC_SUPABASE_ANON_KEY=$NEXT_PUBLIC_SUPABASE_ANON_KEY \
    NEXT_PUBLIC_APP_URL=$NEXT_PUBLIC_APP_URL \
    NEXT_PUBLIC_COMPANY_NAME=$NEXT_PUBLIC_COMPANY_NAME \
    NEXT_PUBLIC_SUPPORT_EMAIL=$NEXT_PUBLIC_SUPPORT_EMAIL \
    NEXT_PUBLIC_UPGRADE_URL=$NEXT_PUBLIC_UPGRADE_URL \
    NEXT_PUBLIC_BILLING_PERIOD_LABEL=$NEXT_PUBLIC_BILLING_PERIOD_LABEL

# Build Next.js standalone + worker bundle.
#   next build                         -> .next/standalone/server.js
#   bun build src/worker.ts ...        -> .next/worker.js
# The package.json build script then copies static + public + worker.js
# into .next/standalone so the runtime image only needs that directory.
RUN bun run build

# ─── 2. Runtime stage ──────────────────────────────────────────────────
# A small Node.js image is sufficient because the standalone server is
# plain Node, and the worker bundle is a Bun-targeted script that can
# still run under Node with the same ECMAScript features. We install Bun
# in the runtime stage ONLY so the worker command can run under Bun
# (matching the bundle target) — from the pinned GitHub release, verified
# against the upstream SHASUMS256.txt before it is placed on PATH
# (AUDIT fix L-6: the previous `curl | bash` installer executed whatever
# the endpoint returned, with no integrity check).
FROM node:22-slim AS runtime

# Install Bun (single static binary) for the worker command. The web
# command (node server.js) does not need Bun. Keep this in lockstep with
# the build stage (oven/bun:1.3.4) and package.json packageManager.
ARG BUN_VERSION=1.3.4
ENV BUN_INSTALL=/usr/local/bun
ENV PATH=${BUN_INSTALL}/bin:${PATH}
RUN apt-get update \
 && apt-get install -y --no-install-recommends curl ca-certificates unzip \
 && curl -fsSL -o /tmp/bun.zip "https://github.com/oven-sh/bun/releases/download/bun-v${BUN_VERSION}/bun-linux-x64.zip" \
 && curl -fsSL -o /tmp/SHASUMS256.txt "https://github.com/oven-sh/bun/releases/download/bun-v${BUN_VERSION}/SHASUMS256.txt" \
 && checksum="$(awk '$NF == "bun-linux-x64.zip" || $NF == "*bun-linux-x64.zip" { print $1; found=1; exit } END { if (!found) exit 1 }' /tmp/SHASUMS256.txt)" && printf '%s  /tmp/bun.zip\\n' "$checksum" | sha256sum -c - \
 && unzip -q /tmp/bun.zip -d /tmp/bun \
 && mkdir -p "${BUN_INSTALL}/bin" \
 && install -m 0755 /tmp/bun/bun-linux-x64/bun "${BUN_INSTALL}/bin/bun" \
 && rm -rf /tmp/bun /tmp/bun.zip /tmp/SHASUMS256.txt \
 && bun --version \
 && apt-get clean \
 && rm -rf /var/lib/apt/lists/*

# Non-root user. We create it with a fixed uid/gid so volume mounts
# from the host can be permission-matched predictably.
RUN groupadd --system --gid 1001 laylaflow \
 && useradd  --system --uid 1001 --gid laylaflow \
             --home-dir /app --shell /usr/sbin/nologin laylaflow

WORKDIR /app

# Copy the standalone build. .next/standalone/server.js is the entry
# point for the web command; .next/standalone/worker.js is the entry
# point for the worker command. The build script already placed the
# worker bundle, static assets and public/ inside .next/standalone.
COPY --from=build --chown=laylaflow:laylaflow /app/.next/standalone ./

USER laylaflow

# Expose the port the Next.js standalone server listens on. The worker
# does not listen; this is informational for the web command.
EXPOSE 3000

# Health check hits the public, unauthenticated, cacheable health
# endpoint. The status endpoint (added separately) is intentionally
# NOT used here: health checks should not consume the public status
# budget, and the health endpoint already returns 503 on real failure.
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:3000/api/v1/health',{signal:AbortSignal.timeout(4000)}).then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

# Default command is the web server. The worker is run by overriding
# the command at orchestration time (see docker-compose.yml and
# WORKER.md). There is no process manager: one container, one command.
CMD ["node", "server.js"]
