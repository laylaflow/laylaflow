# Load testing the execution queue

`scripts/load-test-queue.ts` drives the **real** `claim_execution`, `heartbeat_execution` and stale-lease recovery functions with many
concurrent workers and checks the two properties that must never break under load:

1. **Exactly-once.** An execution is claimed by exactly one worker, however many race for it (fresh runs and abandoned, stale-lease runs).
2. **Fairness ceiling.** Running executions per organization never exceed the claim-time ceiling.

It also measures throughput and latency. Exit code 1 if an invariant is violated.

## Run it

You need a disposable **local** Postgres 16 (not Docker-only; any local server works) and `psql`:

```
node scripts/load-test-db-setup.mjs postgres://postgres@127.0.0.1:54322/postgres lt   # drops and recreates database "lt", applies all migrations
bun scripts/load-test-queue.ts --db postgres://postgres@127.0.0.1:54322/lt --orgs 10 --per-org 200 --workers 64 --ceiling 5 --out report.json
bun scripts/load-test-queue.ts ... --control-no-ceiling   # negative control: must SEE a breach, proving the check can fail
```

Both scripts **refuse any non-localhost database** and put every row under a random prefix removed at the end. The setup script substitutes
stand-ins for pgvector (not installed on most machines) and skips two migrations that need Supabase Storage; the queue does not use them.

## Phases
- **claim-race** (adversarial): every worker tries every execution in the same order, under the per-organization ceiling.
- **stale-recovery-race**: 1,000 abandoned runs (dead worker, old heartbeat) are raced for by all workers.
- **heartbeat**: sustained heartbeats from workers each holding a lease.
- **queue-fed** (realistic): each execution is handed to one worker, as the Redis queue does; declined claims go back to the queue.

## Results (committed in `docs/load-test-results/`)
Machine: 2 vCPU, 8 GB, PostgreSQL 16.15 on the **same machine** as the load generator, `fsync` on, 10 organizations x 200 executions,
ceiling 5 per organization, 30 ms simulated work per execution.

| | 32 workers | 128 workers |
|---|---|---|
| Duplicate claims / duplicate recoveries | 0 / 0 | 0 / 0 |
| Max running per organization observed (ceiling 5) | 5 | 5 (race phase 4) |
| queue-fed: executions completed per second | 895 (about 84% of the 1,067 theoretical) | 904 (about 54% of 1,667) |
| queue-fed: claim latency p50 / p95 / p99 | 1.5 / 5.6 / 12 ms | 39 / 113 / 199 ms |
| stale recovery: 1,000 abandoned runs | all recovered once | all recovered once |
| heartbeats per second (p99) | 7,779 (10 ms) | 4,605 (55 ms) |
| claim-race (everyone tries everything): useful claims per second | 275 | 73 |

**What it shows**
- Correctness held under contention in every phase. The negative control saw a breach (7 running against a ceiling of 5) with the ceiling removed,
  so the "ceiling held" result is not vacuous. (An earlier run with too little overlap could not see a breach; the default work time was raised for that reason.)
- On this small machine the database layer was not the limit at about 900 queue-fed claims plus completions per second. More workers did not add throughput here
  (the box has 2 cores shared with the load generator) and raised latency. The adversarial claim-race got slower with more workers: a stampede on the same rows is the worst case,
  and production does not do it because the queue hands each run to one worker.

## What it does NOT show (read this before quoting a number)
- It is **not** the execution engine, node work, BullMQ/Redis, the web tier, or PostgREST. Production workers reach Supabase over a network, so each claim pays a round trip
  this test does not have; per-worker throughput there is bounded by that latency.
- Supabase's real instance size, connection pooler limits and noisy neighbours are not modelled. The database and the load generator shared 2 vCPUs.
- Production has no worker process deployed today, so there is no production baseline to compare to.
- 2,000 executions per phase is small; it proves contention behaviour, not multi-hour soak behaviour.

## Observation worth acting on
The per-organization ceiling counts every run in `running` status, including runs whose worker has crashed and whose lease is stale. Until stale-lease recovery
reclaims them, an organization with leaked running runs can sit at its ceiling and have new runs declined (this happened in an early version of this test: it left about 1,100 `running`
runs behind and the organization's remaining runs were declined for the whole timeout). Recovery exists, so it self-heals, but a burst of worker crashes can briefly starve one organization.
Making the ceiling ignore stale-heartbeat runs is a possible hardening; it is not done.
