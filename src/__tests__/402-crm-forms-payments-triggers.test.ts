import { afterEach, describe, expect, it } from 'bun:test'
import { EVENT_TRIGGER_PROVIDERS, validateEventTriggerConfig } from '@/services/event-triggers'
import { INTEGRATION_EVENTS, isEventTriggerEvent, isEventTriggerIntegration } from '@/services/event-triggers/types'
import { EVENT_TRIGGER_INTEGRATION_OPTIONS } from '@/lib/event-trigger-options'
import { parseZohoLeads, zohoApiBase } from '@/services/event-triggers/providers/zoho-crm'
import { parseConstantContactContacts } from '@/services/event-triggers/providers/constant-contact'
import { parseSquarePayments } from '@/services/event-triggers/providers/square'
import { parseGoogleFormsResponses, validateGoogleFormsConfig } from '@/services/event-triggers/providers/google-forms'
import type { ConnectorContext } from '@/services/connectors/types'

const NEW = [['zoho_crm', 'new_lead'], ['constant_contact', 'new_contact'], ['square', 'new_transaction'], ['google_forms', 'new_response']] as const
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
const T = (iso: string) => Date.parse(iso)
const FORM = 'abcdefghij1234567890'

describe('registration', () => {
  for (const [id, event] of NEW) {
    it(`${id} is registered with ${event} and appears in the picker`, () => {
      expect(isEventTriggerIntegration(id)).toBe(true)
      expect(isEventTriggerEvent(event)).toBe(true)
      expect(INTEGRATION_EVENTS[id]).toBe(event)
      expect(EVENT_TRIGGER_PROVIDERS[id]).toBeDefined()
      expect(EVENT_TRIGGER_INTEGRATION_OPTIONS.some(option => option.id === id)).toBe(true)
    })
  }
})

describe('parsing', () => {
  it('Zoho leads by created time, oldest first, region picks the data centre', () => {
    const events = parseZohoLeads({ data: [
      { id: '2', First_Name: 'B', Email: 'b@x.test', Created_Time: '2026-01-02T00:00:00+00:00', Owner: { name: 'Sam' }, Lead_Source: 'Web' },
      { id: '1', Created_Time: '2025-12-01T00:00:00+00:00' },
    ] }, { since: T('2026-01-01T00:00:00Z'), seen: [] })
    expect(events.map(event => event.id)).toEqual(['2'])
    expect(events[0].payload).toMatchObject({ firstName: 'B', owner: 'Sam', source: 'Web' })
    expect(zohoApiBase({ region: 'eu' })).toBe('https://www.zohoapis.eu')
    expect(zohoApiBase({})).toBe('https://www.zohoapis.com')
    expect(zohoApiBase({ region: 'evil.test/x' })).toBe('https://www.zohoapis.com')
  })
  it('Constant Contact ignores old contacts that were only edited', () => {
    const events = parseConstantContactContacts({ contacts: [
      { contact_id: 'n', email_address: { address: 'a@x.test' }, created_at: '2026-01-02T00:00:00Z', list_memberships: ['l1'] },
      { contact_id: 'o', created_at: '2025-01-01T00:00:00Z' },
    ] }, { since: T('2026-01-01T00:00:00Z'), seen: [] })
    expect(events.map(event => event.id)).toEqual(['n'])
    expect(events[0].payload).toMatchObject({ email: 'a@x.test', listIds: ['l1'] })
  })
  it('Square delivers only completed payments', () => {
    const events = parseSquarePayments({ payments: [
      { id: 'p1', status: 'COMPLETED', created_at: '2026-01-02T00:00:00Z', amount_money: { amount: 2500, currency: 'USD' }, buyer_email_address: 'a@x.test' },
      { id: 'p2', status: 'FAILED', created_at: '2026-01-02T00:00:01Z', amount_money: { amount: 1, currency: 'USD' } },
      { id: 'p3', status: 'APPROVED', created_at: '2026-01-02T00:00:02Z' },
    ] }, { since: 0, seen: [] })
    expect(events.map(event => event.id)).toEqual(['p1'])
    expect(events[0].payload).toMatchObject({ amount: 2500, currency: 'USD', buyerEmail: 'a@x.test' })
  })
  it('Google Forms flattens answers', () => {
    const events = parseGoogleFormsResponses({ responses: [{ responseId: 'r1', lastSubmittedTime: '2026-01-02T00:00:00Z', respondentEmail: 'a@x.test', answers: { q1: { textAnswers: { answers: [{ value: 'Yes' }] } }, q2: { textAnswers: { answers: [{ value: 'a' }, { value: 'b' }] } } } }] }, { since: 0, seen: [] })
    expect(events[0].payload).toMatchObject({ email: 'a@x.test', answers: [{ questionId: 'q1', value: 'Yes' }, { questionId: 'q2', value: ['a', 'b'] }] })
  })
  it('Google Forms needs a valid form id', () => {
    expect(validateGoogleFormsConfig({ formId: '' })).toHaveLength(1)
    expect(validateGoogleFormsConfig({ formId: '../x' })).toHaveLength(1)
    expect(validateGoogleFormsConfig({ formId: FORM })).toEqual([])
    expect(validateEventTriggerConfig('google_forms', { formId: '' }).length).toBeGreaterThan(0)
  })
})

