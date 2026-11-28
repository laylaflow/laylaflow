/**
 * Native webhook subscriptions — API route security guards.
 *
 * Source-level assertions that every subscription route follows the repo's
 * handler conventions: createHandlers with the auth context, verifyOrgAccess
 * as the tenant gate, owner/admin role gates on mutations, and plan-limit /
 * rate-limit enforcement where external effects exist.
 */

import { describe, it, expect } from 'bun:test'
import fs from 'node:fs'
import path from 'node:path'

const ROOT = process.cwd()
const ROUTE_DIR = 'src/app/api/v1/event-subscriptions'

function readRoute(rel: string): string {
  return fs.readFileSync(path.join(ROOT, ROUTE_DIR, rel), 'utf8')
}

describe('subscription list/create route', () => {
  const source = () => readRoute('route.ts')

  it('uses the shared handler wrapper', () => {
    expect(source()).toContain('const handlers = createHandlers({')
    expect(source()).toContain('export const { GET, POST } = handlers')
  })

  it('gates creation behind owner/admin and org-scoped project validation', () => {
    expect(source()).toContain("requireOrgRole(ctx, ['owner', 'admin'])")
    expect(source()).toContain("verifyOrgAccess('projects', projectId, ctx.orgId)")
  })

  it('rate limits creation per org and IP', () => {
    expect(source()).toContain('checkRateLimit(`event-subscription-create:')
    expect(source()).toContain('rateLimited(')
  })

  it('never leaks the signing secret outside the create response', () => {
    expect(source()).toContain('signingSecret: result.secret')
    expect(source()).toContain('shown only once')
  })
})

describe('subscription detail route', () => {
  const source = () => readRoute('[id]/route.ts')

  it('gates every method through verifyOrgAccess on the org-scoped table', () => {
    expect(source()).toContain("verifyOrgAccess('event_subscriptions', id, ctx.orgId)")
    expect(source().match(/verifyOrgAccess\('event_subscriptions'/g)?.length).toBe(3)
  })

  it('requires owner/admin for update and delete', () => {
    expect(source().match(/requireOrgRole\(ctx, \['owner', 'admin'\]\)/g)?.length).toBe(2)
  })

  it('rejects system-managed status values via the service contract', () => {
    expect(source()).toContain('updates.status = input.status')
    const service = fs.readFileSync(path.join(ROOT, 'src/services/event-subscription-service.ts'), 'utf8')
    expect(service).toContain('"paused" is set automatically after sustained delivery failures')
  })
})

describe('rotate-secret route', () => {
  it('is owner/admin only and org-gated', () => {
    const source = () => readRoute('[id]/rotate-secret/route.ts')
    expect(source()).toContain("verifyOrgAccess('event_subscriptions', id, ctx.orgId)")
    expect(source()).toContain("requireOrgRole(ctx, ['owner', 'admin'])")
    expect(source()).toContain('rotateSubscriptionSecret(id, ctx.orgId)')
  })
})

describe('test-event route', () => {
  it('is owner/admin only, org-gated, and rate limited by the service', () => {
    const source = () => readRoute('[id]/test/route.ts')
    expect(source()).toContain("verifyOrgAccess('event_subscriptions', id, ctx.orgId)")
    expect(source()).toContain("requireOrgRole(ctx, ['owner', 'admin'])")
    expect(source()).toContain('sendTestEvent(id, ctx.orgId)')
    const service = fs.readFileSync(path.join(ROOT, 'src/services/event-subscription-service.ts'), 'utf8')
    expect(service).toContain('TEST_EVENTS_PER_HOUR')
    expect(service).toContain(".eq('event_type', SUBSCRIPTION_TEST_EVENT_TYPE)")
  })
})

describe('deliveries route', () => {
  it('is org-gated, paginated and no-store', () => {
    const source = () => readRoute('[id]/deliveries/route.ts')
    expect(source()).toContain("verifyOrgAccess('event_subscriptions', id, ctx.orgId)")
    expect(source()).toContain('parsePagination(req)')
    expect(source()).toContain("'no-store'")
  })
})

describe('redeliver route', () => {
  it('is owner/admin only and rejects non-failed deliveries', () => {
    const source = () => readRoute('[id]/deliveries/[deliveryId]/redeliver/route.ts')
    expect(source()).toContain("verifyOrgAccess('event_subscriptions', subscriptionId, ctx.orgId)")
    expect(source()).toContain("requireOrgRole(ctx, ['owner', 'admin'])")
    const service = fs.readFileSync(path.join(ROOT, 'src/services/event-subscription-service.ts'), 'utf8')
    expect(service).toContain("only failed or dead-lettered deliveries can be redelivered")
  })
})
