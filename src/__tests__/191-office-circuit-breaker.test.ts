// Office circuit breaker: an error burst pauses the office automatically (migration 0233,
// src/services/virtual-office/office-circuit-breaker.ts).
import { describe, expect, test, beforeEach, afterEach } from 'bun:test'
import fs from 'node:fs'
import path from 'node:path'

import {
  BREAKER_DEFAULT_FAILURE_THRESHOLD,
  BREAKER_DEFAULT_MIN_FAILURE_RATIO,
  BREAKER_DEFAULT_WINDOW_MINUTES,
  __resetOfficeCircuitBreakerForTests,
  isOfficeCircuitBreakerEnabled,
  officeBreakerSettings,
  tripOfficeCircuitBreakers,
} from '@/services/virtual-office/office-circuit-breaker'
import { supabaseAdmin } from '@/lib/db'

const root = process.cwd()
const read = (file: string) => fs.readFileSync(path.join(root, file), 'utf8')
const migration = read('supabase/migrations/0233_office_circuit_breaker.sql')

const ENV = ['OFFICE_CIRCUIT_BREAKER_ENABLED', 'OFFICE_CIRCUIT_BREAKER_WINDOW_MINUTES', 'OFFICE_CIRCUIT_BREAKER_FAILURES', 'OFFICE_CIRCUIT_BREAKER_RATIO']
const saved: Record<string, string | undefined> = {}
const realRpc = supabaseAdmin.rpc.bind(supabaseAdmin)
const realFrom = supabaseAdmin.from.bind(supabaseAdmin)

beforeEach(() => {
  for (const key of ENV) { saved[key] = process.env[key]; delete process.env[key] }
  __resetOfficeCircuitBreakerForTests()
})
afterEach(() => {
  for (const key of ENV) { if (saved[key] === undefined) delete process.env[key]; else process.env[key] = saved[key] }
  ;(supabaseAdmin as unknown as { rpc: unknown }).rpc = realRpc
  ;(supabaseAdmin as unknown as { from: unknown }).from = realFrom
})

const stubRpc = (impl: (fn: string, args: Record<string, unknown>) => unknown) => {
  ;(supabaseAdmin as unknown as { rpc: unknown }).rpc = async (fn: string, args: Record<string, unknown>) => impl(fn, args)
}

describe('settings', () => {
  test('defaults', () => {
    expect(isOfficeCircuitBreakerEnabled()).toBe(true)
    expect(officeBreakerSettings()).toEqual({ windowMinutes: BREAKER_DEFAULT_WINDOW_MINUTES, failureThreshold: BREAKER_DEFAULT_FAILURE_THRESHOLD, minFailureRatio: BREAKER_DEFAULT_MIN_FAILURE_RATIO })
  })
  test('can be turned off', () => {
    process.env.OFFICE_CIRCUIT_BREAKER_ENABLED = 'false'
    expect(isOfficeCircuitBreakerEnabled()).toBe(false)
  })
  test('valid overrides apply, invalid ones fall back', () => {
    process.env.OFFICE_CIRCUIT_BREAKER_WINDOW_MINUTES = '30'
    process.env.OFFICE_CIRCUIT_BREAKER_FAILURES = '8'
    process.env.OFFICE_CIRCUIT_BREAKER_RATIO = '0.5'
    expect(officeBreakerSettings()).toEqual({ windowMinutes: 30, failureThreshold: 8, minFailureRatio: 0.5 })
    process.env.OFFICE_CIRCUIT_BREAKER_WINDOW_MINUTES = '0'
    process.env.OFFICE_CIRCUIT_BREAKER_FAILURES = '1'
    process.env.OFFICE_CIRCUIT_BREAKER_RATIO = '2'
    expect(officeBreakerSettings()).toEqual({ windowMinutes: BREAKER_DEFAULT_WINDOW_MINUTES, failureThreshold: BREAKER_DEFAULT_FAILURE_THRESHOLD, minFailureRatio: BREAKER_DEFAULT_MIN_FAILURE_RATIO })
  })
})

