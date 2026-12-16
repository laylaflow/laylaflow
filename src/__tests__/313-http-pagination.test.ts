import { claimingLedger } from './external-write-fixture'
import { readFileSync } from 'node:fs'
import { afterAll, beforeEach, describe, expect, it } from 'bun:test'
import { extractPageItems, getByPath, parseLinkNext, planNextPage, readPaginationConfig, validatePaginationConfig } from '@/lib/http-request-options'

describe('pagination settings', () => {
  it('defaults to off and clamps the page limit', () => {
    expect(readPaginationConfig(undefined).mode).toBe('off')
    expect(readPaginationConfig({ mode: 'bogus' }).mode).toBe('off')
    expect(readPaginationConfig({ mode: 'page', maxPages: 9999 }).maxPages).toBe(50)
    expect(readPaginationConfig({ mode: 'page' }).maxPages).toBe(10)
  })
  it('says what is missing', () => {
    expect(validatePaginationConfig(readPaginationConfig({ mode: 'next_url' }))).toHaveLength(1)
    expect(validatePaginationConfig(readPaginationConfig({ mode: 'cursor', cursorParam: 'cursor' }))).toHaveLength(1)
    expect(validatePaginationConfig(readPaginationConfig({ mode: 'cursor', cursorParam: 'c', cursorPath: 'next' }))).toEqual([])
    expect(validatePaginationConfig(readPaginationConfig({ mode: 'page' }))).toEqual([])
  })
})

describe('reading paths and links', () => {
  it('walks dotted and indexed paths, never prototypes', () => {
    const data = { data: { items: [{ id: 1 }] }, meta: { next: 'c2' } }
    expect(getByPath(data, 'meta.next')).toBe('c2')
    expect(getByPath(data, 'data.items[0].id')).toBe(1)
    expect(getByPath(data, '')).toBe(data)
    expect(getByPath(data, 'data.nope.deeper')).toBeUndefined()
    expect(getByPath(data, '__proto__.polluted')).toBeUndefined()
    expect(getByPath({}, 'constructor.name')).toBeUndefined()
  })
  it('finds rel=next in a Link header', () => {
    expect(parseLinkNext('<https://api.x.com/items?page=2>; rel="next", <https://api.x.com/items?page=9>; rel="last"')).toBe('https://api.x.com/items?page=2')
    expect(parseLinkNext('<https://api.x.com/a>; rel="prev"')).toBeNull()
    expect(parseLinkNext(undefined)).toBeNull()
  })
  it('requires a list in each response', () => {
    expect(extractPageItems([1, 2], '')).toEqual({ ok: true, items: [1, 2] })
    expect(extractPageItems({ results: [1] }, 'results')).toEqual({ ok: true, items: [1] })
    expect(extractPageItems({ results: 'x' }, 'results').ok).toBe(false)
    expect(extractPageItems({ a: 1 }, '').ok).toBe(false)
  })
})

describe('planning the next page', () => {
  const page = (data: unknown, itemCount: number, headers: Record<string, string> = {}) => ({ data, headers, itemCount })
  it('cursor: sends the next cursor and stops when it is empty', () => {
    const c = readPaginationConfig({ mode: 'cursor', cursorParam: 'cursor', cursorPath: 'meta.next' })
    expect(planNextPage(c, page({ meta: { next: 'abc' } }, 2), { pagesFetched: 1, received: 2 }, 'https://a.test/x')).toEqual({ query: { cursor: 'abc' } })
    expect(planNextPage(c, page({ meta: { next: '' } }, 2), { pagesFetched: 1, received: 2 }, 'https://a.test/x')).toBeNull()
  })
  it('page: counts up from the start page and stops on an empty page', () => {
    const c = readPaginationConfig({ mode: 'page', pageParam: 'p', startPage: 1 })
    expect(planNextPage(c, page([1], 1), { pagesFetched: 1, received: 1 }, 'u')).toEqual({ query: { p: '2' } })
    expect(planNextPage(c, page([], 0), { pagesFetched: 2, received: 1 }, 'u')).toBeNull()
  })
  it('offset: moves forward by what has been received', () => {
    const c = readPaginationConfig({ mode: 'offset' })
    expect(planNextPage(c, page([1, 2, 3], 3), { pagesFetched: 1, received: 3 }, 'u')).toEqual({ query: { offset: '3' } })
  })
  it('next_url and link_header: resolve relative addresses against the current one', () => {
    const n = readPaginationConfig({ mode: 'next_url', nextPath: 'next' })
    expect(planNextPage(n, page({ next: '/items?page=2' }, 1), { pagesFetched: 1, received: 1 }, 'https://a.test/items')).toEqual({ url: 'https://a.test/items?page=2' })
    const l = readPaginationConfig({ mode: 'link_header' })
    expect(planNextPage(l, page([], 1, { link: '<https://a.test/i?page=3>; rel="next"' }), { pagesFetched: 2, received: 2 }, 'https://a.test/i')).toEqual({ url: 'https://a.test/i?page=3' })
  })
})

