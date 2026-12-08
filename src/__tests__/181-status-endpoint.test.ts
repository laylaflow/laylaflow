/**
 * Tests for the public status endpoint and the underlying snapshot service.
 *
 *   - src/services/status-check.ts — getStatusSnapshot()
 *   - src/app/api/v1/status/route.ts — GET /api/v1/status
 *
 * The route is unauthenticated, returns a fixed-shape payload
 * {status, database, queue, worker, timestamp}, and is cacheable at the
 * edge for 30s. The reviewer checklist requires a test that the
 * response contains NO key outside the allowlist.
 *
 * Mocking approach:
 *   - supabaseAdmin.from is replaced with the in-memory fake from
 *     supabase-mock.ts (the same fake used by 168-queue-diagnostics).
 *   - REDIS_URL is unset during these tests, so the queue check takes
 *     the "in-memory dev queue is healthy" branch and returns true
 *     (NODE_ENV is not production in the test environment).
 *   - The rate-limiter is NOT mocked: mock.module is process-global and
 *     would silently change the behavior of every other test file that
 *     imports @/services/rate-limiter. Instead, the rate-limit
 *     identifier and limit are verified by a source-contract test
 *     (same pattern as 168-queue-diagnostics.test.ts), and the route's
 *     behavior when the limiter allows is exercised end-to-end.
 */
import { describe, expect, test, beforeEach, afterEach } from 'bun:test'
import fs from 'node:fs'
import path from 'node:path'
import type { NextRequest } from 'next/server'
import { supabaseAdmin, TABLES } from '@/lib/db'
import { createFakeSupabaseFrom, type FakeRow } from './supabase-mock'
import {
  getStatusSnapshot,
  _resetStatusSnapshotForTesting,
  type StatusSnapshot,
} from '@/services/status-check'

const root = process.cwd()
const routeSource = fs.readFileSync(path.join(root, 'src/app/api/v1/status/route.ts'), 'utf8')

const rowsByTable: Record<string, FakeRow[]> = {}
const realFrom = (supabaseAdmin as unknown as { from: unknown }).from

function resetFixtures() {
  for (const key of Object.keys(rowsByTable)) delete rowsByTable[key]
  ;(supabaseAdmin as unknown as { from: unknown }).from = createFakeSupabaseFrom(rowsByTable)
}

beforeEach(() => {
  resetFixtures()
  _resetStatusSnapshotForTesting()
})

afterEach(() => {
  ;(supabaseAdmin as unknown as { from: unknown }).from = realFrom
  _resetStatusSnapshotForTesting()
})

const NOW = Date.now()
const iso = (msAgo: number) => new Date(NOW - msAgo).toISOString()

// Build a NextRequest with the headers we read for client IP.
function makeRequest(headers: Record<string, string> = {}): NextRequest {
  return new Request('https://test.local/api/v1/status', { headers }) as unknown as NextRequest
}

async function getStatusRoute(): Promise<{ GET: (req: NextRequest) => Promise<Response> }> {
  return await import('@/app/api/v1/status/route')
}

// ─── Snapshot service tests ─────────────────────────────────────────────

