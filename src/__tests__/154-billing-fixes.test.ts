import { afterEach, beforeEach, describe, expect, it } from 'bun:test'
import { createHmac } from 'node:crypto'
import { NextRequest } from 'next/server'
import { supabaseAdmin } from '@/lib/db'
import { countExecutionsThisMonth } from '@/lib/plan-limits'
import { POST as webhook } from '@/app/api/v1/billing/paystack/webhook/route'

type Row = Record<string, any>
const original = (supabaseAdmin as any).from
afterEach(() => { ;(supabaseAdmin as any).from = original })

// Small stand-in for supabaseAdmin.from(): eq, in, gte, count, update with an optional forced error.
function makeDb(tables: Record<string, Row[]>, updateError?: { message: string }, updates: Row[] = []) {
  return (table: string) => {
    const filters: Array<(r: Row) => boolean> = []
    let countMode = false, head = false, patch: Row | null = null
    const run = () => {
      if (patch) { updates.push({ table, patch }); return { data: null, error: updateError ?? null } }
      const hit = (tables[table] ?? []).filter(r => filters.every(f => f(r)))
      return { data: head ? null : hit, error: null, ...(countMode ? { count: hit.length } : {}) }
    }
    const b: any = {
      select(_c?: string, o?: { count?: string; head?: boolean }) { if (o?.count) countMode = true; if (o?.head) head = true; return b },
      eq(f: string, v: unknown) { filters.push(r => r[f] === v); return b },
      in(f: string, v: unknown[]) { filters.push(r => v.includes(r[f])); return b },
      gte(f: string, v: string) { filters.push(r => String(r[f]) >= v); return b },
      update(p: Row) { patch = p; return b },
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
  beforeEach(() => { saved = process.env.PAYSTACK_SECRET_KEY; process.env.PAYSTACK_SECRET_KEY = SECRET })
  afterEach(() => { if (saved === undefined) delete process.env.PAYSTACK_SECRET_KEY; else process.env.PAYSTACK_SECRET_KEY = saved })
  const send = (event: string) => {
    const body = JSON.stringify({ event, data: { metadata: { org_id: 'orgA', plan: 'pro' }, plan: null } })
    const sig = createHmac('sha512', SECRET).update(body).digest('hex')
    return webhook(new NextRequest('http://localhost/api/v1/billing/paystack/webhook', { method: 'POST', body, headers: { 'x-paystack-signature': sig } }))
  }

  it('answers success and saves the plan when the update works', async () => {
    const updates: Row[] = []
    ;(supabaseAdmin as any).from = makeDb({}, undefined, updates)
    const res = await send('charge.success')
    expect(res.status).toBe(200)
    expect(updates[0]).toMatchObject({ table: 'organizations', patch: { plan: 'pro', subscription_status: 'active' } })
  })
  it('does not answer success when saving fails, so Paystack tries again', async () => {
    for (const event of ['charge.success', 'subscription.disable', 'invoice.payment_failed']) {
      ;(supabaseAdmin as any).from = makeDb({}, { message: 'db down' })
      expect((await send(event)).status).toBe(500)
    }
  })
})
