import { describe, expect, it } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { canContinueAfterError, failedStepOutput, readStepOnError } from '@/lib/continue-on-error'

const read = (p: string) => readFileSync(join(import.meta.dir, '..', '..', p), 'utf8')

describe('continue on error', () => {
  it('defaults to stopping the run', () => {
    expect(readStepOnError({})).toBe('stop')
    expect(readStepOnError(undefined)).toBe('stop')
    expect(canContinueAfterError('http_request', {}, { code: 'X' })).toBe(false)
  })
  it('continues only when the step opted in and a real error happened', () => {
    expect(canContinueAfterError('http_request', { onError: 'continue' }, { code: 'HTTP_500' })).toBe(true)
    expect(canContinueAfterError('http_request', { onError: 'continue' }, undefined)).toBe(false)
  })
  it('never continues past unknown outcomes, cancellation, or triggers', () => {
    for (const code of ['EXECUTION_OUTCOME_UNKNOWN', 'PROVIDER_OUTCOME_UNKNOWN', 'EXTERNAL_WRITE_OUTCOME_UNKNOWN', 'WORKER_CRASH_DURING_NODE', 'EXECUTION_ABORTED', 'EXECUTION_CANCELLED']) {
      expect(canContinueAfterError('http_request', { onError: 'continue' }, { code })).toBe(false)
    }
    expect(canContinueAfterError('webhook_trigger', { onError: 'continue' }, { code: 'X' })).toBe(false)
  })
  it('exposes the failure as step output', () => {
    expect(failedStepOutput({ message: 'boom' }, { partial: 1 })).toEqual({ partial: 1, failed: true, error: { message: 'boom', code: 'NODE_EXECUTION_FAILED' } })
  })
  it('is wired into the engine before the failure checkpoint and into the panel', () => {
    const engine = read('src/services/execution-engine.ts')
    // The routing decision (which failures may continue, error port vs
    // continue-with-output) is resolved before the failure checkpoint, so a
    // continued error never reaches the stop-the-run path.
    expect(engine.indexOf('resolveErrorRoute(node.type')).toBeGreaterThan(0)
    expect(engine.indexOf('resolveErrorRoute(node.type')).toBeLessThan(engine.lastIndexOf("rpc('fail_node_and_execution'"))
    // The safety rules stay in the shared helper: readStepOnError decides,
    // canContinueAfterError gates, and triggers never continue.
    const routing = read('src/lib/error-edge.ts')
    expect(routing).toContain('canContinueAfterError(nodeType, data, error)')
    expect(routing).toContain('readStepOnError(data)')
    // Pure-wave membership still requires the stop error route; steps that
    // opted into continue-on-error take the branch-wave commit instead, which
    // routes the failure through resolveErrorRoute like the sequential path.
    expect(engine).toContain("readStepOnError(candidate.data) === 'stop'")
    expect(engine).toContain('resolveErrorRoute(item.node.type, item.node.data, result.error, hasConnectedErrorPort(adjList.get(item.nodeId) || [], item.nodeId))')
    expect(read('src/components/canvas/property-panel.tsx')).toContain('on-error-select')
  })
})
