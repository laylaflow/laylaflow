import { afterAll, beforeAll, beforeEach, describe, expect, mock, test } from 'bun:test'

const sends: Array<{ credentialId: string; operation: string; input: Record<string, unknown>; scope: Record<string, unknown> }> = []
let sendError: string | undefined
let fastReply: string | null = 'Hello! How can we help?'

// Bun's mock.module is process-wide, and a file that is loaded before this one runs can still end up bound to the
// stubs (restoring in afterAll does not rebind imports another file already resolved). So the mocked modules are
// transparent: every export is the real one, and only the two functions this file stubs switch to the stub while
// `stubbed` is true (this file's own tests). Every other file gets the real behaviour whatever the load order.
// Copied by value: a module namespace is live, so after mock.module it would point at the stubs and recurse.
const realConversationSession = { ...(await import('@/services/conversation-session')) }
const realIntegrationManager = { ...(await import('@/services/integration-manager')) }
let stubbed = false

mock.module('@/services/conversation-session', () => ({
  ...realConversationSession,
  processInboundMessage: async (params: { sendReply?: (text: string) => Promise<boolean> }) => {
    if (!stubbed) return (realConversationSession.processInboundMessage as (p: unknown) => Promise<unknown>)(params)
    let replied = false
    if (fastReply && params.sendReply) replied = await params.sendReply(fastReply)
    return { session: { id: 'sess-1' }, fastPath: { matched: Boolean(fastReply), reply: fastReply, intent: 'greeting', continueToPipeline: !replied }, repliedInstantly: replied, typingSent: false }
  },
  getConversationHistory: async (...args: unknown[]) => {
    if (!stubbed) return (realConversationSession.getConversationHistory as (...a: unknown[]) => Promise<unknown>)(...args)
    return [{ role: 'customer', content: 'hi' }]
  },
}))
mock.module('@/services/integration-manager', () => ({
  ...realIntegrationManager,
  executeIntegrationOperation: async (credentialId: string, operation: string, input: Record<string, unknown>, signal: unknown, scope: Record<string, unknown>) => {
    if (!stubbed) return (realIntegrationManager.executeIntegrationOperation as (...a: unknown[]) => Promise<unknown>)(credentialId, operation, input, signal, scope)
    sends.push({ credentialId, operation, input, scope })
    return sendError ? { data: null, error: sendError } : { data: { ok: true } }
  },
}))

const { conversationTriggerExecutor } = await import('@/services/node-executors/triggers')
const run = (data: Record<string, unknown>, triggerData: Record<string, unknown>) =>
  conversationTriggerExecutor.execute({ node: { id: 'chat', type: 'conversation_trigger', data }, context: { triggerData }, orgId: 'org-1', projectId: 'proj-1' } as never)

beforeEach(() => { sends.length = 0; sendError = undefined; fastReply = 'Hello! How can we help?' })

describe('conversation trigger automatic replies', () => {
  beforeAll(() => { stubbed = true })
  afterAll(() => { stubbed = false })
  test('without a connection the answer is returned, not sent', async () => {
    const result = await run({ channel: 'whatsapp' }, { message: 'hi', customerId: '2348011112222' })
    expect(sends).toHaveLength(0)
    expect(result.output.fastPathReply).toBe('Hello! How can we help?')
    expect(result.output.replySent).toBe(false)
    expect(result.output.message).toBe('hi')
  })
  test('WhatsApp reply goes to the sender through the chosen connection', async () => {
    const result = await run({ channel: 'whatsapp', credentialId: 'cred-wa' }, { socialEvents: [{ kind: 'message', direction: 'inbound', platform: 'whatsapp', senderId: '2348011112222', text: 'hi' }] })
    expect(sends).toEqual([{ credentialId: 'cred-wa', operation: 'send_text', input: { to: '2348011112222', text: 'Hello! How can we help?' }, scope: { projectId: 'proj-1', integrationId: 'whatsapp', requireValid: true, orgId: 'org-1' } }])
    expect(result.output.replySent).toBe(true)
    expect(result.output.repliedInstantly).toBe(true)
  })
  test('Telegram and Messenger use their own operations', async () => {
    await run({ credentialId: 'cred-tg' }, { message: { text: 'hello', chat: { id: 77 } } })
    await run({ credentialId: 'cred-fb' }, { socialEvents: [{ kind: 'message', direction: 'inbound', platform: 'facebook', senderId: 'psid-1', text: 'hello' }] })
    expect(sends.map(item => [item.scope.integrationId, item.operation, item.input])).toEqual([
      ['telegram', 'send_message', { chat_id: '77', text: 'Hello! How can we help?' }],
      ['facebook_messenger', 'send_message', { recipient_id: 'psid-1', text: 'Hello! How can we help?' }],
    ])
  })
  test('a failed send is reported and the run still gets the answer', async () => {
    sendError = 'token expired'
    const result = await run({ channel: 'whatsapp', credentialId: 'cred-wa' }, { message: 'hi', customerId: '2348011112222' })
    expect(result.error).toBeUndefined()
    expect(result.output.replySent).toBe(false)
    expect(result.output.replyError).toBe('token expired')
    expect(result.output.fastPathReply).toBe('Hello! How can we help?')
  })
  test('a channel without automatic sending explains what to do', async () => {
    const result = await run({ credentialId: 'cred-ig' }, { socialEvents: [{ kind: 'message', direction: 'inbound', platform: 'instagram', senderId: 'ig-1', text: 'hi' }] })
    expect(sends).toHaveLength(0)
    expect(String(result.output.replyError)).toContain('message step')
  })
  test('no instant answer means nothing is sent', async () => {
    fastReply = null
    const result = await run({ channel: 'whatsapp', credentialId: 'cred-wa' }, { message: 'what is the price of the large plan?', customerId: '2348011112222' })
    expect(sends).toHaveLength(0)
    expect(result.output.repliedInstantly).toBe(false)
  })
  test('a message without a sender is rejected', async () => {
    const result = await run({}, { message: 'hi' })
    expect(result.error?.code).toBe('NO_CUSTOMER_MESSAGE')
  })
})
