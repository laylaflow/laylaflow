import { afterEach, describe, expect, test } from 'bun:test'
import { supabaseAdmin } from '@/lib/db'
import { countExecutionsThisMonth } from '@/lib/plan-limits'

const originalFrom = (supabaseAdmin as any).from

afterEach(() => {
  ;(supabaseAdmin as any).from = originalFrom
})

describe('flat root workflow run credits', () => {
  test('monthly usage counts root starts but excludes sub-workflow children and failed-run resumes', async () => {
    const calls: Array<{ table: string; method: string; args: unknown[] }> = []
    ;(supabaseAdmin as any).from = (table: string) => {
      const builder: any = {
        select: (...args: unknown[]) => { calls.push({ table, method: 'select', args }); return builder },
        eq: (...args: unknown[]) => { calls.push({ table, method: 'eq', args }); return builder },
        in: (...args: unknown[]) => { calls.push({ table, method: 'in', args }); return builder },
        gte: (...args: unknown[]) => { calls.push({ table, method: 'gte', args }); return builder },
        is: (...args: unknown[]) => { calls.push({ table, method: 'is', args }); return builder },
        neq: (...args: unknown[]) => { calls.push({ table, method: 'neq', args }); return builder },
        then: (resolve: (value: unknown) => unknown, reject?: (error: unknown) => unknown) => {
          const result = table === 'projects'
            ? { data: [{ id: 'project-1' }], error: null }
            : { count: 7, error: null }
          return Promise.resolve(result).then(resolve, reject)
        },
      }
      return builder
    }

    expect(await countExecutionsThisMonth('org-1')).toBe(7)
    const executionCalls = calls.filter(call => call.table === 'executions')
    expect(executionCalls).toContainEqual({ table: 'executions', method: 'is', args: ['parent_execution_id', null] })
    expect(executionCalls).toContainEqual({ table: 'executions', method: 'is', args: ['replay_of', null] })
    expect(executionCalls).toContainEqual({ table: 'executions', method: 'neq', args: ['triggered_by', 'sub_workflow'] })
  })
})
