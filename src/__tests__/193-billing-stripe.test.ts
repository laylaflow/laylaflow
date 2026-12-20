// Stripe billing: price config, signature check, checkout creation, session assessment, webhook route, initiate route gating.
import { afterEach, beforeEach, describe, expect, it } from 'bun:test'
import { createHash, createHmac } from 'node:crypto'
import fs from 'node:fs'
import { NextRequest } from 'next/server'
import { supabaseAdmin } from '@/lib/db'
import {
  assessStripeSession, createCheckoutSession, isCheckoutPaidEvent, isStripeConfigured, resolveStripeCurrency,
  retrieveCheckoutSession, stripePrices, verifyStripeSignature,
} from '@/services/billing-stripe'
import { POST as webhook } from '@/app/api/v1/billing/stripe/webhook/route'
import { mockProviderDns, isProviderApiPath } from './provider-test-dns'
import { stubLedgerRpc, receipts } from './billing-ledger-stub'

mockProviderDns()
const originalFetch = globalThis.fetch
const originalFrom = (supabaseAdmin as any).from
let restoreRpc: () => void = () => {}
const ENV_BACKUP = { ...process.env }
type Row = Record<string, any>

const SECRET = 'whsec_test'
beforeEach(() => {
  restoreRpc = stubLedgerRpc()
  process.env.STRIPE_SECRET_KEY = 'sk_test_123'
  process.env.STRIPE_WEBHOOK_SECRET = SECRET
  process.env.STRIPE_PRO_PRICES = '{"USD":2000,"eur":1900,"GBP":1600}'
  process.env.STRIPE_ENTERPRISE_PRICES = '{"USD":20000}'
  delete process.env.STRIPE_DEFAULT_CURRENCY
  stubSession()
})
afterEach(() => {
  restoreRpc()
  globalThis.fetch = originalFetch
  ;(supabaseAdmin as any).from = originalFrom
  for (const key of Object.keys(process.env)) if (!(key in ENV_BACKUP)) delete process.env[key]
  for (const [k, v] of Object.entries(ENV_BACKUP)) process.env[k] = v
})

const paidSession = { id: 'cs_1', payment_status: 'paid', currency: 'usd', amount_total: 2000, metadata: { org_id: 'org1', plan: 'pro' } }
function stubSession(over: Record<string, unknown> | 'down' = {}) {
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    if (!isProviderApiPath(input, '/v1/checkout/sessions/cs_1')) return originalFetch(input, init)
    if (over === 'down') return new Response('unavailable', { status: 503 })
    return new Response(JSON.stringify({ ...paidSession, ...over }), { status: 200, headers: { 'content-type': 'application/json' } })
  }) as typeof fetch
}

function sign(body: string, ts = Math.floor(Date.now() / 1000), secret = SECRET) {
  return `t=${ts},v1=${createHmac('sha256', secret).update(`${ts}.${body}`).digest('hex')}`
}
const event = { id: 'evt_1', type: 'checkout.session.completed', data: { object: { id: 'cs_1' } } }
function req(body: string, signature?: string) {
  return new NextRequest('http://localhost/api/v1/billing/stripe/webhook', { method: 'POST', headers: { ...(signature ? { 'stripe-signature': signature } : {}), 'content-type': 'application/json' }, body })
}

function makeDb(tables: Record<string, Row[]>, opts: { updateError?: Row; insertError?: Row } = {}) {
  return (table: string) => {
    const filters: Array<(r: Row) => boolean> = []
    let patch: Row | null = null
    let mode = 'select'
    let returning = false
    let insertRow: Row | null = null
    const run = () => {
      const rows = tables[table] ?? (tables[table] = [])
      if (mode === 'update' && patch) {
        const changed = rows.filter(r => filters.every(f => f(r))).map(r => ({ ...r, ...patch! }))
        tables[table] = rows.map(r => (filters.every(f => f(r)) ? { ...r, ...patch! } : r))
        return { data: returning ? (changed[0] ?? null) : null, error: opts.updateError ?? null }
      }
      if (mode === 'insert' && insertRow) {
        if (opts.insertError) return { data: null, error: opts.insertError }
        if (rows.some(r => r.event_hash === insertRow!.event_hash)) return { data: null, error: { code: '23505', message: 'duplicate' } }
        rows.push({ ...insertRow }); return { data: null, error: null }
      }
      if (mode === 'delete') { tables[table] = rows.filter(r => !filters.every(f => f(r))); return { data: null, error: null } }
      return { data: rows.filter(r => filters.every(f => f(r))), error: null }
    }
    const b: any = {
      select() { if (mode === 'update') returning = true; else mode = 'select'; return b }, maybeSingle() { return Promise.resolve(run()) },
      eq(f: string, v: unknown) { filters.push(r => r[f] === v); return b },
      lt(f: string, v: string) { filters.push(r => String(r[f]) < v); return b },
      update(p: Row) { patch = p; mode = 'update'; return b }, insert(r: Row) { insertRow = r; mode = 'insert'; return b }, delete() { mode = 'delete'; return b },
      then(res: (v: unknown) => unknown, rej?: (e: unknown) => unknown) { return Promise.resolve(run()).then(res, rej) },
    }
    return b
  }
}

