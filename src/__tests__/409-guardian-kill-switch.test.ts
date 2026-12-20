/**
 * Guardian kill switch — the automatic trip behind the org's
 * execution_enabled emergency flag (gap D2: cost-spike / error-burst).
 *
 * The orchestration is fully dependency-injected, so these tests exercise the
 * real trip policy (audit first, kill second, notify best-effort, operator
 * wins on re-enable) without a database. The wiring tests read the migration,
 * the worker and the feature-flags route as text and assert the security-
 * critical lines, following the approval-expiry-alerts suite's pattern.
 */

import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import {
  buildTripNotice,
  evaluateOrgForGuardian,
  evaluateTripCondition,
  guardianDefaultsFromEnv,
  resolveActiveTripsForOrg,
  resolveGuardianConfig,
  runGuardianSweep,
  type GuardianDeps,
  type GuardianTriggerType,
  type GuardianTripRecord,
} from '@/services/guardian-kill-switch'

const BASE_DEFAULTS = { costSpikeCeilingUsd: 100, costSpikeWindowMinutes: 60, errorBurstThreshold: 25, errorBurstWindowMinutes: 30 }

interface CallLog {
  costReads: string[]
  failureReads: string[]
  trips: GuardianTripRecord[]
  kills: string[]
  resolved: Array<{ orgId: string; by: string | null }>
  emails: Array<{ to: string[]; subject: string; text: string }>
}

function deps(over: Partial<GuardianDeps> = {}) {
  const log: CallLog = { costReads: [], failureReads: [], trips: [], kills: [], resolved: [], emails: [] }
  const d: GuardianDeps = {
    defaults: { ...BASE_DEFAULTS },
    appUrl: 'https://app.example.com',
    async listOrgGuardianConfigs() { return [] },
    async isExecutionEnabled() { return true },
    async sumWindowCostMicrousd(orgId) { log.costReads.push(orgId); return 0 },
    async countWindowFailures(orgId) { log.failureReads.push(orgId); return 0 },
    async hasActiveTrip() { return false },
    async recordTrip(trip) { log.trips.push(trip); return 'recorded' },
    async resolveActiveTrips(orgId, by) { log.resolved.push({ orgId, by }); return 1 },
    async killExecution(orgId) { log.kills.push(orgId) },
    async listOwnerAdminEmails() { return ['owner@example.com', 'admin@example.com'] },
    async notify(to, message) { log.emails.push({ to, subject: message.subject, text: message.text }); return true },
    ...over,
  }
  return { d, log }
}

describe('guardianDefaultsFromEnv', () => {
  test('uses the built-in defaults with an empty environment', () => {
    expect(guardianDefaultsFromEnv({})).toEqual(BASE_DEFAULTS)
  })
  test('accepts valid overrides', () => {
    expect(guardianDefaultsFromEnv({ GUARDIAN_COST_SPIKE_CEILING_USD: '250', GUARDIAN_ERROR_BURST_THRESHOLD: '40' })).toEqual({ ...BASE_DEFAULTS, costSpikeCeilingUsd: 250, errorBurstThreshold: 40 })
  })
  test('malformed or out-of-bounds values fall back per key', () => {
    expect(guardianDefaultsFromEnv({ GUARDIAN_COST_SPIKE_CEILING_USD: 'abc', GUARDIAN_COST_SPIKE_WINDOW_MINUTES: '0', GUARDIAN_ERROR_BURST_THRESHOLD: '-3', GUARDIAN_ERROR_BURST_WINDOW_MINUTES: '999999' })).toEqual(BASE_DEFAULTS)
  })
})

