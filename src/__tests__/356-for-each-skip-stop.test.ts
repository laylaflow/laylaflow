import { describe, expect, test } from 'bun:test'
import { readForEachSetting, runForEachStep, withoutForEach } from '@/services/for-each'

const node = (extra: Record<string, unknown>) => ({ id: 'n', type: 'http_request', data: { forEach: '{{ list }}', ...extra } })
const ctx = { list: [{ id: 1, done: false }, { id: 2, done: true }, { id: 3, done: false }, { id: 4, done: false }] }
const run = (extra: Record<string, unknown>, seen: unknown[] = []) =>
  runForEachStep(node(extra), readForEachSetting(node(extra).data, 'http_request')!, ctx,
    async (_n, c) => { seen.push(c.index); return { output: { id: (c.item as { id: number }).id, ok: (c.item as { id: number }).id === 3 }, durationMs: 0 } })

describe('per-item skip and stop', () => {
  test('without conditions the result keeps its old shape', async () => {
    const r = await run({})
    expect(r.output).toEqual({ results: expect.any(Array), count: 4, total: 4 })
  })
  test('skip leaves an item out and carries on', async () => {
    const seen: unknown[] = []
    const r = await run({ forEachSkipWhen: '$.item.done === true' }, seen)
    expect(seen).toEqual([0, 2, 3])
    expect(r.output).toMatchObject({ count: 3, total: 4, skipped: 1, stoppedEarly: false, stoppedAt: null })
  })
  test('stop ends the loop after the item that matched and can read its result', async () => {
    const seen: unknown[] = []
    const r = await run({ forEachStopWhen: '$.result.ok === true' }, seen)
    expect(seen).toEqual([0, 1, 2])
    expect(r.output).toMatchObject({ count: 3, total: 4, skipped: 0, stoppedEarly: true, stoppedAt: 2 })
  })
  test('skip and stop work together', async () => {
    const r = await run({ forEachSkipWhen: '$.index === 1', forEachStopWhen: '$.index === 2' })
    expect(r.output).toMatchObject({ count: 2, skipped: 1, stoppedEarly: true })
  })
  test('a broken condition fails the step instead of guessing', async () => {
    const r = await run({ forEachSkipWhen: '$.item.nope(1)' })
    expect(r.error?.code).toBe('FOR_EACH_CONDITION_INVALID')
  })
  test('the conditions are not passed on to the step itself', () => {
    expect(withoutForEach({ url: 'x', forEach: 'a', forEachMax: 3, forEachSkipWhen: 'b', forEachStopWhen: 'c' })).toEqual({ url: 'x' })
  })
})