describe('provider requests', () => {
  const original = globalThis.fetch
  afterEach(() => { globalThis.fetch = original })
  const ctx = (auth: Record<string, unknown>) => ({ auth: { type: 'oauth2', accessToken: 'tok_secret', ...auth }, env: {} }) as unknown as ConnectorContext
  const stub = (respond: () => Response) => { const calls: { url: string; headers: Record<string, string> }[] = []
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => { calls.push({ url: String(input), headers: (init?.headers ?? {}) as Record<string, string> }); return respond() }) as unknown as typeof fetch
    return calls }

  for (const [id] of NEW) {
    it(`${id} makes no API call to baseline`, async () => {
      const calls = stub(() => json({}))
      const result = await EVENT_TRIGGER_PROVIDERS[id]!.poll(ctx({}), { formId: FORM }, null)
      expect(calls).toHaveLength(0)
      expect(result.events).toEqual([])
    })
  }
  it('Zoho treats 204 as no leads and uses the region host', async () => {
    const calls = stub(() => new Response(null, { status: 204 }))
    const result = await EVENT_TRIGGER_PROVIDERS.zoho_crm!.poll(ctx({ region: 'in' }), {}, { since: 1, seen: [] })
    expect(calls[0].url.startsWith('https://www.zohoapis.in/crm/v2/Leads')).toBe(true)
    expect(result.events).toEqual([])
  })
  it('Square uses the sandbox host and asks for oldest first', async () => {
    const calls = stub(() => json({ payments: [] }))
    await EVENT_TRIGGER_PROVIDERS.square!.poll(ctx({ environment: 'sandbox' }), {}, { since: 1, seen: [] })
    expect(calls[0].url.startsWith('https://connect.squareupsandbox.com/v2/payments?')).toBe(true)
    expect(calls[0].url).toContain('sort_order=ASC')
  })
  it('Constant Contact and Google Forms send the cursor time and the token only as a header', async () => {
    const calls = stub(() => json({ contacts: [], responses: [] }))
    await EVENT_TRIGGER_PROVIDERS.constant_contact!.poll(ctx({}), {}, { since: T('2026-01-01T00:00:00Z'), seen: [] })
    await EVENT_TRIGGER_PROVIDERS.google_forms!.poll(ctx({}), { formId: FORM }, { since: T('2026-01-01T00:00:00Z'), seen: [] })
    expect(decodeURIComponent(calls[0].url)).toContain('updated_after=2026-01-01T00:00:00.000Z')
    expect(decodeURIComponent(calls[1].url.replace(/\+/g, ' '))).toContain('timestamp >= 2026-01-01T00:00:00.000Z')
    expect(calls.some(call => call.url.includes('tok_secret'))).toBe(false)
  })
  it('an expired token is an auth failure and a missing form is permanent', async () => {
    stub(() => json({ error: 'nope' }, 401))
    await expect(EVENT_TRIGGER_PROVIDERS.square!.poll(ctx({}), {}, { since: 1, seen: [] })).rejects.toMatchObject({ kind: 'auth' })
    stub(() => json({ error: 'gone' }, 404))
    await expect(EVENT_TRIGGER_PROVIDERS.google_forms!.poll(ctx({}), { formId: FORM }, { since: 1, seen: [] })).rejects.toMatchObject({ kind: 'permanent' })
  })
})
