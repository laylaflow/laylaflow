import { afterEach, beforeEach, describe, expect, it, setSystemTime } from 'bun:test'
import { EVENT_TRIGGER_PROVIDERS } from '@/services/event-triggers'
import { INTEGRATION_EVENTS, isEventTriggerEvent, isEventTriggerIntegration } from '@/services/event-triggers/types'
import { SELF_MANAGED_TOKEN_MINTERS } from '@/services/event-triggers/self-managed-token'
import { EVENT_TRIGGER_INTEGRATION_OPTIONS } from '@/lib/event-trigger-options'
import { parseXeroInvoices, xeroTime } from '@/services/event-triggers/providers/xero'
import { parseZoomRecordings, pickNewZoomRecordings, zoomWindowStart } from '@/services/event-triggers/providers/zoom'
import type { ConnectorContext } from '@/services/connectors/types'

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
const T = (iso: string) => Date.parse(iso)
const ctx = (auth: Record<string, unknown>) => ({ auth: { type: 'oauth2', ...auth }, env: {} }) as unknown as ConnectorContext
const original = globalThis.fetch
const NOW = T('2026-12-19T12:00:00Z')
// The Zoom window is relative to the clock, so pin it.
beforeEach(() => { setSystemTime(new Date(NOW)) })
afterEach(() => { globalThis.fetch = original; setSystemTime() })
const mock = (respond: (url: string, init?: RequestInit) => Response) => {
  const calls: { url: string; headers: Record<string, string>; body?: string }[] = []
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    calls.push({ url: String(input), headers: (init?.headers ?? {}) as Record<string, string>, body: typeof init?.body === 'string' ? init.body : undefined })
    return respond(String(input), init)
  }) as unknown as typeof fetch
  return calls
}

describe('Xero and Zoom registration', () => {
  it('are registered, in the picker, and have token minters', () => {
    expect(isEventTriggerIntegration('xero') && isEventTriggerIntegration('zoom')).toBe(true)
    expect(isEventTriggerEvent('new_or_updated_invoice') && isEventTriggerEvent('new_recording')).toBe(true)
    expect(INTEGRATION_EVENTS.xero).toBe('new_or_updated_invoice')
    expect(INTEGRATION_EVENTS.zoom).toBe('new_recording')
    for (const id of ['xero', 'zoom'] as const) {
      expect(EVENT_TRIGGER_PROVIDERS[id]).toBeDefined()
      expect(EVENT_TRIGGER_INTEGRATION_OPTIONS.some(option => option.id === id)).toBe(true)
      expect(SELF_MANAGED_TOKEN_MINTERS[id]).toBeDefined()
    }
  })
})

