import { afterEach, describe, expect, it } from 'bun:test'
import { EVENT_TRIGGER_PROVIDERS } from '@/services/event-triggers'
import { INTEGRATION_EVENTS, isEventTriggerEvent, isEventTriggerIntegration } from '@/services/event-triggers/types'
import { EVENT_TRIGGER_INTEGRATION_OPTIONS } from '@/lib/event-trigger-options'
import { parseSalesforceLeads, salesforceTime, soqlDateTime } from '@/services/event-triggers/providers/salesforce'
import { salesforceCredentialInstanceUrl, salesforceInstanceUrl } from '@/services/connectors/salesforce'
import { pickConnectorCredentialFields } from '@/services/integration-manager'
import type { ConnectorContext } from '@/services/connectors/types'

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
const T = (iso: string) => Date.parse(iso)
const ORG = 'https://acme.my.salesforce.com'
const ctx = (auth: Record<string, unknown>, env: Record<string, string | undefined> = {}) => ({ auth: { type: 'oauth2', ...auth }, env }) as unknown as ConnectorContext

describe('Salesforce registration', () => {
  it('is registered as a new_lead trigger and appears in the picker', () => {
    expect(isEventTriggerIntegration('salesforce')).toBe(true)
    expect(isEventTriggerEvent('new_lead')).toBe(true)
    expect(INTEGRATION_EVENTS.salesforce).toBe('new_lead')
    expect(EVENT_TRIGGER_PROVIDERS.salesforce).toBeDefined()
    expect(EVENT_TRIGGER_INTEGRATION_OPTIONS.some(option => option.id === 'salesforce')).toBe(true)
  })
  it('lets the stored org URL through to connectors', () => {
    expect(pickConnectorCredentialFields({ instance_url: ORG, access_token: 'x', id: 'https://login.salesforce.com/id/1' })).toEqual({ instance_url: ORG })
  })
})

describe('Salesforce org URL', () => {
  it('accepts https Salesforce hosts and returns just the origin', () => {
    for (const url of [ORG, `${ORG}/`, 'https://acme--uat.sandbox.my.salesforce.com', 'https://na1.salesforce.com', 'https://acme.my.site.force.com', 'https://acme.cloudforce.com']) {
      expect(salesforceCredentialInstanceUrl(ctx({ instance_url: url }))).toBe(new URL(url).origin)
    }
    expect(salesforceCredentialInstanceUrl(ctx({ instanceUrl: ORG }))).toBe(ORG)
  })
  it('rejects anything that is not a plain https Salesforce host, so the token is never sent elsewhere', () => {
    for (const url of ['http://acme.my.salesforce.com', 'https://evil.example', 'https://salesforce.com.evil.example', 'https://notsalesforce.com', 'https://user:pw@acme.my.salesforce.com', 'https://acme.my.salesforce.com:8443', 'not a url', '', 42, null, undefined]) {
      expect(salesforceCredentialInstanceUrl(ctx({ instance_url: url }))).toBeNull()
    }
    expect(salesforceCredentialInstanceUrl(ctx({}))).toBeNull()
  })
  it('connector prefers the credential, then the env var, then the login host', () => {
    expect(salesforceInstanceUrl(ctx({ instance_url: ORG }, { SALESFORCE_INSTANCE_URL: 'https://other.my.salesforce.com' }))).toBe(ORG)
    expect(salesforceInstanceUrl(ctx({}, { SALESFORCE_INSTANCE_URL: 'https://other.my.salesforce.com' }))).toBe('https://other.my.salesforce.com')
    expect(salesforceInstanceUrl(ctx({ instance_url: 'https://evil.example' }))).toBe('https://login.salesforce.com')
  })
})

describe('Salesforce lead parsing', () => {
  it('reads Salesforce offsets written without a colon', () => {
    expect(salesforceTime('2026-12-19T08:30:00.000+0000')).toBe(T('2026-12-19T08:30:00Z'))
    expect(salesforceTime('2026-12-19T09:30:00.000+0100')).toBe(T('2026-12-19T08:30:00Z'))
    expect(salesforceTime('nope')).toBeNull()
  })
  it('formats SOQL date-times without milliseconds', () => {
    expect(soqlDateTime(T('2026-12-19T08:00:00.987Z'))).toBe('2026-12-19T08:00:00Z')
  })
  it('delivers leads created at or after the cursor, oldest first, skipping seen ones', () => {
    const rows = [
      { attributes: { type: 'Lead' }, Id: '00Q3', LastName: 'C', Company: 'Cy Ltd', Email: 'c@x.test', CreatedDate: '2026-12-19T08:30:00.000+0000', Status: 'Open - Not Contacted', LeadSource: 'Web' },
      { Id: '00Q2', FirstName: 'B', LastName: 'B', CreatedDate: '2026-12-19T08:10:00.000+0000' },
      { Id: '00Q1', LastName: 'Old', CreatedDate: '2026-12-19T07:00:00.000+0000' },
      { Id: '00Q0', LastName: 'Seen', CreatedDate: '2026-12-19T08:00:00.000+0000' },
    ]
    const events = parseSalesforceLeads({ records: rows }, { since: T('2026-12-19T08:00:00Z'), seen: ['00Q0'] })
    expect(events.map(event => event.id)).toEqual(['00Q2', '00Q3'])
    expect(events[1].payload).toMatchObject({ lastName: 'C', company: 'Cy Ltd', email: 'c@x.test', leadSource: 'Web', status: 'Open - Not Contacted' })
  })
  it('tolerates an empty, missing or malformed records list', () => {
    for (const body of [{}, { records: null }, { records: 'x' }, null, 'x']) expect(parseSalesforceLeads(body, { since: 0, seen: [] })).toEqual([])
  })
})

