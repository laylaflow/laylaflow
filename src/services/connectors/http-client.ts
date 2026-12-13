import { safeFetch } from '@/lib/safe-fetch'
import { assertSafeOutboundUrl } from '@/lib/url-safety'

/**
 * Authenticated provider requests must not follow redirects: custom auth
 * headers such as X-API-Key are not guaranteed to be stripped by every fetch
 * implementation when the redirect target changes origin. A bounded timeout
 * also protects connector calls that forget to pass the worker's abort signal.
 */
export async function fetchWithoutRedirects(input: RequestInfo | URL, init: RequestInit = {}): Promise<Response> {
  const timeoutSignal = AbortSignal.timeout(60_000)
  const signal = init.signal ? AbortSignal.any([init.signal, timeoutSignal]) : timeoutSignal
  const response = await fetch(input, { ...init, signal, redirect: 'manual' })
  if (response.status >= 300 && response.status < 400) {
    if (response.body) await response.body.cancel().catch(() => undefined)
    throw new Error('Provider redirects are blocked for authenticated requests')
  }
  return response
}

/**
 * Same contract as fetchWithoutRedirects, for a host the CUSTOMER chose (a self-hosted store
 * URL). The name is resolved once, every answer must be public, and the request goes to that
 * exact IP (safeFetch), so neither a private address nor DNS rebinding can aim the request at
 * an internal service. Only https is accepted.
 */
type PublicHostFetch = (url: string, init: RequestInit) => Promise<Response>
let publicHostFetch: PublicHostFetch = (url, init) => safeFetch(url, init, { allowHttp: false })

/**
 * Test seam: replace the DNS-pinned transport so tests never touch DNS. Pass null to restore
 * the real safeFetch. The URL-safety rules still apply in production; only the transport differs.
 */
export function setPublicHostFetchForTest(fn: PublicHostFetch | null): void {
  publicHostFetch = fn ?? ((url, init) => safeFetch(url, init, { allowHttp: false }))
}

export async function fetchToPublicHost(url: string, init: RequestInit = {}): Promise<Response> {
  // Validate independently of the transport so test adapters or future transport
  // substitutions cannot bypass the public-HTTPS destination policy.
  assertSafeOutboundUrl(url, { allowHttp: false })
  const timeoutSignal = AbortSignal.timeout(60_000)
  const signal = init.signal ? AbortSignal.any([init.signal, timeoutSignal]) : timeoutSignal
  const response = await publicHostFetch(url, { ...init, signal })
  if (response.status >= 300 && response.status < 400) {
    if (response.body) await response.body.cancel().catch(() => undefined)
    throw new Error('Provider redirects are blocked for authenticated requests')
  }
  return response
}
