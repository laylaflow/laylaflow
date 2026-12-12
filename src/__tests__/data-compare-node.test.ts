import { describe, expect, test } from 'bun:test'
import { dataCompareExecutor } from '@/services/data-compare-node'
const run = (data: Record<string, unknown>, context: Record<string, unknown>) => dataCompareExecutor.execute({ node: { id: 'compare', type: 'data_compare', data }, context, executionId: 'e', orgId: 'o', projectId: 'p' })
describe('Compare Datasets executor', () => {
  test('splits records by key and matches duplicate keys one-to-one', async () => {
    const result = await run({ left: 'sourceA', right: 'sourceB', keyField: 'id' }, { sourceA: [{ id: 1 }, { id: 2 }, { id: 2 }], sourceB: [{ id: 2 }, { id: 3 }] })
    expect(result.error).toBeUndefined()
    expect(result.output).toMatchObject({ onlyA: [{ id: 1 }, { id: 2 }], same: [{ id: 2 }], onlyB: [{ id: 3 }], countA: 3, countB: 2, matchedCount: 1 })
  })
  test('compares full objects independent of property order', async () => {
    const result = await run({ left: 'a', right: 'b', keyField: '' }, { a: [{ x: 1, y: 2 }], b: [{ y: 2, x: 1 }] })
    expect(result.output.same).toEqual([{ x: 1, y: 2 }])
  })
  test('accepts records/items envelopes and reports invalid inputs without retrying', async () => {
    expect((await run({ left: 'a.records', right: 'b.items' }, { a: { records: [1] }, b: { items: [1] } })).output.matchedCount).toBe(1)
    expect((await run({ left: '', right: '[]' }, {})).error?.code).toBe('DATA_COMPARE_INVALID_INPUT')
    expect((await run({ left: 'missing', right: '[]' }, {})).error?.retryable).toBe(false)
  })
})
