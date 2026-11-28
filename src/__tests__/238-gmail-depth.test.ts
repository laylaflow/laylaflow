import { afterEach, describe, expect, it } from 'bun:test'
import gmail, { buildGmailRawMessage, extractEmailAddresses, mapGmailMessage } from '@/services/connectors/gmail-extra'
import type { ConnectorContext } from '@/services/connectors/types'

const ctx = (auth: Record<string, unknown> = { accessToken: 'ya29.test' }): ConnectorContext =>
  ({ auth: { type: 'oauth2', ...auth } as ConnectorContext['auth'], env: {} })
const originalFetch = globalThis.fetch
afterEach(() => { globalThis.fetch = originalFetch })

function fake(handler: (url: URL, init: RequestInit) => { status?: number; body?: unknown }) {
  const calls: Array<{ url: URL; init: RequestInit }> = []
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input))
    calls.push({ url, init: init ?? {} })
    const r = handler(url, init ?? {})
    return new Response(JSON.stringify(r.body ?? {}), { status: r.status ?? 200, headers: { 'content-type': 'application/json' } })
  }) as unknown as typeof fetch
  return calls
}
const ops = gmail.operations
const run = (name: string, input: Record<string, unknown>, c = ctx()) => ops[name].execute(c, input)
const b64 = (s: string) => Buffer.from(s, 'utf8').toString('base64url')
const hdr = (name: string, value: string) => ({ name, value })
const decodeRaw = (raw: string) => Buffer.from(raw, 'base64url').toString('utf8')

