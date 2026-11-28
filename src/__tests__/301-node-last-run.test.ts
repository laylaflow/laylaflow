import { describe, expect, test } from 'bun:test'
import { latestStepRecord, summarizeStepRun, tokensFromOutput } from '@/lib/node-last-run'
import type { NodeExecution } from '@/lib/types'

const record = (over: Partial<NodeExecution>): NodeExecution => ({
  id: 'r', executionId: 'e', nodeId: 'a', nodeType: 'ai_agent' as never, integrationId: null, status: 'success',
  input: {}, output: {}, error: null, startedAt: '2026-11-28T10:00:00Z', finishedAt: null, durationMs: 1200, retryCount: 0, maxRetries: 0, ...over,
})

describe('step last-run summary', () => {
  test('reads tokens only when the provider reported them', () => {
    expect(tokensFromOutput({ usage: { totalTokens: 420 } })).toBe(420)
    expect(tokensFromOutput({ usage: { input_tokens: 100, output_tokens: 50 } })).toBe(150)
    expect(tokensFromOutput({ usage: {} })).toBeNull()
    expect(tokensFromOutput({})).toBeNull()
  })
  test('failed steps show the real error message and retries', () => {
    const run = summarizeStepRun(record({ status: 'error', error: { message: 'Bad credential' }, retryCount: 2 }))
    expect(run).toMatchObject({ tone: 'failed', headline: 'Failed', detail: 'Bad credential', retries: 2, tokens: null })
  })
  test('picks the newest record for the step', () => {
    const newest = record({ id: 'new', startedAt: '2026-11-28T11:00:00Z' })
    expect(latestStepRecord([record({ id: 'old' }), newest, record({ id: 'other', nodeId: 'b' })], 'a')?.id).toBe('new')
    expect(latestStepRecord(undefined, 'a')).toBeUndefined()
  })
})