describe('Xero parsing', () => {
  it('reads Xero time formats', () => {
    expect(xeroTime('/Date(1518685950940+0000)/')).toBe(1518685950940)
    expect(xeroTime('/Date(1518685950940)/')).toBe(1518685950940)
    expect(xeroTime('2026-12-19T08:00:00.5')).toBe(T('2026-12-19T08:00:00.5Z'))
    expect(xeroTime('2026-12-19T08:00:00Z')).toBe(T('2026-12-19T08:00:00Z'))
    expect(xeroTime('nope')).toBeNull()
    expect(xeroTime(5)).toBeNull()
  })

  it('delivers each invoice change once, oldest first, and ignores older or already seen changes', () => {
    const since = T('2026-12-19T08:00:00Z')
    const dn = (iso: string) => `/Date(${T(iso)}+0000)/`
    const rows = [
      { InvoiceID: 'b', InvoiceNumber: 'INV-2', Type: 'ACCREC', Status: 'PAID', Total: 120, AmountDue: 0, AmountPaid: 120, CurrencyCode: 'GBP', Contact: { ContactID: 'c1', Name: 'Ridgeway' }, DateString: '2026-12-01T00:00:00', DueDateString: '2026-12-31T00:00:00', UpdatedDateUTC: dn('2026-12-19T08:30:00Z') },
      { InvoiceID: 'a', InvoiceNumber: 'INV-1', UpdatedDateUTC: dn('2026-12-19T08:10:00Z') },
      { InvoiceID: 'old', UpdatedDateUTC: dn('2026-12-19T07:59:59Z') },
      { InvoiceID: 'seen', UpdatedDateUTC: dn('2026-12-19T08:00:00Z') },
      { UpdatedDateUTC: dn('2026-12-19T09:00:00Z') },
    ]
    const events = parseXeroInvoices({ Invoices: rows }, { since, seen: [`seen:${since}`] })
    expect(events.map(event => event.id)).toEqual([`a:${T('2026-12-19T08:10:00Z')}`, `b:${T('2026-12-19T08:30:00Z')}`])
    expect(events[1].payload).toMatchObject({ id: 'b', number: 'INV-2', status: 'PAID', total: 120, amountDue: 0, amountPaid: 120, currency: 'GBP', contactId: 'c1', contactName: 'Ridgeway', updatedAt: '2026-12-19T08:30:00.000Z' })
  })

  it('treats a second edit of the same invoice as a new event', () => {
    const rows = [{ InvoiceID: 'a', UpdatedDateUTC: `/Date(${T('2026-12-19T09:00:00Z')}+0000)/` }]
    const first = parseXeroInvoices({ Invoices: rows }, { since: T('2026-12-19T08:00:00Z'), seen: [`a:${T('2026-12-19T08:30:00Z')}`] })
    expect(first).toHaveLength(1)
  })

  it('tolerates malformed bodies', () => {
    for (const body of [{}, { Invoices: null }, { Invoices: 'x' }, null, 'x']) expect(parseXeroInvoices(body, { since: 0, seen: [] })).toEqual([])
  })
})

