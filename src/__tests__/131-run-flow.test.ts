import { describe, it, expect } from 'bun:test'
import { edgeRunState, edgePayload, latestNodeExecution, isTerminalExecution, previewJson } from '@/lib/run-flow'
import type { NodeExecution, NodeExecutionStatus } from '@/lib/types'

let n = 0
function ne(nodeId: string, status: NodeExecutionStatus, extra: Partial<NodeExecution> = {}): NodeExecution {
  return { id: `ne-${n++}`, executionId: 'x', nodeId, nodeType: 'action', integrationId: null, status, input: {}, output: { from: nodeId }, error: null, startedAt: null, finishedAt: null, durationMs: 12, retryCount: 0, maxRetries: 0, ...extra }
}

describe('edgeRunState', () => {
  it('is idle with no records or while the source has not finished', () => {
    expect(edgeRunState(undefined, 'a', 'b', true)).toBe('idle')
    expect(edgeRunState([ne('a', 'running')], 'a', 'b', true)).toBe('idle')
    expect(edgeRunState([ne('a', 'pending')], 'a', 'b', true)).toBe('idle')
  })
  it('flows when the source finished and the target is not done', () => {
    expect(edgeRunState([ne('a', 'success')], 'a', 'b', true)).toBe('flowing')
    expect(edgeRunState([ne('a', 'success'), ne('b', 'running')], 'a', 'b', true)).toBe('flowing')
  })
  it('is done once the target has run, whatever its own result', () => {
    expect(edgeRunState([ne('a', 'success'), ne('b', 'success')], 'a', 'b', false)).toBe('done')
    expect(edgeRunState([ne('a', 'success'), ne('b', 'error')], 'a', 'b', false)).toBe('done')
  })
  it('marks a failed source and a branch that was not taken', () => {
    expect(edgeRunState([ne('a', 'error')], 'a', 'b', false)).toBe('failed')
    expect(edgeRunState([ne('a', 'timeout')], 'a', 'b', false)).toBe('failed')
    expect(edgeRunState([ne('a', 'success')], 'a', 'b', false)).toBe('skipped')
    expect(edgeRunState([ne('a', 'success'), ne('b', 'skipped')], 'a', 'b', true)).toBe('skipped')
    expect(edgeRunState([ne('a', 'skipped')], 'a', 'b', false)).toBe('skipped')
  })
})

describe('payload and helpers', () => {
  it('returns the source output, status and error for the inspector', () => {
    const p = edgePayload([ne('a', 'error', { error: { message: 'boom' } }), ne('b', 'pending')], 'a', 'b')!
    expect(p.output).toEqual({ from: 'a' })
    expect(p.error).toBe('boom')
    expect(p.targetStatus).toBe('pending')
    expect(edgePayload([], 'a', 'b')).toBeNull()
  })
  it('prefers the in-flight record, otherwise the latest', () => {
    const entries = [ne('a', 'error'), ne('a', 'success')]
    expect(latestNodeExecution(entries, 'a')!.status).toBe('success')
    expect(latestNodeExecution([...entries, ne('a', 'running')], 'a')!.status).toBe('running')
  })
  it('knows terminal run statuses', () => {
    for (const s of ['completed', 'failed', 'timeout', 'cancelled'] as const) expect(isTerminalExecution(s)).toBe(true)
    for (const s of ['pending', 'running', 'waiting'] as const) expect(isTerminalExecution(s)).toBe(false)
    expect(isTerminalExecution(undefined)).toBe(false)
  })
  it('caps large payload previews and survives circular data', () => {
    expect(previewJson({ a: 'x'.repeat(10_000) }).truncated).toBe(true)
    const loop: Record<string, unknown> = {}
    loop.self = loop
    expect(previewJson(loop).text).toBe('[unserializable]')
  })
})
