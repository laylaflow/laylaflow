// Refund events become credit notes: parsing, matching a refund to its receipt, full and partial refunds,
// duplicate and out-of-order deliveries, and how the two webhooks are wired.
import { describe, expect, it } from 'bun:test'
import fs from 'node:fs'
import type { BillingPayment } from '@/services/billing-ledger'
import { CreditNoteError, type BillingCreditNote, type IssueCreditNoteInput } from '@/services/billing-credit-note'
import { applyRefundEvent, parsePaystackRefundProcessed, parseStripeChargeRefunded, type RefundDeps } from '@/services/billing-refunds'

const payment = (over: Partial<BillingPayment> = {}): BillingPayment => ({
  id: 'pay1', org_id: 'org1', provider: 'stripe', provider_ref: 'cs_1', plan: 'pro', currency: 'USD', amount_minor: 10000, tax_minor: 0, tax_label: null,
  tax_rate_bps: null, tax_note: null, invoice_number: 'LF-2026-000001', period_start: '2026-12-01T00:00:00Z', period_end: '2026-12-31T00:00:00Z',
  paid_at: '2026-12-01T00:00:00Z', customer_snapshot: {}, created_at: '2026-12-01T00:00:00Z', ...over,
})

/** The database's rules, in memory: one note per (payment, refund id), never more than was paid. */
function fakeDb(payments: BillingPayment[], links: Record<string, string> = {}) {
  const notes: BillingCreditNote[] = []
  const deps: RefundDeps = {
    findByProviderRef: async (provider, ref) => payments.find(p => p.provider === provider && p.provider_ref === ref) ?? null,
    findByLinkedRef: async (provider, ref) => { const id = links[`${provider}:${ref}`]; return payments.find(p => p.id === id) ?? null },
    findByInvoiceNumber: async (n, provider) => payments.find(p => p.invoice_number === n && p.provider === provider) ?? null,
    creditedTotal: async id => notes.filter(n => n.payment_id === id).reduce((s, n) => s + n.amount_minor, 0),
    issue: async (input: IssueCreditNoteInput) => {
      const pay = payments.find(p => p.id === input.paymentId)!
      const existing = notes.find(n => n.payment_id === input.paymentId && n.refund_ref === input.refundRef)
      if (existing) return existing
      if (notes.filter(n => n.payment_id === input.paymentId).reduce((s, n) => s + n.amount_minor, 0) + input.amountMinor > pay.amount_minor) throw new CreditNoteError('exceeds_payment')
      const note: BillingCreditNote = { id: `n${notes.length + 1}`, org_id: pay.org_id, payment_id: pay.id, refund_ref: input.refundRef, credit_note_number: `LF-CN-2026-${String(notes.length + 1).padStart(6, '0')}`, currency: pay.currency, amount_minor: input.amountMinor, tax_minor: 0, reason: input.reason ?? null, issued_at: '2026-12-05T00:00:00Z', created_at: '2026-12-05T00:00:00Z' }
      notes.push(note); return note
    },
  }
  return { deps, notes }
}

const charge = (over: Record<string, unknown> = {}) => ({
  type: 'charge.refunded',
  data: { object: { id: 'ch_1', object: 'charge', payment_intent: 'pi_1', currency: 'usd', amount: 10000, amount_refunded: 10000, metadata: {}, refunds: { data: [{ id: 're_1', amount: 10000, currency: 'usd', status: 'succeeded', reason: 'requested_by_customer' }] }, ...over } },
})
const parsed = (event: unknown) => parseStripeChargeRefunded(event as never)!