describe('Xero provider requests', () => {
  const provider = EVENT_TRIGGER_PROVIDERS.xero!
  const good = ctx({ accessToken: 'xero_secret', tenantId: 'ten-1' })
  const cursor = { since: T('2026-12-19T08:00:00Z'), seen: [] as string[] }
  const dn = (iso: string) => `/Date(${T(iso)}+0000)/`

  it('baselines without a call, then reads newest-changed first with the tenant header', async () => {
    const calls = mock(() => json({ Invoices: [] }))
    const baseline = await provider.poll(good, {}, null)
    expect(baseline.events).toEqual([])
    expect(calls).toHaveLength(0)
    await provider.poll(good, {}, cursor)
    const url = new URL(calls[0].url)
    expect(url.origin + url.pathname).toBe('https://api.xero.com/api.xro/2.0/Invoices')
    expect(url.searchParams.get('order')).toBe('UpdatedDateUTC DESC')
    expect(url.searchParams.get('pageSize')).toBe('100')
    expect(calls[0].headers['Xero-tenant-id']).toBe('ten-1')
    expect(calls[0].headers.Authorization).toBe('Bearer xero_secret')
    expect(Object.keys(calls[0].headers).map(h => h.toLowerCase())).not.toContain('if-modified-since')
    expect(calls[0].url).not.toContain('xero_secret')
  })

  it('pages until it reaches changes older than the cursor, and stops early when a page is short', async () => {
    const full = (start: string) => Array.from({ length: 100 }, (_, i) => ({ InvoiceID: `${start}${i}`, UpdatedDateUTC: dn('2026-12-19T09:00:00Z') }))
    let page = 0
    const calls = mock(() => json({ Invoices: ++page === 1 ? full('p1-') : [{ InvoiceID: 'last', UpdatedDateUTC: dn('2026-12-19T07:00:00Z') }] }))
    const result = await provider.poll(good, {}, cursor)
    expect(calls).toHaveLength(2)
    expect(new URL(calls[1].url).searchParams.get('page')).toBe('2')
    expect(result.events).toHaveLength(25)
  })

  it('accepts tenant_id and fails clearly without one', async () => {
    const calls = mock(() => json({ Invoices: [] }))
    await provider.poll(ctx({ accessToken: 't', tenant_id: 'x' }), {}, cursor)
    expect(calls[0].headers['Xero-tenant-id']).toBe('x')
    await expect(provider.poll(ctx({ accessToken: 't' }), {}, cursor)).rejects.toMatchObject({ kind: 'permanent' })
    await expect(provider.poll(ctx({ tenantId: 'x' }), {}, null)).rejects.toMatchObject({ kind: 'auth' })
  })

  it('classifies failures', async () => {
    mock(() => json({}, 401))
    await expect(provider.poll(good, {}, cursor)).rejects.toMatchObject({ kind: 'auth' })
    mock(() => json({}, 429))
    await expect(provider.poll(good, {}, cursor)).rejects.toMatchObject({ kind: 'rate_limited' })
    mock(() => json({}, 400))
    await expect(provider.poll(good, {}, cursor)).rejects.toMatchObject({ kind: 'permanent' })
    mock(() => json({}, 503))
    await expect(provider.poll(good, {}, cursor)).rejects.toMatchObject({ kind: 'server' })
  })

  it('end to end: real token exchange saves the rotated refresh token, then the trigger fires', async () => {
    const saved: Record<string, string>[] = []
    const calls = mock(url => url.startsWith('https://identity.xero.com/')
      ? json({ access_token: 'xat', refresh_token: 'xrt-new' })
      : json({ Invoices: [{ InvoiceID: 'z', UpdatedDateUTC: dn('2026-12-19T08:40:00Z') }] }))
    const credential = { ...ctx({ clientId: 'id', clientSecret: 'sec', refresh_token: 'xrt-old', tenantId: 'ten-1' }), persistCredentialFields: async (f: Record<string, string>) => { saved.push(f) } } as ConnectorContext
    const minted = await SELF_MANAGED_TOKEN_MINTERS.xero!(credential)
    expect(minted).toBe('xat')
    expect(saved).toEqual([{ refresh_token: 'xrt-new' }])
    const result = await provider.poll(ctx({ accessToken: String(minted), tenantId: 'ten-1' }), {}, cursor)
    expect(calls[1].headers.Authorization).toBe('Bearer xat')
    expect(result.events.map(event => event.payload.id)).toEqual(['z'])
    expect(JSON.stringify(result)).not.toContain('xat')
    expect(JSON.stringify(result)).not.toContain('xrt-new')
  })
})

const meeting = (uuid: string, end: string, extra: Record<string, unknown> = {}) => ({
  uuid, id: 8123456789, topic: `Call ${uuid}`, host_id: 'h1', start_time: end.replace(/T(\d\d):/, (_, h) => `T${String(Number(h) - 1).padStart(2, '0')}:`), duration: 60, total_size: 1000, recording_count: 2,
  share_url: 'https://zoom.us/rec/share/abc', recording_files: [{ file_type: 'MP4', recording_end: end }, { file_type: 'M4A', recording_end: end }, { file_type: 'MP4', recording_end: end }], ...extra,
})

