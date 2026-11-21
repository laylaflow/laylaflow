// Shared HTTP status → EventTriggerPollError mapping for polling providers.
//
// The important subtlety: a 403 is NOT always "the credential is bad". Google
// and GitHub both answer rate limiting and quota exhaustion with 403, and the
// poller disables a trigger immediately on an auth failure. Mapping a busy
// provider to "auth" would permanently switch off a healthy trigger, so a 403
// that looks like throttling is a rate_limited (backoff) failure instead.

import { EventTriggerPollError } from '../types'

function looksThrottled(response: Response, body: unknown): boolean {
  if (response.headers.get('retry-after')) return true
  if (response.headers.get('x-ratelimit-remaining') === '0') return true
  const text = JSON.stringify(body ?? '').toLowerCase()
  return /rate.?limit|quota|resource_exhausted|too many requests|abuse/.test(text)
}

/**
 * Throw the right classified error for a non-success response; return when the
 * response is ok. `notFoundIsPermanent` is for single-resource endpoints where a
 * 404 means the configured repo/spreadsheet does not exist.
 */
export function throwForProviderStatus(
  provider: string,
  response: Response,
  body: unknown,
  options: { notFoundIsPermanent?: boolean } = {},
): void {
  const status = response.status
  if (response.ok) return
  if (status === 429 || ((status === 403) && looksThrottled(response, body))) {
    const retryAfter = response.headers.get('retry-after')
    const wait = retryAfter ? ` Retry after ${retryAfter}s.` : ''
    throw new EventTriggerPollError('rate_limited', `${provider} rate limited the poll (HTTP ${status}).${wait}`, status)
  }
  if (status === 401 || status === 403) {
    throw new EventTriggerPollError('auth', `${provider} rejected the credential (HTTP ${status})`, status)
  }
  if (status === 404 && options.notFoundIsPermanent) {
    throw new EventTriggerPollError('permanent', `${provider} could not find the configured resource (HTTP 404)`, 404)
  }
  if (status >= 500) {
    throw new EventTriggerPollError('server', `${provider} server error (HTTP ${status})`, status)
  }
  throw new EventTriggerPollError('permanent', `${provider} request failed (HTTP ${status})`, status)
}

/**
 * Keep an ordered provider page cursor-safe. Providers normalize their API
 * response to oldest-first before calling this helper. If the previous cursor
 * is still on the page, only later items are returned; this prevents the
 * previous exact-ID-only logic from replaying the page prefix on every poll.
 * A missing cursor means the provider's bounded page has moved beyond it, so
 * all returned items are newer than the stored watermark.
 */
export function selectEventsAfterCursor<T extends { id: string }>(
  ordered: T[],
  lastId: string,
  limit = 25,
): T[] {
  const cursorIndex = lastId ? ordered.findIndex(item => item.id === lastId) : -1
  const start = cursorIndex >= 0 ? cursorIndex + 1 : 0
  return ordered.slice(start, start + limit)
}


/**
 * Capture the newest record as the first poll's watermark. Wave 8 providers
 * must make one bounded read on their baseline poll; returning an empty
 * cursor without reading causes the next poll to replay the current page.
 *
 * The path selects the provider response array (use [] for a top-level array).
 * Numeric cursors use the greatest safe numeric id because those providers'
 * parsers order records by monotonically increasing ids.
 */
export function getBaselineCursorId(
  body: unknown,
  path: readonly string[],
  idField = 'id',
  numeric = false,
): string {
  let value: unknown = body
  for (const segment of path) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return ''
    value = (value as Record<string, unknown>)[segment]
  }
  if (!Array.isArray(value)) return ''
  const ids: string[] = []
  for (const item of value) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue
    const raw = (item as Record<string, unknown>)[idField]
    const id = typeof raw === 'string' ? raw : (typeof raw === 'number' ? String(raw) : '')
    if (id) ids.push(id)
  }
  if (!numeric) return ids[0] || ''
  let maxDigits = ''
  let maxId = ''
  for (const id of ids) {
    if (!/^\\d+$/.test(id)) continue
    const digits = id.replace(/^0+(?=\\d)/, '')
    if (digits.length > maxDigits.length || (digits.length === maxDigits.length && digits > maxDigits)) {
      maxDigits = digits
      maxId = id
    }
  }
  return maxId
}
