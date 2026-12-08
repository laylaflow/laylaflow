import { afterEach, describe, expect, it } from 'bun:test'
import notionConnector from '@/services/connectors/notion'

const originalFetch = globalThis.fetch
afterEach(() => { globalThis.fetch = originalFetch })
const ctx = { auth: { type: 'api_key' as const, apiKey: 'secret_test' }, env: {} }

function stubNotion(payload: unknown = { id: 'page-1', url: 'https://notion.so/page-1', properties: {} }) {
  const calls: Array<{ url: string; init?: RequestInit }> = []
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    calls.push({ url: String(input), init })
    return new Response(JSON.stringify(payload), { status: 200, headers: { 'Content-Type': 'application/json' } })
  }) as unknown as typeof fetch
  return calls
}

describe('Notion create_page parent modes', () => {
  it('creates a page child using the backward-compatible page_id parent', async () => {
    const calls = stubNotion()
    const result = await notionConnector.operations.create_page.execute(ctx, { parent_id: 'parent/page', title: 'Notes' })
    const body = JSON.parse(String(calls[0]?.init?.body))
    expect(body.parent).toEqual({ page_id: 'parent/page' })
    expect(body.properties.title.title[0].text.content).toBe('Notes')
    expect(result.error).toBeUndefined()
  })

  it('creates a data-source row with the selected title property and supplied schema fields', async () => {
    const calls = stubNotion()
    await notionConnector.operations.create_page.execute(ctx, {
      parent_id: 'source-123', parent_type: 'data_source_id', title_property: 'Name',
      properties: { Name: { title: [{ text: { content: 'Deal' } }] }, Status: { select: { name: 'Open' } } },
    })
    const body = JSON.parse(String(calls[0]?.init?.body))
    expect(body.parent).toEqual({ data_source_id: 'source-123' })
    expect(body.properties).toEqual({ Name: { title: [{ text: { content: 'Deal' } }] }, Status: { select: { name: 'Open' } } })
  })

  it('rejects unsupported parent types and malformed properties before network calls', async () => {
    let called = false
    globalThis.fetch = (async () => { called = true; return new Response('{}') }) as unknown as typeof fetch
    const badParent = await notionConnector.operations.create_page.execute(ctx, { parent_id: 'parent', parent_type: 'database_id', title: 'Bad' })
    const badProperties = await notionConnector.operations.create_page.execute(ctx, { parent_id: 'parent', properties: [], title: 'Bad' })
    expect(badParent.error).toBe('parent_type must be page_id or data_source_id')
    expect(badProperties.error).toBe('properties must be a JSON object when provided')
    expect(called).toBe(false)
  })
})

describe('Notion append_blocks contracts', () => {
  it('encodes the block id as a path segment', async () => {
    const calls = stubNotion({ results: [{ id: 'block-1' }] })
    await notionConnector.operations.append_blocks.execute(ctx, { page_id: 'block/id', children: [{ object: 'block' }] })
    expect(calls[0]?.url).toBe('https://api.notion.com/v1/blocks/block%2Fid/children')
  })

  it('rejects empty and over-limit children arrays before calling Notion', async () => {
    let called = false
    globalThis.fetch = (async () => { called = true; return new Response('{}') }) as unknown as typeof fetch
    const empty = await notionConnector.operations.append_blocks.execute(ctx, { page_id: 'page-1', children: [] })
    const tooMany = await notionConnector.operations.append_blocks.execute(ctx, { page_id: 'page-1', children: Array.from({ length: 101 }, () => ({})) })
    expect(empty.error).toBe('page_id and a children array containing 1 to 100 blocks are required')
    expect(tooMany.error).toBe('page_id and a children array containing 1 to 100 blocks are required')
    expect(called).toBe(false)
  })
})
