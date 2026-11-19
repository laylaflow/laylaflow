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
