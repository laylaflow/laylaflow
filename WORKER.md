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
