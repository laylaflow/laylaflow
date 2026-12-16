// End-to-end tests for the Wave 5 event-trigger providers (DocuSign,
// Mailgun, Postmark, GitLab, Vercel, Wise, Amplitude, Miro, GA4, Plaid).
import { unpinnedProviderUrl } from './provider-test-dns'
import { describe, expect, it, afterEach } from 'bun:test'
import { EVENT_TRIGGER_PROVIDERS, validateEventTriggerConfig } from '@/services/event-triggers'
import { INTEGRATION_EVENTS } from '@/services/event-triggers/types'
import { parseDocusignEnvelopesResponse } from '@/services/event-triggers/providers/docusign'
import { parseMailgunEventsResponse } from '@/services/event-triggers/providers/mailgun'
import { parsePostmarkBouncesResponse } from '@/services/event-triggers/providers/postmark'
import { parseGitlabMergeRequestsResponse } from '@/services/event-triggers/providers/gitlab'
import { parseVercelDeploymentsResponse } from '@/services/event-triggers/providers/vercel'
import { parseWiseTransfersResponse } from '@/services/event-triggers/providers/wise'
import { parseAmplitudeActivityResponse } from '@/services/event-triggers/providers/amplitude'
import { parseMiroBoardsResponse } from '@/services/event-triggers/providers/miro'
import { parseGA4ReportResponse } from '@/services/event-triggers/providers/google-analytics-4'
import { parsePlaidTransactionsResponse } from '@/services/event-triggers/providers/plaid'
import type { ConnectorContext } from '@/services/connectors/types'

// ── Provider registration ──────────────────────────────────────────────

describe('Wave 5 event-trigger providers are registered', () => {
  const expected = ['docusign', 'mailgun', 'postmark', 'gitlab', 'vercel', 'wise', 'amplitude', 'miro', 'google_analytics_4', 'plaid'] as const
  for (const key of expected) {
    it(`${key} is registered`, () => {
      expect(EVENT_TRIGGER_PROVIDERS[key]).toBeDefined()
    })
    it(`${key} emits its declared event`, () => {
      expect(INTEGRATION_EVENTS[key]).toBeDefined()
    })
  }
})

// ── Parsers against recorded fixtures (no network) ─────────────────────

