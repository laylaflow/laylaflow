import { describe, expect, test } from 'bun:test'
import { debugExecutor, noopExecutor } from '@/services/node-executors/logic'

const node = (type: string, data: Record<string, unknown> = {}) => ({ id: 'utility', type, data })

describe('utility node executors', () => {
  test('no-op passes through the most recent incoming output', async () => {
    const output = { value: 42 }
    const result = await noopExecutor.execute({
      node: node('noop'),
      context: { stale: true },
      incoming: [{ nodeId: 'upstream', output }],
    } as never)
    expect(result.output).toEqual({ result: output, passedThrough: true })
  })

  test('debug redacts sensitive fields recursively', async () => {
    const result = await debugExecutor.execute({
      node: node('debug'),
      context: {
        profile: { name: 'Ada', password: 'do-not-show' },
        authorization: 'Bearer secret',
        safe: 'visible',
      },
    } as never)
    expect(result.output.snapshot).toEqual({
      profile: { name: 'Ada', password: '[REDACTED]' },
      authorization: '[REDACTED]',
      safe: 'visible',
    })
  })

  test('debug preserves shared references instead of mislabeling them as circular', async () => {
    const shared = { id: 'same-object' }
    const result = await debugExecutor.execute({
      node: node('debug'),
      context: { first: shared, second: shared },
    } as never)
    expect(result.output.snapshot).toEqual({ first: shared, second: shared })
  })

  test('debug marks actual circular references and bounds depth', async () => {
    const circular: Record<string, unknown> = { name: 'cycle' }
    circular.self = circular
    const result = await debugExecutor.execute({
      node: node('debug', { maxDepth: 2 }),
      context: { circular, nested: { child: { value: 'bounded' } } },
    } as never)
    expect((result.output.snapshot as Record<string, any>).circular.self).toBe('[Circular]')
    expect((result.output.snapshot as Record<string, any>).nested.child).toEqual({ value: '[Max depth]' })
  })

  test('debug respects cancellation', async () => {
    const controller = new AbortController()
    controller.abort()
    const result = await debugExecutor.execute({
      node: node('debug'),
      context: { value: true },
      signal: controller.signal,
    } as never)
    expect(result.error).toMatchObject({ code: 'CANCELLED', retryable: false })
  })
})
