import { createHash } from 'node:crypto'
import logger from '@/lib/logger'
import { getClientIp, trustedProxyHops } from '@/lib/client-ip'

/**
 * Rate-limit subject for unauthenticated endpoints.
 *
 * getClientIp() answers 'unknown' when no client address can be trusted (TRUSTED_PROXY_HOPS=0,
 * or the forwarding headers are missing or not an IP). Keying a limiter on that literal string
 * puts EVERY such caller in one shared bucket, so one noisy client can use up the budget for all
 * of them (10 logins a minute in total, or 200 webhook deliveries from every provider combined).
 *
 * When the address is unknown the subject is therefore narrowed to the thing the request is
 * about (the account being signed in to, the webhook path, the form, the session token), hashed
 * so no email or token lands in a Redis key or a log. Callers whose address is unknown should
 * also apply UNRESOLVED_CLIENT_CEILING_PER_MIN across all such subjects, so rotating through
 * identifiers cannot make the limit unbounded.
 *
 * A resolved address is returned unchanged, so behaviour for the normal deployment is identical.
 */
export const UNRESOLVED_CLIENT_CEILING_PER_MIN = 300

export interface RateLimitSubject {
  /** Value to use in the limiter key. */
  key: string
  /** True when no client address could be trusted. */
  unresolved: boolean
}

let lastMisconfigWarning = 0

/**
 * In production, TRUSTED_PROXY_HOPS > 0 means a reverse proxy is expected to set the forwarding
 * headers. Seeing neither header at all means the proxy is missing, bypassed or stripping them:
 * every client then falls into the unresolved case. That is a deployment fault, so it is logged
 * loudly (at most once a minute) instead of degrading silently.
 */
function warnIfProxyMisconfigured(headers: { get(name: string): string | null }, hops: number): void {
  if (process.env.NODE_ENV !== 'production' || hops <= 0) return
  if (headers.get('x-forwarded-for') || headers.get('x-real-ip')) return
  const now = Date.now()
  if (now - lastMisconfigWarning < 60_000) return
  lastMisconfigWarning = now
  logger.error(
    { trustedProxyHops: hops },
    'TRUSTED_PROXY_HOPS is set but the request carries no X-Forwarded-For or X-Real-IP header: the reverse proxy is missing or stripping them, so per-client rate limits cannot tell callers apart. Fix the proxy, or set TRUSTED_PROXY_HOPS=0 if the app is exposed directly.',
  )
}

export function rateLimitSubject(
  headers: { get(name: string): string | null },
  identifier?: string | null,
  hops: number = trustedProxyHops(),
): RateLimitSubject {
  const ip = getClientIp(headers, hops)
  if (ip !== 'unknown') return { key: ip, unresolved: false }

  warnIfProxyMisconfigured(headers, hops)
  const normalized = (identifier ?? '').trim().toLowerCase()
  if (!normalized) return { key: 'unknown', unresolved: true }
  return { key: `unknown:${createHash('sha256').update(normalized).digest('hex').slice(0, 24)}`, unresolved: true }
}