describe('Wave 5 parsers against recorded fixtures', () => {
  it('DocuSign: parses two new envelopes with sender info', () => {
    // The API returns newest-first; the provider reverses to oldest-first.
    const body = {
      envelopes: [
        { envelopeId: 'env-2', status: 'delivered', emailSubject: 'Contract 2', sender: { userName: 'Bob', email: 'bob@example.com' }, sentDateTime: '2024-01-01T00:00:02Z', createdDateTime: '2024-01-01T00:00:01Z' },
        { envelopeId: 'env-1', status: 'sent', emailSubject: 'Contract 1', sender: { userName: 'Alice', email: 'alice@example.com' }, sentDateTime: '2024-01-01T00:00:01Z', createdDateTime: '2024-01-01T00:00:00Z' },
      ],
    }
    const { events } = parseDocusignEnvelopesResponse(body, { lastId: '' })
    expect(events.length).toBe(2)
    expect(events[0].id).toBe('env-1')
    expect(events[0].payload.senderUserName).toBe('Alice')
    expect((events[0].cursor as { lastId: string }).lastId).toBe('env-1')
  })

  it('Mailgun: parses two new events', () => {
    // The API returns newest-first; the provider reverses to oldest-first.
    const body = {
      items: [
        { id: 'evt-2', event: 'opened', recipient: 'user@example.com', message: { subject: 'Hi', 'message-id': '<id-1>' }, timestamp: 1700000010 },
        { id: 'evt-1', event: 'delivered', recipient: 'user@example.com', message: { subject: 'Hi', 'message-id': '<id-1>' }, timestamp: 1700000000 },
      ],
    }
    const { events } = parseMailgunEventsResponse(body, { lastId: '' })
    expect(events.length).toBe(2)
    expect(events[0].id).toBe('evt-1')
    expect(events[0].payload.event).toBe('delivered')
    expect((events[0].cursor as { lastId: string }).lastId).toBe('evt-1')
  })

  it('Postmark: parses two new bounces', () => {
    const body = {
      Bounces: [
        { ID: 101, Email: 'a@example.com', Subject: 'Hello', Type: 'HardBounce', TypeCode: 1, BouncedAt: '2024-01-01T00:00:01Z', DumpAvailable: true, Inactive: false, CanActivate: false },
        { ID: 102, Email: 'b@example.com', Subject: 'Hello', Type: 'SoftBounce', TypeCode: 2, BouncedAt: '2024-01-01T00:00:02Z', DumpAvailable: false, Inactive: true, CanActivate: true },
      ],
    }
    const { events } = parsePostmarkBouncesResponse(body, { lastId: '100' })
    expect(events.length).toBe(2)
    expect(events[0].id).toBe('101')
    expect(events[0].payload.email).toBe('a@example.com')
    expect((events[0].cursor as { lastId: string }).lastId).toBe('101')
  })

  it('GitLab: parses two new merge requests', () => {
    const body = [
      { id: 201, iid: 1, title: 'Fix bug A', state: 'opened', source_branch: 'fix-a', target_branch: 'main', author: { id: 1, username: 'alice' }, web_url: 'https://gitlab.com/p/-/merge_requests/1', created_at: '2024-01-01T00:00:01Z' },
      { id: 202, iid: 2, title: 'Add feature B', state: 'opened', source_branch: 'feat-b', target_branch: 'main', author: { id: 2, username: 'bob' }, web_url: 'https://gitlab.com/p/-/merge_requests/2', created_at: '2024-01-01T00:00:02Z' },
    ]
    const { events } = parseGitlabMergeRequestsResponse(body, { lastId: '200' })
    expect(events.length).toBe(2)
    expect(events[0].id).toBe('201')
    expect(events[0].payload.title).toBe('Fix bug A')
    expect((events[0].cursor as { lastId: string }).lastId).toBe('201')
  })

  it('Vercel: parses two new deployments', () => {
    // The API returns newest-first; the provider reverses to oldest-first.
    const body = {
      deployments: [
        { uid: 'dpl-2', url: 'app-def.vercel.app', state: 'BUILDING', readyState: 'BUILDING', target: 'preview', createdAt: 1700000010000, ready: null, projectId: 'p1' },
        { uid: 'dpl-1', url: 'app-abc.vercel.app', state: 'READY', readyState: 'READY', target: 'production', createdAt: 1700000000000, ready: 1700000001000, projectId: 'p1' },
      ],
    }
    const { events } = parseVercelDeploymentsResponse(body, { lastId: '' })
    expect(events.length).toBe(2)
    expect(events[0].id).toBe('dpl-1')
    expect(events[0].payload.state).toBe('READY')
    expect((events[0].cursor as { lastId: string }).lastId).toBe('dpl-1')
  })

  it('Wise: parses two new transfers', () => {
    const body = [
      { id: 301, status: 'outgoing_payment_sent', reference: 'INV-100', recipient: 501, sourceCurrency: 'USD', sourceValue: 100, targetCurrency: 'EUR', targetValue: 92.5, created: '2024-01-01T00:00:01Z' },
      { id: 302, status: 'funds_refunded', reference: 'INV-101', recipient: 502, sourceCurrency: 'GBP', sourceValue: 200, targetCurrency: 'USD', targetValue: 250, created: '2024-01-01T00:00:02Z' },
    ]
    const { events } = parseWiseTransfersResponse(body, { lastId: '300' })
    expect(events.length).toBe(2)
    expect(events[0].id).toBe('301')
    expect(events[0].payload.status).toBe('outgoing_payment_sent')
    expect((events[0].cursor as { lastId: string }).lastId).toBe('301')
  })

  it('Amplitude: parses new tracked events and converts seconds to ms', () => {
    const body = {
      events: [
        { event_type: 'signup_completed', user_id: 'u1', time: 1700000000, event_properties: { plan: 'pro' } },
        { event_type: 'signup_completed', user_id: 'u1', time: 1700000010, event_properties: { plan: 'enterprise' } },
      ],
    }
    const { events } = parseAmplitudeActivityResponse(body, { lastTimeMs: 0 })
    expect(events.length).toBe(2)
    expect(events[0].payload.eventType).toBe('signup_completed')
    expect(events[0].payload.timeMs).toBe(1700000000 * 1000)
    expect((events[0].cursor as { lastTimeMs: number }).lastTimeMs).toBe(1700000000 * 1000)
  })

  it('Amplitude: redacts secret-looking keys from event properties', () => {
    const body = {
      events: [
        { event_type: 'purchase', user_id: 'u1', time: 1700000020, event_properties: { amount: 49.99, api_key: 'sk-xxx', token: 'tk-xxx', password: 'pw' } },
      ],
    }
    const { events } = parseAmplitudeActivityResponse(body, { lastTimeMs: 0 })
    expect(events.length).toBe(1)
    const props = events[0].payload.properties as Record<string, unknown>
    expect(props.amount).toBe(49.99)
    expect(props.api_key).toBeUndefined()
    expect(props.token).toBeUndefined()
    expect(props.password).toBeUndefined()
  })

  it('Miro: parses two new boards', () => {
    // The API returns newest-first; the provider reverses to oldest-first.
    const body = {
      data: [
        { id: 'b-2', name: 'Board B', description: 'Second', viewLink: 'https://miro.com/b2', createdAt: '2024-01-01T00:00:02Z', modifiedAt: '2024-01-01T00:00:02Z', createdBy: 'u2', owner: { id: 'u2' } },
        { id: 'b-1', name: 'Board A', description: 'First', viewLink: 'https://miro.com/b1', createdAt: '2024-01-01T00:00:01Z', modifiedAt: '2024-01-01T00:00:01Z', createdBy: 'u1', owner: { id: 'u1' } },
      ],
    }
    const { events } = parseMiroBoardsResponse(body, { lastId: '' })
    expect(events.length).toBe(2)
    expect(events[0].id).toBe('b-1')
    expect(events[0].payload.name).toBe('Board A')
    expect((events[0].cursor as { lastId: string }).lastId).toBe('b-1')
  })

  it('GA4: parses two new report rows', () => {
    // GA4 returns rows in dimension order; the provider reverses to oldest-first.
    const body = {
      rows: [
        { dimensionValues: [{ value: '/about' }], metricValues: [{ value: '50' }] },
        { dimensionValues: [{ value: '/home' }], metricValues: [{ value: '100' }] },
      ],
    }
    const { events } = parseGA4ReportResponse(body, { lastRowId: '' }, [{ name: 'pagePath' }], [{ name: 'sessions' }])
    expect(events.length).toBe(2)
    expect(events[0].id).toBe('/home')
    expect((events[0].payload.dimensions as Record<string, string>).pagePath).toBe('/home')
    expect((events[0].payload.metrics as Record<string, string>).sessions).toBe('100')
    expect((events[0].cursor as { lastRowId: string }).lastRowId).toBe('/home')
  })

  it('Plaid: parses two new transactions', () => {
    // Plaid returns newest-first by date desc; the provider reverses to oldest-first.
    const body = {
      transactions: [
        { transaction_id: 'tx-2', account_id: 'acc-1', amount: 5000, date: '2024-01-02', name: 'Paycheck', merchant_name: '', iso_currency_code: 'USD', category: ['Income', 'Paycheck'], pending: false },
        { transaction_id: 'tx-1', account_id: 'acc-1', amount: -49.99, date: '2024-01-01', name: 'Starbucks', merchant_name: 'Starbucks', iso_currency_code: 'USD', category: ['Food and Drink', 'Restaurants'], pending: false },
      ],
    }
    const { events } = parsePlaidTransactionsResponse(body, { lastId: '' })
    expect(events.length).toBe(2)
    expect(events[0].id).toBe('tx-1')
    expect(events[0].payload.amount).toBe(-49.99)
    expect((events[0].cursor as { lastId: string }).lastId).toBe('tx-1')
  })
})

