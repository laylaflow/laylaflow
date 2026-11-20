/**
 * Native webhook subscriptions — subscription service contract tests.
 *
 * The service's async paths need Supabase; these tests pin the pure
 * contract (validators, secret generation, delivery classification) and the
 * tenant-isolation invariants of the query layer via source guards.
 */

import { describe, it, expect, afterEach } from 'bun:test'
import fs from 'node:fs'
import path from 'node:path'
import { supabaseAdmin } from '@/lib/db'
import {
  validateSubscriptionName,
  validateEndpointUrl,
  validateSubscriptionEventTypes,
  generateSubscriptionSecret,
  listSubscriptionDeliveries,
  redeliverDelivery,
  sendTestEvent,
  TEST_EVENTS_PER_HOUR,
} from '@/services/event-subscription-service'

const ROOT = process.cwd()

/**
 * Minimal thenable query fake for the service's async paths: every chain
 * method returns the builder, awaiting resolves the configured response.
 * (Same philosophy as supabase-mock.ts — patch supabaseAdmin.from, restore
 * after — but shaped for the .order()/.range()/.in()/.upsert() chains the
 * shared fake does not emulate.)
 */
function fakeQuery(response: { data?: unknown; error?: unknown; count?: number | null }) {
  const builder: Record<string, unknown> & PromiseLike<unknown> = {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    then: (resolve: any, _reject: any) => resolve(response),
  }
  for (const method of ['select', 'eq', 'order', 'range', 'in', 'gte', 'limit', 'update', 'delete', 'insert', 'upsert', 'single', 'maybeSingle']) {
    builder[method] = () => builder
  }
  return builder
}

const realFrom = supabaseAdmin.from
const patchedFrom = (response: { data?: unknown; error?: unknown; count?: number | null }) => {
  ;(supabaseAdmin as unknown as { from: unknown }).from = () => fakeQuery(response)
}

afterEach(() => {
  ;(supabaseAdmin as unknown as { from: unknown }).from = realFrom
})

describe('subscription name validation', () => {
  it('accepts 1-120 character names and trims nothing silently', () => {
    expect(validateSubscriptionName('Production alerts')).toBeNull()
    expect(validateSubscriptionName('  padded  ')).toBeNull()
    expect(validateSubscriptionName('x'.repeat(120))).toBeNull()
  })

  it('rejects empty, oversized and non-string names', () => {
    expect(validateSubscriptionName('')).not.toBeNull()
    expect(validateSubscriptionName('   ')).not.toBeNull()
    expect(validateSubscriptionName('x'.repeat(121))).not.toBeNull()
    expect(validateSubscriptionName(null)).not.toBeNull()
    expect(validateSubscriptionName(42)).not.toBeNull()
  })
})

describe('endpoint URL validation (SSRF posture)', () => {
  it('requires https:// endpoints', () => {
    expect(validateEndpointUrl('https://hooks.example.com/flowpilot')).toBeNull()
    expect(validateEndpointUrl('http://hooks.example.com/flowpilot')).not.toBeNull()
    expect(validateEndpointUrl('ftp://hooks.example.com')).not.toBeNull()
    expect(validateEndpointUrl('javascript:alert(1)')).not.toBeNull()
    expect(validateEndpointUrl('not a url')).not.toBeNull()
    expect(validateEndpointUrl('')).not.toBeNull()
    expect(validateEndpointUrl(null)).not.toBeNull()
  })

  it('rejects private and loopback targets outright', () => {
    expect(validateEndpointUrl('https://127.0.0.1/hook')).not.toBeNull()
    expect(validateEndpointUrl('https://10.0.0.5/hook')).not.toBeNull()
    expect(validateEndpointUrl('https://169.254.169.254/latest/meta-data')).not.toBeNull()
    expect(validateEndpointUrl('https://192.168.1.1/hook')).not.toBeNull()
    expect(validateEndpointUrl('https://[::1]/hook')).not.toBeNull()
    expect(validateEndpointUrl('https://localhost/hook')).not.toBeNull()
  })

  it('bounds the URL length', () => {
    expect(validateEndpointUrl(`https://example.com/${'a'.repeat(2100)}`)).not.toBeNull()
  })
})

