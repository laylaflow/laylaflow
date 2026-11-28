import { afterEach, describe, expect, it } from 'bun:test'
import posthogConnector from '@/services/connectors/posthog'
import notionConnector from '@/services/connectors/notion'
import notionDatabasesConnector from '@/services/connectors/notion-databases'
import type { ConnectorContext } from '@/services/connectors/types'

const originalFetch = globalThis.fetch
const ctx = (auth: Record<string, unknown> = {}): ConnectorContext => ({
  auth: { type: 'api_key', ...auth } as ConnectorContext['auth'],
  env: {},
})

afterEach(() => {
  globalThis.fetch = originalFetch
})

describe('PostHog region and ingestion regressions', () => {
  it('sends EU capture events to the project-token ingestion host and legacy capture path', async () => {
    let requestedUrl = ''
    let requestBody: Record<string, unknown> = {}
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      requestedUrl = String(input)
      requestBody = JSON.parse(String(init?.body))
      return new Response('1', { status: 200, headers: { 'content-type': 'text/plain' } })
    }) as unknown as typeof fetch

    const result = await posthogConnector.operations.capture_event.execute(
      ctx({ host: 'https://eu.posthog.com', project_token: 'phc_project_token' }),
      { event: 'order_completed', distinct_id: 'user-1', properties: { order_id: 'order-1' } },
    )

    expect(result.error).toBeUndefined()
    expect(requestedUrl).toBe('https://eu.i.posthog.com/i/v0/e/')
    expect(requestBody).toMatchObject({
      api_key: 'phc_project_token',
      event: 'order_completed',
      distinct_id: 'user-1',
      properties: { order_id: 'order-1' },
    })
  })

  it('requires a personal API key for HogQL and insight reads', async () => {
    let called = false
    globalThis.fetch = (async () => {
      called = true
      return new Response('{}', { status: 200 })
    }) as unknown as typeof fetch

    const query = await posthogConnector.operations.run_query.execute(ctx(), { project_id: '42', query: 'select 1' })
    const insight = await posthogConnector.operations.get_insight.execute(ctx(), { project_id: '42', insight_id: 'insight-1' })

    expect(query.error).toMatch(/personal API key/)
    expect(insight.error).toMatch(/personal API key/)
    expect(called).toBe(false)
  })

  it('rejects invalid feature-flag rollout percentages and non-object filters', async () => {
    let called = false
    globalThis.fetch = (async () => {
      called = true
      return new Response('{}', { status: 200 })
    }) as unknown as typeof fetch

    const invalidRollout = await posthogConnector.operations.create_feature_flag.execute(
      ctx({ apiKey: 'posthog-personal-key', project_id: '42' }),
      { key: 'new-checkout', rollout_percentage: 'not-a-number' },
    )
    const invalidFilters = await posthogConnector.operations.create_feature_flag.execute(
      ctx({ apiKey: 'posthog-personal-key', project_id: '42' }),
      { key: 'new-checkout', filters: [] },
    )

    expect(invalidRollout.error).toMatch(/between 0 and 100/)
    expect(invalidFilters.error).toMatch(/filters must be a JSON object/)
    expect(called).toBe(false)
  })
})

describe('Notion data-source and trash API regressions', () => {
  it('queries a data source directly without first resolving a database', async () => {
    let calls = 0
    let requestedUrl = ''
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      calls += 1
      requestedUrl = String(input)
      return new Response(JSON.stringify({ results: [], has_more: false, next_cursor: null }), { status: 200 })
    }) as unknown as typeof fetch

    const result = await notionDatabasesConnector.operations.query_database.execute(
      ctx({ apiKey: 'notion-token' }),
      { data_source_id: 'data-source-1', page_size: 25 },
    )

    expect(result.error).toBeUndefined()
    expect(calls).toBe(1)
    expect(requestedUrl).toContain('/v1/data_sources/data-source-1/query')
  })

  it('resolves a single data source when creating a page under a database', async () => {
    const calls: Array<{ url: string; method: string; body?: Record<string, unknown> }> = []
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      const method = String(init?.method || 'GET')
      const body = init?.body ? JSON.parse(String(init.body)) : undefined
      calls.push({ url, method, body })
      if (url.endsWith('/databases/database-1')) {
        return new Response(JSON.stringify({ id: 'database-1', data_sources: [{ id: 'data-source-1' }] }), { status: 200 })
      }
      return new Response(JSON.stringify({ id: 'page-1', url: 'https://notion.so/page-1', in_trash: false }), { status: 200 })
    }) as unknown as typeof fetch

    const result = await notionDatabasesConnector.operations.create_page.execute(
      ctx({ apiKey: 'notion-token' }),
      { parent_id: 'database-1', parent_type: 'database_id', properties: { Name: { title: [{ text: { content: 'Test' } }] } } },
    )

    expect(result.error).toBeUndefined()
    expect(calls).toHaveLength(2)
    expect(calls[1].url).toBe('https://api.notion.com/v1/pages')
    expect(calls[1].body?.parent).toEqual({ data_source_id: 'data-source-1' })
  })

  it('maps the Notion in_trash response field to the connector archived output', async () => {
    globalThis.fetch = (async () => new Response(JSON.stringify({
      id: 'page-1',
      url: 'https://notion.so/page-1',
      in_trash: true,
    }), { status: 200 })) as unknown as typeof fetch

    const updated = await notionDatabasesConnector.operations.update_page.execute(
      ctx({ apiKey: 'notion-token' }),
      { page_id: 'page-1', in_trash: true },
    )
    const archived = await notionDatabasesConnector.operations.archive_page.execute(
      ctx({ apiKey: 'notion-token' }),
      { page_id: 'page-1', in_trash: true },
    )

    expect(updated.data).toMatchObject({ archived: true })
    expect(archived.data).toMatchObject({ archived: true })
  })

  it('rejects array-shaped page properties before writing', async () => {
    let called = false
    globalThis.fetch = (async () => {
      called = true
      return new Response('{}', { status: 200 })
    }) as unknown as typeof fetch

    const core = await notionConnector.operations.update_page.execute(
      ctx({ apiKey: 'notion-token' }),
      { page_id: 'page-1', properties: [] },
    )
    const databases = await notionDatabasesConnector.operations.update_page.execute(
      ctx({ apiKey: 'notion-token' }),
      { page_id: 'page-1', properties: [] },
    )

    expect(core.error).toMatch(/properties must be a JSON object/)
    expect(databases.error).toMatch(/properties must be a JSON object/)
    expect(called).toBe(false)
  })
})
