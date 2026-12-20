# Install one checksum-verified Bun binary into a Node 22 build base.
# Next.js is built and served by Node; Bun remains available for installs and
# the separately bundled worker entrypoint.
ARG BUN_VERSION=1.3.4
FROM node:26-slim AS bun-base
ARG BUN_VERSION
ENV BUN_INSTALL=/usr/local/bun
ENV PATH=/usr/local/bun/bin:$PATH
RUN apt-get update \
 && apt-get install -y --no-install-recommends ca-certificates curl unzip \
 && curl -fsSL "https://github.com/oven-sh/bun/releases/download/bun-v${BUN_VERSION}/bun-linux-x64.zip" -o /tmp/bun.zip \
 && curl -fsSL "https://github.com/oven-sh/bun/releases/download/bun-v${BUN_VERSION}/SHASUMS256.txt" -o /tmp/SHASUMS256.txt \
 && checksum="$(awk '$NF == "bun-linux-x64.zip" || $NF == "*bun-linux-x64.zip" { print $1; found=1; exit } END { if (!found) exit 1 }' /tmp/SHASUMS256.txt)" \
 && printf '%s  /tmp/bun.zip\n' "$checksum" | sha256sum -c - \
 && unzip -q /tmp/bun.zip -d /tmp \
 && mkdir -p /usr/local/bun/bin \
 && install -m 0755 /tmp/bun-linux-x64/bun /usr/local/bun/bin/bun \
 && rm -rf /var/lib/apt/lists/* /tmp/bun.zip /tmp/SHASUMS256.txt /tmp/bun-linux-x64

FROM bun-base AS build
WORKDIR /app

COPY package.json bun.lock* ./
RUN bun install --frozen-lockfile

COPY . .

# Release gate: a broken type check or a failing security/billing test stops the image here, so Railway
# never deploys it. Runs before `next build` so a bad commit fails fast. See scripts/release-gate.mjs.
RUN node scripts/release-gate.mjs

# NEXT_PUBLIC_* values are INLINED into the browser bundle by `next build`, so they must exist at build
# time (a variable set only at runtime is too late). Railway and `docker compose` pass service variables
# in as build args for every ARG declared here. Public values only: never put a secret in an ARG.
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

# The Next CLI resolves its Node shebang here; this avoids Bun's unsupported
# CommonJS wrapper path while retaining Bun for the worker bundle.
# The Next.js TypeScript step needs more than Node's default ~2 GB heap and was killed (out of memory) in the image build.
RUN NODE_OPTIONS=--max-old-space-size=5120 bun run build

# Scanned-PDF reading loads its worker, WebAssembly and language data by path at runtime. If the traced output ever
# stops holding them, fail the build here, before an image that cannot read scans is shipped.
RUN node scripts/check-standalone-ocr.mjs .next/standalone

# The code-node sandbox worker (worker thread, LAYLAFLOW_SANDBOX_WORKER=1) is bundled by `bun run build` with a
# soft-fail so a bundling problem cannot stop the build. For an image that is meant to run the worker sandbox,
# make that failure loud here: without the bundle, code nodes silently fall back to the main thread.
RUN test -s .next/standalone/js-sandbox-worker.js \
 && test -d .next/standalone/node_modules/quickjs-emscripten-core/dist \
 && test -d .next/standalone/node_modules/@jitl/quickjs-singlefile-cjs-release-sync/dist

FROM node:26-slim AS runtime
WORKDIR /app

ENV NODE_ENV=production
ENV BUN_INSTALL=/usr/local/bun
ENV PATH=/usr/local/bun/bin:$PATH
# Listen on every interface. Without this the standalone server binds only to the container's own
# hostname (the platform sets HOSTNAME to the container id), so health checks and the proxy cannot reach it.
ENV HOSTNAME=0.0.0.0

RUN apt-get update \
 && apt-get install -y --no-install-recommends ca-certificates curl \
 && rm -rf /var/lib/apt/lists/* \
 # The app runs with `node server.js` or `bun`; npm and npx are never used at runtime. The npm bundled in the base image
 # carries its own vendored packages (brace-expansion, cross-spawn, ip-address) that fail the HIGH/CRITICAL image scan.
 && rm -rf /usr/local/lib/node_modules/npm /usr/local/lib/node_modules/corepack /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack /opt/yarn-* /usr/local/bin/yarn /usr/local/bin/yarnpkg \
 && groupadd --system --gid 1001 laylaflow \
 && useradd --system --uid 1001 --gid laylaflow --home-dir /app --shell /usr/sbin/nologin laylaflow

COPY --from=bun-base /usr/local/bun/bin/bun /usr/local/bun/bin/bun
COPY --from=build --chown=laylaflow:laylaflow /app/.next/standalone ./
COPY --from=build --chown=laylaflow:laylaflow /app/.next/static ./.next/static
COPY --from=build --chown=laylaflow:laylaflow /app/public ./public

# Run as an unprivileged user: a bug or a hostile workflow step must not get root in the container.
USER laylaflow

EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=5s --start-period=30s --retries=3 \
  CMD sh -c 'curl -fsS "http://127.0.0.1:${PORT:-3000}/api/v1/live" || exit 1'

CMD ["node", "server.js"]
