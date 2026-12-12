/**
 * §17 Test 7: Webhook Signature Returns 401
 *
 * AUDIT-008 fix: this file previously inlined its own copy of
 * generateWebhookSecret and the HMAC verification logic, explicitly to
 * avoid importing webhook-handler.ts (which requires Supabase env vars to
 * be set at import time). With the bunfig.toml test preload now providing
 * those, this file imports and calls the real `handleIncomingWebhook` /
 * `generateWebhookSecret` from src/services/webhook-handler.ts directly,
 * with `supabaseAdmin.from` monkey-patched to an in-memory fixture table.
 *
 * This is also the regression test for AUDIT-006 in spirit (it confirms
 * the request actually has to get past signature verification before
 * anything is enqueued) — the rate-limit check itself lives one layer up,
 * in the route handler, and isn't part of handleIncomingWebhook.
 */
import { describe, it, expect, beforeEach } from 'bun:test'
import crypto from 'crypto'
import { supabaseAdmin, TABLES } from '@/lib/db'
import { handleIncomingWebhook, generateWebhookSecret } from '@/services/webhook-handler'
import { createFakeSupabaseFrom, type FakeRow } from './supabase-mock'

const rowsByTable: Record<string, FakeRow[]> = {}
const secret = generateWebhookSecret() // the real function, not a local copy
const body = JSON.stringify({ event: 'payment.succeeded', amount: 9999 })

function resetFixtures() {
  for (const key of Object.keys(rowsByTable)) delete rowsByTable[key]
  rowsByTable[TABLES.webhooks] = [
    {
      id: 'wh-1',
      path: '/my-hook',
      is_active: true,
      secret,
      workflow_id: 'wf-1',
      project_id: 'proj-1',
    },
    {
      id: 'wh-misconfigured',
      path: '/no-secret',
      is_active: true,
      secret: null,
      workflow_id: 'wf-2',
      project_id: 'proj-1',
    },
  ]
  rowsByTable[TABLES.workflows] = [{
    id: 'wf-1', project_id: 'proj-1', is_active: true, is_valid: true, version: 1,
    definition: { nodes: [{ id: 't1', type: 'webhook_trigger', position: { x: 0, y: 0 }, data: { path: '/my-hook' } }], edges: [], variables: [] },
  }]
  rowsByTable[TABLES.projects] = [{ id: 'proj-1', org_id: 'org-1' }]
  rowsByTable[TABLES.organizations] = [{ id: 'org-1', plan: 'free', subscription_status: null, current_period_end: null, plan_code: null }]
  rowsByTable[TABLES.executions] = []
  ;(supabaseAdmin as any).from = createFakeSupabaseFrom(rowsByTable)
  // The handler reserves and attaches deliveries through RPCs; stub them as accepted.
  ;(supabaseAdmin as any).rpc = async (name: string, args: Record<string, string>) =>
    name === 'reserve_webhook_delivery'
      ? { data: { reserved: true, execution_id: args.p_execution_id }, error: null }
      : { data: true, error: null }
}

const nowSec = () => Math.floor(Date.now() / 1000)

function headersWith(signature: string | null, timestamp?: string): Headers {
  const h = new Headers()
  if (signature !== null) h.set('x-webhook-signature', signature)
  if (timestamp !== undefined) h.set('x-webhook-timestamp', timestamp)
  return h
}