const calls: string[] = []
let responder: (url: string) => { status?: number; body: unknown; headers?: Record<string, string> } = () => ({ body: [] })
// The page requests go through the real safeFetch. The address is an IP literal, so no name lookup happens and the only thing replaced is
// fetch itself, which is put back when this file ends so no other test file sees it.
const realFetch = globalThis.fetch
globalThis.fetch = (async (input: RequestInfo | URL) => {
  const url = String(input)
  calls.push(url)
  const r = responder(url)
  return new Response(JSON.stringify(r.body), { status: r.status ?? 200, headers: { 'content-type': 'application/json', ...(r.headers ?? {}) } })
}) as typeof fetch
afterAll(() => { globalThis.fetch = realFetch })

async function run(data: Record<string, unknown>, executionId: string | null = 'exec-1') {
  const { createHttpRequestExecutor } = await import('@/services/node-executors/http')
  return createHttpRequestExecutor({ ledger: claimingLedger }).execute({
    node: { id: 'http', type: 'http_request', position: { x: 0, y: 0 }, data: { url: 'https://93.184.216.34/items', method: 'GET', ...data } },
    context: {}, executionId: executionId ?? undefined, nodeExecutionId: executionId ? 'node-exec-1' : undefined, projectId: 'p', orgId: 'o', signal: new AbortController().signal,
  } as never) as Promise<{ output: Record<string, unknown>; error?: { code: string } }>
}

describe('paged HTTP requests', () => {
  beforeEach(() => { calls.length = 0 })
  it('follows a cursor through every page and joins the lists', async () => {
    responder = url => {
      const cursor = new URL(url).searchParams.get('cursor')
      if (!cursor) return { body: { items: [1, 2], next: 'c2' } }
      if (cursor === 'c2') return { body: { items: [3], next: 'c3' } }
      return { body: { items: [4], next: null } }
    }
    const r = await run({ query: { limit: '2' }, pagination: { mode: 'cursor', itemsPath: 'items', cursorParam: 'cursor', cursorPath: 'next' } })
    expect(r.error).toBeUndefined()
    expect(r.output.data).toEqual([1, 2, 3, 4])
    expect(r.output.pages).toBe(3)
    expect(r.output.truncated).toBe(false)
    expect(calls.every(u => new URL(u).searchParams.get('limit') === '2')).toBe(true)
  })
  it('stops at the page limit and says so', async () => {
    responder = () => ({ body: [1] })
    const r = await run({ pagination: { mode: 'page', maxPages: 3 } })
    expect(r.output.pages).toBe(3)
    expect(r.output.truncated).toBe(true)
    expect(calls).toHaveLength(3)
  })
  it('stops when a server keeps pointing at the same address', async () => {
    responder = () => ({ body: { items: [1], next: 'https://93.184.216.34/items' } })
    const r = await run({ pagination: { mode: 'next_url', itemsPath: 'items', nextPath: 'next' } })
    expect(r.output.pages).toBe(1)
  })
  it('never pages a write', async () => {
    responder = () => ({ body: { ok: true } })
    await run({ method: 'POST', body: '{}', pagination: { mode: 'page' } })
    expect(calls).toHaveLength(1)
  })
  it('reports a page that has no list instead of guessing', async () => {
    responder = () => ({ body: { oops: true } })
    const r = await run({ pagination: { mode: 'page', itemsPath: 'items' } })
    expect(r.error?.code).toBe('PAGINATION_ITEMS_NOT_FOUND')
  })
})

describe('editor wiring', () => {
  it('has a pagination section on the HTTP step and points secrets at custom connectors', () => {
    const panel = readFileSync(`${import.meta.dir}/../components/canvas/property-panel.tsx`, 'utf8')
    expect(panel).toContain('http-pagination-mode')
    expect(panel).toContain('custom connector')
  })
})
