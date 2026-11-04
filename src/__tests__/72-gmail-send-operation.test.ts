import { describe, expect, it } from 'bun:test'
import { buildGmailRawMessage, sendGmailMessage, testGmailConnection } from '@/services/connectors/gmail-extra'
import type { ConnectorContext } from '@/services/connectors/types'

const context: ConnectorContext = {
  auth: { type: 'oauth2', accessToken: 'test-access-token' },
  env: {},
}

function decodeRaw(raw: string): string {
  return Buffer.from(raw, 'base64url').toString('utf8')
}

describe('Gmail send_email operation', () => {
  it('builds a UTF-8 MIME message with recipients and a base64 body', () => {
    const raw = buildGmailRawMessage({
      to: 'person@example.com',
      cc: 'copy@example.com',
      bcc: ['hidden@example.com'],
      subject: 'Welcome – café',
      body: 'Hello from FlowPilot 👋',
    })
    const mime = decodeRaw(raw)
    expect(mime).toContain('To: person@example.com')
    expect(mime).toContain('Cc: copy@example.com')
    expect(mime).toContain('Bcc: hidden@example.com')
    expect(mime).toContain('Subject: =?UTF-8?B?')
    expect(mime).toContain(Buffer.from('Hello from FlowPilot 👋', 'utf8').toString('base64'))
  })

  it('rejects malformed recipients and header injection', () => {
    expect(() => buildGmailRawMessage({ to: 'not-an-email', subject: 'Hi', body: 'Body' })).toThrow('invalid email')
    expect(() => buildGmailRawMessage({ to: 'person@example.com', subject: 'Hi\r\nBcc: attacker@example.com', body: 'Body' })).toThrow('line breaks')
  })

  it('posts the Gmail raw payload and returns provider identifiers', async () => {
    let requestUrl = ''
    let requestInit: RequestInit | undefined
    const result = await sendGmailMessage(context, { to: 'person@example.com', subject: 'Hello', body: 'Message body' }, async (url, init) => {
      requestUrl = String(url)
      requestInit = init
      return new Response(JSON.stringify({ id: 'message-1', threadId: 'thread-1', labelIds: ['SENT'] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    })
    expect(requestUrl).toBe('https://gmail.googleapis.com/gmail/v1/users/me/messages/send')
    expect(requestInit?.method).toBe('POST')
    expect((requestInit?.headers as Record<string, string>).Authorization).toBe('Bearer test-access-token')
    const payload = JSON.parse(String(requestInit?.body))
    expect(decodeRaw(payload.raw)).toContain('To: person@example.com')
    expect(result).toEqual({ data: { messageId: 'message-1', threadId: 'thread-1', labelIds: ['SENT'], sent: true } })
  })

  it('does not retry ambiguous provider failures that could duplicate an email', async () => {
    const result = await sendGmailMessage(context, { to: 'person@example.com', subject: 'Hello', body: 'Message body' }, async () => {
      throw new Error('socket closed after request write')
    })
    expect(result.code).toBe('GMAIL_SEND_OUTCOME_UNKNOWN')
    expect(result.retryable).toBe(false)
  })

  it('does not call Gmail when input is invalid', async () => {
    let called = false
    const result = await sendGmailMessage(context, { to: 'invalid', subject: 'Hello', body: 'Message body' }, async () => {
      called = true
      return new Response('{}', { status: 200 })
    })
    expect(called).toBe(false)
    expect(result.code).toBe('INVALID_INPUT')
  })
  it('tests the Gmail OAuth credential against the authenticated profile endpoint', async () => {
    let url = ''
    const connected = await testGmailConnection(context, async (input, init) => {
      url = String(input)
      expect((init?.headers as Record<string, string>).Authorization).toBe('Bearer test-access-token')
      return new Response('{}', { status: 200 })
    })
    expect(connected).toBe(true)
    expect(url).toBe('https://gmail.googleapis.com/gmail/v1/users/me/profile')
  })

  it('marks invalid Gmail OAuth credentials as disconnected', async () => {
    const connected = await testGmailConnection(context, async () => new Response('{}', { status: 403 }))
    expect(connected).toBe(false)
    expect(await testGmailConnection({ ...context, auth: { type: 'oauth2' } }, async () => new Response('{}'))).toBe(false)
  })

})