describe('Webhook Signature — real handleIncomingWebhook()', () => {
  beforeEach(resetFixtures)

  it('returns 401 when the signature header is missing', async () => {
    const result = await handleIncomingWebhook('/my-hook', body, headersWith(null))
    expect(result.success).toBe(false)
    expect(result.statusCode).toBe(401)
    expect(result.message).toContain('Missing')
  })

  it('returns 401 when the signature is wrong', async () => {
    const ts = nowSec()
    const wrongSig = 'a'.repeat(64)
    const result = await handleIncomingWebhook('/my-hook', body, headersWith(wrongSig, String(ts)))
    expect(result.success).toBe(false)
    expect(result.statusCode).toBe(401)
    expect(result.message).toContain('Invalid')
  })

  it('returns 401 when the signature has the wrong length/format', async () => {
    const result = await handleIncomingWebhook('/my-hook', body, headersWith('abc123', String(nowSec())))
    expect(result.success).toBe(false)
    expect(result.statusCode).toBe(401)
  })

  it('accepts a genuinely valid timestamped signature and enqueues the execution', async () => {
    // The timestamped HMAC contract is required by default: sign {timestamp}.{body}.
    const ts = nowSec()
    const validSig = crypto.createHmac('sha256', secret).update(`${ts}.${body}`).digest('hex')
    const result = await handleIncomingWebhook('/my-hook', body, headersWith(validSig, String(ts)))
    expect(result.success).toBe(true)
    expect(result.statusCode).toBe(200)
    expect(result.executionId).toBeDefined()
  })

  it('rejects a signature computed over a different (tampered) body', async () => {
    const ts = nowSec()
    const validSig = crypto.createHmac('sha256', secret).update(body).digest('hex')
    const tamperedBody = body.replace('9999', '0')
    const result = await handleIncomingWebhook('/my-hook', tamperedBody, headersWith(validSig, String(ts)))
    expect(result.success).toBe(false)
    expect(result.statusCode).toBe(401)
  })

  it('rejects a signature generated with a different secret', async () => {
    const ts = nowSec()
    const wrongSecretSig = crypto.createHmac('sha256', 'a-completely-different-secret').update(`${ts}.${body}`).digest('hex')
    const result = await handleIncomingWebhook('/my-hook', body, headersWith(wrongSecretSig, String(ts)))
    expect(result.success).toBe(false)
    expect(result.statusCode).toBe(401)
  })

  it('rejects a legacy body-only signature by default (the timestamped contract is required)', async () => {
    const legacySig = crypto.createHmac('sha256', secret).update(body).digest('hex')
    const result = await handleIncomingWebhook('/my-hook', body, headersWith(legacySig))
    expect(result.success).toBe(false)
    expect(result.statusCode).toBe(401)
    expect(result.message).toContain('timestamp')
  })

  it('returns 404 for a path with no registered webhook', async () => {
    const validSig = crypto.createHmac('sha256', secret).update(body).digest('hex')
    const result = await handleIncomingWebhook('/does-not-exist', body, headersWith(validSig))
    expect(result.success).toBe(false)
    expect(result.statusCode).toBe(404)
  })

  it('returns 503 when the webhook endpoint lookup fails instead of misreporting a missing endpoint', async () => {
    ;(supabaseAdmin as any).from = () => {
      const query = {
        select: () => query,
        eq: () => query,
        single: async () => ({ data: null, error: { code: '08006', message: 'database connection lost' } }),
      }
      return query
    }
    const result = await handleIncomingWebhook('/my-hook', body, headersWith('not-used'))
    expect(result.success).toBe(false)
    expect(result.statusCode).toBe(503)
    expect(result.message).toContain('temporarily unavailable')
  })

  it('returns 503 when the workflow lookup fails instead of misreporting a missing workflow', async () => {
    const fakeFrom = createFakeSupabaseFrom(rowsByTable)
    ;(supabaseAdmin as any).from = (table: string) => {
      if (table !== TABLES.workflows) return fakeFrom(table)
      const query = {
        select: () => query,
        eq: () => query,
        single: async () => ({ data: null, error: { code: '08006', message: 'database connection lost' } }),
      }
      return query
    }
    const ts = nowSec()
    const signature = crypto.createHmac('sha256', secret).update(`${ts}.${body}`).digest('hex')
    const result = await handleIncomingWebhook('/my-hook', body, headersWith(signature, String(ts)))
    expect(result.success).toBe(false)
    expect(result.statusCode).toBe(503)
    expect(result.message).toContain('temporarily unavailable')
  })

  it('verifies Stripe signatures before applying the configured event allowlist', async () => {
    const endpoint = rowsByTable[TABLES.webhooks][0]
    endpoint.signature_type = 'stripe'
    endpoint.secret = 'stripe-test-secret'
    endpoint.event_types = ['invoice.created']
    const ts = nowSec()
    const ignoredBody = JSON.stringify({ id: 'evt_test_ignored', type: 'payment_intent.succeeded', data: { object: {} } })
    const ignoredSignature = crypto.createHmac('sha256', 'stripe-test-secret').update(`${ts}.${ignoredBody}`).digest('hex')
    const ignored = await handleIncomingWebhook('/my-hook', ignoredBody, new Headers({ 'stripe-signature': `t=${ts},v1=${ignoredSignature}` }))
    expect(ignored.success).toBe(true)
    expect(ignored.statusCode).toBe(202)
    expect(ignored.message).toContain('event filter')
    expect(rowsByTable[TABLES.executions]).toHaveLength(0)

    const acceptedBody = JSON.stringify({ id: 'evt_test_accepted', type: 'invoice.created', data: { object: {} } })
    const acceptedSignature = crypto.createHmac('sha256', 'stripe-test-secret').update(`${ts}.${acceptedBody}`).digest('hex')
    const accepted = await handleIncomingWebhook('/my-hook', acceptedBody, new Headers({ 'stripe-signature': `t=${ts},v1=${acceptedSignature}` }))
    expect(accepted.success).toBe(true)
    expect(accepted.executionId).toBeDefined()
  })

  it('verifies Telegram secret tokens and filters on the authenticated update type', async () => {
    const endpoint = rowsByTable[TABLES.webhooks][0]
    endpoint.signature_type = 'telegram'
    endpoint.secret = 'telegram-test-secret'
    endpoint.event_types = ['callback_query']
    const headers = new Headers({ 'x-telegram-bot-api-secret-token': 'telegram-test-secret' })
    const ignored = await handleIncomingWebhook('/my-hook', JSON.stringify({ update_id: 100, message: { text: 'ignored' } }), headers)
    expect(ignored.success).toBe(true)
    expect(ignored.statusCode).toBe(202)
    expect(ignored.message).toContain('event filter')
    expect(rowsByTable[TABLES.executions]).toHaveLength(0)

    const accepted = await handleIncomingWebhook('/my-hook', JSON.stringify({ update_id: 101, callback_query: { id: 'callback-1', data: 'laylaflow_test' } }), headers)
    expect(accepted.success).toBe(true)
    expect(accepted.executionId).toBeDefined()
  })

  it('rejects (500, not silently accepts) a webhook that is misconfigured with no secret', async () => {
    const result = await handleIncomingWebhook('/no-secret', body, headersWith('anything'))
    expect(result.success).toBe(false)
    expect(result.statusCode).toBe(500)
  })
})

describe('generateWebhookSecret() (real implementation)', () => {
  it('produces a 64-char hex string (32 random bytes)', () => {
    const s = generateWebhookSecret()
    expect(s).toMatch(/^[0-9a-f]{64}$/)
  })

  it('produces a different secret every call', () => {
    expect(generateWebhookSecret()).not.toBe(generateWebhookSecret())
  })
})
