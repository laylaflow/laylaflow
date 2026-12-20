import { afterEach, beforeEach, describe, expect, it } from 'bun:test'
import { stubLedgerRpc } from './billing-ledger-stub'
import { createHash, createHmac } from 'node:crypto'
import { NextRequest } from 'next/server'
import { supabaseAdmin } from '@/lib/db'
import { countExecutionsThisMonth } from '@/lib/plan-limits'
import { POST as webhook } from '@/app/api/v1/billing/paystack/webhook/route'

type Row = Record<string, any>
const original = (supabaseAdmin as any).from
const originalFetch = globalThis.fetch
let restoreRpc: () => void = () => {}
beforeEach(() => { restoreRpc = stubLedgerRpc() })
afterEach(() => { restoreRpc(); ;(supabaseAdmin as any).from = original; globalThis.fetch = originalFetch })

// Paystack's own record of the payment, which the webhook now asks for before granting a plan.
type Verified = { status?: boolean; data?: Record<string, unknown> | null }
function stubPaystackVerify(over: Verified | 'down' = {}) {
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    if (!String(input).includes('/transaction/verify/')) return originalFetch(input)
    if (over === 'down') return new Response('unavailable', { status: 503 })
    const data = over.data === null ? null : { status: 'success', reference: 'fp_ref1', amount: 2000, currency: 'USD', metadata: { org_id: 'orgA', plan: 'pro' }, ...(over.data ?? {}) }
    return new Response(JSON.stringify({ status: over.status ?? true, message: 'ok', data }), { status: 200, headers: { 'content-type': 'application/json' } })
  }) as typeof fetch
}