describe('Stripe charge.refunded', () => {
  it('a full refund becomes one credit note for the whole payment', async () => {
    const db = fakeDb([payment()], { 'stripe:pi_1': 'pay1' })
    const out = await applyRefundEvent(parsed(charge()), db.deps)
    expect(out.map(o => o.result)).toEqual(['recorded'])
    expect(db.notes).toHaveLength(1)
    expect(db.notes[0]).toMatchObject({ payment_id: 'pay1', refund_ref: 're_1', amount_minor: 10000, reason: 'requested_by_customer' })
  })

  it('partial refunds each get their own note, and the same refund is never noted twice', async () => {
    const db = fakeDb([payment()], { 'stripe:pi_1': 'pay1' })
    const first = charge({ amount_refunded: 3000, refunds: { data: [{ id: 're_1', amount: 3000, currency: 'usd', status: 'succeeded' }] } })
    const second = charge({ amount_refunded: 8000, refunds: { data: [{ id: 're_2', amount: 5000, currency: 'usd', status: 'succeeded' }, { id: 're_1', amount: 3000, currency: 'usd', status: 'succeeded' }] } })
    await applyRefundEvent(parsed(first), db.deps)
    await applyRefundEvent(parsed(second), db.deps) // lists re_1 again: it must not be noted again
    expect(db.notes.map(n => [n.refund_ref, n.amount_minor])).toEqual([['re_1', 3000], ['re_2', 5000]])
  })

  it('a duplicate delivery of the same event adds nothing', async () => {
    const db = fakeDb([payment()], { 'stripe:pi_1': 'pay1' })
    await applyRefundEvent(parsed(charge()), db.deps)
    const again = await applyRefundEvent(parsed(charge()), db.deps)
    expect(db.notes).toHaveLength(1)
    expect(again[0].result).toBe('recorded') // returns the same note
    expect(again[0].note?.id).toBe(db.notes[0].id)
  })

  it('without a refund list, the cumulative total decides: retries and late events add nothing', async () => {
    const db = fakeDb([payment()], { 'stripe:pi_1': 'pay1' })
    const noList = (total: number) => charge({ amount_refunded: total, refunds: undefined })
    await applyRefundEvent(parsed(noList(3000)), db.deps)
    expect((await applyRefundEvent(parsed(noList(3000)), db.deps))[0].skip).toBe('nothing_new') // retry
    await applyRefundEvent(parsed(noList(8000)), db.deps)
    expect((await applyRefundEvent(parsed(noList(3000)), db.deps))[0].skip).toBe('nothing_new') // arrived late
    expect(db.notes.map(n => n.amount_minor)).toEqual([3000, 5000])
  })

  it('does not credit pending or failed refunds', () => {
    const p = parsed(charge({ refunds: { data: [{ id: 're_p', amount: 100, currency: 'usd', status: 'pending' }, { id: 're_f', amount: 100, currency: 'usd', status: 'failed' }, { id: 're_ok', amount: 100, currency: 'usd', status: 'succeeded' }] } }))
    expect(p.refunds.map(r => r.refundRef)).toEqual(['re_ok'])
  })

  it('finds the receipt by the saved payment intent, then the charge id, then metadata.invoice_id', async () => {
    const byIntent = fakeDb([payment()], { 'stripe:pi_1': 'pay1' })
    expect((await applyRefundEvent(parsed(charge()), byIntent.deps))[0].result).toBe('recorded')
    const byCharge = fakeDb([payment()], { 'stripe:ch_1': 'pay1' })
    expect((await applyRefundEvent(parsed(charge({ payment_intent: null })), byCharge.deps))[0].result).toBe('recorded')
    const byInvoice = fakeDb([payment()])
    expect((await applyRefundEvent(parsed(charge({ metadata: { invoice_id: 'LF-2026-000001' } })), byInvoice.deps))[0].result).toBe('recorded')
  })

  it('reports a refund it cannot match instead of guessing', async () => {
    const db = fakeDb([payment()])
    const out = await applyRefundEvent(parsed(charge({ metadata: { invoice_id: 'LF-2026-999999' } })), db.deps)
    expect(out[0]).toMatchObject({ result: 'skipped', skip: 'payment_not_found' })
    expect(db.notes).toHaveLength(0)
  })

  it('refuses a refund in another currency', async () => {
    const db = fakeDb([payment({ currency: 'NGN' })], { 'stripe:pi_1': 'pay1' })
    const out = await applyRefundEvent(parsed(charge()), db.deps)
    expect(out[0].skip).toBe('currency_mismatch')
    expect(db.notes).toHaveLength(0)
  })

  it('never credits more than was paid, and reports it', async () => {
    const db = fakeDb([payment({ amount_minor: 5000 })], { 'stripe:pi_1': 'pay1' })
    const out = await applyRefundEvent(parsed(charge()), db.deps)
    expect(out[0]).toMatchObject({ result: 'skipped', skip: 'exceeds_payment' })
    expect(db.notes).toHaveLength(0)
  })

  it('lets an infrastructure failure through so the webhook answers 500 and Stripe retries', async () => {
    const db = fakeDb([payment()], { 'stripe:pi_1': 'pay1' })
    db.deps.issue = async () => { throw new Error('connection reset') }
    await expect(applyRefundEvent(parsed(charge()), db.deps)).rejects.toThrow('connection reset')
  })

  it('ignores other event types and non-charge objects', () => {
    expect(parseStripeChargeRefunded({ type: 'charge.succeeded', data: { object: { id: 'ch_1' } } })).toBeNull()
    expect(parseStripeChargeRefunded({ type: 'charge.refunded', data: { object: { id: 'cs_1', object: 'checkout.session' } } })).toBeNull()
    expect(parseStripeChargeRefunded({ type: 'charge.refunded', data: {} })).toBeNull()
  })
})

