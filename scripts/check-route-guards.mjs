#!/usr/bin/env node
/**
 * CI guard: every API route must either go through createHandlers (JWT/API-token
 * auth, live membership check, MFA step-up, fail-closed rate limiting, audit
 * logging) or be on the frozen public-ingress allowlist below.
 *
 * AUDIT fix: proxy.ts deliberately does no edge auth, so a new route that
 * forgets createHandlers is silently public. This script makes that a CI
 * failure instead. The allowlist is the set of intentionally public routes
 * (health/status/metrics/docs, provider webhooks with signature verification,
 * OAuth callbacks with state binding, forms with rate limits) — extending it
 * requires a deliberate, reviewable change to this file.
 */
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'

const API_ROOT = 'src/app/api'

/**
 * Routes allowed to run without createHandlers. Each entry has a reason so a
 * reviewer can see why the route is public at a glance.
 */
const ALLOWLIST = new Map([
  ['api/auth/route.ts', 'credential actions carry their own per-IP fail-closed rate limiting'],
  ['api/v1/auth/magic-link/route.ts', '5/min/IP fail-closed + anti-enumeration'],
  ['api/v1/auth/sso/start/route.ts', '5/min/IP fail-closed + anti-enumeration; answers with an IdP sign-in URL only'],
  ['api/v1/auth/verify/route.ts', '30/min/IP fail-closed; token verified by GoTrue'],
  ['api/v1/auth/oauth/route.ts', '30/min/IP fail-closed; returns a provider consent URL only'],
  ['api/openapi.json/route.ts', 'static route description with no tenant data; bearer auth is still required on every listed route; CORS limited to OpenAI origins'],
  ['api/v1/health/route.ts', 'bounded, cached, no tenant data'],
  ['api/v1/status/route.ts', 'fixed-shape payload, 30/min/IP'],
  ['api/v1/metrics/route.ts', 'bearer-scrape-token gated in production (503 when unconfigured)'],
  ['api/v1/docs/route.ts', 'static OpenAPI inventory'],
  ['api/v1/docs/chat/route.ts', 'anonymous static search; AI branch re-verifies the session'],
  ['api/webhooks/route.ts', 'provider webhook ingress: mandatory signing secret, per-IP limit, 2MB cap'],
  ['api/webhooks/[path]/route.ts', 're-export of api/webhooks/route.ts'],
  ['api/v1/billing/paystack/webhook/route.ts', 'HMAC-SHA512 + replay guard + provider-side re-verification'],
  ['api/v1/billing/flutterwave/webhook/route.ts', 'verif-hash + replay guard + provider-side re-verification'],
  ['api/v1/billing/stripe/webhook/route.ts', 'Stripe-Signature HMAC (5 min tolerance) + replay guard + provider-side session re-read'],
  ['api/v1/billing/mpesa/callback/route.ts', 'server-issued checkout binding + status re-query + replay guard'],
  ['api/v1/oauth/callback/route.ts', 'state cookie + atomic state consume + membership revalidation'],
  ['api/v1/mcp-oauth/callback/route.ts', 'state cookie + single use; fail-closed redirect base'],
  ['api/forms/[path]/route.ts', 'public form renderer: only enabled form nodes on active workflows, rate limited'],
  ['api/forms/[path]/unlock/route.ts', 'public passcode unlock for a form: only for live forms that have a passcode, 1KB body cap, attempts rate limited per visitor and per form (fail closed), passcode checked as a salted scrypt hash in constant time, success sets a signed 24h HttpOnly cookie scoped to that form'],
  ['api/chat/[path]/route.ts', 'public-by-design chat links: per-IP rate limits + bounded body; visitors only reach the chosen reply step'],
  ['api/handoff/[token]/route.ts', 'single-use manual hand-off: secret capability URL (apr-<uuid>), status + expiry re-checked server-side'],
  ['api/client-approvals/[token]/route.ts', 'copy-link form approval: random 32-byte token stored only as SHA-256; per-IP and per-token limits; view shows only form answers and file names; one decision per approval; decision uses the same resolver as the owner route'],
  ['api/v1/live/route.ts', 'process liveness ping: fixed-shape payload, deliberately independent of Supabase/Redis, no tenant data'],
  ['api/v1/oauth-server/register/route.ts', 'RFC 7591 dynamic client registration: 20/min/IP; registration grants nothing until a person approves the app on the consent page'],
  ['api/v1/oauth-server/token/route.ts', 'OAuth 2.0 token endpoint: 60/min/IP; client authentication happens inside the grant itself'],
  ['api/webhooks/email/resend/route.ts', 'inbound-email ingress: per-IP and unresolved-client limits, streaming 256KB cap, Svix signature verification and message-id dedupe'],
  ['api/webhooks/meta-leads/route.ts', 'Meta Lead Ads webhook: X-Hub-Signature-256 verification + per-IP limit + 256KB body cap'],
  ['api/webhooks/office/intake/route.ts', 'legacy shared office intake address: refused when more than one office holds it, so it can never guess an office'],
  ['api/webhooks/office/intake/[token]/route.ts', 'private office intake address: the secret code in the path identifies the office; optional constant-time secret header + one-run-per-event dedupe + body size cap'],
  ['api/office-forms/[code]/route.ts', 'public office contact form: unguessable 144-bit link code (404 for anything else) + per-client, per-office and per-sender rate limits (fail-closed) + hidden trap field + 16KB body cap + fixed fields fenced as untrusted text'],
  ['api/webhooks/office/whatsapp/[code]/route.ts', 'private office WhatsApp address: unguessable code in the path + Meta X-Hub-Signature-256 checked with the office own sealed app secret + per-client, per-office and per-sender rate limits + 256KB body cap + one-run-per-message dedupe; only the office own phone number is accepted'],
  ['api/scim/v2/[...path]/route.ts', 'SCIM 2.0 provisioning: org-scoped hashed bearer token (lf_scim_), the issuing owner/admin is re-checked on every call, 300/min per token fail-closed, 64KB streaming body cap, only plain members can be changed'],
  ['api/intake/builders/route.ts', 'public builder-program intake on /builders: honeypot + 5/min/IP fail-closed rate limit + bounded body; service-role-only insert into builder_waitlist'],
  ['api/intake/invest/route.ts', 'public partner/investor intake on /invest: honeypot + 5/min/IP fail-closed rate limit + bounded body; service-role-only insert into investor_pipeline'],
])