describe('Salesforce provider requests', () => {
  const original = globalThis.fetch
  afterEach(() => { globalThis.fetch = original })
  const mock = (respond: () => Response) => {
    const calls: { url: string; headers: Record<string, string> }[] = []
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      calls.push({ url: String(input), headers: (init?.headers ?? {}) as Record<string, string> })
      return respond()
    }) as unknown as typeof fetch
    return calls
  }
  const provider = EVENT_TRIGGER_PROVIDERS.salesforce!
  const good = ctx({ accessToken: 'sf_secret', instance_url: ORG })
  const cursor = { since: T('2026-12-19T08:00:10Z'), seen: [] as string[] }

  it('does not call Salesforce to baseline, then queries leads in the customer org, oldest first', async () => {
    const calls = mock(() => json({ records: [] }))
    const baseline = await provider.poll(good, {}, null)
    expect(baseline.events).toEqual([])
    expect(calls).toHaveLength(0)
    await provider.poll(good, {}, cursor)
    expect(calls[0].url.startsWith(`${ORG}/services/data/v59.0/query?q=`)).toBe(true)
    const soql = decodeURIComponent(calls[0].url)
    expect(soql).toContain('FROM Lead WHERE CreatedDate >= 2026-12-19T08:00:09Z')
    expect(soql).toContain('ORDER BY CreatedDate ASC LIMIT 200')
    expect(calls[0].url).not.toContain('sf_secret')
    expect(calls[0].headers.Authorization).toBe('Bearer sf_secret')
  })

  it('returns the lead, advances the cursor and never leaks the token', async () => {
    mock(() => json({ records: [{ Id: '00Q9', LastName: 'New', CreatedDate: '2026-12-19T08:30:00.000+0000' }] }))
    const result = await provider.poll(good, {}, cursor)
    expect(result.events.map(event => event.id)).toEqual(['00Q9'])
    expect(result.nextCursor).toEqual({ since: T('2026-12-19T08:30:00Z'), seen: ['00Q9'] })
    expect(JSON.stringify(result)).not.toContain('sf_secret')
  })

  it('refuses to send the token when the credential has no valid org URL', async () => {
    const calls = mock(() => json({ records: [] }))
    for (const bad of [ctx({ accessToken: 't' }), ctx({ accessToken: 't', instance_url: 'https://evil.example' })]) {
      await expect(provider.poll(bad, {}, cursor)).rejects.toMatchObject({ kind: 'permanent' })
      await expect(provider.poll(bad, {}, null)).rejects.toMatchObject({ kind: 'permanent' })
    }
    expect(calls).toHaveLength(0)
  })

  it('reports an empty credential as an auth problem', async () => {
    await expect(provider.poll(ctx({ instance_url: ORG }), {}, null)).rejects.toMatchObject({ kind: 'auth' })
  })

  it('classifies failures: expired session is auth, API limit is rate limited, outage is server', async () => {
    mock(() => json([{ message: 'Session expired or invalid', errorCode: 'INVALID_SESSION_ID' }], 401))
    await expect(provider.poll(good, {}, cursor)).rejects.toMatchObject({ kind: 'auth' })
    mock(() => json([{ message: 'TotalRequests Limit exceeded.', errorCode: 'REQUEST_LIMIT_EXCEEDED' }], 403))
    await expect(provider.poll(good, {}, cursor)).rejects.toMatchObject({ kind: 'rate_limited' })
    mock(() => json([{ message: 'No access', errorCode: 'INSUFFICIENT_ACCESS' }], 403))
    await expect(provider.poll(good, {}, cursor)).rejects.toMatchObject({ kind: 'auth' })
    mock(() => json({}, 503))
    await expect(provider.poll(good, {}, cursor)).rejects.toMatchObject({ kind: 'server' })
  })

  it('repairs a damaged cursor instead of crashing', async () => {
    mock(() => json({ records: [] }))
    const result = await provider.poll(good, {}, { since: 'nope', seen: 7 })
    expect(result.events).toEqual([])
    expect(typeof (result.nextCursor as { since: number }).since).toBe('number')
  })
})
