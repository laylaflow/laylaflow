/**
 * Messaging send duplicate guard (Slack, WhatsApp via Twilio, Gmail).
 *
 * Confirms:
 *   - Each send reserves its execution-node key before the provider is called.
 *   - A repeated attempt of the same node in the same execution is refused with
 *     SEND_ALREADY_ATTEMPTED, is never retried, and never reaches the provider.
 *   - A proven provider rejection (429 / Slack ratelimited) releases the claim
 *     so the automatic retry can go through.
 *   - An ambiguous provider failure (Twilio 5xx) keeps its claim.
 *   - An unverifiable guard fails closed: the provider is not called.
 *   - Without an execution ID there is no guard (behaviour unchanged).
 *
 * No real provider call is made: globalThis.fetch is stubbed per test.
 */
import { describe, expect, it, beforeEach, afterEach, mock } from 'bun:test'

type ClaimOutcome = 'claimed' | 'duplicate' | 'unavailable'
const guard = {
  outcome: 'claimed' as ClaimOutcome,
  claims: [] as Array<{ actionKey: string; provider: string; executionId: string; nodeId: string }>,
  releases: [] as Array<{ actionKey: string; provider: string }>,
}

mock.module('@/services/messaging-send-claim', () => ({
  claimMessagingSend: async (input: { actionKey: string; provider: string; executionId: string; nodeId: string }) => {
    guard.claims.push(input)
    return { status: guard.outcome }
  },
  releaseMessagingSend: async (actionKey: string, provider: string) => {
    guard.releases.push({ actionKey, provider })
  },
  SEND_ALREADY_ATTEMPTED_MESSAGE: 'already attempted',
  SEND_GUARD_UNAVAILABLE_MESSAGE: 'guard unavailable',
}))

const { slackMessageExecutor, whatsappMessageExecutor, gmailSendExecutor } = await import('@/services/node-executors/integrations')
const { classifyNodeErrorRetry } = await import('@/services/node-retry-policy')

const originalFetch = globalThis.fetch
type Handler = (url: string) => Response
let fetchCalls: string[] = []
function stubFetch(handler: Handler) {
  fetchCalls = []
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input)
    fetchCalls.push(url)
    return handler(url)
  }) as typeof fetch
}

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })

type ExecuteArgs = Parameters<NonNullable<typeof slackMessageExecutor.execute>>[0]
function args(overrides: { nodeId: string; data: Record<string, unknown>; vault?: Record<string, unknown>; executionId?: string }): ExecuteArgs {
  return {
    node: { id: overrides.nodeId, type: 'x', data: overrides.data },
    context: {},
    credentialVault: overrides.vault,
    signal: undefined,
    executionId: overrides.executionId,
  } as unknown as ExecuteArgs
}

const slackArgs = (executionId?: string) => args({
  nodeId: 'slack-1',
  executionId,
  data: { credentialId: 'cred-slack', channel: 'C1', text: 'hi' },
  vault: { __integrationId: 'slack', __authType: 'oauth2', bot_token: 'xoxb-test' },
})
const twilioArgs = (executionId?: string) => args({
  nodeId: 'wa-1',
  executionId,
  data: { credentialId: 'cred-twilio', to: '+15550001', from: '+15550002', body: 'hello' },
  vault: { __integrationId: 'twilio', __authType: 'basic_auth', username: 'AC123', password: 'tok' },
})
const gmailArgs = (executionId?: string) => args({
  nodeId: 'mail-1',
  executionId,
  data: { credentialId: 'cred-gmail', to: 'a@example.com', subject: 'Hi', body: 'Hello' },
  vault: { __integrationId: 'gmail', __authType: 'oauth2', access_token: 'ya29.test', email: 'me@example.com' },
})

beforeEach(() => {
  guard.outcome = 'claimed'
  guard.claims = []
  guard.releases = []
})
afterEach(() => {
  globalThis.fetch = originalFetch
})