function walkRoutes(dir) {
  const found = []
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry)
    if (statSync(full).isDirectory()) {
      found.push(...walkRoutes(full))
    } else if (entry === 'route.ts') {
      found.push(full)
    }
  }
  return found
}

const violations = []
const routes = walkRoutes(API_ROOT)
const apiHandlerSource = readFileSync('src/lib/api-handler.ts', 'utf8')
if (!apiHandlerSource.includes('readBoundedRequestBytes') || !apiHandlerSource.includes('config.maxBodyBytes')) {
  violations.push('(createHandlers is missing its shared streaming request-body limit)')
}
const unboundedBodyReader = /\b(?:req|request)\.(?:json|text|formData|arrayBuffer)\s*\(/
const boundedBodyReader = /\b(?:readBoundedRequestJson|readBoundedOptionalRequestJson|readRawBodyWithLimit|readBodyWithLimit|readBoundedBytes|readOAuthBody)\s*\(/

for (const route of routes) {
  const rel = route.replace(/\\/g, '/')
  const src = readFileSync(route, 'utf8')
  const guarded = src.includes('createHandlers')
  // Re-exporting from a guarded sibling (e.g. api/webhooks/[path]) is fine.
  const reExport = /export\s*\{[^}]*\}\s*from\s*['"]\.\.\/route['"]/.test(src)
  if (!guarded && !reExport && !ALLOWLIST.has(rel.replace(/^src\/app\//, ''))) {
    violations.push(rel)
  }
  // Public routes do not receive the shared createHandlers body guard. Any
  // direct body reader there must use a streaming byte-limited helper.
  if (!guarded && unboundedBodyReader.test(src) && !boundedBodyReader.test(src)) {
    violations.push(`${rel} (unbounded request-body reader)`)
  }
}

// An allowlist entry whose file no longer exists is dead weight — flag it so
// the list stays in sync with reality.
for (const key of ALLOWLIST.keys()) {
  if (!routes.some((r) => r.replace(/\\/g, '/') === `src/app/${key}`)) {
    violations.push(`(stale allowlist entry: src/app/${key} does not exist)`)
  }
}

if (violations.length > 0) {
  console.error('check:routes — routes WITHOUT createHandlers and NOT on the public allowlist:')
  for (const v of violations) console.error(`  ${v}`)
  console.error('\nEither wrap the route in createHandlers (auth + rate limit + audit) or')
  console.error('add it to scripts/check-route-guards.mjs ALLOWLIST with a reason.')
  process.exit(1)
}

console.log(`check:routes — ${routes.length} routes OK (${ALLOWLIST.size} on the public allowlist).`)
