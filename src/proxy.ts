import { NextResponse } from 'next/server'

/**
 * Content-Security-Policy for every response (documents and API routes).
 *
 * All other security headers (X-Content-Type-Options, X-Frame-Options,
 * Referrer-Policy, Permissions-Policy, COOP, CORP, HSTS) are set centrally
 * in next.config.ts `headers()` — only CSP lives here so the policy can be
 * extended from the runtime environment without touching the rest.
 *
 * Next.js 16 note: the file convention was renamed from `middleware.ts` to
 * `proxy.ts` (same API); see node_modules/next/dist/docs → middleware.md.
 */

const scriptSrc = ["'self'", "'unsafe-inline'"]
if (process.env.NODE_ENV !== 'production') scriptSrc.push("'unsafe-eval'")

const connectSrc = ["'self'"]
const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL
if (supabaseUrl) {
  try {
    const origin = new URL(supabaseUrl).origin
    if (!connectSrc.includes(origin)) connectSrc.push(origin)
  } catch {
    // Never fail a request over CSP construction; skip malformed env values.
  }
}
// Reserved for future client-side AI usage; harmless today.
connectSrc.push('https://api.openai.com', 'https://api.anthropic.com')

const CSP = [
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

export function proxy() {
  const response = NextResponse.next()
  response.headers.set('Content-Security-Policy', CSP)
  return response
}

export const config = {
  // Run on every document and API route, but skip Next.js internals,
  // favicon and other static/public assets where CSP is meaningless.
  matcher: [
    '/((?!_next/static|_next/image|favicon\\.ico|favicon\\.svg|robots\\.txt|sitemap\\.xml|.*\\.(?:svg|png|jpg|jpeg|gif|webp|ico|webmanifest|css|js|map|txt|woff2?|ttf|otf|eot)$).*)',
  ],
}
