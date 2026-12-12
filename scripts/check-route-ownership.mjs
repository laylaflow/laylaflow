#!/usr/bin/env node
/**
 * CI guard: tenant ownership.
 *
 * check-route-guards.mjs proves every route has a login check. It cannot tell
 * whether a route that reads or writes the database limits itself to the
 * caller's organization. This guard closes the most common gap: a route that
 * goes through createHandlers AND talks to the database directly
 * (supabaseAdmin) must show evidence of org scoping in the same file:
 * verifyOrgAccess, getOrgProjectIds, an org_id filter/column, or ctx.orgId.
 *
 * It is a heuristic, not a proof: it will not catch a route that scopes one
 * query and forgets another. The real isolation tests are 02, 101 and 395.
 * What it does stop is the whole-route mistake (no scoping at all). Routes
 * that are legitimately not org-scoped must be listed below with a reason.
 */
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'

const API_ROOT = 'src/app/api'

const NOT_ORG_SCOPED = new Map([
  ['api/auth/route.ts', 'sign-in/sign-out/refresh act on the caller session, before any org exists'],
  ['api/v1/auth/password/route.ts', 'changes the caller own password (ctx.userId)'],
  ['api/v1/profile/route.ts', 'caller own profile (ctx.userId)'],
  ['api/v1/profile/export/route.ts', 'GDPR export of the caller own data (ctx.userId)'],
  ['api/v1/profile/erase/route.ts', 'GDPR erasure of the caller own account; org handling goes through gdpr-service'],
  ['api/v1/billing/stripe/initiate/route.ts', 'uses ctx.orgId from the session; the only query reads the caller own profile email'],
  ['api/v1/sdk-node-packages/route.ts', 'marketplace catalog: browse lists published packages; submit stores under ctx.orgId'],
  ['api/v1/sdk-node-packages/[id]/install/route.ts', 'installs a published package for ctx.orgId (service re-checks published status)'],
  ['api/v1/sdk-node-packages/[id]/review/route.ts', 'platform-operator only (PLATFORM_OPERATOR_EMAILS): publishing is global, so it is deliberately not a per-org action'],
])

const SCOPING = /verifyOrgAccess|getOrgProjectIds|\borg_id\b|\borgId\b|projects!inner/

function walk(dir) {
  const out = []
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry)
    if (statSync(full).isDirectory()) out.push(...walk(full))
    else if (entry === 'route.ts') out.push(full)
  }
  return out
}

const violations = []
const routes = walk(API_ROOT).map((r) => r.replace(/\\/g, '/'))
for (const route of routes) {
  const src = readFileSync(route, 'utf8')
  if (!src.includes('createHandlers') || !src.includes('supabaseAdmin')) continue
  const key = route.replace(/^src\/app\//, '')
  if (NOT_ORG_SCOPED.has(key)) continue
  if (!SCOPING.test(src)) violations.push(route)
}
for (const key of NOT_ORG_SCOPED.keys()) {
  if (!routes.includes(`src/app/${key}`)) violations.push(`(stale entry: src/app/${key} does not exist)`)
}

if (violations.length > 0) {
  console.error('check:ownership — routes that query the database with no sign of org scoping:')
  for (const v of violations) console.error(`  ${v}`)
  console.error('\nScope every query to ctx.orgId (verifyOrgAccess, getOrgProjectIds or an org_id filter),')
  console.error('or add the route to NOT_ORG_SCOPED in scripts/check-route-ownership.mjs with a reason.')
  process.exit(1)
}
console.log(`check:ownership — ${routes.length} routes checked, ${NOT_ORG_SCOPED.size} on the not-org-scoped list.`)
