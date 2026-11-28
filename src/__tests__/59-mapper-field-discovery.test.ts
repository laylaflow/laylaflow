import { describe, expect, test } from 'bun:test'
import { discoverMapperFields, flattenMapperOutput, getUpstreamNodeIds } from '@/lib/mapper-field-discovery'
import type { WorkflowEdge } from '@/lib/types'

describe('mapper field discovery', () => {
  const edges: WorkflowEdge[] = [
    { id: 'e1', source: 'trigger', target: 'http' },
    { id: 'e2', source: 'http', target: 'mapper' },
    { id: 'e3', source: 'unrelated', target: 'other' },
  ]

  test('finds transitive upstream nodes and excludes disconnected nodes', () => {
    expect([...getUpstreamNodeIds('mapper', edges)].sort()).toEqual(['http', 'trigger'])
  })

  test('flattens nested objects and arrays into stable paths', () => {
    expect(flattenMapperOutput('http', { customer: { email: 'a@example.com' }, items: [{ sku: 'A1' }] })).toEqual([
      { nodeId: 'http', path: 'customer', type: 'object' },
      { nodeId: 'http', path: 'customer.email', type: 'string' },
      { nodeId: 'http', path: 'items', type: 'array' },
      { nodeId: 'http', path: 'items.0', type: 'object' },
      { nodeId: 'http', path: 'items.0.sku', type: 'string' },
    ])
  })

  test('does not expose prototype-pollution keys', () => {
    const payload = JSON.parse('{"safe":1,"__proto__":{"polluted":true},"constructor":{"prototype":{"bad":true}}}')
    expect(flattenMapperOutput('http', payload).map(field => field.path)).toEqual(['safe'])
    expect(flattenMapperOutput('http', { 'not.safe': 1, 'array[0]': 2 }).map(field => field.path)).toEqual([])
  })

  test('only offers successful outputs from upstream nodes and enforces a field cap', () => {
    const fields = discoverMapperFields('mapper', edges, [
      { nodeId: 'http', status: 'success', output: { id: '1' } },
      { nodeId: 'trigger', status: 'error', output: { secret: 'no' } },
      { nodeId: 'unrelated', status: 'success', output: { ignored: true } },
    ])
    expect(fields).toEqual([{ nodeId: 'http', path: 'id', type: 'string' }])
    expect(discoverMapperFields('mapper', edges, [
      { nodeId: 'http', status: 'success', output: { a: 1, b: 2 } },
    ], 1)).toHaveLength(1)
  })
})
