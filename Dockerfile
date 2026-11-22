# Install one checksum-verified Bun binary into a Node 22 build base.
# Next.js is built and served by Node; Bun remains available for installs and
# the separately bundled worker entrypoint.
ARG BUN_VERSION=1.3.4
FROM node:22-slim AS bun-base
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

# The Next CLI resolves its Node shebang here; this avoids Bun's unsupported
# CommonJS wrapper path while retaining Bun for the worker bundle.
RUN bun run build

FROM node:22-slim AS runtime
WORKDIR /app

ENV NODE_ENV=production
ENV BUN_INSTALL=/usr/local/bun
ENV PATH=/usr/local/bun/bin:$PATH

RUN apt-get update \
 && apt-get install -y --no-install-recommends ca-certificates curl \
 && rm -rf /var/lib/apt/lists/*

COPY --from=bun-base /usr/local/bun/bin/bun /usr/local/bun/bin/bun
COPY --from=build /app/.next/standalone ./
COPY --from=build /app/.next/static ./.next/static
COPY --from=build /app/public ./public

EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=5s --start-period=30s --retries=3 \
  CMD sh -c 'curl -fsS "http://127.0.0.1:${PORT:-3000}/api/v1/live" || exit 1'

CMD ["node", "server.js"]
