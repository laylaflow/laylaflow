/**
 * Pure helpers for the HTTP Request step's query parameters, body types and response format.
 * No network, no secrets: everything here is unit-testable and shared by the runner and the editor.
 */
export const HTTP_BODY_TYPES = ['json', 'form', 'text'] as const
export type HttpBodyType = typeof HTTP_BODY_TYPES[number]
export const HTTP_RESPONSE_FORMATS = ['auto', 'json', 'text'] as const
export type HttpResponseFormat = typeof HTTP_RESPONSE_FORMATS[number]

export const MAX_QUERY_PARAMS = 50
const MAX_URL_LENGTH = 8192

export function readBodyType(value: unknown): HttpBodyType {
  return (HTTP_BODY_TYPES as readonly string[]).includes(String(value)) ? (value as HttpBodyType) : 'json'
}
export function readResponseFormat(value: unknown): HttpResponseFormat {
  return (HTTP_RESPONSE_FORMATS as readonly string[]).includes(String(value)) ? (value as HttpResponseFormat) : 'auto'
}

export type QueryResult = { ok: true; url: string } | { ok: false; message: string }

/** Add `query` (an object of simple values) to the URL's query string. Existing parameters in the URL are kept. */
export function applyQueryParams(rawUrl: string, query: unknown): QueryResult {
  if (query === undefined || query === null || (typeof query === 'object' && Object.keys(query as object).length === 0)) return { ok: true, url: rawUrl }
  if (typeof query !== 'object' || Array.isArray(query)) return { ok: false, message: 'Query parameters must be a list of name and value pairs' }
  const entries = Object.entries(query as Record<string, unknown>).filter(([name]) => name.trim() !== '')
  if (entries.length > MAX_QUERY_PARAMS) return { ok: false, message: `Too many query parameters (${MAX_QUERY_PARAMS} maximum)` }
  let url: URL
  try { url = new URL(rawUrl) } catch { return { ok: false, message: 'The URL is not valid, so query parameters cannot be added' } }
  for (const [name, value] of entries) {
    if (value === undefined || value === null) continue
    if (typeof value === 'object') return { ok: false, message: `Query parameter "${name}" must be text, a number or true/false` }
    url.searchParams.append(name.trim(), String(value))
  }
  const result = url.toString()
  return result.length > MAX_URL_LENGTH ? { ok: false, message: 'The URL with its query parameters is too long' } : { ok: true, url: result }
}

export type BodyResult = { ok: true; body: string | undefined; contentType?: string } | { ok: false; message: string }

/** Turn the Body field into what is sent. `json` keeps the long-standing behaviour: strings go as written, objects as JSON. */
export function encodeRequestBody(body: unknown, bodyType: HttpBodyType): BodyResult {
  if (body === undefined || body === null || body === '') return { ok: true, body: undefined }
  if (bodyType === 'json') {
    return typeof body === 'string' ? { ok: true, body } : { ok: true, body: JSON.stringify(body), contentType: 'application/json' }
  }
  if (bodyType === 'text') {
    return { ok: true, body: typeof body === 'string' ? body : JSON.stringify(body), contentType: 'text/plain; charset=utf-8' }
  }
  // form: an object, or a JSON object written as text, becomes name=value&name=value
  let source: unknown = body
  if (typeof body === 'string') {
    try { source = JSON.parse(body) } catch { return { ok: false, message: 'Form body must be an object such as {"name": "value"}' } }
  }
  if (!source || typeof source !== 'object' || Array.isArray(source)) return { ok: false, message: 'Form body must be an object such as {"name": "value"}' }
  const params = new URLSearchParams()
  for (const [name, value] of Object.entries(source as Record<string, unknown>)) {
    if (value === undefined || value === null) continue
    if (typeof value === 'object') return { ok: false, message: `Form field "${name}" must be text, a number or true/false` }
    params.append(name, String(value))
  }
  return { ok: true, body: params.toString(), contentType: 'application/x-www-form-urlencoded' }
}

export type ResponseResult = { ok: true; data: unknown } | { ok: false; message: string }

/** `auto` returns JSON when the response is JSON and text otherwise (the long-standing behaviour). */
export function shapeResponse(text: string, format: HttpResponseFormat): ResponseResult {
  if (format === 'text') return { ok: true, data: text }
  try { return { ok: true, data: JSON.parse(text) } } catch {
    return format === 'json' ? { ok: false, message: 'The response was not valid JSON' } : { ok: true, data: text }
  }
}

/** Rows for the name/value editor from a stored object. */
export function pairsFromObject(value: unknown): Array<[string, string]> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return []
  return Object.entries(value as Record<string, unknown>).map(([name, item]) => [name, item === undefined || item === null ? '' : String(item)])
}

/** The stored object from editor rows: rows with an empty name are dropped. */
export function objectFromPairs(pairs: Array<[string, string]>): Record<string, string> {
  const out: Record<string, string> = {}
  for (const [name, value] of pairs) if (name.trim()) out[name.trim()] = value
  return out
}


// ── Pagination (GET requests only) ───────────────────────────────────────────

export const PAGINATION_MODES = ['off', 'link_header', 'next_url', 'cursor', 'page', 'offset'] as const
export type PaginationMode = typeof PAGINATION_MODES[number]

export const PAGINATION_LIMITS = { defaultPages: 10, maxPages: 50, maxItems: 10_000, pathMax: 200, paramMax: 60 } as const

