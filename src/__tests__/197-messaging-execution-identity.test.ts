import { afterEach, describe, expect, it } from 'bun:test'
import { get } from '@/services/node-executor-registry'

const originalFetch = globalThis.fetch
afterEach(() => { globalThis.fetch = originalFetch })

describe('messaging send guard requires durable execution identity', () => {
  const cases = [
    {
      type: 'slack_message',
      data: { channel: 'C123', text: 'Test', credentialId: 'slack-credential' },
      credentialVault: { __integrationId: 'slack', __authType: 'oauth2', bot_token: 'xoxb-test-token' },
    },
    {
      type: 'whatsapp_message',
      data: { to: '+15551234567', from: '+15557654321', body: 'Test', credentialId: 'twilio-credential' },
      credentialVault: { __integrationId: 'twilio', __authType: 'basic_auth', username: 'ACxxx', password: 'test-token' },
    },
    {
      type: 'gmail_send',
      data: { to: 'person@example.com', subject: 'Test', body: 'Test', credentialId: 'gmail-credential' },
      credentialVault: { __integrationId: 'gmail', __authType: 'oauth2', access_token: 'test-token' },
    },
  ] as const

  for (const item of cases) {
    it(`${item.type} refuses to dispatch without an execution ID`, async () => {
      let dispatched = false
      globalThis.fetch = (async () => {
        dispatched = true
        return new Response(JSON.stringify({ ok: true, sid: 'SM1', id: 'msg1' }), { status: 200 })
      }) as unknown as typeof fetch

      const result = await get(item.type)!.execute({
        node: { id: 'message-node', type: item.type, data: item.data },
        credentialVault: item.credentialVault,
      } as never)

      expect(dispatched).toBe(false)
      expect(result.error?.code).toBe('MESSAGING_EXECUTION_ID_REQUIRED')
      expect(result.error?.retryable).toBe(false)
    })
  }
})
