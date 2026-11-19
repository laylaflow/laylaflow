import { describe, expect, test } from 'bun:test'
import { isParallelPureNode, pureNodeConcurrency } from '@/services/execution-parallel-policy'

describe('deterministic parallel execution policy', () => {
  test('allows only bounded local pure transforms', () => {
    for (const type of ['formula', 'transform', 'set_variable', 'condition', 'merge']) {
      expect(isParallelPureNode(type, {})).toBe(true)
    }
    for (const type of ['http_request', 'gmail_send', 'slack_message', 'custom_connector', 'sub_workflow', 'delay', 'human_approval', 'loop', 'ai_agent']) {
      expect(isParallelPureNode(type, {})).toBe(false)
    }
  })

  test('the HTTP node is parallel-safe only for explicitly read-only methods, but remains outside the local pure allowlist', () => {
    expect(isParallelPureNode('http_request', { method: 'GET' })).toBe(false)
    expect(isParallelPureNode('http_request', { method: 'POST' })).toBe(false)
  })

  test('concurrency is bounded and malformed configuration falls back safely', () => {
    expect(pureNodeConcurrency(undefined)).toBe(4)
    expect(pureNodeConcurrency('')).toBe(4)
    expect(pureNodeConcurrency('1')).toBe(1)
    expect(pureNodeConcurrency('8')).toBe(8)
    expect(pureNodeConcurrency('9')).toBe(4)
    expect(pureNodeConcurrency('4.5')).toBe(4)
    expect(pureNodeConcurrency('-1')).toBe(4)
  })
})
