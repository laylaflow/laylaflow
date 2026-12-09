/**
 * Load and contention test for the execution queue's database layer.
 *
 *   bun scripts/load-test-queue.ts                                  # defaults, local database
 *   bun scripts/load-test-queue.ts --workers 64 --orgs 20 --per-org 200 --ceiling 5 --out report.json
 *
 * It drives the REAL claim_execution, heartbeat_execution and stale-lease recovery functions with many concurrent
 * workers and checks the two properties that must never break under load:
 *   1. exactly-once: an execution is claimed by exactly one worker, however many race for it (fresh and stale-lease);
 *   2. fairness ceiling: running executions per organization never exceed the claim-time ceiling.
 * It also reports throughput and latency (p50/p95/p99). Exit code 1 if an invariant is violated.
 *
 * SAFETY: refuses any database that is not on localhost, and puts all its rows under a random prefix it deletes at the
 * end. It never reads LaylaFlow's real database settings. Point it at a disposable local Postgres with the project's
 * migrations applied (see docs/LOAD_TESTING.md).
 *
 * WHAT THIS DOES NOT MEASURE: the execution engine, node work, BullMQ/Redis, PostgREST or network latency to a managed
 * database, or the web tier. Numbers are for the queue's database layer on the machine that ran it.
 */
import { SQL } from 'bun'
import { randomUUID } from 'node:crypto'
import { writeFileSync } from 'node:fs'
import { cpus, totalmem } from 'node:os'

const arg = (name: string, fallback: string) => { const i = process.argv.indexOf(name); return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback }
const int = (name: string, fallback: number, min: number, max: number) => {
  const value = Math.trunc(Number(arg(name, String(fallback))))
  if (!Number.isFinite(value) || value < min || value > max) { console.error(`${name} must be between ${min} and ${max}`); process.exit(2) }
  return value
}

const url = process.env.LOAD_TEST_DATABASE_URL ?? arg('--db', 'postgres://postgres@127.0.0.1:54322/lt')
let host = ''
try { host = new URL(url).hostname } catch { /* handled below */ }
if (!['127.0.0.1', 'localhost', '::1', '[::1]'].includes(host)) {
  console.error(`Refusing to run: the database host must be localhost (got "${host || 'unparseable'}"). This test creates and deletes many rows.`)
  process.exit(2)
}

const ORGS = int('--orgs', 10, 1, 200)
const PER_ORG = int('--per-org', 100, 1, 2000)
const WORKERS = int('--workers', 32, 1, 200)
const CEILING = int('--ceiling', 5, 1, 100)
const WORK_MS = int('--work-ms', 30, 0, 500)
const STALE = int('--stale', 300, 0, 5000)
const HEARTBEAT_SECONDS = int('--heartbeat-seconds', 5, 1, 60)
const DEADLINE_MS = int('--deadline-seconds', 90, 5, 600) * 1000
const out = arg('--out', '')
/** Negative control: claim WITHOUT the ceiling. The test must then observe a breach, proving the sampler can see one. */
const CONTROL_NO_CEILING = process.argv.includes('--control-no-ceiling')

const prefix = `lt${randomUUID().replace(/-/g, '').slice(0, 10)}`
const sql = new SQL({ url, max: WORKERS + 4 })

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0
  return sorted[Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length))]
}
function summarize(latencies: number[]) {
  const sorted = [...latencies].sort((a, b) => a - b)
  return { count: sorted.length, p50: +percentile(sorted, 50).toFixed(2), p95: +percentile(sorted, 95).toFixed(2), p99: +percentile(sorted, 99).toFixed(2), max: +(sorted.at(-1) ?? 0).toFixed(2) }
}
const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))
function shuffle<T>(items: T[]): T[] {
  // Small deterministic PRNG so a run is repeatable.
  let seed = 123456789
  const random = () => { seed = (seed * 1664525 + 1013904223) % 4294967296; return seed / 4294967296 }
  const copy = [...items]
  for (let i = copy.length - 1; i > 0; i -= 1) { const j = Math.floor(random() * (i + 1)); [copy[i], copy[j]] = [copy[j], copy[i]] }
  return copy
}

async function timed<T>(latencies: number[], work: () => Promise<T>): Promise<T> {
  const start = performance.now()
  const result = await work()
  latencies.push(performance.now() - start)
  return result
}

