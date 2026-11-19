# FlowPilot execution worker

Workflow execution is durable only when Redis/BullMQ is available. Production requires `REDIS_URL`.

Run the application and worker as separate long-lived processes:

```bash
bun run build
bun run start
bun run worker
```

For development, the in-memory queue remains available for local use. It is intentionally rejected in `NODE_ENV=production`.

The preferred production topology is a dedicated worker process/replica. The bundled `.zscripts/start.sh` also starts exactly one worker alongside the standalone web process for platforms that require a single process image; the BullMQ queue remains durable and the worker registration is singleton within that process.

## Container image (Docker)

The repo ships a single multi-stage `Dockerfile` and a `docker-compose.yml` for local use. The same image runs both processes — one container, one command — so there is no in-image process manager. Redis and Supabase stay external (Redis via `docker-compose.yml`, Supabase via env vars).

Build:

```bash
docker build -t flowpilot:local .
```

The build uses Bun for install and build (matching `bun run build` in `package.json`), then copies `.next/standalone/` (which already contains `server.js`, `worker.js`, static assets and `public/`) into a slim non-root Node.js runtime image. Bun is installed in the runtime image only so the worker command can run under the same runtime it was bundled for.

Run the two commands:

```bash
# Web (Next.js standalone server on :3000)
docker run --rm -p 3000:3000 --env-file .env \
  -e REDIS_URL=redis://host.docker.internal:6379 \
  flowpilot:local node server.js

# Worker (BullMQ execution worker; no public port)
docker run --rm --env-file .env \
  -e REDIS_URL=redis://host.docker.internal:6379 \
  flowpilot:local bun worker.js
```

`HEALTHCHECK` is wired to `GET /api/v1/health` (the cacheable, unauthenticated health endpoint). The public `/api/v1/status` endpoint is reserved for status-page use; the container health check does not consume that budget.

Local stack (web + worker + Redis, Supabase external):

```bash
cp .env.example .env   # fill in NEXT_PUBLIC_SUPABASE_URL/ANON_KEY, SUPABASE_SERVICE_ROLE_KEY, CREDENTIAL_ENCRYPTION_KEY
docker compose up --build
```

For production, run one or more `web` containers and one or more `worker` containers under your platform's scheduler (k8s, ECS, Nomad, etc.). The image's default command is `node server.js`; the worker command is `bun worker.js`. Scale the worker independently of the web tier as long as Redis is shared.

