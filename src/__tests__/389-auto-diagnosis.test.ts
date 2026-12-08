import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { supabaseAdmin } from '@/lib/db'
import { autoDiagnoseEnabled, sweepAutoDiagnosis, AUTO_DIAGNOSIS_PER_ORG_PER_DAY, AUTO_DIAGNOSIS_PER_SWEEP } from '@/services/auto-diagnosis-sweep'
import type { DiagnoseExecutionInput, DiagnosisOutcome } from '@/services/execution-diagnosis'

// A scripted stand-in for the database. Nothing real is touched and no model is called.
interface World {
  orgs: Array<Record<string, unknown>>
  usedToday: Record<string, number>
  owners: Record<string, string | null>
  projects: Record<string, string[]>
  failed: Record<string, Array<Record<string, unknown>>>
  attempted: Set<string>
  claimErrors: Set<string>
}
let world: World
let log: string[]
let updates: Array<Record<string, unknown>>
const realFrom = (supabaseAdmin as any).from

function fakeFrom(table: string) {
  const state: { op: string; eqs: Record<string, unknown>; payload?: Record<string, unknown>; head?: boolean } = { op: 'select', eqs: {} }
  const chain: any = new Proxy({}, {
    get(_t, prop: string) {
      if (prop === 'then') {
        return (resolve: (v: unknown) => void) => resolve(settle(table, state))
      }
      if (prop === 'maybeSingle') return () => Promise.resolve(settle(table, state, true))
      return (...args: unknown[]) => {
        if (prop === 'insert') { state.op = 'insert'; state.payload = args[0] as Record<string, unknown> }
        else if (prop === 'update') { state.op = 'update'; state.payload = args[0] as Record<string, unknown> }
        else if (prop === 'eq') state.eqs[String(args[0])] = args[1]
        else if (prop === 'select' && (args[1] as { head?: boolean } | undefined)?.head) state.head = true
        return chain
      }
    },
  })
  return chain
}

function settle(table: string, state: { op: string; eqs: Record<string, unknown>; payload?: Record<string, unknown>; head?: boolean }, single = false): { data: unknown; error: unknown; count?: number } {
  const orgId = String(state.eqs.org_id ?? '')
  if (table === 'organizations') return { data: world.orgs, error: null }
  if (table === 'execution_diagnosis_attempts') {
    if (state.op === 'insert') {
      const id = String(state.payload?.execution_id)
      log.push(`claim:${id}`)
      return world.claimErrors.has(id) ? { data: null, error: { code: '23505' } } : { data: null, error: null }
    }
    if (state.op === 'update') { updates.push({ ...state.payload, ...state.eqs }); return { data: null, error: null } }
    if (state.head) return { data: null, error: null, count: world.usedToday[orgId] ?? 0 }
    return { data: [...world.attempted].map(execution_id => ({ execution_id })), error: null }
  }
  if (table === 'organization_members') { const user = world.owners[orgId]; return { data: user ? { user_id: user } : null, error: null } }
  if (table === 'projects') return { data: (world.projects[orgId] ?? []).map(id => ({ id })), error: null }
  if (table === 'executions') { const key = Object.keys(world.projects).find(org => world.projects[org].length > 0 && (world.failed[org] ?? []).length > 0) ; void key; return { data: currentFailed, error: null } }
  return { data: single ? null : [], error: null }
}
let currentFailed: Array<Record<string, unknown>> = []

const okOutcome = (id: string): DiagnosisOutcome => ({ ok: true, executionId: id, diagnosis: {}, incident: { id: `inc-${id}` } })

beforeEach(() => {
  world = { orgs: [{ id: 'org-a', settings: { autoDiagnose: true }, automation_paused_at: null }], usedToday: {}, owners: { 'org-a': 'user-owner' }, projects: { 'org-a': ['p1'] }, failed: {}, attempted: new Set(), claimErrors: new Set() }
  currentFailed = [{ id: 'ex-1', project_id: 'p1' }, { id: 'ex-2', project_id: 'p1' }]
  log = []; updates = []
  ;(supabaseAdmin as any).from = fakeFrom
})
afterEach(() => { (supabaseAdmin as any).from = realFrom })

