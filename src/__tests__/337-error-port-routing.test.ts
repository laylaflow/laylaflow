/**
 * Node-level `error` output port: when "Continue on Error" is on and an
 * error edge is connected, a failure travels down that edge as
 * { failed, error: { message, code } } instead of failing the run — with
 * the same safety rules as before (cancellations and unknown outcomes
 * never continue). Covers the shared routing decision, the port-eligibility
 * rules, and the engine wiring.
 */
import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import {
  ERROR_PORT_HANDLE,
  exposesErrorPort,
  hasConnectedErrorPort,
  resolveErrorRoute,
  supportsErrorPort,
} from '@/lib/error-edge'
import type { WorkflowEdge } from '@/lib/types'

const read = (path: string) => readFileSync(path, 'utf8')

const edges = (pairs: Array<[string, string, string?]>): WorkflowEdge[] =>
  pairs.map(([source, target, sourceHandle], index) => ({ id: `e${index}`, source, target, ...(sourceHandle ? { sourceHandle } : {}) }))

describe('error port eligibility', () => {
  test('AI, HTTP and integration step types may expose the port', () => {
    expect(supportsErrorPort('ai_agent')).toBe(true)
    expect(supportsErrorPort('openai_completion')).toBe(true)
    expect(supportsErrorPort('http_request')).toBe(true)
    expect(supportsErrorPort('integration_action')).toBe(true)
    expect(supportsErrorPort('gmail_send')).toBe(true)
    expect(supportsErrorPort('condition')).toBe(false)
    expect(supportsErrorPort('webhook_trigger')).toBe(false)
  })

  test('the port renders only when "Continue on Error" is on', () => {
    expect(exposesErrorPort('ai_agent', { onError: 'continue' })).toBe(true)
    expect(exposesErrorPort('ai_agent', {})).toBe(false)
    expect(exposesErrorPort('ai_agent', { onError: 'stop' })).toBe(false)
    expect(exposesErrorPort('condition', { onError: 'continue' })).toBe(false)
  })

  test('hasConnectedErrorPort finds edges on the error handle only', () => {
    const list = edges([['a', 'b'], ['a', 'c', ERROR_PORT_HANDLE], ['d', 'c', ERROR_PORT_HANDLE]])
    expect(hasConnectedErrorPort(list, 'a')).toBe(true)
    expect(hasConnectedErrorPort(list, 'd')).toBe(true)
    expect(hasConnectedErrorPort(list, 'b')).toBe(false)
    expect(hasConnectedErrorPort(list, 'ghost')).toBe(false)
  })
})

describe('resolveErrorRoute', () => {
  test('fails the run when the step did not opt in', () => {
    expect(resolveErrorRoute('ai_agent', {}, { code: 'PROVIDER_TIMEOUT' }, false)).toBe('fail')
    expect(resolveErrorRoute('ai_agent', {}, { code: 'PROVIDER_TIMEOUT' }, true)).toBe('fail')
    expect(resolveErrorRoute('ai_agent', undefined, undefined, true)).toBe('fail')
  })

  test('with no error edge connected, the failure becomes the step output (legacy behaviour)', () => {
    expect(resolveErrorRoute('ai_agent', { onError: 'continue' }, { code: 'PROVIDER_TIMEOUT' }, false)).toBe('continue-output')
  })

  test('with an error edge connected, the failure routes down the port', () => {
    expect(resolveErrorRoute('ai_agent', { onError: 'continue' }, { code: 'PROVIDER_TIMEOUT' }, true)).toBe('error-port')
    expect(resolveErrorRoute('http_request', { onError: 'continue' }, { code: 'HTTP_404' }, true)).toBe('error-port')
  })

  test('cancellations and unknown outcomes never continue, even with a port', () => {
    for (const code of ['EXECUTION_OUTCOME_UNKNOWN', 'PROVIDER_OUTCOME_UNKNOWN', 'EXTERNAL_WRITE_OUTCOME_UNKNOWN', 'WORKER_CRASH_DURING_NODE', 'EXECUTION_ABORTED', 'EXECUTION_CANCELLED']) {
      expect(resolveErrorRoute('ai_agent', { onError: 'continue' }, { code }, true)).toBe('fail')
    }
  })

  test('a write refused as possibly already sent never travels down a connected error port', () => {
    expect(resolveErrorRoute('custom_connector', { onError: 'continue' }, { code: 'EXTERNAL_WRITE_OUTCOME_UNKNOWN' }, true)).toBe('fail')
    expect(resolveErrorRoute('http_request', { onError: 'continue' }, { code: 'EXTERNAL_WRITE_OUTCOME_UNKNOWN' }, true)).toBe('fail')
  })

  test('triggers never continue', () => {
    expect(resolveErrorRoute('webhook_trigger', { onError: 'continue' }, { code: 'SOMETHING' }, true)).toBe('fail')
  })
})

describe('engine wiring — error port routing', () => {
  const engine = read('src/services/execution-engine.ts')

  test('the engine resolves the route before the failure checkpoint', () => {
    const routeAt = engine.indexOf('resolveErrorRoute(node.type, node.data, result.error, hasConnectedErrorPort(')
    expect(routeAt).toBeGreaterThan(0)
    expect(routeAt).toBeLessThan(engine.lastIndexOf("rpc('fail_node_and_execution'"))
  })

  test('a routed failure marks the step error and activates only the error edge', () => {
    expect(engine).toContain("status: 'error',")
    expect(engine).toContain("edge.sourceHandle === ERROR_PORT_HANDLE")
    expect(engine).toContain("code: 'ERROR_PORT_SELECTED'")
    expect(engine).toContain('failedStepOutput(result.error')
  })

  test('without a connected port the legacy continue-with-output behaviour is kept', () => {
    expect(engine).toContain('errorRoute === \'error-port\'')
  })
})
