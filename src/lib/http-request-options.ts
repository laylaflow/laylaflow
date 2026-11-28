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