describe('price configuration', () => {
  it('reads minor-unit prices, upper-cases codes and drops invalid entries', () => {
    process.env.STRIPE_PRO_PRICES = '{"usd":2000,"EUR":19.5,"GBP":-1,"XX":5,"JPY":"3000","CAD":1500}'
    expect(stripePrices('pro')).toEqual({ USD: 2000, CAD: 1500 })
    process.env.STRIPE_PRO_PRICES = 'not json'
    expect(stripePrices('pro')).toEqual({})
    process.env.STRIPE_PRO_PRICES = '[1,2]'
    expect(stripePrices('pro')).toEqual({})
  })
  it('is configured only with a key and a price', () => {
    expect(isStripeConfigured()).toBe(true)
    delete process.env.STRIPE_SECRET_KEY
    expect(isStripeConfigured()).toBe(false)
    process.env.STRIPE_SECRET_KEY = 'k'; delete process.env.STRIPE_PRO_PRICES; delete process.env.STRIPE_ENTERPRISE_PRICES
    expect(isStripeConfigured()).toBe(false)
  })
  it('charges the requested currency when priced, else the default, else nothing', () => {
    expect(resolveStripeCurrency('pro', 'eur')).toEqual({ currency: 'EUR', amount: 1900 })
    expect(resolveStripeCurrency('pro', 'JPY')).toEqual({ currency: 'USD', amount: 2000 })
    expect(resolveStripeCurrency('pro')).toEqual({ currency: 'USD', amount: 2000 })
    process.env.STRIPE_DEFAULT_CURRENCY = 'gbp'
    expect(resolveStripeCurrency('pro', 'xxx')).toEqual({ currency: 'GBP', amount: 1600 })
    process.env.STRIPE_DEFAULT_CURRENCY = 'CAD'
    expect(resolveStripeCurrency('enterprise', 'EUR')).toBeNull()
  })
})

describe('verifyStripeSignature', () => {
  const body = JSON.stringify(event)
  it('accepts a valid signature, including among several v1 values', () => {
    expect(verifyStripeSignature(body, sign(body))).toBe(true)
    const ts = Math.floor(Date.now() / 1000)
    expect(verifyStripeSignature(body, `t=${ts},v1=deadbeef,v1=${createHmac('sha256', SECRET).update(`${ts}.${body}`).digest('hex')}`)).toBe(true)
  })
  it('rejects a wrong secret, tampered body, stale or future timestamp, and malformed headers', () => {
    expect(verifyStripeSignature(body, sign(body, undefined, 'other'))).toBe(false)
    expect(verifyStripeSignature(body + ' ', sign(body))).toBe(false)
    expect(verifyStripeSignature(body, sign(body, Math.floor(Date.now() / 1000) - 600))).toBe(false)
    expect(verifyStripeSignature(body, sign(body, Math.floor(Date.now() / 1000) + 600))).toBe(false)
    for (const h of [null, '', 'garbage', 't=abc,v1=00', 'v1=00', `t=${Math.floor(Date.now() / 1000)}`]) expect(verifyStripeSignature(body, h)).toBe(false)
  })
  it('fails closed with no secret configured', () => {
    delete process.env.STRIPE_WEBHOOK_SECRET
    expect(verifyStripeSignature(body, sign(body))).toBe(false)
  })
})