describe('Zoom parsing', () => {
  it('normalises recordings, end time and de-duplicated file types, without download links', () => {
    const [r] = parseZoomRecordings({ meetings: [{ ...meeting('u1', '2026-12-19T10:00:00Z'), recording_files: [{ file_type: 'MP4', recording_end: '2026-12-19T10:00:00Z', download_url: 'https://secret' }, { file_type: 'MP4', recording_end: '2026-12-19T10:05:00Z' }] }] }, 'host@x.test')
    expect(r.endedAt).toBe(T('2026-12-19T10:05:00Z'))
    expect(r.payload).toMatchObject({ uuid: 'u1', meetingId: '8123456789', topic: 'Call u1', hostId: 'h1', hostEmail: 'host@x.test', durationMinutes: 60, fileTypes: ['MP4'], shareUrl: 'https://zoom.us/rec/share/abc' })
    expect(JSON.stringify(r)).not.toContain('secret')
  })

  it('falls back to start + duration, and skips rows without a uuid or any time', () => {
    const rows = parseZoomRecordings({ meetings: [{ uuid: 'a', start_time: '2026-12-19T10:00:00Z', duration: 30 }, { start_time: '2026-12-19T10:00:00Z' }, { uuid: 'b' }] })
    expect(rows.map(r => [r.uuid, r.endedAt])).toEqual([['a', T('2026-12-19T10:30:00Z')]])
    for (const body of [{}, null, 'x', { meetings: 'x' }]) expect(parseZoomRecordings(body)).toEqual([])
  })

  it('delivers unseen recordings oldest first, once, and prunes entries that left the window', () => {
    const recs = parseZoomRecordings({ meetings: [meeting('late', '2026-12-19T11:00:00Z'), meeting('early', '2026-12-19T09:00:00Z'), meeting('done', '2026-12-18T09:00:00Z')] })
    const events = pickNewZoomRecordings(recs, { seen: [{ u: 'done', e: T('2026-12-18T09:00:00Z') }, { u: 'ancient', e: T('2026-12-10T09:00:00Z') }] }, NOW)
    expect(events.map(e => e.id)).toEqual(['early', 'late'])
    const last = events[1].cursor as { seen: { u: string }[] }
    expect(last.seen.map(s => s.u)).toEqual(['done', 'early', 'late'])
    expect(pickNewZoomRecordings(recs, { seen: last.seen as never }, NOW)).toEqual([])
    expect(zoomWindowStart(NOW)).toBe(T('2026-12-17T00:00:00Z'))
  })
})

