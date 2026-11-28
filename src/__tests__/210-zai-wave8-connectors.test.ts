import { afterEach, describe, expect, it } from 'bun:test'
import type { ConnectorContext, ConnectorDefinition, ConnectorResponse } from '@/services/connectors/types'
import attentive from '@/services/connectors/attentive'
import front from '@/services/connectors/front'
import podium from '@/services/connectors/podium'
import notionDatabases from '@/services/connectors/notion-databases'
import hubspotDeals from '@/services/connectors/hubspot-deals'
import split from '@/services/connectors/split'
import linearProjects from '@/services/connectors/linear-projects'
import mondayUpdates from '@/services/connectors/monday-updates'
import freshdeskTickets from '@/services/connectors/freshdesk-tickets'
import posthog from '@/services/connectors/posthog'

type TestOperation = {
  execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse>
}

function operation(connector: ConnectorDefinition, name: string): TestOperation {
  const found = (connector.operations as Record<string, unknown>)[name]
  if (!found || typeof found !== 'object' || typeof (found as Record<string, unknown>).execute !== 'function') {
    throw new Error(`Missing connector operation: ${connector.key}.${name}`)
  }
  return found as TestOperation
}

function context(auth: Record<string, unknown>): ConnectorContext {
  return { auth } as unknown as ConnectorContext
}

const originalFetch = globalThis.fetch
afterEach(() => {
  globalThis.fetch = originalFetch
})

function mockJsonFetch(
  handler: (url: string, init?: RequestInit) => { status?: number; body?: unknown },
): { requests: Array<{ url: string; init?: RequestInit }> } {
  const requests: Array<{ url: string; init?: RequestInit }> = []
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = input instanceof Request ? input.url : String(input)
    requests.push({ url, init })
    const result = handler(url, init)
    return new Response(result.body === undefined ? null : JSON.stringify(result.body), {
      status: result.status ?? 200,
      headers: { 'content-type': 'application/json' },
    })
  }) as unknown as typeof fetch
  return { requests }
}

