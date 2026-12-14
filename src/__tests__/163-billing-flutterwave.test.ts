/**
 * Flutterwave billing — service functions (hash check, charge semantics,
 * initialize/verify with an injected fetch) and the webhook route against a
 * Supabase stand-in: plan grant, replay-guard dedupe, fail-closed paths.
 */

import { afterEach, beforeEach, describe, expect, it } from 'bun:test'
import { stubLedgerRpc } from './billing-ledger-stub'
import { createHash } from 'node:crypto'
import { NextRequest } from 'next/server'
import { supabaseAdmin } from '@/lib/db'
import {
  verifyWebhookHash,
  isSuccessfulCharge,
  initializePayment,
  verifyTransactionByReference,
} from '@/services/billing-flutterwave'
import { POST as webhook } from '@/app/api/v1/billing/flutterwave/webhook/route'
import { mockProviderDns, isProviderApiPath } from './provider-test-dns'

mockProviderDns()
const originalFetch = globalThis.fetch
type Verified = { status?: string; data?: Record<string, unknown> | null }
function stubFlwVerify(over: Verified | 'down' = {}) {
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    if (!isProviderApiPath(input, '/v3/transactions/verify_by_reference')) return originalFetch(input, init)
    if (over === 'down') return new Response('unavailable', { status: 503 })
    const data = over.data === null ? null : { id: 123, tx_ref: 'fp_org1_pro_flw_1', amount: 2600, currency: 'KES', status: 'successful', customer: { email: 'o@x.com' }, meta: { org_id: 'org1', plan: 'pro' }, ...(over.data ?? {}) }
    return new Response(JSON.stringify({ status: over.status ?? 'success', message: 'ok', data }), { status: 200, headers: { 'content-type': 'application/json' } })
  }) as typeof fetch
}

type Row = Record<string, any>
const originalFrom = (supabaseAdmin as any).from
let restoreRpc: () => void = () => {}

const ENV_BACKUP = { ...process.env }

beforeEach(() => {
  restoreRpc = stubLedgerRpc()
  process.env.FLUTTERWAVE_SECRET_KEY = 'FLWSECK-test-key'
  process.env.FLUTTERWAVE_SECRET_HASH = 'test-secret-hash'
  process.env.FLUTTERWAVE_PRO_AMOUNT = '2600'
  process.env.FLUTTERWAVE_ENTERPRISE_AMOUNT = '20000'
  stubFlwVerify()
})
afterEach(() => {
  restoreRpc()
  globalThis.fetch = originalFetch
  ;(supabaseAdmin as any).from = originalFrom
  for (const key of Object.keys(process.env)) {
    if (!(key in ENV_BACKUP)) delete process.env[key]
  }
  for (const [key, value] of Object.entries(ENV_BACKUP)) process.env[key] = value
})

