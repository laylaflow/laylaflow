import { describe, it, expect } from 'bun:test'
import { readFileSync } from 'node:fs'
import { setVariableExecutor } from '@/services/node-executors/logic'

const run = (data: Record<string, unknown>, context: Record<string, unknown> = { existing: 1 }) =>
  setVariableExecutor.execute({ node: { id: 'v1', type: 'set_variable', data } as never, context } as never) as Promise<{ output: Record<string, unknown>; error?: { code?: string } }>

describe('set_variable', () => {
  it('keeps the single-variable form working', async () => {
    const result = await run({ variableName: 'status', value: 'open' })
    expect(result.error).toBeUndefined()
    expect(result.output.value).toBe('open')
    expect((result.output.context as Record<string, unknown>).status).toBe('open')
    expect((result.output.context as Record<string, unknown>).existing).toBe(1)
  })

  it('sets several variables in one step', async () => {
    const result = await run({ variables: [{ name: 'total', value: 64.5 }, { name: 'owner', value: 'Ada' }, { name: 'blank' }] })
    expect(result.error).toBeUndefined()
    expect(result.output.values).toEqual({ total: 64.5, owner: 'Ada', blank: '' })
    const context = result.output.context as Record<string, unknown>
    expect(context.total).toBe(64.5)
    expect(context.owner).toBe('Ada')
    expect(context.existing).toBe(1)
  })

  it('rejects names that could pollute the context', async () => {
    expect((await run({ variables: [{ name: '__proto__', value: 1 }] })).error?.code).toBe('VARIABLE_NAME_INVALID')
    expect((await run({ variables: [{ name: 'constructor', value: 1 }] })).error?.code).toBe('VARIABLE_NAME_INVALID')
    expect((await run({ variables: [{ value: 1 }] })).error?.code).toBe('VARIABLE_NAME_INVALID')
  })

  it('caps the number of variables per step', async () => {
    const many = Array.from({ length: 51 }, (_, i) => ({ name: `v${i}`, value: i }))
    expect((await run({ variables: many })).error?.code).toBe('VARIABLES_TOO_MANY')
  })

  it('the canvas edits the list of variables for a set-variable step', () => {
    const panel = readFileSync('src/components/canvas/property-panel.tsx', 'utf8')
    expect(panel).toContain('More variables to set in this step')
    expect(panel).toContain("aria-label={`Variable ${index + 1} name`}")
  })
})