describe('tripOfficeCircuitBreakers', () => {
  test('passes the settings to the RPC and returns the tripped offices', async () => {
    process.env.OFFICE_CIRCUIT_BREAKER_FAILURES = '7'
    let seen: Record<string, unknown> | undefined
    // The audit write is exercised separately; make its reads/writes harmless here.
    ;(supabaseAdmin as unknown as { from: unknown }).from = () => { throw new Error('audit store unavailable') }
    stubRpc((fn, args) => { seen = { fn, ...args }; return { data: [{ tripped_org_id: 'org-1', failed_runs: 7, completed_runs: 1 }], error: null } })
    const result = await tripOfficeCircuitBreakers()
    expect(result).toEqual([{ orgId: 'org-1', failedRuns: 7, completedRuns: 1 }])
    expect(seen).toEqual({ fn: 'trip_office_circuit_breaker', p_window_minutes: 15, p_failure_threshold: 7, p_min_failure_ratio: 0.8 })
  })

  test('a failing audit write does not undo the pause or hide the office', async () => {
    ;(supabaseAdmin as unknown as { from: unknown }).from = () => { throw new Error('audit store unavailable') }
    stubRpc(() => ({ data: [{ tripped_org_id: 'org-a', failed_runs: 5, completed_runs: 0 }, { tripped_org_id: 'org-b', failed_runs: 9, completed_runs: 1 }], error: null }))
    const result = await tripOfficeCircuitBreakers()
    expect(result.map(item => item.orgId)).toEqual(['org-a', 'org-b'])
  })

  test('a disabled breaker never calls the database', async () => {
    process.env.OFFICE_CIRCUIT_BREAKER_ENABLED = '0'
    let calls = 0
    stubRpc(() => { calls += 1; return { data: [], error: null } })
    expect(await tripOfficeCircuitBreakers()).toEqual([])
    expect(calls).toBe(0)
  })

  test('RPC errors and thrown errors are swallowed', async () => {
    stubRpc(() => ({ data: null, error: { message: 'boom' } }))
    expect(await tripOfficeCircuitBreakers()).toEqual([])
    stubRpc(() => { throw new Error('network') })
    expect(await tripOfficeCircuitBreakers()).toEqual([])
  })

  test('nothing tripped means no audit writes', async () => {
    let fromCalls = 0
    ;(supabaseAdmin as unknown as { from: unknown }).from = () => { fromCalls += 1; throw new Error('should not be called') }
    stubRpc(() => ({ data: [], error: null }))
    expect(await tripOfficeCircuitBreakers()).toEqual([])
    expect(fromCalls).toBe(0)
  })

  test('malformed rows are ignored', async () => {
    ;(supabaseAdmin as unknown as { from: unknown }).from = () => { throw new Error('audit store unavailable') }
    stubRpc(() => ({ data: [null, { tripped_org_id: 5 }, { tripped_org_id: '' }, { tripped_org_id: 'org-ok', failed_runs: 6, completed_runs: 0 }], error: null }))
    expect((await tripOfficeCircuitBreakers()).map(item => item.orgId)).toEqual(['org-ok'])
  })
})

describe('migration 0233 contract', () => {
  test('adds the state columns', () => {
    for (const column of ['paused_reason text', 'paused_at timestamptz', 'paused_by_breaker boolean not null default false', 'breaker_cleared_at timestamptz']) {
      expect(migration).toContain(column)
    }
  })
  test('counts only finished runs inside the window and after the last manual resume', () => {
    expect(migration).toContain("r.status in ('failed', 'completed')")
    expect(migration).toContain("r.finished_at >= now() - make_interval(mins => p_window_minutes)")
    expect(migration).toContain("r.finished_at > coalesce(st.breaker_cleared_at, '-infinity'::timestamptz)")
  })
  test('trips on a failure count AND a failure ratio, and never overwrites a pause', () => {
    expect(migration).toContain('rc.failed_count >= p_failure_threshold')
    expect(migration).toContain('/ (rc.failed_count + rc.completed_count) >= p_min_failure_ratio')
    expect(migration).toContain('where s.paused = false')
  })
  test('is service-role only', () => {
    expect(migration).toContain("auth.role(), '') <> 'service_role'")
    expect(migration).toContain('revoke all on function public.trip_office_circuit_breaker(integer, integer, numeric) from public, anon, authenticated')
    expect(migration).toContain('grant execute on function public.trip_office_circuit_breaker(integer, integer, numeric) to service_role')
  })
})

describe('wiring', () => {
  test('the worker starts and stops the breaker', () => {
    const worker = read('src/worker.ts')
    expect(worker).toContain('startOfficeCircuitBreaker()')
    expect(worker).toContain('stopOfficeCircuitBreaker()')
  })
  test('a person pausing or resuming clears the breaker state; resuming records the moment', () => {
    const source = read('src/services/virtual-office/desk-assignment.ts')
    expect(source).toContain('update.paused_by_breaker = false')
    expect(source).toContain('update.paused_reason = null')
    expect(source).toContain('if (!patch.paused) update.breaker_cleared_at')
  })
  test('the floor snapshot exposes the reason and the Office page shows it', () => {
    expect(read('src/services/virtual-office/floor-store.ts')).toContain('paused_reason,paused_by_breaker')
    expect(read('src/lib/office-types.ts')).toContain('pausedReason?: string | null')
    expect(read('src/components/office/office-page.tsx')).toContain('data-testid="office-breaker-banner"')
  })
})
