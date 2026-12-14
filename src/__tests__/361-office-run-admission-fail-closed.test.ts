import { afterEach, beforeEach, describe, expect, it } from 'bun:test'
import { supabaseAdmin, TABLES } from '@/lib/db'
import { assertOfficeRunAllowed, OfficeRunError } from '@/services/virtual-office/office-runs'

const originalFrom = (supabaseAdmin as any).from
let stateResult: { data: Record<string, unknown> | null; error: unknown | null }
let countResult: { count: number | null; error: unknown | null }
let countLookups = 0

function query(result: unknown) {
  const builder: any = {
    select: () => builder,
    eq: () => builder,
    gte: () => builder,
    maybeSingle: () => Promise.resolve(result),
    then: (resolve: (value: unknown) => unknown, reject: (reason: unknown) => unknown) =>
      Promise.resolve(result).then(resolve, reject),
  }
  return builder
}

beforeEach(() => {
  stateResult = { data: { paused: false, max_runs_per_workflow: 5 }, error: null }
  countResult = { count: 0, error: null }
  countLookups = 0
  ;(supabaseAdmin as any).from = (table: string) => {
    if (table === TABLES.virtual_office_state) return query(stateResult)
    if (table === TABLES.virtual_office_runs) {
      countLookups++
      return query(countResult)
    }
    throw new Error(`Unexpected table: ${table}`)
  }
})

afterEach(() => {
  ;(supabaseAdmin as any).from = originalFrom
})

describe('Virtual Office run admission fails closed', () => {
  it('refuses to start when the office pause controls cannot be read', async () => {
    stateResult = { data: null, error: { message: 'database unavailable' } }
    await expect(assertOfficeRunAllowed('org-a')).rejects.toMatchObject<Partial<OfficeRunError>>({ code: 'unavailable' })
    expect(countLookups).toBe(0)
  })

  it('refuses to start when the pause setting is malformed', async () => {
    stateResult = { data: { paused: 'false', max_runs_per_workflow: 5 }, error: null }
    await expect(assertOfficeRunAllowed('org-a')).rejects.toMatchObject<Partial<OfficeRunError>>({ code: 'unavailable' })
  })

  it('refuses to start when the configured run cap is invalid', async () => {
    stateResult = { data: { paused: false, max_runs_per_workflow: 'unlimited' }, error: null }
    await expect(assertOfficeRunAllowed('org-a', 'workflow-a')).rejects.toMatchObject<Partial<OfficeRunError>>({ code: 'unavailable' })
    expect(countLookups).toBe(0)
  })

  it('refuses to start when the workflow run-count query fails', async () => {
    countResult = { count: null, error: { message: 'count unavailable' } }
    await expect(assertOfficeRunAllowed('org-a', 'workflow-a')).rejects.toMatchObject<Partial<OfficeRunError>>({ code: 'unavailable' })
  })

  it('refuses to start when the workflow run-count query returns no count', async () => {
    countResult = { count: null, error: null }
    await expect(assertOfficeRunAllowed('org-a', 'workflow-a')).rejects.toMatchObject<Partial<OfficeRunError>>({ code: 'unavailable' })
  })

  it('still enforces the configured run cap when the count is available', async () => {
    countResult = { count: 5, error: null }
    await expect(assertOfficeRunAllowed('org-a', 'workflow-a')).rejects.toMatchObject<Partial<OfficeRunError>>({ code: 'run_cap' })
  })

  it('allows a run below the cap when both admission checks are healthy', async () => {
    countResult = { count: 4, error: null }
    await expect(assertOfficeRunAllowed('org-a', 'workflow-a')).resolves.toBeUndefined()
  })

  it('does not query workflow counts while the office is paused', async () => {
    stateResult = { data: { paused: true, max_runs_per_workflow: 5 }, error: null }
    await expect(assertOfficeRunAllowed('org-a', 'workflow-a')).rejects.toMatchObject<Partial<OfficeRunError>>({ code: 'paused' })
    expect(countLookups).toBe(0)
  })

  it('rejects a missing organization context', async () => {
    await expect(assertOfficeRunAllowed(' ')).rejects.toMatchObject<Partial<OfficeRunError>>({ code: 'unavailable' })
    expect(countLookups).toBe(0)
  })
})
