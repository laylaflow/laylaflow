import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { mergeExecutor } from '@/services/node-executors/logic'

const run = (mode: string, incoming: Array<{ nodeId: string; output: Record<string, unknown> }>) =>
  mergeExecutor.execute({ node: { id: 'm', type: 'merge', data: { mode } }, context: {}, incoming } as never)

describe('Merge node', () => {
  test('by branch keeps same-named fields apart', async () => {
    const result = await run('by_source', [{ nodeId: 'a', output: { name: 'Ada' } }, { nodeId: 'b', output: { name: 'Bob' } }])
    expect(result.output).toMatchObject({ merged: { a: { name: 'Ada' }, b: { name: 'Bob' } }, sources: ['a', 'b'], count: 2 })
  })
  test('first keeps one branch and names the ones it ignored', async () => {
    const result = await run('first', [{ nodeId: 'a', output: { price: 10 } }, { nodeId: 'b', output: { price: 12 } }])
    expect(result.output).toEqual({ merged: { price: 10 }, source: 'a', sources: ['a'], ignored: ['b'] })
    expect((await run('first', [{ nodeId: 'a', output: { price: 10 } }])).output).toMatchObject({ source: 'a', ignored: [] })
  })
  test('append flattens lists and wraps single results', async () => {
    const result = await run('append', [{ nodeId: 'a', output: { items: [1, 2] } }, { nodeId: 'b', output: { x: 1 } }])
    expect(result.output.merged).toEqual([1, 2, { x: 1 }])
  })
  test('deep merge lets later branches win and never touches prototypes', async () => {
    const result = await run('merge', [{ nodeId: 'a', output: { user: { id: 1, tier: 'free' } } }, { nodeId: 'b', output: { user: { tier: 'pro' }, ['__proto__']: { polluted: true } } }])
    expect(result.output.merged).toEqual({ user: { id: 1, tier: 'pro' } })
    expect(({} as Record<string, unknown>).polluted).toBeUndefined()
  })
  test('fails plainly when no branch produced a result', async () => {
    expect((await run('append', [])).error?.code).toBe('MERGE_INPUTS_EMPTY')
  })
  test('is offered in the palette and the node picker, with the by-branch choice in the panel', () => {
    expect(readFileSync('src/lib/node-config.ts', 'utf8')).not.toMatch(/type: 'merge'[^\n]*hidden: true/)
    expect(readFileSync('src/lib/node-picker.ts', 'utf8')).toContain("'merge'")
    expect(readFileSync('src/components/canvas/property-panel.tsx', 'utf8')).toContain('value="by_source"')
  })
})