async function seed(): Promise<{ ids: string[]; orgOf: Map<string, string> }> {
  await sql`insert into organizations (id, name, slug) select ${prefix} || '-org-' || g, 'load test ' || g, ${prefix} || '-org-' || g from generate_series(1, ${ORGS}) g`
  await sql`insert into projects (id, name, org_id) select ${prefix} || '-proj-' || g, 'load test project ' || g, ${prefix} || '-org-' || g from generate_series(1, ${ORGS}) g`
  await sql`insert into workflows (id, name, project_id, definition) select ${prefix} || '-wf-' || g, 'load test workflow ' || g, ${prefix} || '-proj-' || g, '{"nodes":[],"edges":[]}'::jsonb from generate_series(1, ${ORGS}) g`
  await sql`insert into executions (id, workflow_id, project_id, status, trigger_data)
            select ${prefix} || '-ex-' || o || '-' || e, ${prefix} || '-wf-' || o, ${prefix} || '-proj-' || o, 'pending', '{}'::jsonb
            from generate_series(1, ${ORGS}) o, generate_series(1, ${PER_ORG}) e`
  const rows = await sql`select e.id, p.org_id from executions e join projects p on p.id = e.project_id where e.id like ${prefix + '-ex-%'}`
  const orgOf = new Map<string, string>()
  for (const row of rows) orgOf.set(String(row.id), String(row.org_id))
  return { ids: shuffle([...orgOf.keys()].sort()), orgOf }
}

async function cleanup() {
  try {
    await sql`delete from executions where id like ${prefix + '-%'}`
    await sql`delete from workflows where id like ${prefix + '-%'}`
    await sql`delete from projects where id like ${prefix + '-%'}`
    await sql`delete from organizations where id like ${prefix + '-%'}`
  } catch (error) {
    console.error('Cleanup failed (rows under prefix ' + prefix + ' may remain):', error instanceof Error ? error.message : error)
  }
}

interface Phase { name: string; ok: boolean; details: Record<string, unknown> }
const phases: Phase[] = []

/** Phase 1: every worker tries every execution in the same order (maximum contention) under a per-organization ceiling. */
async function claimRace(ids: string[], orgOf: Map<string, string>) {
  const wins = new Map<string, number>()
  const claimLatency: number[] = []
  const completeLatency: number[] = []
  let calls = 0
  let sampling = true
  let maxRunningPerOrg = 0
  const deadline = Date.now() + DEADLINE_MS

  const sampler = (async () => {
    while (sampling) {
      const rows = await sql`select p.org_id, count(*)::int as running from executions e join projects p on p.id = e.project_id where e.id like ${prefix + '-ex-%'} and e.status = 'running' group by p.org_id`
      for (const row of rows) maxRunningPerOrg = Math.max(maxRunningPerOrg, Number(row.running))
      await sleep(10)
    }
  })()

  const started = performance.now()
  await Promise.all(Array.from({ length: WORKERS }, async () => {
    const workerId = randomUUID()
    while (Date.now() < deadline && wins.size < ids.length) {
      let progress = false
      for (const id of ids) {
        if (Date.now() >= deadline) break
        calls += 1
        const [row] = await timed(claimLatency, () => sql`select (public.claim_execution(${id}, ${workerId}::uuid, 90, ${CONTROL_NO_CEILING ? null : CEILING}::int)).id as id`)
        if (!row?.id) continue
        progress = true
        wins.set(id, (wins.get(id) ?? 0) + 1)
        if (WORK_MS > 0) await sleep(WORK_MS)
        await timed(completeLatency, () => sql`update executions set status = 'completed', finished_at = now(), worker_lease_id = null where id = ${id} and worker_lease_id = ${workerId}::uuid`)
      }
      if (!progress) await sleep(2)
    }
  }))
  const seconds = (performance.now() - started) / 1000
  sampling = false
  await sampler

  const duplicates = [...wins.entries()].filter(([, count]) => count > 1)
  const unclaimed = ids.length - wins.size
  const [{ stuck }] = await sql`select count(*)::int as stuck from executions where id like ${prefix + '-ex-%'} and status = 'running'`
  const [{ done }] = await sql`select count(*)::int as done from executions where id like ${prefix + '-ex-%'} and status = 'completed'`
  const ceilingHeld = maxRunningPerOrg <= CEILING
  const ok = duplicates.length === 0 && unclaimed === 0 && (CONTROL_NO_CEILING ? !ceilingHeld : ceilingHeld) && Number(stuck) === 0 && Number(done) === ids.length
  phases.push({
    name: CONTROL_NO_CEILING ? 'claim-race (control: no ceiling, a breach MUST be seen)' : 'claim-race', ok,
    details: {
      executions: ids.length, orgs: ORGS, workers: WORKERS, ceilingPerOrg: CEILING, simulatedWorkMs: WORK_MS,
      claimCalls: calls, seconds: +seconds.toFixed(2), claimsPerSecond: +(wins.size / seconds).toFixed(1), callsPerSecond: +(calls / seconds).toFixed(1),
      claimLatencyMs: summarize(claimLatency), completeLatencyMs: summarize(completeLatency),
      duplicateClaims: duplicates.length, unclaimed, maxRunningPerOrgObserved: maxRunningPerOrg, leftRunning: Number(stuck), completed: Number(done),
    },
  })
  void orgOf
}