// ── Config validators ──────────────────────────────────────────────────

describe('Wave 5 config validators', () => {
  it('DocuSign accepts an optional accountId', () => {
    expect(validateEventTriggerConfig('docusign', {})).toEqual([])
    expect(validateEventTriggerConfig('docusign', { accountId: 'acct-123' })).toEqual([])
  })
  it('Mailgun requires a domain', () => {
    expect(validateEventTriggerConfig('mailgun', { domain: 'mg.example.com' })).toEqual([])
    expect(validateEventTriggerConfig('mailgun', {}).length).toBeGreaterThan(0)
  })
  it('Postmark accepts an empty config', () => {
    expect(validateEventTriggerConfig('postmark', {})).toEqual([])
  })
  it('GitLab requires a projectId', () => {
    expect(validateEventTriggerConfig('gitlab', { projectId: '42' })).toEqual([])
    expect(validateEventTriggerConfig('gitlab', {}).length).toBeGreaterThan(0)
  })
  it('Vercel requires a projectId', () => {
    expect(validateEventTriggerConfig('vercel', { projectId: 'p1' })).toEqual([])
    expect(validateEventTriggerConfig('vercel', {}).length).toBeGreaterThan(0)
  })
  it('Wise accepts an optional profile_id', () => {
    expect(validateEventTriggerConfig('wise', {})).toEqual([])
    expect(validateEventTriggerConfig('wise', { profile_id: '999' })).toEqual([])
  })
  it('Amplitude requires eventType and userId', () => {
    expect(validateEventTriggerConfig('amplitude', { eventType: 'signup', userId: 'u1' })).toEqual([])
    expect(validateEventTriggerConfig('amplitude', {}).length).toBeGreaterThan(0)
    expect(validateEventTriggerConfig('amplitude', { eventType: 'signup' }).length).toBeGreaterThan(0)
  })
  it('Miro accepts an empty config', () => {
    expect(validateEventTriggerConfig('miro', {})).toEqual([])
  })
  it('GA4 requires propertyId, dimensions, and metrics', () => {
    expect(validateEventTriggerConfig('google_analytics_4', { propertyId: '123', dimensions: [{ name: 'pagePath' }], metrics: [{ name: 'sessions' }] })).toEqual([])
    expect(validateEventTriggerConfig('google_analytics_4', { propertyId: '123', dimensions: [], metrics: [] }).length).toBeGreaterThan(0)
  })
  it('Plaid requires accessToken', () => {
    expect(validateEventTriggerConfig('plaid', { accessToken: 'access-prod-123' })).toEqual([])
    expect(validateEventTriggerConfig('plaid', {}).length).toBeGreaterThan(0)
  })
})