describe('event type validation', () => {
  it('accepts a deduplicated list of known events', () => {
    const result = validateSubscriptionEventTypes(['execution.completed', 'execution.failed', 'execution.completed'])
    expect(typeof result).not.toBe('string')
    expect(result).toEqual(['execution.completed', 'execution.failed'])
  })

  it('rejects empty, oversized, unknown and non-array inputs', () => {
    expect(validateSubscriptionEventTypes([])).not.toBeNull()
    expect(validateSubscriptionEventTypes(new Array(51).fill('execution.completed'))).not.toBeNull()
    expect(validateSubscriptionEventTypes(['subscription.test'])).not.toBeNull()
    expect(validateSubscriptionEventTypes(['exec.done'])).not.toBeNull()
    expect(validateSubscriptionEventTypes('execution.completed')).not.toBeNull()
    expect(validateSubscriptionEventTypes(null)).not.toBeNull()
  })
})

describe('signing secret generation', () => {
  it('generates a 64-hex-char secret and encrypts it into an envelope', () => {
    // Other suites in the full run manipulate the vault key environment;
    // this test owns its key so it passes regardless of file order.
    const previousKey = process.env.CREDENTIAL_ENCRYPTION_KEY
    process.env.CREDENTIAL_ENCRYPTION_KEY = '2'.repeat(64)
    try {
      const { secret, encrypted } = generateSubscriptionSecret()
      expect(secret).toMatch(/^[a-f0-9]{64}$/)
      expect(encrypted).toBeTruthy()
      expect(encrypted).not.toContain(secret)
      const second = generateSubscriptionSecret()
      expect(second.secret).not.toBe(secret)
    } finally {
      if (previousKey === undefined) delete process.env.CREDENTIAL_ENCRYPTION_KEY
      else process.env.CREDENTIAL_ENCRYPTION_KEY = previousKey
    }
  })
})