/** Phase 2: abandoned (stale-lease) executions are recovered by exactly one of many racing workers. */
async function staleRecovery() {
  const count = Math.max(10, Math.min(STALE, 5000))
  await sql`insert into executions (id, workflow_id, project_id, status, trigger_data, started_at, worker_lease_id, worker_heartbeat_at)
            select ${prefix} || '-stale-' || g, ${prefix} || '-wf-1', ${prefix} || '-proj-1', 'running', '{}'::jsonb, now() - interval '20 minutes', gen_random_uuid(), now() - interval '10 minutes'
            from generate_series(1, ${count}) g`
  const ids = Array.from({ length: count }, (_, i) => `${prefix}-stale-${i + 1}`)
  const wins = new Map<string, number>()
  const latency: number[] = []
  const started = performance.now()
  await Promise.all(Array.from({ length: WORKERS }, async () => {
    const workerId = randomUUID()
    for (const id of ids) {
      const [row] = await timed(latency, () => sql`select (public.claim_execution(${id}, ${workerId}::uuid, 90, null)).id as id`)
      if (row?.id) wins.set(id, (wins.get(id) ?? 0) + 1)
    }
  }))
  const seconds = (performance.now() - started) / 1000
  const duplicates = [...wins.values()].filter(c => c > 1).length
  // Finish them, or the per-organization ceiling (which counts running runs) would block later phases.
  await sql`update executions set status = 'completed', finished_at = now(), worker_lease_id = null where id like ${prefix + '-stale-%'}`
  phases.push({
    name: 'stale-recovery-race', ok: duplicates === 0 && wins.size === count,
    details: { abandoned: count, workers: WORKERS, recovered: wins.size, duplicateRecoveries: duplicates, seconds: +seconds.toFixed(2), callsPerSecond: +((count * WORKERS) / seconds).toFixed(1), claimLatencyMs: summarize(latency) },
  })
}

/** Phase 3: sustained heartbeats from many workers, each holding its own lease. */
async function heartbeats() {
  const held = Math.min(WORKERS, 100)
  const leases: Array<{ id: string; worker: string }> = []
  for (let i = 0; i < held; i += 1) {
    const id = `${prefix}-hb-${i}`
    const worker = randomUUID()
    await sql`insert into executions (id, workflow_id, project_id, status, trigger_data) values (${id}, ${prefix + '-wf-1'}, ${prefix + '-proj-1'}, 'pending', '{}'::jsonb)`
    const [row] = await sql`select (public.claim_execution(${id}, ${worker}::uuid, 90, null)).id as id`
    if (row?.id) leases.push({ id, worker })
  }
  const latency: number[] = []
  let failed = 0
  let calls = 0
  const end = Date.now() + HEARTBEAT_SECONDS * 1000
  const started = performance.now()
  await Promise.all(leases.map(async ({ id, worker }) => {
    while (Date.now() < end) {
      calls += 1
      const [row] = await timed(latency, () => sql`select public.heartbeat_execution(${id}, ${worker}::uuid) as ok`)
      if (row?.ok !== true) failed += 1
    }
  }))
  const seconds = (performance.now() - started) / 1000
  await sql`update executions set status = 'completed', finished_at = now(), worker_lease_id = null where id like ${prefix + '-hb-%'}`
  phases.push({ name: 'heartbeat', ok: failed === 0 && leases.length === held, details: { leasesHeld: leases.length, calls, failedHeartbeats: failed, heartbeatsPerSecond: +(calls / seconds).toFixed(1), latencyMs: summarize(latency) } })
}

/**
 * Phase 4: queue-fed. Each execution is handed to ONE worker (as the Redis queue does in production), so there is no
 * stampede on a single row; the remaining contention is the per-organization ceiling. A claim declined at the ceiling
 * goes to the back of the queue. This is the realistic throughput figure; claim-race is the adversarial worst case.
 */