describe('checkout creation and lookup (injected fetch)', () => {
  it('posts a form with currency, amount, metadata and an idempotency key', async () => {
    let captured: { url: string; init: RequestInit } | null = null
    const fake = (async (url: string | URL | Request, init?: RequestInit) => {
      captured = { url: String(url), init: init ?? {} }
      return new Response(JSON.stringify({ id: 'cs_1', url: 'https://checkout.stripe.com/c/pay/cs_1' }), { status: 200 })
    }) as unknown as typeof fetch
    const out = await createCheckoutSession({ orgId: 'org1', plan: 'pro', currency: 'EUR', amount: 1900, email: 'o@x.com', reference: 'ref1', successUrl: 'https://a/s', cancelUrl: 'https://a/c' }, fake)
    expect(out.url).toContain('checkout.stripe.com')
    const form = new URLSearchParams(String(captured!.init.body))
    expect(form.get('mode')).toBe('payment')
    expect(form.get('line_items[0][price_data][currency]')).toBe('eur')
    expect(form.get('line_items[0][price_data][unit_amount]')).toBe('1900')
    expect(form.get('metadata[org_id]')).toBe('org1')
    expect(form.get('metadata[plan]')).toBe('pro')
    const headers = captured!.init.headers as Record<string, string>
    expect(headers.Authorization).toBe('Bearer sk_test_123')
    expect(headers['Idempotency-Key']).toBe('ref1')
  })
  it('throws bounded errors on provider failure or a missing url', async () => {
    const p = { orgId: 'o', plan: 'pro' as const, currency: 'USD', amount: 1, email: 'e@x.com', reference: 'r', successUrl: 's', cancelUrl: 'c' }
    await expect(createCheckoutSession(p, (async () => new Response('boom', { status: 500 })) as unknown as typeof fetch)).rejects.toThrow('Stripe checkout failed (500)')
    await expect(createCheckoutSession(p, (async () => new Response('{}', { status: 200 })) as unknown as typeof fetch)).rejects.toThrow('no checkout URL')
  })
  it('looks a session up by encoded id', async () => {
    let url = ''
    await retrieveCheckoutSession('cs 1', (async (u: string | URL | Request) => { url = String(u); return new Response('{"id":"cs 1"}', { status: 200 }) }) as unknown as typeof fetch)
    expect(url).toContain('/checkout/sessions/cs%201')
  })
})

describe('assessStripeSession', () => {
  it('grants a paid session that covers the price in a configured currency', () => {
    expect(assessStripeSession(paidSession, 'cs_1')).toEqual({ ok: true, orgId: 'org1', plan: 'pro' })
    expect(assessStripeSession({ ...paidSession, currency: 'eur', amount_total: 1900 }, 'cs_1').ok).toBe(true)
    expect(assessStripeSession({ ...paidSession, amount_total: 5000 }, 'cs_1').ok).toBe(true)
  })
  it('refuses unpaid, underpaid, unconfigured-currency, mismatched or unattributed sessions', () => {
    const bad = [
      { payment_status: 'unpaid' }, { amount_total: 1999 }, { currency: 'jpy' }, { id: 'cs_other' },
      { metadata: { plan: 'pro' } }, { metadata: { org_id: 'o' } }, { metadata: { org_id: 'o', plan: 'gold' } }, { amount_total: undefined },
    ]
    for (const o of bad) expect(assessStripeSession({ ...paidSession, ...o } as any, 'cs_1').ok).toBe(false)
    // EUR is priced for pro but not enterprise.
    expect(assessStripeSession({ ...paidSession, currency: 'eur', amount_total: 99999, metadata: { org_id: 'o', plan: 'enterprise' } }, 'cs_1').ok).toBe(false)
  })
  it('only the completed and async-succeeded events are candidates', () => {
    expect(isCheckoutPaidEvent({ type: 'checkout.session.completed' })).toBe(true)
    expect(isCheckoutPaidEvent({ type: 'checkout.session.async_payment_succeeded' })).toBe(true)
    expect(isCheckoutPaidEvent({ type: 'checkout.session.expired' })).toBe(false)
    expect(isCheckoutPaidEvent({ type: 'invoice.paid' })).toBe(false)
  })
})