describe('delivery ledger guards', () => {
  it('lists deliveries through an org-scoped, bounded query', () => {
    const source = fs.readFileSync(path.join(ROOT, 'src/services/event-subscription-service.ts'), 'utf8')
    expect(source).toContain(".eq('subscription_id', subscriptionId)")
    expect(source).toContain(".eq('org_id', orgId)")
    expect(source).toContain('.range(offset, offset + limit - 1)')
  })

  it('caps the ledger page and requires a subscription-scoped id for redelivery', () => {
    const source = fs.readFileSync(path.join(ROOT, 'src/services/event-subscription-service.ts'), 'utf8')
    expect(source).toContain('Math.min(Math.max(opts.limit ?? 50, 1), 100)')
    expect(source).toContain(".in('status', ['failed', 'dead'])")
  })

  it('redelivery resolves to 404 when the scoped lookup finds nothing', async () => {
    // The delivery lookup runs through safeSingle on an id+subscription+org
    // scoped query; with no matching row the service fails closed with 404
    // and never enqueues anything.
    patchedFrom({ data: null, error: null })
    const result = await redeliverDelivery('es-none', 'ed-none', 'org-none')
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.status).toBe(404)
  })

  it('redelivery refuses deliveries that are not failed or dead', async () => {
    patchedFrom({ data: { id: 'ed-1', subscription_id: 'es-1', event_type: 'execution.completed', event_id: 'exec:1:completed', status: 'delivered', attempt: 1, max_attempts: 12, next_attempt_at: '2026-01-01T00:00:00Z', last_response_status: 200, last_error: null, delivered_at: '2026-01-01T00:00:01Z', created_at: '2026-01-01T00:00:00Z' }, error: null })
    const result = await redeliverDelivery('es-1', 'ed-1', 'org-1')
    expect(result.ok).toBe(false)
    if (!result.ok) {
      expect(result.status).toBe(400)
      expect(result.message).toContain('only failed or dead-lettered')
    }
  })

  it('redelivery requeues a dead delivery', async () => {
    patchedFrom({ data: { id: 'ed-1', subscription_id: 'es-1', event_type: 'execution.completed', event_id: 'exec:1:completed', status: 'dead', attempt: 12, max_attempts: 12, next_attempt_at: '2026-01-01T00:00:00Z', last_response_status: 503, last_error: 'Endpoint responded with HTTP 503', delivered_at: null, created_at: '2026-01-01T00:00:00Z' }, error: null })
    const result = await redeliverDelivery('es-1', 'ed-1', 'org-1')
    expect(result.ok).toBe(true)
  })

  it('test sends are rate limited per subscription-hour', () => {
    expect(TEST_EVENTS_PER_HOUR).toBeGreaterThanOrEqual(1)
    expect(TEST_EVENTS_PER_HOUR).toBeLessThanOrEqual(100)
  })

  it('test events cannot be sent without a real subscription lookup', async () => {
    patchedFrom({ data: null, error: null })
    const result = await sendTestEvent('es-none', 'org-none')
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.status).toBe(404)
  })

  it('test events are refused for disabled subscriptions', async () => {
    patchedFrom({ data: { id: 'es-1', org_id: 'org-1', project_id: 'p-1', name: 'Ops', endpoint_url: 'https://ops.example.com/hook', event_types: ['execution.completed'], secret_version: 1, status: 'disabled', consecutive_failures: 0, paused_at: null, paused_reason: null, last_delivery_at: null, created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z' }, error: null })
    const result = await sendTestEvent('es-1', 'org-1')
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.status).toBe(400)
  })

  it('ledger listing maps rows and fails closed on query errors', async () => {
    patchedFrom({ data: [{ id: 'ed-9', subscription_id: 'es-1', event_type: 'execution.failed', event_id: 'exec:9:failed', status: 'failed', attempt: 3, max_attempts: 12, next_attempt_at: '2026-01-01T01:00:00Z', last_response_status: 500, last_error: 'HTTP 500', delivered_at: null, created_at: '2026-01-01T00:30:00Z' }], error: null })
    const rows = await listSubscriptionDeliveries('es-1', 'org-1')
    expect(rows).toHaveLength(1)
    expect(rows[0].status).toBe('failed')
    expect(rows[0].attempt).toBe(3)

    patchedFrom({ data: null, error: { message: 'boom', code: 'XX000' } })
    const failed = await listSubscriptionDeliveries('es-1', 'org-1')
    expect(failed).toEqual([])
  })
})

describe('source guards: tenant isolation', () => {
  const servicePath = path.join(ROOT, 'src/services/event-subscription-service.ts')
  const service = () => fs.readFileSync(servicePath, 'utf8')

  it('scopes create on the verified org and project', () => {
    expect(service()).toContain('org_id: input.orgId')
    expect(service()).toContain('project_id: input.projectId')
  })

  it('scopes every read, update and delete by org_id alongside the id', () => {
    const source = service()
    // Every id-scoped operation on the subscription table is followed by the
    // org scope on the same query chain (delete included); org-wide list
    // queries carry the org scope without an id filter.
    const idScoped = source.match(/\.eq\('id', id\)/g) ?? []
    const orgScoped = source.match(/\.eq\('org_id', orgId\)/g) ?? []
    expect(idScoped.length).toBeGreaterThan(0)
    expect(orgScoped.length).toBeGreaterThanOrEqual(idScoped.length)
    const deleteBlock = source.slice(source.indexOf('export async function deleteSubscription'))
    expect(deleteBlock).toContain(".eq('id', id)")
    expect(deleteBlock).toContain(".eq('org_id', orgId)")
  })

  it('never selects the signing secret through the gate projection', () => {
    const source = service()
    expect(source).not.toMatch(/SUBSCRIPTION_COLUMNS = '.*secret_encrypted/)
  })
})
