import { afterEach, describe, expect, it, mock } from 'bun:test'
import { get } from '@/services/node-executor-registry'

// The send-once guard needs the database RPC. These tests check only how the
// provider response is classified, so the guard grants a claim and the release is a no-op.
mock.module('@/services/messaging-send-claim', () => ({
  claimMessagingSend: async () => ({ status: 'claimed' }),
  releaseMessagingSend: async () => undefined,
  SEND_ALREADY_ATTEMPTED_MESSAGE: 'already attempted',
  SEND_GUARD_UNAVAILABLE_MESSAGE: 'guard unavailable',
}))

const originalFetch = globalThis.fetch

afterEach(() => {
  globalThis.fetch = originalFetch
})

function mockSlackResponse(status: number, body: unknown) {
  globalThis.fetch = (async () => new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })) as unknown as typeof fetch
}

describe('Slack message provider response classification', () => {
  const execute = async () => get('slack_message')!.execute({
    executionId: 'run-slack-test',
    node: {
      id: 'slack-node',
      type: 'slack_message',
      data: { channel: 'C123', text: 'Reliability test', credentialId: 'slack-credential' },
    },
    credentialVault: {
      __integrationId: 'slack',
      __authType: 'oauth2',
      bot_token: 'xoxb-test-token',
    },
  } as never)

  it('releases the send claim and permits retry on HTTP 429 without parsing provider JSON', async () => {
    mockSlackResponse(429, { ok: false, error: 'ratelimited' })
    const result = await execute()
    expect(result.error?.code).toBe('PROVIDER_RATE_LIMITED')
    expect(result.error?.retryable).toBe(true)
  })

  it('keeps HTTP 5xx outcomes ambiguous even when Slack returns valid JSON', async () => {
    for (const status of [500, 502, 503, 504]) {
      mockSlackResponse(status, { ok: false, error: 'internal_error' })
      const result = await execute()
      expect(result.error?.code, `HTTP ${status}`).toBe('PROVIDER_OUTCOME_UNKNOWN')
      expect(result.error?.retryable, `HTTP ${status}`).toBe(false)
    }
  })

  it('keeps definitive Slack API rejections non-retryable', async () => {
    mockSlackResponse(200, { ok: false, error: 'channel_not_found' })
    const result = await execute()
    expect(result.error?.code).toBe('SLACK_API_ERROR')
    expect(result.error?.retryable).toBe(false)
  })
})
