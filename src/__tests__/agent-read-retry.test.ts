import { describe, expect, test } from 'bun:test'
import { AGENT_READ_MAX_ATTEMPTS, runAgentReadWithRetry, type AgentReadOutcome } from '@/services/agent-read-retry'

const noSleep = async () => {}

function scripted(outcomes: AgentReadOutcome[]) {
  let calls = 0
  const attempt = async () => {
    const outcome = outcomes[Math.min(calls, outcomes.length - 1)]
    calls++
    return { ...outcome, data: outcome.error ? undefined : { ok: true } } as AgentReadOutcome & { data?: unknown }
  }
  return { attempt, calls: () => calls }
}

describe('agent read retry', () => {
  test('returns the first success without retrying', async () => {
    const script = scripted([{}])
    const { result, attempts } = await runAgentReadWithRetry(script.attempt, { sleep: noSleep })
    expect(attempts).toBe(1)
    expect(result.error).toBeUndefined()
    expect(script.calls()).toBe(1)
  })

  test('retries a rate-limited read and succeeds', async () => {
    const script = scripted([{ error: 'slow down', code: 'PROVIDER_RATE_LIMITED' }, {}])
    const { attempts } = await runAgentReadWithRetry(script.attempt, { sleep: noSleep })
    expect(attempts).toBe(2)
    expect(script.calls()).toBe(2)
  })

  test('retries a transient server error up to the attempt limit, then stops', async () => {
    const script = scripted([{ error: 'boom', code: 'PROVIDER_SERVER_ERROR' }])
    const { result, attempts } = await runAgentReadWithRetry(script.attempt, { sleep: noSleep })
    expect(attempts).toBe(AGENT_READ_MAX_ATTEMPTS)
    expect(script.calls()).toBe(AGENT_READ_MAX_ATTEMPTS)
    expect(result.error).toBe('boom')
  })

  test('does not retry a definitive provider refusal', async () => {
    const script = scripted([{ error: 'not found', code: 'PROVIDER_NOT_FOUND' }])
    const { attempts } = await runAgentReadWithRetry(script.attempt, { sleep: noSleep })
    expect(attempts).toBe(1)
    expect(script.calls()).toBe(1)
  })

  test('never retries an outcome-unknown result', async () => {
    const script = scripted([{ error: 'unknown', code: 'PROVIDER_OUTCOME_UNKNOWN', retryable: true }])
    const { attempts } = await runAgentReadWithRetry(script.attempt, { sleep: noSleep })
    expect(attempts).toBe(1)
  })

  test('honours an explicit retryable verdict from the executor', async () => {
    const script = scripted([{ error: 'try again', retryable: true }, {}])
    const { attempts } = await runAgentReadWithRetry(script.attempt, { sleep: noSleep })
    expect(attempts).toBe(2)
  })

  test('stops retrying once the run is cancelled', async () => {
    const controller = new AbortController()
    const script = scripted([{ error: 'slow', code: 'PROVIDER_TIMEOUT' }])
    const attempt = async () => {
      const outcome = await script.attempt()
      controller.abort()
      return outcome
    }
    const { attempts } = await runAgentReadWithRetry(attempt, { sleep: noSleep, signal: controller.signal })
    expect(attempts).toBe(1)
  })

  test('waits between attempts with backoff', async () => {
    const waits: number[] = []
    const script = scripted([{ error: 'x', code: 'PROVIDER_TIMEOUT' }])
    await runAgentReadWithRetry(script.attempt, { sleep: async ms => { waits.push(ms) } })
    expect(waits).toEqual([250, 1000])
  })
})