// Small stand-in for supabaseAdmin.from(): eq, in, gte, lt, count, update, insert (with
// the paystack replay guard's unique-violation behavior) and delete with an optional forced error.
function makeDb(tables: Record<string, Row[]>, updateError?: { message: string }, updates: Row[] = [], insertError?: { code: string; message: string }) {
  return (table: string) => {
    const filters: Array<(r: Row) => boolean> = []
    let countMode = false, head = false, patch: Row | null = null, returning = false
    let mode: 'select' | 'update' | 'insert' | 'delete' = 'select'
    let insertRow: Row | null = null
    const run = () => {
      if (mode === 'update' && patch) {
        updates.push({ table, patch })
        const rows = tables[table] ?? []
        const changed = rows.filter(r => filters.every(f => f(r))).map(r => ({ ...r, ...patch! }))
        tables[table] = rows.map(r => filters.every(f => f(r)) ? { ...r, ...patch! } : r)
        return { data: returning ? (changed[0] ?? null) : null, error: updateError ?? null }
      }
      if (mode === 'insert' && insertRow) {
        if (insertError) return { data: null, error: insertError }
        const rows = tables[table] ?? (tables[table] = [])
        if (rows.some(r => r.event_hash !== undefined && r.event_hash === insertRow!.event_hash)) {
          return { data: null, error: { code: '23505', message: 'duplicate key value violates unique constraint "paystack_webhook_events_event_hash_key"' } }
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
      return { data: head ? null : hit, error: null, ...(countMode ? { count: hit.length } : {}) }
    }
    const b: any = {
      select(_c?: string, o?: { count?: string; head?: boolean }) { if (o?.count) countMode = true; if (o?.head) head = true; if (mode === 'update') returning = true; else mode = 'select'; return b },
      eq(f: string, v: unknown) { filters.push(r => r[f] === v); return b },
      in(f: string, v: unknown[]) { filters.push(r => v.includes(r[f])); return b },
      gte(f: string, v: string) { filters.push(r => String(r[f]) >= v); return b },
      is(f: string, v: unknown) { filters.push(r => (r[f] ?? null) === v); return b },
      lt(f: string, v: string) { filters.push(r => String(r[f]) < v); return b },
      maybeSingle() { return Promise.resolve(run()).then((r: any) => ({ data: Array.isArray(r.data) ? (r.data[0] ?? null) : r.data, error: r.error ?? null })) },
      order() { return b },
      limit() { return b },
      update(p: Row) { patch = p; mode = 'update'; return b },
      insert(row: Row) { insertRow = row; mode = 'insert'; return b },
      delete() { mode = 'delete'; return b },
      then(res: (v: unknown) => unknown, rej?: (e: unknown) => unknown) { return Promise.resolve(run()).then(res, rej) },
    }
    return b
  }
}

describe('monthly execution count', () => {
  it('counts only the organization\'s own executions this month', async () => {
    const now = new Date().toISOString()
    ;(supabaseAdmin as any).from = makeDb({
      projects: [{ id: 'p1', org_id: 'orgA' }, { id: 'p2', org_id: 'orgA' }, { id: 'p3', org_id: 'orgB' }],
      executions: [
        { id: 'e1', project_id: 'p1', created_at: now }, { id: 'e2', project_id: 'p2', created_at: now },
        { id: 'e3', project_id: 'p3', created_at: now }, { id: 'e4', project_id: 'p3', created_at: now },
        { id: 'old', project_id: 'p1', created_at: '2000-01-01T00:00:00.000Z' },
      ],
    })
    expect(await countExecutionsThisMonth('orgA')).toBe(2)
    expect(await countExecutionsThisMonth('orgB')).toBe(2)
    expect(await countExecutionsThisMonth('nobody')).toBe(0)
  })
})

describe('paystack webhook saves', () => {
  const SECRET = 'sk_test_x'
  let saved: string | undefined
  beforeEach(() => { saved = process.env.PAYSTACK_SECRET_KEY; process.env.PAYSTACK_SECRET_KEY = SECRET; stubPaystackVerify() })
  afterEach(() => { if (saved === undefined) delete process.env.PAYSTACK_SECRET_KEY; else process.env.PAYSTACK_SECRET_KEY = saved })
  const send = (event: string) => {
    const body = JSON.stringify({ event, data: { reference: 'fp_ref1', metadata: { org_id: 'orgA', plan: 'pro' }, plan: null } })
    const sig = createHmac('sha512', SECRET).update(body).digest('hex')
    return webhook(new NextRequest('http://localhost/api/v1/billing/paystack/webhook', { method: 'POST', body, headers: { 'x-paystack-signature': sig } }))
  }

  it('answers success and saves the plan when the update works', async () => {
    const updates: Row[] = []
    ;(supabaseAdmin as any).from = makeDb({ organizations: [{ id: 'orgA', plan: 'free' }] }, undefined, updates)
    const res = await send('charge.success')
    expect(res.status).toBe(200)
    expect(updates[0]).toMatchObject({ table: 'organizations', patch: { plan: 'pro', subscription_status: 'active' } })
  })
  it('does not answer success when saving fails, so Paystack tries again', async () => {
    for (const event of ['charge.success', 'subscription.disable', 'invoice.payment_failed']) {
      ;(supabaseAdmin as any).from = makeDb({ organizations: [{ id: 'orgA', plan: 'free' }] }, { message: 'db down' })
      expect((await send(event)).status).toBe(500)
    }
  })
})

describe('paystack webhook replay guard', () => {
  const SECRET = 'sk_test_x'
  let saved: string | undefined
  beforeEach(() => { saved = process.env.PAYSTACK_SECRET_KEY; process.env.PAYSTACK_SECRET_KEY = SECRET; stubPaystackVerify() })
  afterEach(() => { if (saved === undefined) delete process.env.PAYSTACK_SECRET_KEY; else process.env.PAYSTACK_SECRET_KEY = saved })
  const bodyOf = (event: string) => JSON.stringify({ event, data: { reference: 'fp_ref1', metadata: { org_id: 'orgA', plan: 'pro' }, plan: null } })
  const send = (event: string) => {
    const body = bodyOf(event)
    const sig = createHmac('sha512', SECRET).update(body).digest('hex')
    return webhook(new NextRequest('http://localhost/api/v1/billing/paystack/webhook', { method: 'POST', body, headers: { 'x-paystack-signature': sig } }))
  }
  const bodyHash = (event: string) => createHash('sha256').update(bodyOf(event)).digest('hex')

  it('records the delivery hash and answers 200 without re-processing a replayed delivery', async () => {
    const updates: Row[] = []
    const tables: Record<string, Row[]> = { organizations: [{ id: 'orgA', plan: 'free' }] }
    ;(supabaseAdmin as any).from = makeDb(tables, undefined, updates)
    const first = await send('charge.success')
    expect(first.status).toBe(200)
    expect(updates).toHaveLength(1)
    expect(tables['paystack_webhook_events']!.map(r => r.event_hash)).toEqual([bodyHash('charge.success')])
    // Same raw body → same hash (Paystack retry or a replay of a captured request):
    // answered 200, but the organization update must not run a second time.
    const replay = await send('charge.success')
    expect(replay.status).toBe(200)
    expect(await replay.json()).toMatchObject({ success: true, duplicate: true })
    expect(updates).toHaveLength(1)
  })

  it('fails closed with 500 (and does not process) when the event cannot be recorded', async () => {
    const updates: Row[] = []
    ;(supabaseAdmin as any).from = makeDb({}, undefined, updates, { code: 'XX000', message: 'connection refused' })
    const res = await send('charge.success')
    expect(res.status).toBe(500)
    expect(updates).toHaveLength(0)
  })

  it('prunes recorded hashes older than 90 days before recording the new event', async () => {
    const tables: Record<string, Row[]> = {
      organizations: [{ id: 'orgA', plan: 'free' }],
      paystack_webhook_events: [
        { event_hash: 'stale-hash', received_at: new Date(Date.now() - 91 * 24 * 60 * 60 * 1000).toISOString() },
        { event_hash: 'recent-hash', received_at: new Date(Date.now() - 10 * 60 * 1000).toISOString() },
      ],
    }
    ;(supabaseAdmin as any).from = makeDb(tables)
    const res = await send('charge.success')
    expect(res.status).toBe(200)
    const hashes = tables['paystack_webhook_events']!.map(r => r.event_hash)
    expect(hashes).not.toContain('stale-hash')
    expect(hashes).toContain('recent-hash')
    expect(hashes).toContain(bodyHash('charge.success'))
  })

  it('a differently signed body is a new event and is processed', async () => {
    const updates: Row[] = []
    const tables: Record<string, Row[]> = { organizations: [{ id: 'orgA', plan: 'free' }] }
    ;(supabaseAdmin as any).from = makeDb(tables, undefined, updates)
    expect((await send('charge.success')).status).toBe(200)
    expect((await send('subscription.disable')).status).toBe(200)
    expect(updates).toHaveLength(2)
    expect(new Set(tables['paystack_webhook_events']!.map(r => r.event_hash)).size).toBe(2)
  })
})


describe('paystack webhook checks the payment with Paystack before granting a plan', () => {
  const SECRET = 'sk_test_x'
  let saved: string | undefined
  beforeEach(() => { saved = process.env.PAYSTACK_SECRET_KEY; process.env.PAYSTACK_SECRET_KEY = SECRET })
  afterEach(() => { if (saved === undefined) delete process.env.PAYSTACK_SECRET_KEY; else process.env.PAYSTACK_SECRET_KEY = saved })
  const body = JSON.stringify({ event: 'charge.success', data: { reference: 'fp_ref1', metadata: { org_id: 'orgA', plan: 'enterprise' }, plan: null } })
  const send = () => webhook(new NextRequest('http://localhost/api/v1/billing/paystack/webhook', { method: 'POST', body, headers: { 'x-paystack-signature': createHmac('sha512', SECRET).update(body).digest('hex') } }))
  const grant = async (over: Verified | 'down') => {
    stubPaystackVerify(over)
    const updates: Row[] = []
    const tables: Record<string, Row[]> = { organizations: [{ id: 'orgA', plan: 'free' }] }
    ;(supabaseAdmin as any).from = makeDb(tables, undefined, updates)
    const res = await send()
    return { res, updates, tables }
  }

  it('refuses a payment that is below the price, even if the body claims enterprise', async () => {
    const { res, updates } = await grant({ data: { amount: 2000, metadata: { org_id: 'orgA', plan: 'enterprise' } } })
    expect(res.status).toBe(200)
    expect(await res.json()).toMatchObject({ granted: false })
    expect(updates).toHaveLength(0)
  })

  it('fails closed when the verified payment organization no longer exists', async () => {
    stubPaystackVerify({ data: { amount: 20000, metadata: { org_id: 'orgA', plan: 'enterprise' } } })
    const tables: Record<string, Row[]> = { organizations: [] }
    ;(supabaseAdmin as any).from = makeDb(tables)
    const res = await send()
    expect(res.status).toBe(500)
    expect(tables['paystack_webhook_events'] ?? []).toHaveLength(0)
  })

  it('grants the plan Paystack recorded when the amount covers it', async () => {
    const { res, updates } = await grant({ data: { amount: 20000, metadata: { org_id: 'orgA', plan: 'enterprise' } } })
    expect(res.status).toBe(200)
    expect(updates[0]).toMatchObject({ table: 'organizations', patch: { plan: 'enterprise' } })
  })

  it('refuses wrong currency, failed status, another reference and unknown payments', async () => {
    for (const over of [{ data: { currency: 'NGN' } }, { data: { status: 'failed' } }, { data: { reference: 'other' } }, { data: null }, { status: false }] as Verified[]) {
      const { res, updates } = await grant(over)
      expect(res.status).toBe(200)
      expect(updates).toHaveLength(0)
    }
  })

  it('on a Paystack outage answers 500 and lets the retry be processed (the replay record is released)', async () => {
    const down = await grant('down')
    expect(down.res.status).toBe(500)
    expect(down.tables['paystack_webhook_events'] ?? []).toHaveLength(0)
    stubPaystackVerify({ data: { amount: 20000, metadata: { org_id: 'orgA', plan: 'enterprise' } } })
    const updates: Row[] = []
    ;(supabaseAdmin as any).from = makeDb(down.tables, undefined, updates)
    expect((await send()).status).toBe(200)
    expect(updates).toHaveLength(1)
  })

  it('a failed plan save releases the replay record so the retry is not a duplicate', async () => {
    stubPaystackVerify({ data: { amount: 20000, metadata: { org_id: 'orgA', plan: 'enterprise' } } })
    const tables: Record<string, Row[]> = { organizations: [{ id: 'orgA', plan: 'free' }] }
    ;(supabaseAdmin as any).from = makeDb(tables, { message: 'db down' })
    expect((await send()).status).toBe(500)
    expect(tables['paystack_webhook_events'] ?? []).toHaveLength(0)
  })
})