describe('Zoom provider requests', () => {
  const provider = EVENT_TRIGGER_PROVIDERS.zoom!
  const good = ctx({ accessToken: 'zoom_secret' })
  const route = (users: unknown[], recs: Record<string, unknown>) => mock(url => {
    const u = new URL(url)
    if (u.pathname === '/v2/users') return json({ users })
    const id = decodeURIComponent(u.pathname.split('/')[3])
    const value = recs[id]
    return value instanceof Response ? value : json({ meetings: value ?? [] })
  })

  it('baselines by marking existing recordings seen (nothing fires), then delivers only new ones', async () => {
    const calls = route([{ id: 'u1', email: 'a@x.test' }, { id: 'u2', email: 'b@x.test' }], { u1: [meeting('old', '2026-12-19T09:00:00Z')], u2: [] })
    const baseline = await provider.poll(good, {}, null)
    expect(baseline.events).toEqual([])
    expect((baseline.nextCursor as { seen: { u: string }[] }).seen.map(s => s.u)).toEqual(['old'])
    expect(calls.map(c => new URL(c.url).pathname)).toEqual(['/v2/users', '/v2/users/u1/recordings', '/v2/users/u2/recordings'])
    expect(new URL(calls[1].url).searchParams.get('page_size')).toBe('300')
    expect(calls[1].headers.Authorization).toBe('Bearer zoom_secret')
    expect(calls[1].url).not.toContain('zoom_secret')

    route([{ id: 'u1', email: 'a@x.test' }], { u1: [meeting('old', '2026-12-19T09:00:00Z'), meeting('fresh', '2026-12-19T10:30:00Z')] })
    const result = await provider.poll(good, {}, baseline.nextCursor)
    expect(result.events.map(e => e.id)).toEqual(['fresh'])
    expect(result.events[0].payload).toMatchObject({ hostEmail: 'a@x.test' })
  })

  it('reads only the configured user and skips the user listing', async () => {
    const calls = route([], { 'b@x.test': [meeting('m', '2026-12-19T10:00:00Z')] })
    const result = await provider.poll(good, { userId: ' b@x.test ' }, { seen: [] })
    expect(calls.map(c => new URL(c.url).pathname)).toEqual(['/v2/users/b%40x.test/recordings'])
    expect(result.events.map(e => e.id)).toEqual(['m'])
    expect(result.events[0].payload).toMatchObject({ hostEmail: 'b@x.test' })
  })

  it('follows next_page_token', async () => {
    let n = 0
    const calls = mock(url => {
      if (new URL(url).pathname === '/v2/users') return json({ users: [{ id: 'u1' }] })
      return n++ === 0 ? json({ meetings: [meeting('p1', '2026-12-19T09:00:00Z')], next_page_token: 'TOK' }) : json({ meetings: [meeting('p2', '2026-12-19T10:00:00Z')] })
    })
    const result = await provider.poll(good, {}, { seen: [] })
    expect(result.events.map(e => e.id)).toEqual(['p1', 'p2'])
    expect(new URL(calls[2].url).searchParams.get('next_page_token')).toBe('TOK')
  })

  it('a user Zoom cannot read does not stop the others', async () => {
    route([{ id: 'gone' }, { id: 'ok' }], { gone: json({ code: 1001, message: 'User does not exist' }, 404), ok: [meeting('m', '2026-12-19T10:00:00Z')] })
    const result = await provider.poll(good, {}, { seen: [] })
    expect(result.events.map(e => e.id)).toEqual(['m'])
  })

  it('names the missing scope instead of a vague credential error', async () => {
    mock(() => json({ code: 4711, message: 'Invalid access token, does not contain scopes:[user:read:user:admin]' }, 401))
    await expect(provider.poll(good, {}, { seen: [] })).rejects.toMatchObject({ kind: 'permanent', message: expect.stringContaining('user:read:admin') })
    mock(() => json({ code: 4711, message: 'Invalid access token, does not contain scopes' }, 401))
    await expect(provider.poll(good, { userId: 'u1' }, { seen: [] })).rejects.toMatchObject({ kind: 'permanent', message: expect.stringContaining('recording:read:admin') })
  })

  it('classifies other failures', async () => {
    mock(() => json({ code: 124, message: 'Invalid access token.' }, 401))
    await expect(provider.poll(good, { userId: 'u' }, null)).rejects.toMatchObject({ kind: 'auth' })
    mock(() => json({}, 429))
    await expect(provider.poll(good, { userId: 'u' }, null)).rejects.toMatchObject({ kind: 'rate_limited' })
    mock(() => json({}, 503))
    await expect(provider.poll(good, { userId: 'u' }, null)).rejects.toMatchObject({ kind: 'server' })
    await expect(provider.poll(ctx({}), {}, null)).rejects.toMatchObject({ kind: 'auth' })
  })

  it('repairs a damaged cursor', async () => {
    route([{ id: 'u1' }], { u1: [] })
    const result = await provider.poll(good, {}, { seen: 'x' })
    expect(result.events).toEqual([])
  })

  it('end to end: the real Server-to-Server token exchange, then the trigger', async () => {
    const calls = mock(url => url.startsWith('https://zoom.us/oauth/token') ? json({ access_token: 'zat' }) : new URL(url).pathname === '/v2/users' ? json({ users: [{ id: 'u1' }] }) : json({ meetings: [meeting('m', '2026-12-19T10:00:00Z')] }))
    const minted = await SELF_MANAGED_TOKEN_MINTERS.zoom!(ctx({ accountId: 'acc', clientId: 'id', clientSecret: 'sec' }))
    expect(minted).toBe('zat')
    expect(calls[0].url).toContain('grant_type=account_credentials')
    const result = await provider.poll(ctx({ accessToken: String(minted) }), {}, { seen: [] })
    expect(calls[1].headers.Authorization).toBe('Bearer zat')
    expect(result.events.map(e => e.id)).toEqual(['m'])
    expect(JSON.stringify(result)).not.toContain('zat')
  })
})