// ── End-to-end provider poll (fake fetch — same path as production) ────

describe('Wave 5 event-trigger providers poll end-to-end with a fake fetch', () => {
  const originalFetch = globalThis.fetch
  afterEach(() => { globalThis.fetch = originalFetch })

  function makeCtx(auth: Record<string, unknown>): ConnectorContext {
    return { auth: { type: 'api_key' as const, ...auth } as ConnectorContext['auth'], env: {} }
  }

  it('DocuSign: baseline returns zero; subsequent poll returns new envelopes', async () => {
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url === 'https://www.docusign.net/restapi/v2.1/login_information') {
        return new Response(JSON.stringify({ loginAccounts: [{ accountId: 'acct-123', baseUrl: 'https://demo.docusign.net/restapi/v2.1' }] }), { status: 200, headers: { 'content-type': 'application/json' } })
      }
      return new Response(JSON.stringify({ envelopes: [{ envelopeId: 'env-3', status: 'sent', emailSubject: 'New contract', sender: { userName: 'Alice', email: 'alice@example.com' } }] }), { status: 200, headers: { 'content-type': 'application/json' } })
    }) as unknown as typeof fetch
    const ctx = makeCtx({ accessToken: 'docusign-token' })
    const baseline = await EVENT_TRIGGER_PROVIDERS.docusign!.poll(ctx, { accountId: '' }, null)
    expect(baseline.events).toEqual([])
    const result = await EVENT_TRIGGER_PROVIDERS.docusign!.poll(ctx, { accountId: '' }, baseline.nextCursor)
    expect(result.events.length).toBe(1)
    expect(result.events[0].payload.subject).toBe('New contract')
  })

  it('Mailgun: baseline returns zero; subsequent poll returns new events', async () => {
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      expect(String(input)).toContain('api.mailgun.net/v3/mg.example.com/events')
      return new Response(JSON.stringify({ items: [{ id: 'evt-3', event: 'delivered', recipient: 'user@example.com', message: { subject: 'Test' }, timestamp: 1700000030 }] }), { status: 200, headers: { 'content-type': 'application/json' } })
    }) as unknown as typeof fetch
    const ctx = makeCtx({ apiKey: 'mg-key', domain: 'mg.example.com' })
    const baseline = await EVENT_TRIGGER_PROVIDERS.mailgun!.poll(ctx, { domain: 'mg.example.com' }, null)
    expect(baseline.events).toEqual([])
    const result = await EVENT_TRIGGER_PROVIDERS.mailgun!.poll(ctx, { domain: 'mg.example.com' }, baseline.nextCursor)
    expect(result.events.length).toBe(1)
    expect(result.events[0].payload.event).toBe('delivered')
  })

  it('Postmark: baseline returns zero; subsequent poll returns new bounces', async () => {
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      expect(String(input)).toBe('https://api.postmarkapp.com/bounces?count=50&offset=0')
      return new Response(JSON.stringify({ Bounces: [{ ID: 103, Email: 'new@example.com', Subject: 'Test', Type: 'HardBounce', BouncedAt: '2024-01-01T00:00:03Z', DumpAvailable: false, Inactive: true, CanActivate: false }] }), { status: 200, headers: { 'content-type': 'application/json' } })
    }) as unknown as typeof fetch
    const ctx = makeCtx({ apiKey: 'pm-token' })
    const baseline = await EVENT_TRIGGER_PROVIDERS.postmark!.poll(ctx, {}, null)
    expect(baseline.events).toEqual([])
    const result = await EVENT_TRIGGER_PROVIDERS.postmark!.poll(ctx, {}, baseline.nextCursor)
    expect(result.events.length).toBe(1)
    expect(result.events[0].payload.email).toBe('new@example.com')
  })

  it('GitLab: baseline returns zero; subsequent poll returns new merge requests', async () => {
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      expect(unpinnedProviderUrl(input, init)).toContain('gitlab.com/api/v4/projects/42/merge_requests')
      return new Response(JSON.stringify([{ id: 203, iid: 3, title: 'New MR', state: 'opened', source_branch: 'feat-c', target_branch: 'main', author: { id: 1, username: 'alice' }, web_url: 'https://gitlab.com/p/-/merge_requests/3', created_at: '2024-01-01T00:00:03Z' }]), { status: 200, headers: { 'content-type': 'application/json' } })
    }) as unknown as typeof fetch
    const ctx = makeCtx({ accessToken: 'gl-token' })
    const baseline = await EVENT_TRIGGER_PROVIDERS.gitlab!.poll(ctx, { projectId: '42' }, null)
    expect(baseline.events).toEqual([])
    const result = await EVENT_TRIGGER_PROVIDERS.gitlab!.poll(ctx, { projectId: '42' }, baseline.nextCursor)
    expect(result.events.length).toBe(1)
    expect(result.events[0].payload.title).toBe('New MR')
  })

  it('Vercel: baseline returns zero; subsequent poll returns new deployments', async () => {
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      expect(String(input)).toContain('api.vercel.com/v6/deployments')
      return new Response(JSON.stringify({ deployments: [{ uid: 'dpl-3', url: 'app-xyz.vercel.app', state: 'READY', readyState: 'READY', target: 'production', createdAt: 1700000030000, ready: 1700000031000, projectId: 'p1' }] }), { status: 200, headers: { 'content-type': 'application/json' } })
    }) as unknown as typeof fetch
    const ctx = makeCtx({ accessToken: 'vercel-token' })
    const baseline = await EVENT_TRIGGER_PROVIDERS.vercel!.poll(ctx, { projectId: 'p1' }, null)
    expect(baseline.events).toEqual([])
    const result = await EVENT_TRIGGER_PROVIDERS.vercel!.poll(ctx, { projectId: 'p1' }, baseline.nextCursor)
    expect(result.events.length).toBe(1)
    expect(result.events[0].payload.state).toBe('READY')
  })

  it('Wise: baseline returns zero; subsequent poll returns new transfers', async () => {
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      expect(String(input)).toContain('api.wise.com/v1/transfers?profileId=999')
      return new Response(JSON.stringify([{ id: 303, status: 'outgoing_payment_sent', reference: 'INV-200', recipient: 501, sourceCurrency: 'USD', sourceValue: 200, targetCurrency: 'EUR', targetValue: 185, created: '2024-01-01T00:00:03Z' }]), { status: 200, headers: { 'content-type': 'application/json' } })
    }) as unknown as typeof fetch
    const ctx = makeCtx({ apiKey: 'wise-token', profile_id: '999' })
    const baseline = await EVENT_TRIGGER_PROVIDERS.wise!.poll(ctx, { profile_id: '999' }, null)
    expect(baseline.events).toEqual([])
    const result = await EVENT_TRIGGER_PROVIDERS.wise!.poll(ctx, { profile_id: '999' }, baseline.nextCursor)
    expect(result.events.length).toBe(1)
    expect(result.events[0].payload.status).toBe('outgoing_payment_sent')
  })

  it('Amplitude: baseline returns zero; subsequent poll returns new tracked events', async () => {
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      expect(String(input)).toContain('amplitude.com/api/2/useractivity')
      return new Response(JSON.stringify({ events: [{ event_type: 'signup_completed', user_id: 'u1', time: Math.floor(Date.now() / 1000), event_properties: { plan: 'pro' } }] }), { status: 200, headers: { 'content-type': 'application/json' } })
    }) as unknown as typeof fetch
    const ctx = makeCtx({ apiKey: 'amp-key', password: 'amp-secret' })
    const baseline = await EVENT_TRIGGER_PROVIDERS.amplitude!.poll(ctx, { eventType: 'signup_completed', userId: 'u1' }, null)
    expect(baseline.events).toEqual([])
    const result = await EVENT_TRIGGER_PROVIDERS.amplitude!.poll(ctx, { eventType: 'signup_completed', userId: 'u1' }, baseline.nextCursor)
    expect(result.events.length).toBe(1)
    expect(result.events[0].payload.eventType).toBe('signup_completed')
  })

  it('Miro: baseline returns zero; subsequent poll returns new boards', async () => {
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      expect(String(input)).toBe('https://api.miro.com/v2/boards?limit=50&offset=0')
      return new Response(JSON.stringify({ data: [{ id: 'b-3', name: 'New Board', description: '', viewLink: 'https://miro.com/b3', createdAt: '2024-01-01T00:00:03Z', modifiedAt: '2024-01-01T00:00:03Z', createdBy: 'u1', owner: { id: 'u1' } }] }), { status: 200, headers: { 'content-type': 'application/json' } })
    }) as unknown as typeof fetch
    const ctx = makeCtx({ accessToken: 'miro-token' })
    const baseline = await EVENT_TRIGGER_PROVIDERS.miro!.poll(ctx, {}, null)
    expect(baseline.events).toEqual([])
    const result = await EVENT_TRIGGER_PROVIDERS.miro!.poll(ctx, {}, baseline.nextCursor)
    expect(result.events.length).toBe(1)
    expect(result.events[0].payload.name).toBe('New Board')
  })

  it('GA4: baseline returns zero; subsequent poll returns new report rows', async () => {
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      expect(String(input)).toContain('analyticsdata.googleapis.com/v1beta/properties/123:runReport')
      return new Response(JSON.stringify({ rows: [{ dimensionValues: [{ value: '/pricing' }], metricValues: [{ value: '200' }] }], rowCount: 1 }), { status: 200, headers: { 'content-type': 'application/json' } })
    }) as unknown as typeof fetch
    const ctx = makeCtx({ accessToken: 'ga4-token' })
    const baseline = await EVENT_TRIGGER_PROVIDERS.google_analytics_4!.poll(ctx, { propertyId: '123', dimensions: [{ name: 'pagePath' }], metrics: [{ name: 'sessions' }] }, null)
    expect(baseline.events).toEqual([])
    const result = await EVENT_TRIGGER_PROVIDERS.google_analytics_4!.poll(ctx, { propertyId: '123', dimensions: [{ name: 'pagePath' }], metrics: [{ name: 'sessions' }] }, baseline.nextCursor)
    expect(result.events.length).toBe(1)
    expect((result.events[0].payload.dimensions as Record<string, string>).pagePath).toBe('/pricing')
  })

  it('Plaid: baseline returns zero; subsequent poll returns new transactions', async () => {
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      expect(String(input)).toBe('https://production.plaid.com/transactions/get')
      return new Response(JSON.stringify({ transactions: [{ transaction_id: 'tx-3', account_id: 'acc-1', amount: -25.99, date: '2024-01-03', name: 'Coffee', merchant_name: 'Blue Bottle', iso_currency_code: 'USD', category: ['Food and Drink'], pending: false }] }), { status: 200, headers: { 'content-type': 'application/json' } })
    }) as unknown as typeof fetch
    const ctx = makeCtx({ clientId: 'plaid-cid', clientSecret: 'plaid-csec' })
    const baseline = await EVENT_TRIGGER_PROVIDERS.plaid!.poll(ctx, { accessToken: 'access-prod-123' }, null)
    expect(baseline.events).toEqual([])
    const result = await EVENT_TRIGGER_PROVIDERS.plaid!.poll(ctx, { accessToken: 'access-prod-123' }, baseline.nextCursor)
    expect(result.events.length).toBe(1)
    expect(result.events[0].payload.name).toBe('Coffee')
  })

  it('Plaid: sandbox environment routes to sandbox.plaid.com', async () => {
    let fetchedUrl = ''
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      fetchedUrl = String(input)
      return new Response(JSON.stringify({ transactions: [] }), { status: 200, headers: { 'content-type': 'application/json' } })
    }) as unknown as typeof fetch
    const ctx = makeCtx({ clientId: 'plaid-cid', clientSecret: 'plaid-csec', environment: 'sandbox' })
    await EVENT_TRIGGER_PROVIDERS.plaid!.poll(ctx, { accessToken: 'access-sandbox-123' }, { lastId: '' })
    expect(fetchedUrl).toBe('https://sandbox.plaid.com/transactions/get')
  })
})