export interface PaginationConfig {
  mode: PaginationMode
  /** Where the list is in each response, e.g. `data.items`. Empty means the response itself is the list. */
  itemsPath: string
  /** next_url: where the next page's full address is in the response, e.g. `paging.next`. */
  nextPath: string
  /** cursor: the query parameter to send, and where the next cursor is in the response. */
  cursorParam: string
  cursorPath: string
  /** page: the query parameter to count pages with, and the first page number. */
  pageParam: string
  startPage: number
  /** offset: the query parameter to move forward by the number of items already received. */
  offsetParam: string
  maxPages: number
}

function text(value: unknown, max: number): string {
  return typeof value === 'string' ? value.trim().slice(0, max) : ''
}

export function readPaginationConfig(value: unknown): PaginationConfig {
  const raw = value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {}
  const mode = (PAGINATION_MODES as readonly string[]).includes(String(raw.mode)) ? raw.mode as PaginationMode : 'off'
  const pages = Number(raw.maxPages)
  const start = Number(raw.startPage)
  return {
    mode,
    itemsPath: text(raw.itemsPath, PAGINATION_LIMITS.pathMax),
    nextPath: text(raw.nextPath, PAGINATION_LIMITS.pathMax),
    cursorParam: text(raw.cursorParam, PAGINATION_LIMITS.paramMax),
    cursorPath: text(raw.cursorPath, PAGINATION_LIMITS.pathMax),
    pageParam: text(raw.pageParam, PAGINATION_LIMITS.paramMax) || 'page',
    startPage: Number.isSafeInteger(start) && start >= 0 && start <= 1_000_000 ? start : 1,
    offsetParam: text(raw.offsetParam, PAGINATION_LIMITS.paramMax) || 'offset',
    maxPages: Number.isSafeInteger(pages) && pages >= 1 ? Math.min(pages, PAGINATION_LIMITS.maxPages) : PAGINATION_LIMITS.defaultPages,
  }
}

/** Problems with the pagination settings, in plain words. Empty means fine. */
export function validatePaginationConfig(config: PaginationConfig): string[] {
  const problems: string[] = []
  if (config.mode === 'off') return problems
  if (config.mode === 'next_url' && !config.nextPath) problems.push('Say where the next page address is in the response, for example paging.next')
  if (config.mode === 'cursor') {
    if (!config.cursorParam) problems.push('Say which query parameter carries the cursor, for example cursor')
    if (!config.cursorPath) problems.push('Say where the next cursor is in the response, for example meta.next_cursor')
  }
  if (config.mode !== 'link_header' && config.mode !== 'next_url' && config.mode !== 'cursor' && config.mode !== 'page' && config.mode !== 'offset') problems.push('Unknown pagination mode')
  return problems
}

const BLOCKED_PATH_PARTS = new Set(['__proto__', 'constructor', 'prototype'])

/** Read `a.b[0].c` out of a value. Returns undefined for anything missing; never walks prototypes. */
export function getByPath(value: unknown, path: string): unknown {
  if (!path.trim()) return value
  let current: unknown = value
  for (const part of path.trim().replace(/\[(\d+)\]/g, '.$1').split('.').filter(Boolean)) {
    if (BLOCKED_PATH_PARTS.has(part) || current === null || typeof current !== 'object') return undefined
    if (!Object.prototype.hasOwnProperty.call(current, part)) return undefined
    current = (current as Record<string, unknown>)[part]
  }
  return current
}

/** The `rel="next"` address from a Link header (RFC 8288), or null. */
export function parseLinkNext(header: string | null | undefined): string | null {
  if (!header) return null
  for (const part of header.split(/,\s*(?=<)/)) {
    const match = part.match(/^\s*<([^>]+)>\s*;(.*)$/)
    if (match && /;?\s*rel\s*=\s*"?([^";,]*\s)?next(\s[^";,]*)?"?/i.test(match[2])) return match[1]
  }
  return null
}

export type NextPage = { url?: string; query?: Record<string, string> } | null

/**
 * Work out the next request from the page just received, or null when there are no more pages.
 * `pageNumber` is the page just fetched (0-based count of pages so far), `received` the items
 * collected so far including this page.
 */
export function planNextPage(
  config: PaginationConfig,
  page: { data: unknown; headers: Record<string, string>; itemCount: number },
  state: { pagesFetched: number; received: number },
  currentUrl: string,
): NextPage {
  switch (config.mode) {
    case 'link_header': {
      const next = parseLinkNext(page.headers['link'] ?? page.headers['Link'])
      return next ? { url: absoluteUrl(next, currentUrl) } : null
    }
    case 'next_url': {
      const next = getByPath(page.data, config.nextPath)
      return typeof next === 'string' && next.trim() ? { url: absoluteUrl(next.trim(), currentUrl) } : null
    }
    case 'cursor': {
      const cursor = getByPath(page.data, config.cursorPath)
      const value = typeof cursor === 'string' ? cursor.trim() : typeof cursor === 'number' ? String(cursor) : ''
      return value ? { query: { [config.cursorParam]: value } } : null
    }
    case 'page':
      return page.itemCount > 0 ? { query: { [config.pageParam]: String(config.startPage + state.pagesFetched) } } : null
    case 'offset':
      return page.itemCount > 0 ? { query: { [config.offsetParam]: String(state.received) } } : null
    default:
      return null
  }
}

function absoluteUrl(next: string, current: string): string {
  try { return new URL(next, current).toString() } catch { return next }
}

/** The list inside one response. A missing or non-list value is an error the step reports, not an empty page. */
export function extractPageItems(data: unknown, itemsPath: string): { ok: true; items: unknown[] } | { ok: false; message: string } {
  const found = getByPath(data, itemsPath)
  if (Array.isArray(found)) return { ok: true, items: found }
  return { ok: false, message: itemsPath ? `No list was found at "${itemsPath}" in the response` : 'The response is not a list. Say where the list is in the response (for example data.items)' }
}