// supabaseAdmin.from() stand-in: select/update/insert/delete with the
// flutterwave replay guard's unique-violation behavior on duplicate hashes.
function makeDb(tables: Record<string, Row[]>, opts: { updateError?: Row; insertError?: Row } = {}) {
  return (table: string) => {
    const filters: Array<(r: Row) => boolean> = []
    let patch: Row | null = null
    let mode: 'select' | 'update' | 'insert' | 'delete' = 'select'
    let insertRow: Row | null = null
    let maybe = false
    let returning = false
    const run = () => {
      if (mode === 'update' && patch) {
        const rows = tables[table] ?? (tables[table] = [])
        const changed = rows.filter(r => filters.every(f => f(r))).map(r => ({ ...r, ...patch! }))
        tables[table] = rows.map(r => (filters.every(f => f(r)) ? { ...r, ...patch! } : r))
        return { data: returning ? (maybe ? (changed[0] ?? null) : changed) : null, error: opts.updateError ?? null }
      }
      if (mode === 'insert' && insertRow) {
        if (opts.insertError) return { data: null, error: opts.insertError }
        const rows = tables[table] ?? (tables[table] = [])
        if (rows.some(r => r.event_hash !== undefined && r.event_hash === insertRow!.event_hash)) {
          return { data: null, error: { code: '23505', message: 'duplicate key value violates unique constraint' } }
        }
        rows.push({ ...insertRow })
        return { data: null, error: null }
      }
      if (mode === 'delete') {
        const rows = tables[table] ?? (tables[table] = [])
        tables[table] = rows.filter(r => !filters.every(f => f(r)))
        return { data: null, error: null }
      }
      const hit = (tables[table] ?? []).filter(r => filters.every(f => f(r)))
      if (maybe) return { data: hit[0] ?? null, error: null }
      return { data: hit, error: null }
    }
    const b: any = {
      select(_c?: string) { if (mode === 'update') returning = true; else mode = 'select'; return b },
      maybeSingle() { maybe = true; return Promise.resolve(run()) },
      eq(f: string, v: unknown) { filters.push(r => r[f] === v); return b },
      lt(f: string, v: string) { filters.push(r => String(r[f]) < v); return b },
      update(p: Row) { patch = p; mode = 'update'; return b },
      insert(row: Row) { insertRow = row; mode = 'insert'; return b },
      delete() { mode = 'delete'; return b },
      then(res: (v: unknown) => unknown, rej?: (e: unknown) => unknown) { return Promise.resolve(run()).then(res, rej) },
    }
    return b
  }
}