describe('getStatusSnapshot', () => {
  test('returns ok when database is reachable, queue is healthy (dev), and worker heartbeat is fresh', async () => {
    rowsByTable[TABLES.organizations] = [{ id: 'org-1' }]
    rowsByTable[TABLES.executions] = [
      { id: 'exec-1', status: 'running', worker_heartbeat_at: iso(10_000) },
    ]
    const snapshot = await getStatusSnapshot()
    expect(snapshot.status).toBe('ok')
    expect(snapshot.database).toBe(true)
    expect(snapshot.queue).toBe(true)
    expect(snapshot.worker).toBe(true)
    expect(snapshot.timestamp).toMatch(/^\d{4}-\d{2}-\d{2}T/)
  })

  test('returns down when database is unreachable (the .from chain throws)', async () => {
    ;(supabaseAdmin as unknown as { from: unknown }).from = () => {
      throw new Error('connection refused')
    }
    const snapshot = await getStatusSnapshot()
    expect(snapshot.status).toBe('down')
    expect(snapshot.database).toBe(false)
    expect(snapshot.worker).toBe(false)
  })

  test('returns down when the database query returns an error', async () => {
    ;(supabaseAdmin as unknown as { from: unknown }).from = () => ({
      select() { return this },
      limit() { return this },
      async maybeSingle() { return { data: null, error: { code: 'PGRST500', message: 'db is down' } } },
    })
    const snapshot = await getStatusSnapshot()
    expect(snapshot.status).toBe('down')
    expect(snapshot.database).toBe(false)
  })

  test('returns degraded when the database is up but no worker heartbeat is fresh', async () => {
    rowsByTable[TABLES.organizations] = [{ id: 'org-1' }]
    rowsByTable[TABLES.executions] = [
      { id: 'exec-1', status: 'running', worker_heartbeat_at: iso(300_000) },
    ]
    const snapshot = await getStatusSnapshot()
    expect(snapshot.status).toBe('degraded')
    expect(snapshot.database).toBe(true)
    expect(snapshot.worker).toBe(false)
  })

  test('returns ok when nothing is running (an idle system is healthy, not degraded)', async () => {
    rowsByTable[TABLES.organizations] = [{ id: 'org-1' }]
    rowsByTable[TABLES.executions] = [
      { id: 'exec-1', status: 'completed', worker_heartbeat_at: iso(10_000) },
      { id: 'exec-2', status: 'failed' },
    ]
    const snapshot = await getStatusSnapshot()
    expect(snapshot.status).toBe('ok')
    expect(snapshot.database).toBe(true)
    expect(snapshot.worker).toBe(true)
  })

  test('degraded when an execution has been pending for 10 minutes and nothing is running', async () => {
    rowsByTable[TABLES.organizations] = [{ id: 'org-1' }]
    rowsByTable[TABLES.executions] = [{ id: 'exec-1', status: 'pending', created_at: iso(600_000) }]
    const snapshot = await getStatusSnapshot()
    expect(snapshot.worker).toBe(false)
    expect(snapshot.status).toBe('degraded')
  })

  test('a freshly queued pending execution does not flag the worker', async () => {
    rowsByTable[TABLES.organizations] = [{ id: 'org-1' }]
    rowsByTable[TABLES.executions] = [{ id: 'exec-1', status: 'pending', created_at: iso(20_000) }]
    const snapshot = await getStatusSnapshot()
    expect(snapshot.worker).toBe(true)
  })

  test('worker heartbeat is fresh when any running execution has worker_heartbeat_at within the stale window', async () => {
    rowsByTable[TABLES.organizations] = [{ id: 'org-1' }]
    rowsByTable[TABLES.executions] = [
      { id: 'exec-1', status: 'running', worker_heartbeat_at: iso(300_000) },
      { id: 'exec-2', status: 'running', worker_heartbeat_at: iso(60_000) },
    ]
    const snapshot = await getStatusSnapshot()
    expect(snapshot.worker).toBe(true)
    expect(snapshot.status).toBe('ok')
  })

  test('worker heartbeat treats null worker_heartbeat_at as not fresh', async () => {
    rowsByTable[TABLES.organizations] = [{ id: 'org-1' }]
    rowsByTable[TABLES.executions] = [
      { id: 'exec-1', status: 'running', worker_heartbeat_at: null },
    ]
    const snapshot = await getStatusSnapshot()
    expect(snapshot.worker).toBe(false)
    expect(snapshot.status).toBe('degraded')
  })

  test('snapshot body contains ONLY allowlisted keys — no versions, hostnames, counts, error text, or org data', async () => {
    rowsByTable[TABLES.organizations] = [{ id: 'org-1', name: 'Acme Corp', settings: { billing: 'enterprise' } }]
    rowsByTable[TABLES.executions] = [{ id: 'exec-1', status: 'running', worker_heartbeat_at: iso(10_000) }]
    const snapshot = await getStatusSnapshot()
    const allowedKeys = new Set(['status', 'database', 'queue', 'worker', 'timestamp'])
    const actualKeys = Object.keys(snapshot)
    for (const key of actualKeys) {
      expect(allowedKeys.has(key)).toBe(true)
    }
    expect(actualKeys.length).toBe(5)
    // Explicit deny-list: none of these may appear, even when the org row
    // carries them (the snapshot must not echo DB column values). The cast
    // mirrors the route body test below — TS would otherwise flag the
    // property access as not-on-type, which is exactly the point of the
    // assertion.
    const snapshotAny = snapshot as unknown as Record<string, unknown>
    expect(snapshotAny.version).toBeUndefined()
    expect(snapshotAny.hostname).toBeUndefined()
    expect(snapshotAny.host).toBeUndefined()
    expect(snapshotAny.counts).toBeUndefined()
    expect(snapshotAny.total).toBeUndefined()
    expect(snapshotAny.org).toBeUndefined()
    expect(snapshotAny.orgId).toBeUndefined()
    expect(snapshotAny.error).toBeUndefined()
    expect(snapshotAny.errorMessage).toBeUndefined()
    expect(snapshotAny.latencyMs).toBeUndefined()
    expect(snapshotAny.uptime).toBeUndefined()
  })

  test('in-memory cache: a second call within 5s returns the same snapshot without re-querying', async () => {
    rowsByTable[TABLES.organizations] = [{ id: 'org-1' }]
    rowsByTable[TABLES.executions] = [{ id: 'exec-1', status: 'running', worker_heartbeat_at: iso(10_000) }]
    const first = await getStatusSnapshot()
    rowsByTable[TABLES.organizations] = []
    const second = await getStatusSnapshot()
    expect(second).toEqual(first)
    expect(second.database).toBe(first.database)
  })

  test('collectStatusSnapshot never throws — synthesizes down on unexpected error', async () => {
    ;(supabaseAdmin as unknown as { from: unknown }).from = () => {
      throw new Error('unexpected database explosion')
    }
    const snapshot = await getStatusSnapshot()
    expect(snapshot.status).toBe('down')
    expect(snapshot.database).toBe(false)
    expect(snapshot.worker).toBe(false)
  })
})

