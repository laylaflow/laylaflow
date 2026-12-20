/**
 * Feature flags. The only flag is the per-organization `execution_enabled` kill switch.
 * It is enforced in startExecution, so every way of starting a run (manual, webhook, form,
 * schedule, API, MCP) is stopped by it.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import { supabaseAdmin } from '@/lib/db'
import { FEATURE_FLAGS, DEFAULT_FLAGS, clearFeatureFlagCache, getFeatureFlags, setFeatureFlags } from '@/lib/feature-flags'
import { createFakeDb, type Tables } from './session-route-fixture'

describe('Feature flags: names and defaults', () => {
  test('only flags that something checks are listed, and each has a boolean default', () => {
    expect(Object.values(FEATURE_FLAGS)).toEqual(['execution_enabled'])
    for (const name of Object.values(FEATURE_FLAGS)) expect(typeof DEFAULT_FLAGS[name]).toBe('boolean')
    expect(DEFAULT_FLAGS.execution_enabled).toBe(true)
  })
})

describe('execution_enabled kill switch', () => {
  const tables: Tables = {}
  let failProjectRead = false
  let failOrganizationRead = false
  const fake = createFakeDb(tables, {
    failure: (table, op) => {
      if (op !== 'select') return null
      if (table === 'projects' && failProjectRead) return { message: 'project lookup unavailable' }
      if (table === 'organizations' && failOrganizationRead) return { message: 'organization lookup unavailable' }
      return null
    },
  })
  const original = { from: (supabaseAdmin as any).from, rpc: (supabaseAdmin as any).rpc }
  const definition = { nodes: [{ id: 't', type: 'manual_trigger', position: { x: 0, y: 0 }, data: { label: 'Start' } }], edges: [], variables: [] }
  let start: typeof import('@/services/execution-engine')

  beforeAll(async () => {
    ;(supabaseAdmin as any).from = fake.from
    ;(supabaseAdmin as any).rpc = fake.rpc
    start = await import('@/services/execution-engine')
  })
  afterAll(() => { ;(supabaseAdmin as any).from = original.from; (supabaseAdmin as any).rpc = original.rpc })
  beforeEach(() => {
    clearFeatureFlagCache()
    tables.organizations = [{ id: 'o1', settings: {} }]
    tables.projects = [{ id: 'p1', org_id: 'o1' }]
    tables.workflows = [{ id: 'wf1', project_id: 'p1', is_active: true, is_valid: true, version: 1, definition }]
    tables.executions = []
    failProjectRead = false
    failOrganizationRead = false
  })
  const run = () => start.startExecution({ workflowId: 'wf1', projectId: 'p1', triggeredBy: 'manual', triggerData: {}, workflowDefinition: definition as never, workflowVersion: 1, background: false })

  test('runs start while the flag is on (the default)', async () => {
    await run()
    expect(tables.executions.length).toBe(1)
  })

  test('switching it off blocks every new run and creates nothing', async () => {
    await setFeatureFlags('o1', { execution_enabled: false })
    await expect(run()).rejects.toBeInstanceOf(start.ExecutionDisabledError)
    expect(tables.executions.length).toBe(0)
    expect((await getFeatureFlags('o1')).execution_enabled).toBe(false)
  })

  test('switching it back on lets runs start again, and other organizations are unaffected', async () => {
    tables.organizations.push({ id: 'o2', settings: {} })
    await setFeatureFlags('o1', { execution_enabled: false })
    expect((await getFeatureFlags('o2')).execution_enabled).toBe(true)
    await setFeatureFlags('o1', { execution_enabled: true })
    await run()
    expect(tables.executions.length).toBe(1)
  })

  test('a missing project organization blocks new runs', async () => {
    tables.projects = []
    await expect(run()).rejects.toThrow('Execution policy is temporarily unavailable; no new run was started')
    expect(tables.executions.length).toBe(0)
  })

  test('a project lookup error blocks new runs', async () => {
    failProjectRead = true
    await expect(run()).rejects.toThrow('Execution policy is temporarily unavailable; no new run was started')
    expect(tables.executions.length).toBe(0)
  })

  test('an organization lookup error blocks new runs and is not cached as enabled', async () => {
    failOrganizationRead = true
    await expect(run()).rejects.toThrow('Execution policy is temporarily unavailable; no new run was started')
    expect(tables.executions.length).toBe(0)
    failOrganizationRead = false
    await run()
    expect(tables.executions.length).toBe(1)
  })

  test('a missing organization blocks direct flag evaluation', async () => {
    tables.organizations = []
    await expect(getFeatureFlags('o1')).rejects.toThrow('Organization could not be found')
  })

  test('malformed persisted flag values fail closed', async () => {
    for (const invalidValue of ['false', null, [], {}]) {
      clearFeatureFlagCache('o1')
      tables.organizations = [{ id: 'o1', settings: { feature_flags: { execution_enabled: invalidValue } } }]
      await expect(getFeatureFlags('o1')).rejects.toThrow('settings are invalid')
    }
  })

  test('invalid settings and feature-flag containers fail closed', async () => {
    tables.organizations = [{ id: 'o1', settings: [] as unknown as Record<string, unknown> }]
    await expect(getFeatureFlags('o1')).rejects.toThrow('settings are invalid')
    clearFeatureFlagCache('o1')
    tables.organizations = [{ id: 'o1', settings: { feature_flags: [] } }]
    await expect(getFeatureFlags('o1')).rejects.toThrow('settings are invalid')
  })

  test('invalid organization identifiers are rejected', async () => {
    await expect(getFeatureFlags('')).rejects.toThrow('could not be identified')
  })

  test('expired cached policy is never used during an organization lookup outage', async () => {
    const originalNow = Date.now
    let now = 1_800_000_000_000
    Date.now = () => now
    try {
      expect((await getFeatureFlags('o1')).execution_enabled).toBe(true)
      tables.organizations = [{ id: 'o1', settings: { feature_flags: { execution_enabled: false } } }]
      expect((await getFeatureFlags('o1')).execution_enabled).toBe(true)
      now += 60_001
      failOrganizationRead = true
      await expect(getFeatureFlags('o1')).rejects.toThrow('temporarily unavailable')
      failOrganizationRead = false
      expect((await getFeatureFlags('o1')).execution_enabled).toBe(false)
    } finally {
      Date.now = originalNow
      clearFeatureFlagCache('o1')
      failOrganizationRead = false
    }
  })

  test('a malformed execution flag fails closed instead of treating a truthy string as enabled', async () => {
    tables.organizations = [{ id: 'o1', settings: { feature_flags: { execution_enabled: 'false' } } }]
    await expect(run()).rejects.toBeInstanceOf(start.ExecutionControlUnavailableError)
    expect(tables.executions.length).toBe(0)
  })

  test('unknown persisted flags are ignored and cannot override known defaults', async () => {
    tables.organizations = [{ id: 'o1', settings: { feature_flags: { unknown_flag: false } } }]
    expect((await getFeatureFlags('o1')).execution_enabled).toBe(true)
  })
})

describe('flags route', () => {
  test('only known flag names with boolean values are accepted', async () => {
    const src = await Bun.file('src/app/api/v1/feature-flags/route.ts').text()
    expect(src).toContain('knownFlagNames.has(key) && typeof value === \'boolean\'')
    expect(src).toContain("requireOrgRole(ctx, ['owner', 'admin'])")
  })
})