describe('automatic failure diagnosis sweep', () => {
  test('claims each failure BEFORE calling the model, as the organization owner, marked automatic', async () => {
    const calls: DiagnoseExecutionInput[] = []
    const count = await sweepAutoDiagnosis({ diagnose: async (input) => { log.push(`diagnose:${input.execution.id}`); calls.push(input); return okOutcome(String(input.execution.id)) } })
    expect(count).toBe(2)
    expect(log).toEqual(['claim:ex-1', 'diagnose:ex-1', 'claim:ex-2', 'diagnose:ex-2'])
    expect(calls.every(call => call.actorId === 'user-owner' && call.orgId === 'org-a' && call.source === 'auto')).toBe(true)
    expect(updates.map(u => u.outcome)).toEqual(['incident', 'incident'])
    expect(updates[0].incident_id).toBe('inc-ex-1')
  })

  test('does nothing for a paused organization, an organization that did not opt in, or one with no owner', async () => {
    const never = { diagnose: async () => { throw new Error('must not be called') } }
    world.orgs = [{ id: 'org-a', settings: { autoDiagnose: true }, automation_paused_at: '2026-12-08T00:00:00Z' }]
    expect(await sweepAutoDiagnosis(never)).toBe(0)
    world.orgs = [{ id: 'org-a', settings: { autoDiagnose: 'true' }, automation_paused_at: null }]
    expect(await sweepAutoDiagnosis(never)).toBe(0)
    world.orgs = [{ id: 'org-a', settings: { autoDiagnose: true }, automation_paused_at: null }]
    world.owners['org-a'] = null
    expect(await sweepAutoDiagnosis(never)).toBe(0)
    expect(log).toEqual([])
  })

  test('never diagnoses a failure twice: an earlier attempt or a lost claim skips it', async () => {
    world.attempted.add('ex-1')
    world.claimErrors.add('ex-2')
    let diagnosed = 0
    expect(await sweepAutoDiagnosis({ diagnose: async (i) => { diagnosed += 1; return okOutcome(String(i.execution.id)) } })).toBe(0)
    expect(diagnosed).toBe(0)
  })

  test('respects the per-organization daily cap and the per-sweep cap', async () => {
    world.usedToday['org-a'] = AUTO_DIAGNOSIS_PER_ORG_PER_DAY
    expect(await sweepAutoDiagnosis({ diagnose: async () => { throw new Error('over the daily cap') } })).toBe(0)
    world.usedToday['org-a'] = AUTO_DIAGNOSIS_PER_ORG_PER_DAY - 1
    expect(await sweepAutoDiagnosis({ diagnose: async (i) => okOutcome(String(i.execution.id)) })).toBe(1)
    world.usedToday['org-a'] = 0
    currentFailed = Array.from({ length: 9 }, (_, i) => ({ id: `ex-${i}`, project_id: 'p1' }))
    expect(await sweepAutoDiagnosis({ diagnose: async (i) => okOutcome(String(i.execution.id)) })).toBe(AUTO_DIAGNOSIS_PER_SWEEP)
  })

  test('a refused or crashed diagnosis is recorded and does not stop the others or the sweep', async () => {
    let n = 0
    const count = await sweepAutoDiagnosis({ diagnose: async () => { n += 1; if (n === 1) throw new Error('provider down'); return { ok: false, kind: 'forbidden', error: 'Daily AI token budget reached' } } })
    expect(count).toBe(2)
    expect(updates.map(u => u.outcome)).toEqual(['error', 'skipped:forbidden'])
  })

  test('only an explicit boolean true turns it on', () => {
    expect(autoDiagnoseEnabled({ autoDiagnose: true })).toBe(true)
    for (const value of [undefined, null, 'true', 1, {}, [true]]) expect(autoDiagnoseEnabled({ autoDiagnose: value })).toBe(false)
    expect(autoDiagnoseEnabled(null)).toBe(false)
    expect(autoDiagnoseEnabled('autoDiagnose')).toBe(false)
  })
})

describe('wiring and guards', () => {
  const read = (path: string) => readFileSync(path, 'utf8')
  test('the worker starts and stops the sweep', () => {
    const worker = read('src/worker.ts')
    expect(worker).toContain('startAutoDiagnosisSweep()')
    expect(worker).toContain('stopAutoDiagnosisSweep()')
  })
  test('the Diagnose button and the sweep share one implementation; the route no longer calls the model itself', () => {
    expect(read('src/app/api/v1/ai/executions/debug/route.ts')).toContain('diagnoseExecution(')
    expect(read('src/services/auto-diagnosis-sweep.ts')).toContain("import('./execution-diagnosis')")
    expect(read('src/services/auto-diagnosis-sweep.ts')).not.toContain('completeText')
  })
  test('claims are written before the model is called, and nothing is ever applied by the sweep', () => {
    const sweep = read('src/services/auto-diagnosis-sweep.ts')
    expect(sweep.indexOf(".insert({ execution_id")).toBeLessThan(sweep.indexOf('await diagnose({'))
    expect(sweep).not.toMatch(/apply_execution_ai_incident|incidents\/.*apply|review_execution_ai_incident/)
  })
  test('the setting route is owner/admin only and writes only through the one-key function', () => {
    const route = read('src/app/api/v1/organizations/[id]/auto-diagnosis/route.ts')
    expect(route).toContain("const MANAGERS = ['owner', 'admin']")
    expect(route).toContain('MANAGERS.includes(ctx.role)')
    expect(route).toContain("rpc('set_org_auto_diagnose'")
    expect(route).not.toContain('.update(')
    const sql = read('supabase/migrations/0246_set_org_auto_diagnose.sql')
    expect(sql).toContain("jsonb_build_object('autoDiagnose', p_enabled)")
    expect(sql).toContain('to service_role;')
    expect(sql).toContain('from public, anon, authenticated;')
  })
  test('the attempts table is service-role only with row level security on', () => {
    const sql = read('supabase/migrations/0245_execution_diagnosis_attempts.sql')
    expect(sql).toContain('enable row level security')
    expect(sql).toContain('revoke all on table public.execution_diagnosis_attempts from public, anon, authenticated;')
    expect(sql).toContain('execution_id text primary key')
  })
})