async function queueFed() {
  const total = ORGS * PER_ORG
  await sql`insert into executions (id, workflow_id, project_id, status, trigger_data)
            select ${prefix} || '-q-' || o || '-' || e, ${prefix} || '-wf-' || o, ${prefix} || '-proj-' || o, 'pending', '{}'::jsonb
            from generate_series(1, ${ORGS}) o, generate_series(1, ${PER_ORG}) e`
  const queue = shuffle(Array.from({ length: ORGS }, (_, o) => Array.from({ length: PER_ORG }, (_, e) => `${prefix}-q-${o + 1}-${e + 1}`)).flat())
  const wins = new Map<string, number>()
  const claimLatency: number[] = []
  let completed = 0
  let declined = 0
  let sampling = true
  let maxRunningPerOrg = 0
  const deadline = Date.now() + DEADLINE_MS
  const sampler = (async () => {
    while (sampling) {
      const rows = await sql`select p.org_id, count(*)::int as running from executions e join projects p on p.id = e.project_id where e.id like ${prefix + '-q-%'} and e.status = 'running' group by p.org_id`
      for (const row of rows) maxRunningPerOrg = Math.max(maxRunningPerOrg, Number(row.running))
      await sleep(10)
    }
  })()
  const started = performance.now()
  await Promise.all(Array.from({ length: WORKERS }, async () => {
    const workerId = randomUUID()
    while (completed < total && Date.now() < deadline) {
      const id = queue.shift()
      if (!id) { await sleep(1); continue }
      const [row] = await timed(claimLatency, () => sql`select (public.claim_execution(${id}, ${workerId}::uuid, 90, ${CONTROL_NO_CEILING ? null : CEILING}::int)).id as id`)
      if (!row?.id) { declined += 1; queue.push(id); await sleep(2); continue }
      wins.set(id, (wins.get(id) ?? 0) + 1)
      if (WORK_MS > 0) await sleep(WORK_MS)
      await sql`update executions set status = 'completed', finished_at = now(), worker_lease_id = null where id = ${id} and worker_lease_id = ${workerId}::uuid`
      completed += 1
    }
  }))
  const seconds = (performance.now() - started) / 1000
  sampling = false
  await sampler
  const duplicates = [...wins.values()].filter(c => c > 1).length
  const [{ left }] = await sql`select count(*)::int as left from executions where id like ${prefix + '-q-%'} and status <> 'completed'`
  const ceilingHeld = maxRunningPerOrg <= CEILING
  phases.push({
    name: 'queue-fed', ok: duplicates === 0 && completed === total && Number(left) === 0 && (CONTROL_NO_CEILING ? true : ceilingHeld),
    details: {
      executions: total, workers: WORKERS, ceilingPerOrg: CEILING, simulatedWorkMs: WORK_MS, seconds: +seconds.toFixed(2),
      completedPerSecond: +(completed / seconds).toFixed(1), declinedAtCeiling: declined, claimLatencyMs: summarize(claimLatency),
      duplicateClaims: duplicates, maxRunningPerOrgObserved: maxRunningPerOrg, notCompleted: Number(left),
      theoreticalMaxPerSecond: WORK_MS > 0 ? +(Math.min(WORKERS, ORGS * CEILING) * (1000 / WORK_MS)).toFixed(0) : null,
    },
  })
}

async function main(): Promise<number> {
  console.log(`Load test on ${host} (prefix ${prefix}): ${ORGS} orgs x ${PER_ORG} executions, ${WORKERS} workers, ceiling ${CEILING}/org`)
  let pgVersion = ''
  try {
    pgVersion = String((await sql`select version() as v`)[0].v).split(' on ')[0]
    const { ids, orgOf } = await seed()
    await claimRace(ids, orgOf)
    await staleRecovery()
    await heartbeats()
    await queueFed()
  } finally {
    await cleanup()
    await sql.close()
  }
  const report = { ranAt: new Date().toISOString(), database: host, postgres: pgVersion, machine: { cpus: cpus().length, memoryGb: +(totalmem() / 1e9).toFixed(1), bun: Bun.version }, settings: { orgs: ORGS, perOrg: PER_ORG, workers: WORKERS, ceiling: CEILING, workMs: WORK_MS, control: CONTROL_NO_CEILING }, note: 'Queue database layer only. See docs/LOAD_TESTING.md for what this does not cover.', phases }
  for (const phase of phases) console.log(`\n${phase.ok ? 'PASS' : 'FAIL'}  ${phase.name}\n${JSON.stringify(phase.details, null, 2)}`)
  if (out) { writeFileSync(out, `${JSON.stringify(report, null, 2)}\n`); console.log(`\nReport written to ${out}`) }
  const failed = phases.filter(phase => !phase.ok)
  console.log(failed.length ? `\nRESULT: FAIL (${failed.map(p => p.name).join(', ')})` : CONTROL_NO_CEILING ? '\nRESULT: CONTROL OK (a breach was detected without the ceiling, so the check can see one)' : '\nRESULT: PASS (no duplicate claims, ceiling held)')
  return failed.length ? 1 : 0
}

main().then(code => process.exit(code), async (error) => { console.error(error instanceof Error ? error.message : error); await cleanup().catch(() => {}); process.exit(1) })
