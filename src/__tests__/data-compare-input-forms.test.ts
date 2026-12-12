/**
 * Compare Datasets accepts every form a dataset can arrive in.
 *
 * Confirms:
 *   - A plain context path (sourceA, a.records) is read from the execution context.
 *   - A {{...}} reference written as text is read the same way.
 *   - A dataset the engine already resolved (an array or an object) is used as-is.
 *   - A full expression (an array literal) is still evaluated.
 *   - A path that does not exist is refused with DATA_COMPARE_INVALID_INPUT, without retrying.
 */
import { describe, expect, test } from 'bun:test'
import { dataCompareExecutor } from '@/services/data-compare-node'

const run = (data: Record<string, unknown>, context: Record<string, unknown>) =>
  dataCompareExecutor.execute({ node: { id: 'compare', type: 'data_compare', data }, context, executionId: 'e', orgId: 'o', projectId: 'p' })

const context = { sourceA: [{ id: 1 }, { id: 2 }], sourceB: [{ id: 2 }, { id: 3 }], a: { records: [{ id: 1 }] }, b: { items: [{ id: 1 }] } }

describe('Compare Datasets input forms', () => {
  test('a plain context path is read from the context', async () => {
    const result = await run({ left: 'sourceA', right: 'sourceB', keyField: 'id' }, context)
    expect(result.error).toBeUndefined()
    expect(result.output).toMatchObject({ onlyA: [{ id: 1 }], same: [{ id: 2 }], onlyB: [{ id: 3 }] })
  })

  test('a nested plain path is read from the context', async () => {
    const result = await run({ left: 'a.records', right: 'b.items', keyField: 'id' }, context)
    expect(result.error).toBeUndefined()
    expect(result.output.matchedCount).toBe(1)
  })

  test('a {{...}} reference written as text is read from the context', async () => {
    const result = await run({ left: '{{sourceA}}', right: '{{ sourceB }}', keyField: 'id' }, context)
    expect(result.error).toBeUndefined()
    expect(result.output.matchedCount).toBe(1)
  })

  test('a dataset the engine already resolved is used as-is', async () => {
    const result = await run({ left: [{ id: 1 }, { id: 2 }], right: [{ id: 2 }], keyField: 'id' }, context)
    expect(result.error).toBeUndefined()
    expect(result.output).toMatchObject({ same: [{ id: 2 }], onlyA: [{ id: 1 }] })
  })

  test('a full expression is still evaluated', async () => {
    const result = await run({ left: '[{ id: 1 }, { id: 2 }]', right: '[{ id: 2 }]', keyField: 'id' }, context)
    expect(result.error).toBeUndefined()
    expect(result.output.matchedCount).toBe(1)
  })

  test('a missing path is refused without retrying', async () => {
    const result = await run({ left: 'nothingHere', right: 'sourceB', keyField: 'id' }, context)
    expect(result.error?.code).toBe('DATA_COMPARE_INVALID_INPUT')
    expect(result.error?.retryable).toBe(false)
  })
})
