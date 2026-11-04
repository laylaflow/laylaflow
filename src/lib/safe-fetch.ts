import { checkServerIdentity } from 'node:tls'
import { assertSafeOutboundUrl, isIpLiteralHost, resolvePublicAddresses } from '@/lib/url-safety'

/**
 * fetch() for user-influenced URLs that cannot be redirected to an internal address by DNS.
 *
 * Validating a hostname and then calling fetch(hostname) performs two separate DNS lookups,
 * so a hostname whose DNS answer changes between them (DNS rebinding) can pass the check with
 * a public IP and then be fetched at 127.0.0.1 or the cloud metadata address. Here the name
 * is resolved ONCE, every answer is validated, and the request is sent to that exact IP.
 * The original hostname is still used for the Host header, the TLS server name and the
 * certificate check, so HTTPS verification is unchanged.
 *
 * Redirects are never followed (callers must handle 3xx themselves). The first address is
 * used, IPv4 preferred; there is deliberately no automatic retry on another address, because
 * a retry after a partly sent request could duplicate a write.
 */
export interface SafeFetchOptions {
  allowHttp?: boolean
  allowPrivate?: boolean
  /** Extra TLS options passed to fetch (tests use this to trust a local CA). */
  tls?: Record<string, unknown>
  /** Test hook: replaces the DNS lookup. */
  lookupFn?: (hostname: string) => Promise<Array<{ address: string }>>
}

export async function safeFetch(rawUrl: string, init: RequestInit = {}, opts: SafeFetchOptions = {}): Promise<Response> {
  const url = assertSafeOutboundUrl(rawUrl, opts)

  // IP literals were fully checked above and involve no DNS lookup, so there is nothing to pin.
  if (isIpLiteralHost(url)) {
    return fetch(url.toString(), { ...init, redirect: 'manual', ...(opts.tls ? { tls: opts.tls } : {}) } as RequestInit)
  }

  const hostname = url.hostname.toLowerCase().replace(/\.$/, '')
  const [{ address, family }] = await resolvePublicAddresses(hostname, { allowPrivate: opts.allowPrivate, lookupFn: opts.lookupFn })

  const pinned = new URL(url.toString())
  pinned.hostname = family === 6 ? `[${address}]` : address

  const headers = new Headers(init.headers)
  headers.set('Host', url.host)

  const requestInit: RequestInit & { tls?: Record<string, unknown> } = { ...init, headers, redirect: 'manual' }
  if (url.protocol === 'https:') {
    requestInit.tls = {
      ...opts.tls,
      serverName: hostname,
      // The socket is opened to an IP, so the runtime's own name check would compare the
      // certificate against that IP. Verify against the ORIGINAL hostname instead.
      checkServerIdentity: (_ignored: string, cert: Parameters<typeof checkServerIdentity>[1]) => checkServerIdentity(hostname, cert),
    }
  }
  return fetch(pinned.toString(), requestInit)
}