describe('stripe webhook route', () => {
  const body = JSON.stringify(event)
  const orgs = () => ({ organizations: [{ id: 'org1', plan: 'free' }] } as Record<string, Row[]>)

  it('grants the plan Stripe recorded for a signed, paid session', async () => {
    const tables = orgs(); ;(supabaseAdmin as any).from = makeDb(tables)
    expect((await webhook(req(body, sign(body)))).status).toBe(200)
    expect(tables.organizations[0]).toMatchObject({ plan: 'pro', subscription_status: 'active' })
    expect(new Date(tables.organizations[0].current_period_end).getTime()).toBeGreaterThan(Date.now())
    expect(receipts).toHaveLength(1)
    expect(receipts[0]).toMatchObject({ provider: 'stripe', provider_ref: 'cs_1', org_id: 'org1', plan: 'pro', currency: 'USD', amount_minor: 2000 })
  })
  it('fails closed when the verified payment organization no longer exists', async () => {
    const tables: Record<string, Row[]> = { organizations: [] }
    ;(supabaseAdmin as any).from = makeDb(tables)
    const res = await webhook(req(body, sign(body)))
    expect(res.status).toBe(500)
    expect(tables.stripe_webhook_events ?? []).toHaveLength(0)
  })
  it('answers 401 and records nothing on a bad or missing signature', async () => {
    for (const sig of [undefined, sign(body, undefined, 'other'), 'junk']) {
      const tables = orgs(); ;(supabaseAdmin as any).from = makeDb(tables)
      expect((await webhook(req(body, sig))).status).toBe(401)
      expect(tables.stripe_webhook_events).toBeUndefined()
      expect(tables.organizations[0].plan).toBe('free')
    }
  })
  it('answers a duplicate delivery 200 without reprocessing', async () => {
    const tables: Record<string, Row[]> = { ...orgs(), stripe_webhook_events: [{ event_hash: createHash('sha256').update(body).digest('hex') }] }
    ;(supabaseAdmin as any).from = makeDb(tables)
    const res = await webhook(req(body, sign(body)))
    expect(res.status).toBe(200)
    expect((await res.json()).duplicate).toBe(true)
    expect(tables.organizations[0].plan).toBe('free')
  })
  it('fails closed when the replay record cannot be written', async () => {
    ;(supabaseAdmin as any).from = makeDb({}, { insertError: { code: '42P01', message: 'missing' } })
    expect((await webhook(req(body, sign(body)))).status).toBe(500)
  })
  it('ignores unrelated events and sessions that do not qualify', async () => {
    const other = JSON.stringify({ type: 'invoice.paid', data: { object: { id: 'x' } } })
    let tables = orgs(); ;(supabaseAdmin as any).from = makeDb(tables)
    expect((await webhook(req(other, sign(other)))).status).toBe(200)
    expect(tables.organizations[0].plan).toBe('free')
    for (const o of [{ payment_status: 'unpaid' }, { amount_total: 100 }, { currency: 'jpy' }]) {
      stubSession(o)
      tables = orgs(); ;(supabaseAdmin as any).from = makeDb(tables)
      const res = await webhook(req(body, sign(body)))
      expect(res.status).toBe(200)
      expect(await res.json()).toMatchObject({ granted: false })
      expect(tables.organizations[0].plan).toBe('free')
    }
  })
  it('grants what Stripe recorded, not what the event claims', async () => {
    stubSession({ currency: 'usd', amount_total: 20000, metadata: { org_id: 'org1', plan: 'enterprise' } })
    const tables = orgs(); ;(supabaseAdmin as any).from = makeDb(tables)
    expect((await webhook(req(body, sign(body)))).status).toBe(200)
    expect(tables.organizations[0].plan).toBe('enterprise')
  })
  it('on a Stripe outage answers 500 and releases the replay record so the retry works', async () => {
    stubSession('down')
    const tables = orgs(); ;(supabaseAdmin as any).from = makeDb(tables)
    expect((await webhook(req(body, sign(body)))).status).toBe(500)
    expect(tables.stripe_webhook_events ?? []).toHaveLength(0)
    stubSession()
    expect((await webhook(req(body, sign(body)))).status).toBe(200)
    expect(tables.organizations[0].plan).toBe('pro')
  })
  it('a failed plan save answers 500 and releases the record', async () => {
    const tables: Record<string, Row[]> = {}; ;(supabaseAdmin as any).from = makeDb(tables, { updateError: { message: 'x' } })
    expect((await webhook(req(body, sign(body)))).status).toBe(500)
    expect(tables.stripe_webhook_events ?? []).toHaveLength(0)
  })
  it('answers 413 over the body budget', async () => {
    ;(supabaseAdmin as any).from = makeDb({ organizations: [{ id: 'org1', plan: 'free' }] })
    expect((await webhook(req('x'.repeat(300 * 1024), undefined))).status).toBe(413)
  })
})

describe('wiring', () => {
  it('migration is service-role only and the initiate route is owner/admin gated and 503 when off', () => {
    const sql = fs.readFileSync('supabase/migrations/0237_stripe_webhook_replay_guard.sql', 'utf8')
    expect(sql).toContain('enable row level security')
    expect(sql).toContain('revoke all on public.stripe_webhook_events from public, anon, authenticated')
    const route = fs.readFileSync('src/app/api/v1/billing/stripe/initiate/route.ts', 'utf8')
    expect(route).toContain("ctx.role !== 'owner' && ctx.role !== 'admin'")
    expect(route).toContain('status: 503')
  })
})