// ─── Route tests ────────────────────────────────────────────────────────

describe('GET /api/v1/status', () => {
  test('returns 200 with the allowlisted body shape and a public, 30s-cacheable Cache-Control header', async () => {
    rowsByTable[TABLES.organizations] = [{ id: 'org-1' }]
    rowsByTable[TABLES.executions] = [{ id: 'exec-1', status: 'running', worker_heartbeat_at: iso(10_000) }]
    const { GET } = await getStatusRoute()
    const res = await GET(makeRequest({ 'x-forwarded-for': '203.0.113.1' }))
    expect(res.status).toBe(200)
    const cacheControl = res.headers.get('cache-control')
    expect(cacheControl).toContain('public')
    expect(cacheControl).toContain('max-age=30')
    expect(cacheControl).toContain('must-revalidate')
    const body = (await res.json()) as StatusSnapshot
    const allowedKeys = new Set(['status', 'database', 'queue', 'worker', 'timestamp'])
    for (const key of Object.keys(body)) {
      expect(allowedKeys.has(key)).toBe(true)
    }
    expect(Object.keys(body).length).toBe(5)
    expect(body.status).toBe('ok')
  })

  test('the response body contains NO key outside the allowlist (reviewer checklist)', async () => {
    rowsByTable[TABLES.organizations] = [{ id: 'org-1', name: 'Acme' }]
    rowsByTable[TABLES.executions] = [{ id: 'exec-1', status: 'running', worker_heartbeat_at: iso(10_000) }]
    const { GET } = await getStatusRoute()
    const res = await GET(makeRequest({ 'x-forwarded-for': '203.0.113.2' }))
    expect(res.status).toBe(200)
    const body = await res.json()
    const allowedKeys = new Set(['status', 'database', 'queue', 'worker', 'timestamp'])
    for (const key of Object.keys(body)) {
      expect(allowedKeys.has(key)).toBe(true)
    }
    // Reviewer red-team: none of these leak even when the DB row carries them.
    const bodyAny = body as Record<string, unknown>
    expect(bodyAny.version).toBeUndefined()
    expect(bodyAny.host).toBeUndefined()
    expect(bodyAny.hostname).toBeUndefined()
    expect(bodyAny.name).toBeUndefined()
    expect(bodyAny.id).toBeUndefined()
    expect(bodyAny.count).toBeUndefined()
    expect(bodyAny.total).toBeUndefined()
    expect(bodyAny.org).toBeUndefined()
    expect(bodyAny.orgId).toBeUndefined()
    expect(bodyAny.error).toBeUndefined()
    expect(bodyAny.errors).toBeUndefined()
    expect(bodyAny.stack).toBeUndefined()
    expect(bodyAny.uptime).toBeUndefined()
    expect(bodyAny.totalLatencyMs).toBeUndefined()
    expect(bodyAny.checks).toBeUndefined()
  })

  test('returns 200 with status=down when the database is unreachable (no 503 — the body is the source of truth)', async () => {
    ;(supabaseAdmin as unknown as { from: unknown }).from = () => {
      throw new Error('connection refused')
    }
    const { GET } = await getStatusRoute()
    const res = await GET(makeRequest({ 'x-forwarded-for': '203.0.113.6' }))
    expect(res.status).toBe(200)
    const body = (await res.json()) as StatusSnapshot
    expect(body.status).toBe('down')
    expect(body.database).toBe(false)
  })

  test('rate limit: route source wires the existing limiter with a per-IP bucket and a 30/min limit (source contract)', async () => {
    // The route uses the existing checkRateLimit function with a
    // per-IP bucket name `rl:status:<ip>` and a 30/min limit. Source
    // contract test (same pattern as 168-queue-diagnostics.test.ts) so
    // we don't have to mock @/services/rate-limiter (which would leak
    // across test files via Bun's process-global mock.module).
    expect(routeSource).toContain('checkRateLimit(')
    // The route uses a template literal: `rl:status:${ip}`. Match the
    // backtick + literal prefix, not single quotes.
    expect(routeSource).toContain('`rl:status:${')
    expect(routeSource).toContain(', 30, 60_000')
    // The route fails open if the limiter itself throws (defence in
    // depth — a status endpoint that returns 503 because its
    // rate-limiter crashed is worse than no rate limit at all).
    expect(routeSource).toContain('catch')
  })

  test('rate limit: the existing limiter allows the first request from a fresh IP (no mocking)', async () => {
    // Real (in-memory fallback) limiter — REDIS_URL is unset in tests.
    // The first call from a fresh IP must be allowed (otherwise the
    // route would 429 every status check, which is the opposite of
    // what a status endpoint is for).
    rowsByTable[TABLES.organizations] = [{ id: 'org-1' }]
    rowsByTable[TABLES.executions] = [{ id: 'exec-1', status: 'running', worker_heartbeat_at: iso(10_000) }]
    const { GET } = await getStatusRoute()
    const res = await GET(makeRequest({ 'x-forwarded-for': '198.51.100.42' }))
    expect(res.status).toBe(200)
    const body = (await res.json()) as StatusSnapshot
    expect(body.status).toBe('ok')
  })
})
