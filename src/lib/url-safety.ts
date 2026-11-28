/**
 * Outbound-URL safety checks (AUDIT-004 remediation).
 *
 * Any place that builds a server-side `fetch()` target from user-supplied
 * input (e.g. a client-configurable LLM `baseUrl`) MUST validate the URL
 * with `assertSafeOutboundUrl()` first. Without this, the server becomes an
 * open SSRF proxy: an attacker can point it at internal services, cloud
 * metadata endpoints, or loopback addresses and have the response reflected
 * back to them.
 *
 * Scope / limitations (documented honestly, not hidden):
 * - This blocks the common, high-impact SSRF payloads: loopback, private
 *   (RFC1918) ranges, link-local (including the 169.254.169.254 cloud
 *   metadata address), unique-local IPv6, and non-https schemes.
 * - It does NOT protect against DNS rebinding (a hostname that resolves to
 *   a public IP at validation time but a private IP at fetch time), because
 *   that requires pinning the resolved IP for the actual request rather than
 *   just validating the hostname string. If this feature needs to be
 *   hardened further, resolve the hostname once, validate the resolved IP,
 *   and fetch that IP directly with a Host header — or restrict `baseUrl`
 *   to an explicit allowlist of provider hostnames instead of accepting an
 *   arbitrary client-supplied URL at all.
 * - Network-level egress controls (e.g. blocking the cloud metadata IP at
 *   the VPC/firewall level) are a valuable additional layer this code
 *   cannot provide on its own.
 */

const BLOCKED_HOSTNAMES = new Set(['localhost', '0.0.0.0', '::1', '[::1]'])

// Cloud metadata endpoints, in case they're ever reached via a literal IP
// even outside the standard 169.254.0.0/16 link-local block below.
const BLOCKED_EXACT_IPS = new Set(['169.254.169.254', 'metadata.google.internal'])

function ipv6MappedIPv4(host: string): string | null {
  const h = host.replace(/^\[|\]$/g, '').toLowerCase()
  const dotted = h.match(/^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/)
  if (dotted) return dotted[1]
  const hex = h.match(/^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/)
  if (!hex) return null
  const high = Number.parseInt(hex[1], 16)
  const low = Number.parseInt(hex[2], 16)
  return `${high >> 8}.${high & 255}.${low >> 8}.${low & 255}`
}

function ipv4ToParts(host: string): number[] | null {
  const m = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/)
  if (!m) return null
  const parts = m.slice(1).map(Number)
  if (parts.some(p => p > 255)) return null
  return parts
}

function isPrivateOrReservedIPv4(host: string): boolean {
  const parts = ipv4ToParts(host)
  if (!parts) return false
  const [a, b] = parts
  if (a === 127) return true // loopback
  if (a === 10) return true // 10.0.0.0/8
  if (a === 172 && b >= 16 && b <= 31) return true // 172.16.0.0/12
  if (a === 192 && b === 168) return true // 192.168.0.0/16
  if (a === 169 && b === 254) return true // 169.254.0.0/16 (link-local + cloud metadata)
  if (a === 0) return true // 0.0.0.0/8
  if (a === 100 && b >= 64 && b <= 127) return true // 100.64.0.0/10 carrier-grade NAT
  if (a === 192 && b === 0 && parts[2] === 0) return true // 192.0.0.0/24 IANA special-purpose
  if (a === 192 && b === 0 && parts[2] === 2) return true // 192.0.2.0/24 documentation range
  if (a === 198 && (b === 18 || b === 19)) return true // benchmarking range
  if (a === 198 && b === 51 && parts[2] === 100) return true // documentation
  if (a === 203 && b === 0 && parts[2] === 113) return true // documentation
  if (a >= 224) return true // multicast and reserved ranges
  return false
}

function isPrivateOrReservedIPv6(host: string): boolean {
  const h = host.replace(/^\[|\]$/g, '').toLowerCase()
  // Only IPv6 literals contain ':'. Without this guard, ordinary hostnames
  // that merely start with "fc", "fd" or "ff" (fcc.gov, fdic.gov, ffmpeg.org)
  // were rejected as if they were IPv6 ranges.
  if (!h.includes(':')) return false
  if (h === '::' || h === '::1') return true // unspecified / loopback
  const mapped = ipv6MappedIPv4(h)
  if (mapped && isPrivateOrReservedIPv4(mapped)) return true
  if (h.startsWith('::')) return true // deprecated IPv4-compatible forms (::7f00:1)
  if (h.startsWith('64:ff9b:')) return true // NAT64 can embed private IPv4 targets
  if (h.startsWith('fc') || h.startsWith('fd')) return true // fc00::/7 unique-local
  if (/^fe[89ab]/.test(h)) return true // fe80::/10 link-local
  if (/^fe[c-f]/.test(h)) return true // fec0::/10 deprecated site-local
  if (h.startsWith('ff')) return true // multicast
  if (h.startsWith('2001:db8:')) return true // documentation range
  return false
}

export class UnsafeUrlError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'UnsafeUrlError'
  }
}

/**
 * Throws UnsafeUrlError if `rawUrl` is not safe for the server to fetch on
 * a user's behalf. Returns the parsed URL when it is safe.
 *
 * @param opts.allowHttp - Allow plain http:// in addition to https://.
 *   Off by default: for config-supplied API endpoints (LLM baseUrl, OAuth
 *   token_url, credential base_url) there's no legitimate reason to accept
 *   unencrypted http, so the stricter default applies. Set to true only for
 *   a feature whose whole point is reaching arbitrary user-chosen HTTP
 *   endpoints (e.g. the generic "HTTP Request" workflow node), where forcing
 *   https would break real use cases — private/internal-range blocking
 *   still applies either way.
 */