describe('Slack send guard', () => {
  it('claims the send before the provider call and sends once', async () => {
    stubFetch(() => json({ ok: true, ts: '1.2', channel: 'C1' }))
    const result = await slackMessageExecutor.execute(slackArgs('exec-1'))
    expect(result.error).toBeUndefined()
    expect(guard.claims).toHaveLength(1)
    expect(guard.claims[0].provider).toBe('slack.chat.postMessage')
    expect(guard.claims[0].executionId).toBe('exec-1')
    expect(fetchCalls).toHaveLength(1)
  })

  it('refuses a repeat of the same node without calling Slack', async () => {
    guard.outcome = 'duplicate'
    stubFetch(() => json({ ok: true, ts: '1', channel: 'C1' }))
    const result = await slackMessageExecutor.execute(slackArgs('exec-1'))
    expect(result.error?.code).toBe('SEND_ALREADY_ATTEMPTED')
    expect(result.error?.retryable).toBe(false)
    expect(fetchCalls).toHaveLength(0)
  })

  it('releases the claim on a Slack rate-limit verdict', async () => {
    stubFetch(() => json({ ok: false, error: 'ratelimited' }))
    const result = await slackMessageExecutor.execute(slackArgs('exec-1'))
    expect(result.error?.code).toBe('PROVIDER_RATE_LIMITED')
    expect(guard.releases).toHaveLength(1)
    expect(guard.releases[0].provider).toBe('slack.chat.postMessage')
  })

  it('fails closed when the guard cannot verify the send', async () => {
    guard.outcome = 'unavailable'
    stubFetch(() => json({ ok: true, ts: '1', channel: 'C1' }))
    const result = await slackMessageExecutor.execute(slackArgs('exec-1'))
    expect(result.error?.code).toBe('SEND_GUARD_UNAVAILABLE')
    expect(fetchCalls).toHaveLength(0)
  })

  it('refuses to send without an execution ID, before any provider call', async () => {
    stubFetch(() => json({ ok: true, ts: '1', channel: 'C1' }))
    const result = await slackMessageExecutor.execute(slackArgs(undefined))
    expect(result.error?.code).toBe('MESSAGING_EXECUTION_ID_REQUIRED')
    expect(guard.claims).toHaveLength(0)
    expect(fetchCalls).toHaveLength(0)
  })
})

describe('WhatsApp (Twilio) send guard', () => {
  it('keeps the claim on a 5xx, so a retry cannot resend', async () => {
    stubFetch(() => json({ message: 'upstream error', code: 20500 }, 503))
    const result = await whatsappMessageExecutor.execute(twilioArgs('exec-2'))
    expect(result.error?.code).toBe('PROVIDER_OUTCOME_UNKNOWN')
    expect(guard.claims).toHaveLength(1)
    expect(guard.releases).toHaveLength(0)
  })

  it('releases the claim on a 429 and reports a rate limit', async () => {
    stubFetch(() => json({ message: 'slow down', code: 20429 }, 429))
    const result = await whatsappMessageExecutor.execute(twilioArgs('exec-2'))
    expect(result.error?.code).toBe('PROVIDER_RATE_LIMITED')
    expect(guard.releases).toHaveLength(1)
    expect(guard.releases[0].provider).toBe('twilio.messages.create')
  })

  it('refuses a repeat without calling Twilio', async () => {
    guard.outcome = 'duplicate'
    stubFetch(() => json({ sid: 'SM1', status: 'queued' }))
    const result = await whatsappMessageExecutor.execute(twilioArgs('exec-2'))
    expect(result.error?.code).toBe('SEND_ALREADY_ATTEMPTED')
    expect(fetchCalls).toHaveLength(0)
  })
})

describe('Gmail send guard', () => {
  it('refuses a repeat without calling Gmail', async () => {
    guard.outcome = 'duplicate'
    stubFetch(() => json({ id: 'm1', threadId: 't1' }))
    const result = await gmailSendExecutor.execute(gmailArgs('exec-3'))
    expect(result.error?.code).toBe('SEND_ALREADY_ATTEMPTED')
    expect(fetchCalls).toHaveLength(0)
  })

  it('releases the claim on a 429 from Gmail', async () => {
    stubFetch(() => json({ error: 'rate' }, 429))
    const result = await gmailSendExecutor.execute(gmailArgs('exec-3'))
    expect(result.error?.code).toBe('PROVIDER_RATE_LIMITED')
    expect(guard.releases).toHaveLength(1)
    expect(guard.releases[0].provider).toBe('gmail.messages.send')
  })
})

describe('Retry classification of guard refusals', () => {
  it('never classifies a refused repeat or an unverifiable guard as retryable', () => {
    expect(classifyNodeErrorRetry({ code: 'SEND_ALREADY_ATTEMPTED', retryable: true })).toBe('permanent')
    expect(classifyNodeErrorRetry({ code: 'SEND_GUARD_UNAVAILABLE', retryable: false })).toBe('permanent')
  })
})