function flwRequest(body: unknown, verifHash?: string): NextRequest {
  return new NextRequest('http://localhost/api/v1/billing/flutterwave/webhook', {
    method: 'POST',
    headers: { ...(verifHash ? { 'verif-hash': verifHash } : {}), 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
}

describe('verifyWebhookHash', () => {
  it('accepts the configured secret hash', () => {
    expect(verifyWebhookHash('test-secret-hash')).toBe(true)
  })

  it('rejects missing, wrong, or case-shifted values', () => {
    expect(verifyWebhookHash(null)).toBe(false)
    expect(verifyWebhookHash('')).toBe(false)
    expect(verifyWebhookHash('Test-Secret-Hash')).toBe(false)
    expect(verifyWebhookHash('test-secret-hash ')).toBe(false)
  })

  it('fails closed when the hash is not configured (no throw)', () => {
    delete process.env.FLUTTERWAVE_SECRET_HASH
    expect(verifyWebhookHash('anything')).toBe(false)
  })
})

describe('isSuccessfulCharge', () => {
  const base = { event: 'payment.completed', data: {} }

  it('grants only successful completed charges', () => {
    expect(isSuccessfulCharge({ ...base, data: { status: 'successful' } })).toBe(true)
    expect(isSuccessfulCharge({ event: 'charge.completed', data: { status: 'successful' } })).toBe(true)
    expect(isSuccessfulCharge({ ...base, data: { status: 'failed' } })).toBe(false)
    expect(isSuccessfulCharge({ event: 'charge.completed', data: { status: 'pending' } })).toBe(false)
    expect(isSuccessfulCharge({ event: 'invoice.created', data: { status: 'successful' } })).toBe(false)
    expect(isSuccessfulCharge({ event: 'transfer.completed', data: { status: 'successful' } })).toBe(false)
  })
})

describe('initializePayment (injected fetch)', () => {
  it('posts the Standard payment payload and returns the link', async () => {
    let captured: { url: string; init: RequestInit } | null = null
    const fakeFetch = (async (url: string | URL | Request, init?: RequestInit) => {
      captured = { url: String(url), init: init ?? {} }
      return new Response(JSON.stringify({ status: 'success', message: 'ok', data: { link: 'https://pay.flw/link' } }), { status: 200 })
    }) as unknown as typeof fetch

    const result = await initializePayment({
      txRef: 'fp_org1_pro_flw_1',
      amount: 2600,
      currency: 'KES',
      email: 'owner@org.com',
      redirectUrl: 'https://app.example/app?billing=return',
      meta: { org_id: 'org1', plan: 'pro' },
    }, fakeFetch)

    expect(result.status).toBe('success')
    expect(result.data.link).toBe('https://pay.flw/link')
    const body = JSON.parse(String(captured!.init.body))
    expect(body.tx_ref).toBe('fp_org1_pro_flw_1')
    expect(body.amount).toBe(2600)
    expect(body.currency).toBe('KES')
    expect(body.meta).toEqual({ org_id: 'org1', plan: 'pro' })
    expect(body.customer.email).toBe('owner@org.com')
    expect((captured!.init.headers as Record<string, string>).Authorization).toBe('Bearer FLWSECK-test-key')
  })

  it('throws a bounded error on provider failure', async () => {
    const fakeFetch = (async () => new Response('boom', { status: 500 })) as unknown as typeof fetch
    await expect(initializePayment({
      txRef: 'r', amount: 1, currency: 'KES', email: 'e@x.com',
    }, fakeFetch)).rejects.toThrow('Flutterwave initialize failed (500)')
  })
})

describe('verifyTransactionByReference (injected fetch)', () => {
  it('queries the verify endpoint with the encoded reference', async () => {
    let capturedUrl = ''
    const fakeFetch = (async (url: string | URL | Request) => {
      capturedUrl = String(url)
      return new Response(JSON.stringify({ status: 'success', data: { tx_ref: 'ref 1', status: 'successful' } }), { status: 200 })
    }) as unknown as typeof fetch

    const result = await verifyTransactionByReference('ref 1', fakeFetch)
    expect(capturedUrl).toContain('/transactions/verify_by_reference?tx_ref=ref%201')
    expect(result.data.status).toBe('successful')
  })
})

describe('flutterwave webhook route', () => {
  const successfulCharge = {
    event: 'payment.completed',
    data: {
      id: 123, tx_ref: 'fp_org1_pro_flw_1', amount: 2600, currency: 'KES',
      status: 'successful',
      customer: { email: 'owner@org.com' },
      meta: { org_id: 'org1', plan: 'pro' },
    },
  }

  it('grants the plan for a successful charge with a valid hash', async () => {
    const tables: Record<string, Row[]> = { organizations: [{ id: 'org1', plan: 'free' }] }
    ;(supabaseAdmin as any).from = makeDb(tables)
    const res = await webhook(flwRequest(successfulCharge, 'test-secret-hash'))
    expect(res.status).toBe(200)
    const updates = tables.organizations[0]
    expect(updates.plan).toBe('pro')
    expect(updates.subscription_status).toBe('active')
    expect(new Date(updates.current_period_end).getTime()).toBeGreaterThan(Date.now())
  })

  it('fails closed when the verified payment organization no longer exists', async () => {
    const tables: Record<string, Row[]> = { organizations: [] }
    ;(supabaseAdmin as any).from = makeDb(tables)
    const res = await webhook(flwRequest(successfulCharge, 'test-secret-hash'))
    expect(res.status).toBe(500)
    expect(tables.flutterwave_webhook_events ?? []).toHaveLength(0)
  })

  it('answers 401 without touching the database on a bad hash', async () => {
    const tables: Record<string, Row[]> = {}
    ;(supabaseAdmin as any).from = makeDb(tables)
    const res = await webhook(flwRequest(successfulCharge, 'wrong-hash'))
    expect(res.status).toBe(401)
    expect(tables.flutterwave_webhook_events).toBeUndefined()
  })

  it('answers a duplicate delivery with 200 and no reprocessing', async () => {
    const tables: Record<string, Row[]> = {
      flutterwave_webhook_events: [{ event_hash: createHash('sha256').update(JSON.stringify(successfulCharge)).digest('hex') }],
      organizations: [{ id: 'org1', plan: 'free' }],
    }
    ;(supabaseAdmin as any).from = makeDb(tables)
    const res = await webhook(flwRequest(successfulCharge, 'test-secret-hash'))
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body.duplicate).toBe(true)
    expect(tables.organizations[0].plan).toBe('free')
  })

  it('fails closed when the replay guard cannot record the event', async () => {
    ;(supabaseAdmin as any).from = makeDb({}, { insertError: { code: '42P01', message: 'relation does not exist' } })
    const res = await webhook(flwRequest(successfulCharge, 'test-secret-hash'))
    expect(res.status).toBe(500)
  })

  it('does not grant on an unsuccessful or unrelated event', async () => {
    const tables: Record<string, Row[]> = { organizations: [{ id: 'org1', plan: 'free' }] }
    ;(supabaseAdmin as any).from = makeDb(tables)
    const res = await webhook(flwRequest({ ...successfulCharge, data: { ...successfulCharge.data, status: 'failed' } }, 'test-secret-hash'))
    expect(res.status).toBe(200)
    expect(tables.organizations[0].plan).toBe('free')
  })

  it('rejects a successful charge without org metadata', async () => {
    const tables: Record<string, Row[]> = {}
    ;(supabaseAdmin as any).from = makeDb(tables)
    const res = await webhook(flwRequest({
      event: 'payment.completed',
      data: { status: 'successful', meta: {} },
    }, 'test-secret-hash'))
    expect(res.status).toBe(400)
  })

  it('answers 500 when the plan grant fails to save', async () => {
    ;(supabaseAdmin as any).from = makeDb({ organizations: [{ id: 'org1', plan: 'free' }] }, { updateError: { message: 'update failed' } })
    const res = await webhook(flwRequest(successfulCharge, 'test-secret-hash'))
    expect(res.status).toBe(500)
  })

  it('answers 413 over the body budget', async () => {
    ;(supabaseAdmin as any).from = makeDb({ organizations: [{ id: 'org1', plan: 'free' }] })
    const big = { event: 'payment.completed', data: { status: 'successful', meta: { org_id: 'org1', plan: 'pro' }, junk: 'x'.repeat(300 * 1024) } }
    const res = await webhook(flwRequest(big, 'test-secret-hash'))
    expect(res.status).toBe(413)
  })

  it('refuses a payment below the plan price or in another currency, and grants nothing', async () => {
    for (const data of [{ amount: 100 }, { currency: 'USD' }, { status: 'failed' }, { tx_ref: 'other' }]) {
      stubFlwVerify({ data })
      const tables: Record<string, Row[]> = { organizations: [{ id: 'org1', plan: 'free' }] }
      ;(supabaseAdmin as any).from = makeDb(tables)
      const res = await webhook(flwRequest(successfulCharge, 'test-secret-hash'))
      expect(res.status).toBe(200)
      expect(await res.json()).toMatchObject({ granted: false })
      expect(tables.organizations[0].plan).toBe('free')
    }
  })

  it('grants the plan Flutterwave recorded, not the one the body claims', async () => {
    stubFlwVerify({ data: { amount: 20000, meta: { org_id: 'org1', plan: 'enterprise' } } })
    const tables: Record<string, Row[]> = { organizations: [{ id: 'org1', plan: 'free' }] }
    ;(supabaseAdmin as any).from = makeDb(tables)
    expect((await webhook(flwRequest(successfulCharge, 'test-secret-hash'))).status).toBe(200)
    expect(tables.organizations[0].plan).toBe('enterprise')
  })

  it('on a Flutterwave outage answers 500 and releases the replay record so the retry is processed', async () => {
    stubFlwVerify('down')
    const tables: Record<string, Row[]> = { organizations: [{ id: 'org1', plan: 'free' }] }
    ;(supabaseAdmin as any).from = makeDb(tables)
    expect((await webhook(flwRequest(successfulCharge, 'test-secret-hash'))).status).toBe(500)
    expect(tables.flutterwave_webhook_events ?? []).toHaveLength(0)
    stubFlwVerify()
    expect((await webhook(flwRequest(successfulCharge, 'test-secret-hash'))).status).toBe(200)
    expect(tables.organizations[0].plan).toBe('pro')
  })

  it('a failed plan save releases the replay record', async () => {
    const tables: Record<string, Row[]> = {}
    ;(supabaseAdmin as any).from = makeDb(tables, { updateError: { message: 'update failed' } })
    expect((await webhook(flwRequest(successfulCharge, 'test-secret-hash'))).status).toBe(500)
    expect(tables.flutterwave_webhook_events ?? []).toHaveLength(0)
  })
})