export function assertSafeOutboundUrl(rawUrl: string, opts?: { allowHttp?: boolean; allowPrivate?: boolean }): URL {
  let url: URL
  try {
    url = new URL(rawUrl)
  } catch {
    throw new UnsafeUrlError('Invalid URL')
  }

  const allowedProtocols = opts?.allowHttp ? ['https:', 'http:'] : ['https:']
  if (!allowedProtocols.includes(url.protocol)) {
    throw new UnsafeUrlError(
      opts?.allowHttp ? 'Only http:// or https:// URLs are allowed' : 'Only https:// URLs are allowed',
    )
  }

  if (url.username || url.password) throw new UnsafeUrlError('URLs containing embedded credentials are not allowed')

  const hostname = url.hostname.toLowerCase().replace(/\.$/, '').replace(/^\[|\]$/g, '')

  if (BLOCKED_EXACT_IPS.has(hostname)) {
    throw new UnsafeUrlError('Requests to internal metadata endpoints are not allowed')
  }
  if (!opts?.allowPrivate) {
    if (BLOCKED_HOSTNAMES.has(hostname)) {
      throw new UnsafeUrlError('Requests to localhost are not allowed')
    }
    if (hostname.endsWith('.local') || hostname.endsWith('.internal')) {
      throw new UnsafeUrlError('Requests to internal-only hostnames are not allowed')
    }
    if (isPrivateOrReservedIPv4(hostname) || isPrivateOrReservedIPv6(hostname)) {
      throw new UnsafeUrlError('Requests to private/internal IP ranges are not allowed')
    }
  }

  return url
}


/**
 * Validate the explicitly configured local model endpoint. Unlike a generic
 * private-network exception, this permits only HTTP loopback and cannot be
 * used to reach LAN services, metadata endpoints, or arbitrary private hosts.
 */
export function assertLoopbackHttpUrl(rawUrl: string): URL {
  const url = assertSafeOutboundUrl(rawUrl, { allowHttp: true, allowPrivate: true })
  const hostname = url.hostname.toLowerCase().replace(/^\[|\]$/g, '')
  if (url.protocol !== 'http:' || !['127.0.0.1', 'localhost', '::1'].includes(hostname) || url.search || url.hash) {
    throw new UnsafeUrlError('Local model endpoints must use HTTP loopback without query strings or fragments')
  }
  return url
}

/** True when a resolved IP address (v4 or v6) is private, loopback, link-local or reserved. */
export function isPrivateAddress(address: string): boolean {
  return isPrivateOrReservedIPv4(address) || isPrivateOrReservedIPv6(address)
}

/**
 * Resolve `hostname` and return its addresses (IPv4 first), rejecting the request if ANY
 * answer is private/reserved. Callers that connect must use the returned address, not the
 * name, so the connection goes to exactly the IP that was checked (see safe-fetch.ts).
 */
export async function resolvePublicAddresses(
  hostname: string,
  opts?: { allowPrivate?: boolean; /** Test hook: replaces the DNS lookup. */ lookupFn?: (hostname: string) => Promise<Array<{ address: string }>> },
): Promise<Array<{ address: string; family: 4 | 6 }>> {
  let addresses: Array<{ address: string }>
  try {
    if (opts?.lookupFn) {
      addresses = await opts.lookupFn(hostname)
    } else {
      const { lookup } = await import('node:dns/promises')
      addresses = await lookup(hostname, { all: true, verbatim: true })
    }
  } catch {
    throw new UnsafeUrlError('Hostname could not be resolved')
  }
  if (addresses.length === 0) throw new UnsafeUrlError('Hostname could not be resolved')
  if (!opts?.allowPrivate) {
    for (const { address } of addresses) {
      if (isPrivateAddress(address)) {
        throw new UnsafeUrlError('Hostname resolves to a private/internal IP address')
      }
    }
  }
  return addresses
    .map(({ address }) => ({ address, family: (address.includes(':') ? 6 : 4) as 4 | 6 }))
    .sort((a, b) => a.family - b.family)
}

/** True when the URL's host is an IP literal rather than a DNS name. */
export function isIpLiteralHost(url: URL): boolean {
  const hostname = url.hostname.toLowerCase().replace(/\.$/, '').replace(/^\[|\]$/g, '')
  return hostname.includes(':') || ipv4ToParts(hostname) !== null
}

/**
 * Like assertSafeOutboundUrl, but also resolves the hostname and rejects the URL
 * if ANY resolved address is private/reserved. This closes the DNS-name bypass
 * (for example a public hostname with an A record of 127.0.0.1 or 169.254.169.254).
 *
 * This check alone does not stop DNS rebinding, because a later fetch() performs its own
 * lookup. Code that sends the request should use safeFetch() (safe-fetch.ts), which
 * connects to the address validated here.
 */
export async function assertSafeOutboundUrlResolved(
  rawUrl: string,
  opts?: { allowHttp?: boolean; allowPrivate?: boolean },
): Promise<URL> {
  const url = assertSafeOutboundUrl(rawUrl, opts)
  if (opts?.allowPrivate || isIpLiteralHost(url)) return url
  await resolvePublicAddresses(url.hostname.toLowerCase().replace(/\.$/, ''))
  return url
}