describe('Paystack refund.processed', () => {
  const docs = (over: Record<string, unknown> = {}) => ({ event: 'refund.processed', data: { status: 'processed', transaction_reference: 'ref_1', refund_reference: 'rf_1', amount: '4000', currency: 'NGN', ...over } })
  const pay = () => payment({ provider: 'paystack', provider_ref: 'ref_1', currency: 'NGN', amount_minor: 10000 })

  it('reads the shape on Paystack\'s own page, with the amount as a string', async () => {
    const db = fakeDb([pay()])
    const p = parsePaystackRefundProcessed(docs())!
    expect(p.refunds).toEqual([{ refundRef: 'rf_1', amountMinor: 4000, reason: null }])
    await applyRefundEvent(p, db.deps)
    expect(db.notes[0]).toMatchObject({ refund_ref: 'rf_1', amount_minor: 4000 })
  })

  it('also reads the nested shape (transaction.reference, id, deducted_amount)', () => {
    const p = parsePaystackRefundProcessed({ event: 'refund.processed', data: { id: 998877, deducted_amount: 2500, currency: 'ngn', transaction: { reference: 'ref_1' } } })!
    expect(p.lookupRefs).toEqual(['ref_1'])
    expect(p.refunds).toEqual([{ refundRef: '998877', amountMinor: 2500, reason: null }])
    expect(p.currency).toBe('NGN')
  })

  it('a partial then a full remainder, and a retry, give exactly two notes', async () => {
    const db = fakeDb([pay()])
    await applyRefundEvent(parsePaystackRefundProcessed(docs())!, db.deps)
    await applyRefundEvent(parsePaystackRefundProcessed(docs())!, db.deps) // retry
    await applyRefundEvent(parsePaystackRefundProcessed(docs({ refund_reference: 'rf_2', amount: 6000 }))!, db.deps)
    expect(db.notes.map(n => [n.refund_ref, n.amount_minor])).toEqual([['rf_1', 4000], ['rf_2', 6000]])
  })

  it('does not guess when there is no refund id, or the refund is not processed', async () => {
    const db = fakeDb([pay()])
    const noId = parsePaystackRefundProcessed(docs({ refund_reference: null }))!
    expect((await applyRefundEvent(noId, db.deps))[0].skip).toBe('unusable_event')
    const pending = parsePaystackRefundProcessed(docs({ status: 'pending' }))!
    expect((await applyRefundEvent(pending, db.deps))[0].skip).toBe('unusable_event')
    expect(db.notes).toHaveLength(0)
  })

  it('ignores other events and events with no transaction reference', () => {
    expect(parsePaystackRefundProcessed({ event: 'refund.pending', data: {} })).toBeNull()
    expect(parsePaystackRefundProcessed({ event: 'refund.processed', data: { amount: 1 } })).toBeNull()
  })
})

describe('how the webhooks are wired', () => {
  const stripe = fs.readFileSync('src/app/api/v1/billing/stripe/webhook/route.ts', 'utf8')
  const paystack = fs.readFileSync('src/app/api/v1/billing/paystack/webhook/route.ts', 'utf8')
  const migration = fs.readFileSync('supabase/migrations/20261214210000_billing_payment_refs.sql', 'utf8')

  it('Stripe handles charge.refunded before the paid-event filter, and retries on a database failure', () => {
    const refund = stripe.indexOf("event.type === 'charge.refunded'")
    expect(refund).toBeGreaterThan(-1)
    expect(refund).toBeLessThan(stripe.indexOf('if (!isCheckoutPaidEvent(event))'))
    const block = stripe.slice(refund, stripe.indexOf('if (!isCheckoutPaidEvent(event))'))
    expect(block).toContain('applyRefundEvent(parsed, realRefundDeps)')
    expect(block).toContain('releaseWebhookReplayRecord')
    expect(block).toContain('status: 500')
  })
  it('Stripe saves the payment intent right after recording the payment', () => {
    const record = stripe.indexOf('await recordBillingPayment(')
    const link = stripe.indexOf("linkPaymentRef(payment.id, 'stripe', intent)")
    expect(record).toBeGreaterThan(-1)
    expect(link).toBeGreaterThan(record)
  })
  it('Paystack handles refund.processed before it demands our org_id metadata', () => {
    const refund = paystack.indexOf("payload.event === 'refund.processed'")
    expect(refund).toBeGreaterThan(-1)
    expect(refund).toBeLessThan(paystack.indexOf('no org_id in metadata'))
    const block = paystack.slice(refund, paystack.indexOf('Extract the org_id'))
    expect(block).toContain('releaseWebhookReplayRecord')
    expect(block).toContain('status: 500')
  })
  it('the references table is append-only for the service role and closed to everyone else', () => {
    expect(migration).toContain('GRANT SELECT, INSERT ON TABLE public.billing_payment_refs TO service_role')
    expect(migration).toContain('REVOKE ALL ON TABLE public.billing_payment_refs FROM anon, authenticated')
    expect(migration).toContain('ENABLE ROW LEVEL SECURITY')
    expect(migration).toContain('PRIMARY KEY (provider, ref)')
    expect(migration).not.toMatch(/GRANT[^;]*(UPDATE|DELETE)/)
  })
  it('the ledger tables lose service-role write privileges; only the definer functions write', () => {
    const sql = fs.readFileSync('supabase/migrations/20261214220000_billing_ledger_append_only.sql', 'utf8')
    for (const table of ['billing_payments', 'billing_credit_notes', 'billing_invoice_counters', 'billing_credit_note_counters']) {
      expect(sql).toContain(table)
    }
    expect(sql).toMatch(/REVOKE\s+INSERT,\s*UPDATE,\s*DELETE,\s*TRUNCATE/)
    expect(sql).toMatch(/FROM\s+service_role/)
    expect(sql).not.toMatch(/GRANT/)
  })
})