describe('Z.ai Wave 8 connector corrections', () => {
  it('Attentive sends custom events to the documented endpoint with user identifiers', async () => {
    const mock = mockJsonFetch(() => ({ status: 202, body: { accepted: true } }))
    const result = await operation(attentive, 'send_event').execute(
      context({ apiKey: 'attentive-key' }),
      { type: 'checkout_completed', phone: '+14155550123', properties: { order_id: 'o-1' } },
    )
    expect(result.error).toBeUndefined()
    expect(mock.requests[0].url).toBe('https://api.attentivemobile.com/v1/events/custom')
    const body = JSON.parse(String(mock.requests[0].init?.body)) as Record<string, unknown>
    expect(body.type).toBe('checkout_completed')
    expect((body.user as Record<string, unknown>).phone).toBe('+14155550123')
  })

  it('Front refuses unsupported handle mutation through contact PATCH', async () => {
    let fetched = false
    globalThis.fetch = (async () => {
      fetched = true
      return new Response('{}', { status: 200 })
    }) as unknown as typeof fetch
    const result = await operation(front, 'update_contact').execute(
      context({ apiKey: 'front-key' }),
      { contact_id: 'contact-1', handles: [] },
    )
    expect(result.error).toContain('Add Contact Handle')
    expect(fetched).toBe(false)
  })

  it('Podium uses v4 OAuth message endpoint and API version header', async () => {
    const mock = mockJsonFetch(() => ({ status: 201, body: { uid: 'message-1' } }))
    const result = await operation(podium, 'send_message').execute(
      context({ accessToken: 'podium-oauth-token' }),
      { location_uid: 'location-1', channel_type: 'email', channel_identifier: 'person@example.com', body: 'Hello' },
    )
    expect(result.error).toBeUndefined()
    expect(mock.requests[0].url).toBe('https://api.podium.com/v4/messages')
    const headers = new Headers(mock.requests[0].init?.headers)
    expect(headers.get('podium-version')).toBe('2021.4.1')
    expect(headers.get('authorization')).toBe('Bearer podium-oauth-token')
  })

  it('Notion resolves legacy database ids to a data source and queries the v2026 endpoint', async () => {
    const mock = mockJsonFetch((url) => {
      if (url.endsWith('/databases/database-1')) return { body: { id: 'database-1', data_sources: [{ id: 'source-1' }] } }
      return { body: { results: [{ id: 'page-1' }], has_more: false, next_cursor: null } }
    })
    const result = await operation(notionDatabases, 'query_database').execute(
      context({ accessToken: 'notion-token' }),
      { database_id: 'database-1' },
    )
    expect(result.error).toBeUndefined()
    expect(mock.requests.map(request => request.url)).toEqual([
      'https://api.notion.com/v1/databases/database-1',
      'https://api.notion.com/v1/data_sources/source-1/query',
    ])
    const queryHeaders = new Headers(mock.requests[1].init?.headers)
    expect(queryHeaders.get('Notion-Version')).toBe('2026-03-11')
  })

  it('HubSpot never puts credentials in hapikey query parameters', async () => {
    const mock = mockJsonFetch(() => ({ body: { results: [] } }))
    const token = 'pat-na1-private-app-token'
    const result = await operation(hubspotDeals, 'list_deals').execute(context({ apiKey: token }), {})
    expect(result.error).toBeUndefined()
    const url = new URL(mock.requests[0].url)
    expect(url.searchParams.has('hapikey')).toBe(false)
    expect(new Headers(mock.requests[0].init?.headers).get('authorization')).toBe(`Bearer ${token}`)
  })

  it('Split uses Admin API v2 paths and submits kill requests through change requests', async () => {
    const mock = mockJsonFetch(() => ({ status: 201, body: { id: 'change-1', status: 'PENDING' } }))
    const result = await operation(split, 'kill_split').execute(
      context({ apiKey: 'split-admin-key' }),
      { workspace_id: 'workspace-1', name: 'new-checkout', environment_id: 'production', comment: 'Rollback requested' },
    )
    expect(result.error).toBeUndefined()
    expect(mock.requests[0].url).toBe('https://api.split.io/internal/api/v2/changeRequests/ws/workspace-1/environments/production')
    const body = JSON.parse(String(mock.requests[0].init?.body)) as Record<string, unknown>
    expect(body.operationType).toBe('KILL')
    expect((body.split as Record<string, unknown>).name).toBe('new-checkout')
  })

  it('Linear sends team filters as GraphQL variables rather than interpolated query text', async () => {
    const mock = mockJsonFetch(() => ({ body: { data: { projects: { nodes: [] } } } }))
    const injected = 'team-id") { viewer { id } } #'
    const result = await operation(linearProjects, 'list_projects').execute(
      context({ apiKey: 'linear-api-key' }),
      { team_id: injected },
    )
    expect(result.error).toBeUndefined()
    const body = JSON.parse(String(mock.requests[0].init?.body)) as { query: string; variables: Record<string, unknown> }
    expect(body.query).not.toContain(injected)
    expect(body.variables.teamId).toBe(injected)
  })

  it('Monday uses the pinned API version and valid notification target enum values', async () => {
    const mock = mockJsonFetch(() => ({ body: { data: { create_notification: { text: 'Sent' } } } }))
    const result = await operation(mondayUpdates, 'create_notification').execute(
      context({ apiKey: 'monday-api-token' }),
      { user_id: '123', target_id: '456', target_type: 'item', text: 'Please review' },
    )
    expect(result.error).toBeUndefined()
    const headers = new Headers(mock.requests[0].init?.headers)
    expect(headers.get('API-Version')).toBe('2026-10')
    const body = JSON.parse(String(mock.requests[0].init?.body)) as { query: string; variables: Record<string, unknown> }
    expect(body.variables.targetType).toBe('Project')
    expect(body.query).toContain('{ text }')
  })

  it('Freshdesk builds supported filter DSL instead of unsupported status query params', async () => {
    const mock = mockJsonFetch(() => ({ body: [] }))
    const result = await operation(freshdeskTickets, 'list_tickets').execute(
      context({ apiKey: 'freshdesk-api-key', subdomain: 'acme' }),
      { status: 2, priority: 3 },
    )
    expect(result.error).toBeUndefined()
    const url = new URL(mock.requests[0].url)
    expect(url.hostname).toBe('acme.freshdesk.com')
    expect(url.pathname).toBe('/api/v2/search/tickets')
    expect(url.searchParams.get('query')).toBe('"status:2 AND priority:3"')
    expect(url.searchParams.has('status')).toBe(false)
    expect(url.searchParams.has('priority')).toBe(false)
  })

  it('PostHog preserves capture_event and routes ingestion through the selected region', async () => {
    const mock = mockJsonFetch(() => ({ body: { status: 'ok' } }))
    const result = await operation(posthog, 'capture_event').execute(
      context({ apiKey: 'posthog-personal-key', host: 'https://eu.posthog.com' }),
      { project_token: 'phc-project-token', event: 'signup', distinct_id: 'user-1' },
    )
    expect(result.error).toBeUndefined()
    expect(mock.requests[0].url).toBe('https://eu.i.posthog.com/i/v0/e/')
    const body = JSON.parse(String(mock.requests[0].init?.body)) as Record<string, unknown>
    expect(body.api_key).toBe('phc-project-token')
    for (const name of ['run_query', 'get_insight', 'list_insights']) {
      expect((posthog.operations as Record<string, unknown>)[name]).toBeDefined()
    }
  })
})