describe('resolveGuardianConfig', () => {
  test('defaults when settings carry no guardian object', () => {
    for (const settings of [undefined, null, 'x', { guardian: 'nope' }, { guardian: [1] }]) {
      expect(resolveGuardianConfig(settings, BASE_DEFAULTS)).toEqual({ enabled: true, costSpikeEnabled: true, errorBurstEnabled: true, ...BASE_DEFAULTS })
    }
  })
  test('valid overrides apply', () => {
    const config = resolveGuardianConfig({ guardian: { enabled: true, cost_spike_ceiling_usd: 500, cost_spike_window_minutes: 30, error_burst_threshold: 10, error_burst_window_minutes: 15 } }, BASE_DEFAULTS)
    expect(config.costSpikeCeilingUsd).toBe(500)
    expect(config.costSpikeWindowMinutes).toBe(30)
    expect(config.errorBurstThreshold).toBe(10)
    expect(config.errorBurstWindowMinutes).toBe(15)
  })
  test('malformed values fall back per key without poisoning the rest', () => {
    const config = resolveGuardianConfig({ guardian: { cost_spike_ceiling_usd: 0, cost_spike_window_minutes: 'x', error_burst_threshold: -1, error_burst_window_minutes: 999999, enabled: 'yes' } }, BASE_DEFAULTS)
    expect(config.costSpikeCeilingUsd).toBe(100)
    expect(config.costSpikeWindowMinutes).toBe(60)
    expect(config.errorBurstThreshold).toBe(25)
    expect(config.errorBurstWindowMinutes).toBe(1440)
    expect(config.enabled).toBe(true)
  })
  test('opt-outs are honored per trigger and globally', () => {
    const off = resolveGuardianConfig({ guardian: { enabled: false } }, BASE_DEFAULTS)
    expect(off.enabled).toBe(false)
    const costOnly = resolveGuardianConfig({ guardian: { cost_spike_enabled: false } }, BASE_DEFAULTS)
    expect(costOnly.enabled).toBe(true)
    expect(costOnly.costSpikeEnabled).toBe(false)
    expect(costOnly.errorBurstEnabled).toBe(true)
  })
})

describe('evaluateTripCondition', () => {
  test('trips at or over the threshold, not below', () => {
    expect(evaluateTripCondition(101, 100).tripped).toBe(true)
    expect(evaluateTripCondition(100, 100).tripped).toBe(true)
    expect(evaluateTripCondition(99, 100).tripped).toBe(false)
  })
  test('hostile observed values clamp to zero and never trip', () => {
    expect(evaluateTripCondition(Number.NaN, 10)).toEqual({ tripped: false, observed: 0, threshold: 10 })
    expect(evaluateTripCondition(-5, 10).observed).toBe(0)
    expect(evaluateTripCondition(1e12, 10).observed).toBe(1e12)
  })
  test('a zero threshold never trips (defense against a forged config)', () => {
    expect(evaluateTripCondition(1_000_000, 0).tripped).toBe(false)
  })
})

describe('buildTripNotice', () => {
  test('cost spike: numbers and the way back, nothing from the runs', () => {
    const n = buildTripNotice({ triggerType: 'cost_spike', observedLabel: '$150.00', thresholdLabel: 100_000_000, windowMinutes: 60, resumeUrl: 'https://app.example.com/settings/organization' })
    expect(n.subject).toContain('AI spend spike')
    expect(n.text).toContain('$150.00')
    expect(n.text).toContain('$100.00')
    expect(n.text).toContain('60 minutes')
    expect(n.text).toContain('re-enable executions')
    expect(n.text).not.toContain('run_id')
    expect(n.text).not.toContain('node_id')
    expect(n.text).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}/i)
  })
  test('error burst: counts and the limit', () => {
    const n = buildTripNotice({ triggerType: 'error_burst', observedLabel: '30', thresholdLabel: 25, windowMinutes: 30, resumeUrl: '' })
    expect(n.subject).toContain('error burst')
    expect(n.text).toContain('30 failed or timed-out')
    expect(n.text).toContain('25 failure limit')
    expect(n.html).not.toContain('href')
  })
  test('the resume link appears when configured and stays escaped-free (URL is app-controlled)', () => {
    const n = buildTripNotice({ triggerType: 'cost_spike', observedLabel: '$1.00', thresholdLabel: 1_000_000, windowMinutes: 60, resumeUrl: 'https://app.example.com/settings/organization' })
    expect(n.html).toContain('https://app.example.com/settings/organization')
  })
})

