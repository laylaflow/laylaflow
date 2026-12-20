import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'bun:test'
import { supabaseAdmin } from '@/lib/db'
import { get as getNodeExecutor } from '@/services/node-executor-registry'

const ENV_KEYS = ['SLACK_BOT_TOKEN', 'OPENAI_API_KEY', 'ANTHROPIC_API_KEY', 'ALLOW_PLATFORM_ENV_CREDENTIALS'] as const
const saved: Record<string, string | undefined> = {}
const realFetch = globalThis.fetch
const originalRpc = (supabaseAdmin as unknown as Record<string, unknown>).rpc
// The Slack send claim is a database RPC; answer it as a new claim so the send reaches the provider.
beforeAll(() => {
  ;(supabaseAdmin as unknown as Record<string, unknown>).rpc = async (name: string) => (name === 'claim_messaging_send' ? { data: true, error: null } : { data: null, error: null })
})
afterAll(() => {
  ;(supabaseAdmin as unknown as Record<string, unknown>).rpc = originalRpc
})
let fetchCalls: string[] = []

beforeEach(() => {
  for (const k of ENV_KEYS) saved[k] = process.env[k]
  process.env.SLACK_BOT_TOKEN = 'xoxb-platform-secret'
  process.env.OPENAI_API_KEY = 'sk-platform-secret'
  process.env.ANTHROPIC_API_KEY = 'sk-ant-platform-secret'
  delete process.env.ALLOW_PLATFORM_ENV_CREDENTIALS
  fetchCalls = []
  globalThis.fetch = (async (url: string) => {
    fetchCalls.push(String(url))
    return new Response(JSON.stringify({ ok: true, choices: [{ message: { content: 'x' } }], usage: {} }), { status: 200 })
  }) as unknown as typeof fetch
})
afterEach(() => {
  for (const k of ENV_KEYS) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k] }
  globalThis.fetch = realFetch
})

const run = (type: string, data: Record<string, unknown>) =>
  getNodeExecutor(type)!.execute({ node: { id: 'n1', type, data }, context: {}, executionId: 'exec-1', projectId: 'proj-1' } as never)

describe('workflow nodes do not use platform provider keys by default', () => {
  it('slack_message with no credential fails instead of using SLACK_BOT_TOKEN', async () => {
    const result = await run('slack_message', { channel: '#general', text: 'hi' })
    expect(result.error?.code).toBe('MISSING_CREDENTIALS')
    expect(fetchCalls).toHaveLength(0)
  })

  it('openai node with no credential fails instead of using OPENAI_API_KEY', async () => {
    const result = await run('openai_completion', { prompt: 'hello' })
    expect(result.error?.code).toBe('MISSING_API_KEY')
    expect(fetchCalls).toHaveLength(0)
  })

  it('ai_agent with no credential fails instead of using platform keys (openai and anthropic)', async () => {
    for (const provider of ['openai', 'anthropic']) {
      const result = await run('ai_agent', { provider, prompt: 'hello' })
      expect(result.error?.code).toBe('MISSING_CREDENTIALS')
    }
    expect(fetchCalls).toHaveLength(0)
  })

  it('rag_query with no credential fails instead of using OPENAI_API_KEY', async () => {
    const result = await run('rag_query', { query: 'what is our refund policy?' })
    expect(result.error?.code).toBe('MISSING_CREDENTIALS')
    expect(fetchCalls).toHaveLength(0)
  })

  it('the operator can opt in for single-company installs', async () => {
    process.env.ALLOW_PLATFORM_ENV_CREDENTIALS = 'true'
    // This test covers where the token comes from. The send claim is answered by the RPC stub above.
    await getNodeExecutor('slack_message')!.execute({ executionId: 'run-platform-fallback', node: { id: 'n1', type: 'slack_message', data: { channel: '#general', text: 'hi' } }, context: {} } as never)
    expect(fetchCalls.some((u) => u.includes('slack.com'))).toBe(true)
  })
})
