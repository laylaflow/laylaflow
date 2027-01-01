import type { IncomingMessage } from 'node:http'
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
 *
 * Runtime support: Bun honors TLS overrides through the `tls` property of RequestInit, but
 * Node's fetch (undici) silently ignores unknown init properties — so on Node a request sent
 * to `https://<ip>/` would fail certificate validation against the IP. Under Node the request
 * is therefore sent through node:https with `servername` (SNI) and `checkServerIdentity`
 * bound to the ORIGINAL hostname, keeping identical validation semantics on both runtimes.
 */
/** Test seam for provider tests: preserve URL validation while replacing pinned-IP I/O. */
type SafeFetchTestTransport = (url: string, init: RequestInit) => Promise<Response>
let safeFetchTestTransport: SafeFetchTestTransport | null = null

export function setSafeFetchForTest(transport: SafeFetchTestTransport | null): void {
  safeFetchTestTransport = transport
}

export interface SafeFetchOptions {
  allowHttp?: boolean
  allowPrivate?: boolean
  /** Extra TLS options passed to fetch (tests use this to trust a local CA). */
  tls?: Record<string, unknown>
  /** Test hook: replaces the DNS lookup. */
  lookupFn?: (hostname: string) => Promise<Array<{ address: string }>>
}

const isBunRuntime = typeof Bun !== 'undefined'

function toBufferBody(body: RequestInit['body']): Buffer | undefined {
  if (body == null) return undefined
  if (typeof body === 'string') return Buffer.from(body)
  if (body instanceof URLSearchParams) return Buffer.from(body.toString())
  if (body instanceof Uint8Array) return Buffer.from(body)
  if (body instanceof ArrayBuffer) return Buffer.from(new Uint8Array(body))
  throw new TypeError('safeFetch supports string, URLSearchParams, Uint8Array or ArrayBuffer request bodies')
}

/**
 * Node implementation of the pinned-IP request. Connects to the validated IP while
 * presenting and validating the ORIGINAL hostname for TLS (SNI + certificate identity).
 */
async function nodePinnedFetch(
  url: URL,
  init: RequestInit,
  opts: SafeFetchOptions,
  hostname: string,
  address: string,
  family: 4 | 6,
): Promise<Response> {
  const body = toBufferBody(init.body)

  const headers = new Headers(init.headers)
  if (body && !headers.has('content-length')) headers.set('content-length', String(body.byteLength))
  // node:https defaults Host to options.host, which here is the pinned IP. Virtual-hosted APIs
  // behind CDNs and gateways route on Host, so send the ORIGINAL host (same as the Bun branch,
  // which always overwrites it; a caller-supplied Host must not redirect the request elsewhere).
  headers.set('host', url.host)
  const headerObj: Record<string, string> = {}
  headers.forEach((value, key) => {
    headerObj[key] = value
  })

  const tlsOptions: Record<string, unknown> | undefined = url.protocol === 'https:'
    ? {
        // Caller extras first (e.g. a pinned CA), then the pinned identity values win —
        // mirroring the Bun path, which always overwrites these two.
        ...opts.tls,
        servername: hostname,
        checkServerIdentity: (_ignored: string, cert: Parameters<typeof checkServerIdentity>[1]) =>
          checkServerIdentity(hostname, cert),
      }
    : undefined

  // Two literal imports, not a computed one: the Next bundler cannot resolve `import(cond ? a : b)` and fails with
  // "Cannot find module as expression is too dynamic" on the web server.
  const { request } = url.protocol === 'https:' ? await import('node:https') : await import('node:http')
  const { Readable } = await import('node:stream')

  return new Promise<Response>((resolve, reject) => {
    const req = request(
      {
        host: address,
        port: url.port || (url.protocol === 'https:' ? 443 : 80),
        path: `${url.pathname}${url.search}`,
        method: init.method ?? 'GET',
        headers: headerObj,
        family,
        ...(init.signal ? { signal: init.signal } : {}),
        ...(tlsOptions ?? {}),
      },
      (res: IncomingMessage) => {
        const responseHeaders = new Headers()
        const rawHeaders = Object.entries(res.headers) as Array<[string, string | string[] | undefined]>
        for (const [key, value] of rawHeaders) {
          if (Array.isArray(value)) value.forEach(entry => responseHeaders.append(key, entry))
          else if (value != null) responseHeaders.set(key, value)
        }
        const bodyStream = Readable.toWeb(res) as unknown as ReadableStream
        resolve(new Response(bodyStream, { status: res.statusCode ?? 502, headers: responseHeaders }))
      },
    )
    req.on('error', reject)
    if (init.signal) {
      if (init.signal.aborted) req.destroy(new Error('The operation was aborted'))
      else init.signal.addEventListener('abort', () => req.destroy(new Error('The operation was aborted')), { once: true })
    }
    if (body) req.write(body)
    req.end()
  })
}

export async function safeFetch(rawUrl: string, init: RequestInit = {}, opts: SafeFetchOptions = {}): Promise<Response> {
  const url = assertSafeOutboundUrl(rawUrl, opts)

  // Test transport runs only after URL policy validation. Tests that provide a custom
  // lookupFn still exercise the real pinned transport and DNS-rebinding protections.
  if (safeFetchTestTransport && !opts.lookupFn) return safeFetchTestTransport(url.toString(), init)

  // IP literals were fully checked above and involve no DNS lookup, so there is nothing to pin.
  if (isIpLiteralHost(url)) {
    return fetch(url.toString(), { ...init, redirect: 'manual', ...(opts.tls ? { tls: opts.tls } : {}) } as RequestInit)
  }

  const hostname = url.hostname.toLowerCase().replace(/\.$/, '')
  const [{ address, family }] = await resolvePublicAddresses(hostname, { allowPrivate: opts.allowPrivate, lookupFn: opts.lookupFn })

  // Node's fetch cannot pin the TLS identity to the original hostname when connecting to
  // a raw IP (it ignores the Bun-only `tls` init property), so https goes through node:https.
  // Plain http has no certificate to validate, so plain fetch to the pinned IP is safe.
  if (!isBunRuntime && url.protocol === 'https:') {
    return nodePinnedFetch(url, init, opts, hostname, address, family)
  }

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
