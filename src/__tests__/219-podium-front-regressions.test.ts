import { afterEach, describe, expect, it } from 'bun:test'
import podiumConnector from '@/services/connectors/podium'
import frontConnector from '@/services/connectors/front'
import type { ConnectorContext } from '@/services/connectors/types'

const originalFetch = globalThis.fetch
const ctx = (accessToken = 'provider-access-token'): ConnectorContext => ({
  auth: { type: 'oauth2', accessToken } as ConnectorContext['auth'],
  env: {},
})

afterEach(() => {
  globalThis.fetch = originalFetch
})

describe('Podium v4 response and pagination regressions', () => {
  it('reads nextCursor from response metadata and returns the data array', async () => {
    let requestedUrl = ''
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      requestedUrl = String(input)
      return new Response(JSON.stringify({
        data: [{ uid: 'contact-1', name: 'Ada' }],
        metadata: { nextCursor: 'cursor-2', version: '2021.04.01' },
      }), { status: 200 })
    }) as unknown as typeof fetch

    const result = await podiumConnector.operations.list_contacts.execute(ctx(), { limit: 10 })

    expect(result.error).toBeUndefined()
    expect(requestedUrl).toContain('/v4/contacts?limit=10')
    expect(result.data).toMatchObject({
      contacts: [{ uid: 'contact-1', name: 'Ada' }],
      nextCursor: 'cursor-2',
      meta: { nextCursor: 'cursor-2' },
    })
  })

  it('unwraps Podium resource envelopes for single-contact reads', async () => {
    globalThis.fetch = (async () => new Response(JSON.stringify({
      data: { uid: 'contact-1', name: 'Ada' },
      metadata: { version: '2021.04.01' },
    }), { status: 200 })) as unknown as typeof fetch

    const result = await podiumConnector.operations.get_contact.execute(ctx(), { email: 'ada@example.com' })

    expect(result.error).toBeUndefined()
    expect(result.data).toEqual({ contact: { uid: 'contact-1', name: 'Ada' } })
  })

  it('validates E.164 phone numbers correctly when creating contacts', async () => {
    let requestBody: Record<string, unknown> = {}
    globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
      requestBody = JSON.parse(String(init?.body))
      return new Response(JSON.stringify({ data: { uid: 'contact-1', name: 'Ada' }, metadata: {} }), { status: 202 })
    }) as unknown as typeof fetch

    const result = await podiumConnector.operations.create_contact.execute(ctx(), {
      name: 'Ada',
      locations: ['location-1'],
      phone_number: '+15551234567',
    })

    expect(result.error).toBeUndefined()
    expect(requestBody.phoneNumber).toBe('+15551234567')
  })

  it('defaults since-based conversation polling to ascending order and sends only cursor when resuming', async () => {
    const urls: string[] = []
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      urls.push(String(input))
      return new Response(JSON.stringify({ data: [], metadata: { nextCursor: null } }), { status: 200 })
    }) as unknown as typeof fetch

    await podiumConnector.operations.list_conversations.execute(ctx(), {
      since: '2026-11-20T00:00:00Z',
      location_uid: 'location-1',
    })
    await podiumConnector.operations.list_conversations.execute(ctx(), {
      cursor: 'cursor-2',
      since: '2026-11-20T00:00:00Z',
      location_uid: 'location-1',
      order: 'desc',
    })

    const first = new URL(urls[0])
    const second = new URL(urls[1])
    expect(first.searchParams.get('order')).toBe('asc')
    expect(first.searchParams.get('since')).toBe('2026-11-20T00:00:00Z')
    expect(second.searchParams.get('cursor')).toBe('cursor-2')
    expect(second.searchParams.has('since')).toBe(false)
    expect(second.searchParams.has('locationUid')).toBe(false)
    expect(second.searchParams.has('order')).toBe(false)
  })
  it('sends messages using the Podium v4 top-level body schema', async () => {
    let requestBody: Record<string, unknown> = {}
    globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
      requestBody = JSON.parse(String(init?.body))
      return new Response(JSON.stringify({ data: { uid: 'message-1' }, metadata: {} }), { status: 200 })
    }) as unknown as typeof fetch

    const result = await podiumConnector.operations.send_message.execute(ctx(), {
      location_uid: 'location-1',
      channel_type: 'email',
      channel_identifier: 'ada@example.com',
      contact_name: 'Ada',
      sender_name: 'LaylaFlow',
      subject: 'Welcome',
      body: 'Hello Ada',
      set_open_inbox: true,
    })

    expect(result.error).toBeUndefined()
    expect(requestBody).toEqual({
      body: 'Hello Ada',
      channel: { type: 'email', identifier: 'ada@example.com' },
      locationUid: 'location-1',
      contactName: 'Ada',
      senderName: 'LaylaFlow',
      subject: 'Welcome',
      setOpenInbox: true,
    })
    expect(requestBody.conversation).toBeUndefined()
  })

})

describe('Front contact handle API regressions', () => {
  it('adds a handle through the dedicated endpoint instead of PATCHing the contact', async () => {
    let requestedUrl = ''
    let requestMethod = ''
    let requestBody: Record<string, unknown> = {}
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      requestedUrl = String(input)
      requestMethod = String(init?.method)
      requestBody = JSON.parse(String(init?.body))
      return new Response(null, { status: 204 })
    }) as unknown as typeof fetch

    const result = await frontConnector.operations.add_contact_handle.execute(
      ctx(),
      { contact_id: 'crd_123', handle: 'ada@example.com', source: 'email' },
    )

    expect(result.error).toBeUndefined()
    expect(requestedUrl).toBe('https://api2.frontapp.com/api/v1/contacts/crd_123/handles')
    expect(requestMethod).toBe('POST')
    expect(requestBody).toEqual({ handle: 'ada@example.com', source: 'email' })
    expect(result.data).toMatchObject({ added: true, contact_id: 'crd_123' })
  })

  it('rejects unsupported handle sources before making a request', async () => {
    let called = false
    globalThis.fetch = (async () => {
      called = true
      return new Response(null, { status: 204 })
    }) as unknown as typeof fetch

    const result = await frontConnector.operations.add_contact_handle.execute(
      ctx(),
      { contact_id: 'crd_123', handle: 'ada@example.com', source: 'unknown' },
    )

    expect(result.error).toMatch(/source must be/)
    expect(called).toBe(false)
  })

  it('rejects handles passed through PATCH contact updates', async () => {
    let called = false
    globalThis.fetch = (async () => {
      called = true
      return new Response('{}', { status: 200 })
    }) as unknown as typeof fetch

    const result = await frontConnector.operations.update_contact.execute(
      ctx(),
      { contact_id: 'crd_123', handles: [{ handle: 'ada@example.com', source: 'email' }] },
    )

    expect(result.error).toMatch(/use the Add Contact Handle endpoint/)
    expect(called).toBe(false)
  })
})
