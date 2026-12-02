import { describe, expect, test } from 'bun:test'
import { canContinueAfterError, failedStepOutput, readStepFallback, readStepOnError } from '@/lib/continue-on-error'
import { exposesErrorPort, supportsErrorPort } from '@/lib/error-edge'
import { runWithSafeRetries } from '@/services/safe-node-retry'

describe('step error choices', () => {
  test('three modes; unknown values stop the run', () => {
    expect(readStepOnError({ onError: 'continue' })).toBe('continue')
    expect(readStepOnError({ onError: 'default' })).toBe('default')
    expect(readStepOnError({ onError: 'banana' })).toBe('stop')
    expect(readStepOnError(undefined)).toBe('stop')
  })
  test('default mode continues, but never past cancellations or from triggers', () => {
    expect(canContinueAfterError('http_request', { onError: 'default' }, { code: 'X' })).toBe(true)
    expect(canContinueAfterError('http_request', { onError: 'default' }, { code: 'EXECUTION_CANCELLED' })).toBe(false)
    expect(canContinueAfterError('webhook_trigger', { onError: 'default' }, { code: 'X' })).toBe(false)
    expect(canContinueAfterError('http_request', {}, { code: 'X' })).toBe(false)
  })
  test('fallback accepts an object or JSON text, and cannot fake the failure flags', () => {
    expect(readStepFallback({ onError: 'default', onErrorDefault: '{"count":0}' })).toEqual({ count: 0 })
    expect(readStepFallback({ onError: 'default', onErrorDefault: { rows: [] } })).toEqual({ rows: [] })
    expect(readStepFallback({ onError: 'default', onErrorDefault: { failed: false, error: 'none', ok: 1 } })).toEqual({ ok: 1 })
    expect(readStepFallback({ onError: 'default', onErrorDefault: '[1]' })).toEqual({})
    expect(readStepFallback({ onError: 'default', onErrorDefault: '{bad' })).toEqual({})
    expect(readStepFallback({ onError: 'continue', onErrorDefault: '{"a":1}' })).toEqual({})
  })
  test('failed output carries the default and still says it failed', () => {
    expect(failedStepOutput({ message: 'boom', code: 'E' }, {}, { count: 0 })).toEqual({ count: 0, failed: true, error: { message: 'boom', code: 'E' } })
  })
  test('only "continue" exposes the error port; more step types can have one', () => {
    expect(exposesErrorPort('http_request', { onError: 'default' })).toBe(false)
    expect(exposesErrorPort('http_request', { onError: 'continue' })).toBe(true)
    for (const type of ['file', 'sub_workflow', 'code']) expect(supportsErrorPort(type)).toBe(true)
  })
})

describe('retries', () => {
  const failing = (calls: { n: number }) => async () => { calls.n++; return { output: {}, error: { message: 'x', retryable: true }, durationMs: 1 } }
  test('retries only when the step is proven safe, up to three times', async () => {
    const safe = { n: 0 }; await runWithSafeRetries({ run: failing(safe), safeToRetry: true, maxRetries: 9, wait: async () => undefined })
    expect(safe.n).toBe(4)
    const unsafe = { n: 0 }; await runWithSafeRetries({ run: failing(unsafe), safeToRetry: false, maxRetries: 3, wait: async () => undefined })
    expect(unsafe.n).toBe(1)
  })
})
