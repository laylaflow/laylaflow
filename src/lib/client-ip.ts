import { isIP } from 'node:net'

/**
 * Resolve the caller's IP for rate limiting and audit logs.
 *
 * The leftmost X-Forwarded-For entry is whatever the client chose to send, so
 * trusting it lets anyone dodge per-IP limits by rotating a fake header. Each
 * trusted proxy appends the address it saw, so the entry that can be trusted is
 * counted from the right: with TRUSTED_PROXY_HOPS=1 (default, one reverse proxy
 * such as the bundled Caddy) it is the last entry.
 *
 * TRUSTED_PROXY_HOPS=0 means the app is exposed directly and no forwarding
 * header is believed.
 */
export function trustedProxyHops(env: Record<string, string | undefined> = process.env): number {
  const raw = env.TRUSTED_PROXY_HOPS
  if (raw === undefined || raw.trim() === '') return 1
  const n = Number(raw)
  return Number.isInteger(n) && n >= 0 && n <= 10 ? n : 1
}

export function getClientIp(
  headers: { get(name: string): string | null },
  hops: number = trustedProxyHops(),
): string {
  if (hops <= 0) return 'unknown'
  const forwarded = (headers.get('x-forwarded-for') || '')
    .split(',')
    .map(part => part.trim())
    .filter(Boolean)
  if (forwarded.length > 0) {
    const candidate = forwarded[Math.max(0, forwarded.length - hops)]
    if (isIP(candidate)) return candidate
  }
  const realIp = headers.get('x-real-ip')?.trim()
  if (realIp && isIP(realIp)) return realIp
  return 'unknown'
}
