/** Shared Redis heartbeat contract used by the worker process and unauthenticated health probe. */
export const WORKER_HEARTBEAT_KEY = 'laylaflow:worker:heartbeats:v1'
export const WORKER_HEARTBEAT_TTL_MS = 45_000
export const WORKER_HEARTBEAT_INTERVAL_MS = 15_000