describe('evaluateOrgForGuardian — cost spike', () => {
  test('a spend over the ceiling records the trip, kills the flag and emails owners', async () => {
    const { d, log } = deps({ async sumWindowCostMicrousd() { log.costReads.push('o1'); return 150_000_000 } })
    const outcome = await evaluateOrgForGuardian('o1', {}, d, new Date('2026-01-01T12:00:00Z'))
    expect(outcome).toBe('tripped')
    expect(log.trips).toEqual([{ orgId: 'o1', triggerType: 'cost_spike', observedValue: 150_000_000, thresholdValue: 100_000_000, windowMinutes: 60 }])
    expect(log.kills).toEqual(['o1'])
    expect(log.emails).toHaveLength(1)
    expect(log.emails[0].to.sort()).toEqual(['admin@example.com', 'owner@example.com'])
    expect(log.emails[0].subject).toContain('AI spend spike')
    expect(log.costReads).toEqual(['o1'])
  })
  test('the cost window is read relative to the sweep clock', async () => {
    const { d } = deps()
    let captured = ''
    const patched = { ...d, async sumWindowCostMicrousd(_orgId: string, windowStartIso: string) { captured = windowStartIso; return 0 } }
    await evaluateOrgForGuardian('o1', {}, patched, new Date('2026-01-01T12:00:00Z'))
    expect(captured).toBe('2026-01-01T11:00:00.000Z')
  })
  test('a global opt-out skips everything', async () => {
    const { d, log } = deps({ async sumWindowCostMicrousd() { log.costReads.push('o1'); return 999_000_000 } })
    expect(await evaluateOrgForGuardian('o1', { guardian: { enabled: false } }, d)).toBe('skipped')
    expect(log.costReads).toEqual([])
    expect(log.trips).toEqual([])
  })
  test('disabling only the cost trigger still evaluates the error burst', async () => {
    const { d, log } = deps({ async countWindowFailures() { log.failureReads.push('o1'); return 30 } })
    expect(await evaluateOrgForGuardian('o1', { guardian: { cost_spike_enabled: false } }, d)).toBe('tripped')
    expect(log.costReads).toEqual([])
    expect(log.trips[0].triggerType).toBe('error_burst')
  })
  test('a per-org ceiling above the default prevents the trip', async () => {
    const { d, log } = deps({ async sumWindowCostMicrousd() { log.costReads.push('o1'); return 150_000_000 } })
    expect(await evaluateOrgForGuardian('o1', { guardian: { cost_spike_ceiling_usd: 500 } }, d)).toBe('skipped')
    expect(log.trips).toEqual([])
    expect(await evaluateOrgForGuardian('o1', { guardian: { cost_spike_ceiling_usd: 120 } }, d)).toBe('tripped')
  })
})

describe('evaluateOrgForGuardian — error burst', () => {
  test('failures at or over the threshold trip the burst path', async () => {
    const { d, log } = deps({ async countWindowFailures() { log.failureReads.push('o1'); return 25 } })
    expect(await evaluateOrgForGuardian('o1', {}, d)).toBe('tripped')
    expect(log.trips).toEqual([{ orgId: 'o1', triggerType: 'error_burst', observedValue: 25, thresholdValue: 25, windowMinutes: 30 }])
    expect(log.kills).toEqual(['o1'])
    expect(log.emails[0].subject).toContain('error burst')
  })
  test('failures below the threshold never touch the flag', async () => {
    const { d, log } = deps({ async countWindowFailures() { log.failureReads.push('o1'); return 24 } })
    expect(await evaluateOrgForGuardian('o1', {}, d)).toBe('skipped')
    expect(log.kills).toEqual([])
    expect(log.emails).toEqual([])
  })
  test('a spend under the ceiling skips the burst read only when the burst is disabled', async () => {
    const { d, log } = deps()
    await evaluateOrgForGuardian('o1', { guardian: { error_burst_enabled: false } }, d)
    expect(log.failureReads).toEqual([])
  })
})

