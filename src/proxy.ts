import { NextResponse, type NextRequest } from 'next/server'
import crypto from 'node:crypto'

/**
 * Content-Security-Policy for every response (documents and API routes).
 *
 * All other security headers (X-Content-Type-Options, X-Frame-Options,
 * Referrer-Policy, Permissions-Policy, COOP, CORP, HSTS) are set centrally
 * in next.config.ts `headers()` — only CSP lives here so the policy can be
 * extended from the runtime environment without touching the rest.
 *
 * AUDIT fix (M-2): production script-src previously allowed 'unsafe-inline',
 * which made the policy a no-op against XSS. The policy is now nonce-based:
 * a per-request nonce is generated here and passed to Next.js both as a
 * request header and inside the CSP header, so Next.js applies it to every
 * script tag it renders (framework runtime, page bundles, inline flight
 * data). Pages are therefore rendered dynamically — the root layout opts in
 * with `export const dynamic = 'force-dynamic'`, which the Next.js CSP guide
 * requires for nonces (static HTML cannot carry a per-request nonce).
 *
 * Next.js 16 note: the file convention was renamed from `middleware.ts` to
 * `proxy.ts` (same API); see node_modules/next/dist/docs → middleware.md.
 * The Next.js 16 proxy runs in the Node.js runtime, so node:crypto is
 * available here.
 */

/** Build the CSP header value for one request's nonce. Exported for tests. */
export function buildCsp(nonce: string): string {
  const scriptSrc = ["'self'", `'nonce-${nonce}'`]
  // React DevTools / Fast Refresh need eval in development only.
  if (process.env.NODE_ENV !== 'production') scriptSrc.push("'unsafe-eval'")

  const connectSrc = ["'self'"]
  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL
  if (supabaseUrl) {
    try {
      const url = new URL(supabaseUrl)
      if (!connectSrc.includes(url.origin)) connectSrc.push(url.origin)
      // Supabase Realtime (presence, live cursors, co-editing) is a WebSocket. A CSP source written
      // as https://host does not cover wss://host, so without this the browser blocks the socket
      // and the Virtual Office header stays on "Connecting…" while ordinary requests still work.
      const socketOrigin = `${url.protocol === 'https:' ? 'wss:' : 'ws:'}//${url.host}`
      if (!connectSrc.includes(socketOrigin)) connectSrc.push(socketOrigin)
    } catch {
      // Never fail a request over CSP construction; skip malformed env values.
    }
  }
  // Reserved for future client-side AI usage; harmless today.
  connectSrc.push('https://api.openai.com', 'https://api.anthropic.com')

  return [
    "default-src 'self'",
    `script-src ${scriptSrc.join(' ')}`,
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob: https:",
    "font-src 'self' data:",
    `connect-src ${connectSrc.join(' ')}`,
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
    // Deliberately NO upgrade-insecure-requests: local deployments serve plain
    // http behind Caddy on :81 and the app must not rewrite those to https.
  ].join('; ')
}

export function proxy(request: NextRequest) {
  // 128 bits of entropy per request; base64 is CSP-safe.
  const nonce = crypto.randomBytes(16).toString('base64')
  const csp = buildCsp(nonce)

  // Next.js extracts the nonce from the CSP header present on the *request*
  // during server rendering and attaches it to every script it renders.
  // It must be set on both the forwarded request and the response.
  const requestHeaders = new Headers(request.headers)
  requestHeaders.set('x-nonce', nonce)
  requestHeaders.set('Content-Security-Policy', csp)

  const response = NextResponse.next({ request: { headers: requestHeaders } })
  response.headers.set('Content-Security-Policy', csp)
  return response
}

export const config = {
  // Run on every document and API route, but skip Next.js internals,
  // favicon and other static/public assets where CSP is meaningless.
  matcher: [
    '/((?!_next/static|_next/image|favicon\\.ico|favicon\\.svg|robots\\.txt|sitemap\\.xml|.*\\.(?:svg|png|jpg|jpeg|gif|webp|ico|webmanifest|css|js|map|txt|woff2?|ttf|otf|eot)$).*)',
  ],
}