describe('Gmail operations', () => {
  it('registers the new operations next to send and read', () => {
    expect(Object.keys(ops).sort()).toEqual(['create_draft', 'get_message', 'list_labels', 'modify_labels', 'read_emails', 'reply_to_message', 'send_email'])
  })
  it('validates ids and inputs before any request', async () => {
    const calls = fake(() => ({}))
    expect((await run('get_message', { message_id: '../etc' })).error).toContain('message_id')
    expect((await run('reply_to_message', { message_id: 'abcdef123', body: '' })).error).toContain('body')
    expect((await run('modify_labels', { message_id: 'abcdef123' })).error).toContain('at least one label')
    expect((await run('modify_labels', { message_id: 'abcdef123', add_label_ids: ['bad label!'] })).error).toContain('label IDs')
    expect((await run('modify_labels', { message_id: 'abcdef123', add_label_ids: Array.from({ length: 21 }, (_, i) => `L${i}`) })).error).toContain('at most 20')
    expect((await run('create_draft', { to: 'nope', subject: 's', body: 'b' })).error).toContain('invalid email')
    expect((await run('list_labels', {}, ctx({}))).error).toContain('access token')
    expect(calls).toHaveLength(0)
  })
  it('get_message returns headers and a plain-text body, falls back to stripped HTML, lists attachments without downloading them', () => {
    const plain = mapGmailMessage({ id: 'm1', threadId: 't1', labelIds: ['INBOX'], snippet: 'hi', payload: { headers: [hdr('From', 'Ada <ada@example.com>'), hdr('Subject', 'Hello'), hdr('Message-ID', '<abc@mail>')], mimeType: 'multipart/mixed', parts: [
      { mimeType: 'text/plain', body: { data: b64('Hello there') } },
      { mimeType: 'application/pdf', filename: 'inv.pdf', body: { attachmentId: 'att1', size: 123 } },
    ] } })
    expect(plain).toMatchObject({ id: 'm1', from: 'Ada <ada@example.com>', subject: 'Hello', messageIdHeader: '<abc@mail>', text: 'Hello there', hasAttachments: true })
    expect((plain.attachments as unknown[])[0]).toEqual({ filename: 'inv.pdf', mimeType: 'application/pdf', size: 123, attachmentId: 'att1' })
    const html = mapGmailMessage({ id: 'm2', payload: { headers: [], mimeType: 'text/html', body: { data: b64('<style>x{}</style><p>Hi <b>there</b></p><script>bad()</script>') } } })
    expect(html.text).toBe('Hi there')
    const long = mapGmailMessage({ id: 'm3', payload: { mimeType: 'text/plain', body: { data: b64('x'.repeat(30000)) } } })
    expect(long.truncated).toBe(true)
  })
  it('extracts addresses from display-name headers', () => {
    expect(extractEmailAddresses('Ada <Ada@Example.com>, bob@example.com; "Eve, E" <eve@example.com>')).toEqual(['ada@example.com', 'bob@example.com', 'eve@example.com'])
    expect(extractEmailAddresses('no address here')).toEqual([])
  })
  it('reply_to_message replies in the thread with threading headers and a Re: subject', async () => {
    const calls = fake((url) => {
      if (url.pathname.endsWith('/messages/send')) return { body: { id: 'sent1', threadId: 'thread9', labelIds: ['SENT'] } }
      return { body: { id: 'orig', threadId: 'thread9', payload: { headers: [hdr('From', 'Ada <ada@example.com>'), hdr('Subject', 'Invoice'), hdr('Message-ID', '<m1@mail>'), hdr('References', '<m0@mail>')] } } }
    })
    const r = await run('reply_to_message', { message_id: 'orig123', body: 'Thanks!' })
    expect(r.data).toMatchObject({ messageId: 'sent1', threadId: 'thread9', sent: true })
    const send = calls.find(c => c.url.pathname.endsWith('/messages/send'))!
    const body = JSON.parse(String(send.init.body))
    expect(body.threadId).toBe('thread9')
    const mime = decodeRaw(body.raw)
    expect(mime).toContain('To: ada@example.com')
    expect(mime).toContain('In-Reply-To: <m1@mail>')
    expect(mime).toContain('References: <m0@mail> <m1@mail>')
    const subjectLine = mime.split('\r\n').find(l => l.startsWith('Subject: '))!
    expect(Buffer.from(subjectLine.slice('Subject: =?UTF-8?B?'.length, -2), 'base64').toString()).toBe('Re: Invoice')
  })
  it('reply_all copies the other recipients but not the mailbox owner, and does not double the Re:', async () => {
    const calls = fake((url) => {
      if (url.pathname.endsWith('/profile')) return { body: { emailAddress: 'me@example.com' } }
      if (url.pathname.endsWith('/messages/send')) return { body: { id: 's', threadId: 't' } }
      return { body: { threadId: 't', payload: { headers: [hdr('From', 'ada@example.com'), hdr('To', 'me@example.com, bob@example.com'), hdr('Cc', 'eve@example.com'), hdr('Subject', 'Re: Plan'), hdr('Message-ID', '<m@x>')] } } }
    })
    await run('reply_to_message', { message_id: 'orig123', body: 'ok', reply_all: true })
    const mime = decodeRaw(JSON.parse(String(calls.find(c => c.url.pathname.endsWith('/messages/send'))!.init.body)).raw)
    expect(mime).toContain('To: ada@example.com')
    expect(mime).toContain('Cc: bob@example.com, eve@example.com')
    expect(mime).not.toContain('me@example.com')
    const subjectLine = mime.split('\r\n').find(l => l.startsWith('Subject: '))!
    expect(Buffer.from(subjectLine.slice('Subject: =?UTF-8?B?'.length, -2), 'base64').toString()).toBe('Re: Plan')
  })
  it('refuses header injection through the threading fields', () => {
    expect(() => buildGmailRawMessage({ to: 'a@example.com', subject: 's', body: 'b', in_reply_to: '<x@y>\r\nBcc: evil@example.com' })).toThrow('line breaks')
  })
  it('create_draft posts the message to drafts and never sends', async () => {
    const calls = fake(() => ({ body: { id: 'd1', message: { id: 'm1', threadId: 't1' } } }))
    const r = await run('create_draft', { to: 'a@example.com', subject: 'Hi', body: 'Body', thread_id: 'thread123' })
    expect(r.data).toEqual({ draftId: 'd1', messageId: 'm1', threadId: 't1', created: true })
    expect(calls[0].url.pathname).toBe('/gmail/v1/users/me/drafts')
    expect(JSON.parse(String(calls[0].init.body)).message.threadId).toBe('thread123')
  })
  it('modify_labels adds and removes labels; a Google error carries its reason', async () => {
    const calls = fake(() => ({ body: { id: 'm1', threadId: 't1', labelIds: ['INBOX'] } }))
    const r = await run('modify_labels', { message_id: 'abcdef123', remove_label_ids: ['UNREAD'], add_label_ids: 'STARRED, Label_12' })
    expect(JSON.parse(String(calls[0].init.body))).toEqual({ addLabelIds: ['STARRED', 'Label_12'], removeLabelIds: ['UNREAD'] })
    expect(r.data).toMatchObject({ modified: true, labelIds: ['INBOX'] })
    fake(() => ({ status: 403, body: { error: { message: 'Insufficient Permission' } } }))
    expect((await run('modify_labels', { message_id: 'abcdef123', add_label_ids: ['STARRED'] })).error).toBe('Gmail API error 403: Insufficient Permission')
  })
  it('list_labels returns ids, names and types only', async () => {
    fake(() => ({ body: { labels: [{ id: 'INBOX', name: 'INBOX', type: 'system', messagesTotal: 99 }] } }))
    expect((await run('list_labels', {})).data).toEqual({ labels: [{ id: 'INBOX', name: 'INBOX', type: 'system' }], count: 1 })
  })
})