describe('evaluateOrgForGuardian — operator wins and idempotency', () => {
  test('the flag already off: skip without reading windows', async () => {
    const { d, log } = deps({ async isExecutionEnabled() { return false } })
    expect(await evaluateOrgForGuardian('o1', {}, d)).toBe('skipped')
    expect(log.costReads).toEqual([])
    expect(log.trips).toEqual([])
  })
  test('an active trip with the flag back on self-heals: resolve, then re-trip if still spiking', async () => {
    const { d, log } = deps({ async hasActiveTrip(_org: string, triggerType: GuardianTriggerType) { return triggerType === 'cost_spike' }, async sumWindowCostMicrousd() { log.costReads.push('o1'); return 200_000_000 } })
    expect(await evaluateOrgForGuardian('o1', {}, d)).toBe('tripped')
    expect(log.resolved).toEqual([{ orgId: 'o1', by: null }])
    expect(log.trips).toHaveLength(1)
    expect(log.kills).toEqual(['o1'])
  })
  test('an active trip with the flag still off: nothing happens', async () => {
    const { d, log } = deps({ async isExecutionEnabled() { return false }, async hasActiveTrip() { return true } })
    expect(await evaluateOrgForGuardian('o1', {}, d)).toBe('skipped')
    expect(log.resolved).toEqual([])
    expect(log.trips).toEqual([])
  })
  test('a duplicate trip (another worker won the race) never kills twice', async () => {
    const { d, log } = deps({ async recordTrip() { log.trips.push({ orgId: 'o1', triggerType: 'cost_spike', observedValue: 1, thresholdValue: 1, windowMinutes: 1 } as GuardianTripRecord); return 'duplicate' }, async sumWindowCostMicrousd() { return 200_000_000 } })
    expect(await evaluateOrgForGuardian('o1', {}, d)).toBe('duplicate')
    expect(log.kills).toEqual([])
    expect(log.emails).toEqual([])
  })
  test('a failed email never blocks the kill', async () => {
    const { d, log } = deps({ async notify() { throw new Error('smtp down') }, async sumWindowCostMicrousd() { return 200_000_000 } })
    expect(await evaluateOrgForGuardian('o1', {}, d)).toBe('tripped')
    expect(log.kills).toEqual(['o1'])
  })
  test('a failed kill is logged, not thrown; the trip row stays active for the next sweep', async () => {
    const { d } = deps({ async killExecution() { throw new Error('db down') }, async sumWindowCostMicrousd() { return 200_000_000 } })
    expect(await evaluateOrgForGuardian('o1', {}, d)).toBe('tripped')
  })
  test('infrastructure failures are skipped, never thrown', async () => {
    const { d } = deps({ async isExecutionEnabled() { throw new Error('flags down') } })
    expect(await evaluateOrgForGuardian('o1', {}, d)).toBe('skipped')
    const { d: d2 } = deps({ async sumWindowCostMicrousd() { throw new Error('cost read down') } })
    expect(await evaluateOrgForGuardian('o1', {}, d2)).toBe('skipped')
  })
  test('malformed recipient addresses are filtered before sending', async () => {
    const { d, log } = deps({ async listOwnerAdminEmails() { return ['good@example.com', 'bad\r\n@evil.com', ''] }, async sumWindowCostMicrousd() { return 200_000_000 } })
    await evaluateOrgForGuardian('o1', {}, d)
    expect(log.emails[0].to).toEqual(['good@example.com'])
  })
})

describe('runGuardianSweep', () => {
  test('evaluates every org and counts the trips', async () => {
    const { d } = deps({
      async listOrgGuardianConfigs() {
        return [{ orgId: 'a', settings: {} }, { orgId: 'b', settings: { guardian: { enabled: false } } }, { orgId: 'c', settings: {} }]
      },
      async isExecutionEnabled(orgId) { return orgId !== 'b' },
      async sumWindowCostMicrousd(orgId) { return orgId === 'a' ? 500_000_000 : 0 },
    })
    expect(await runGuardianSweep(d)).toBe(1)
  })
  test('a failing org listing returns zero and never throws', async () => {
    const { d } = deps({ async listOrgGuardianConfigs() { throw new Error('db down') } })
    expect(await runGuardianSweep(d)).toBe(0)
  })
})

describe('resolveActiveTripsForOrg', () => {
  test('resolves through the injected deps with the actor recorded', async () => {
    let captured: { orgId: string; by: string | null } | null = null
    const resolved = await resolveActiveTripsForOrg('o1', 'user-9', {
      async resolveActiveTrips(orgId, by) { captured = { orgId, by }; return 2 },
    })
    expect(resolved).toBe(2)
    expect(captured!).toEqual({ orgId: 'o1', by: 'user-9' })
  })
})

describe('wiring', () => {
  const migration = readFileSync(new URL('../../supabase/migrations/20261219120000_org_guardian_kill_switch.sql', import.meta.url), 'utf8')
  const worker = readFileSync(new URL('../worker.ts', import.meta.url), 'utf8')
  const route = readFileSync(new URL('../app/api/v1/feature-flags/route.ts', import.meta.url), 'utf8')

  test('the trips table is locked down: RLS on, browser roles revoked, service_role only', () => {
    expect(migration).toContain('ALTER TABLE public.org_guardian_trips ENABLE ROW LEVEL SECURITY;')
    expect(migration).toContain('REVOKE ALL ON TABLE public.org_guardian_trips FROM PUBLIC, anon, authenticated;')
    expect(migration).toContain('GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.org_guardian_trips TO service_role;')
  })
  test('one active trip per org and trigger, enforced by a partial unique index', () => {
    expect(migration).toContain('CREATE UNIQUE INDEX IF NOT EXISTS org_guardian_trips_active_unique')
    expect(migration).toContain('ON public.org_guardian_trips (org_id, trigger_type)')
    expect(migration).toContain('WHERE status = \'active\'')
  })
  test('trip rows carry the observed numbers and a complete-resolution constraint', () => {
    expect(migration).toContain("trigger_type text NOT NULL CHECK (trigger_type IN ('cost_spike', 'error_burst'))")
    expect(migration).toContain('observed_value bigint NOT NULL CHECK (observed_value >= 0)')
    expect(migration).toContain('threshold_value bigint NOT NULL CHECK (threshold_value > 0)')
    expect(migration).toContain('window_minutes integer NOT NULL CHECK (window_minutes BETWEEN 1 AND 1440)')
    expect(migration).toContain('org_guardian_trips_resolution_complete')
    expect(migration).toContain("CHECK ((status = 'active' AND resolved_at IS NULL AND resolved_by IS NULL)")
  })
  test('the worker starts and stops the guardian sweep beside the failure alert sweep', () => {
    expect(worker).toContain("from '@/services/guardian-kill-switch'")
    expect(worker.indexOf('startFailureAlertSweep()')).toBeGreaterThan(0)
    expect(worker.indexOf('startGuardianKillSwitchSweep()')).toBeGreaterThan(worker.indexOf('startFailureAlertSweep()'))
    expect(worker.indexOf('stopGuardianKillSwitchSweep()')).toBeGreaterThan(worker.indexOf('stopFailureAlertSweep()'))
  })
  test('manual re-enable through the route resolves active trips with the actor id', () => {
    expect(route).toContain("from '@/services/guardian-kill-switch'")
    expect(route).toContain('overrides.execution_enabled === true')
    expect(route).toContain('resolveActiveTripsForOrg(ctx.orgId, ctx.userId)')
  })
})
