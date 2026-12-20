import { supabaseAdmin, TABLES } from '@/lib/db'
import type { BillingPayment, PaymentProvider } from '@/services/billing-ledger'
import { CreditNoteError, issueCreditNote, type BillingCreditNote, type IssueCreditNoteInput } from '@/services/billing-credit-note'

/**
 * Turns a provider's "this was refunded" event into credit notes.
 *
 * Matching: the receipt is stored under the id the checkout used (the Stripe Checkout Session, the Paystack
 * reference). A refund event carries the provider's payment id instead, so Stripe's payment intent is saved in
 * billing_payment_refs when the payment is recorded. A refund is matched by, in order: the payment's own reference,
 * a saved extra id, then a receipt number in the charge metadata (metadata.invoice_id).
 *
 * Idempotency: the provider's refund id is the credit note's refund reference, and the database accepts one note per
 * (payment, refund id), so a retried event adds nothing. Where Stripe sends no refund list, the cumulative refunded
 * amount is used: a retry carries the same total, so it is recognised, and an out-of-order delivery adds nothing.
 */

export type RefundProvider = 'stripe' | 'paystack'

export interface RefundItem { refundRef: string; amountMinor: number; reason: string | null }

export interface ParsedRefundEvent {
  provider: RefundProvider
  /** Provider ids that may identify the original payment. */
  lookupRefs: string[]
  /** metadata.invoice_id: a receipt number, used only when the ids above match nothing. */
  invoiceNumber: string | null
  currency: string
  refunds: RefundItem[]
  /** Used when the event has no refund list: the total refunded so far on the charge. */
  cumulative: { ref: string; totalRefundedMinor: number } | null
  /** Why part or all of the event could not be used. Reported, never thrown. */
  problems: string[]
}

const isPositiveInt = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v > 0
const text = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v.trim() : null)
const asRecord = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' ? v as Record<string, unknown> : {})

/** `charge.refunded`: the event's object is the charge. Returns null when it is not a charge at all. */
export function parseStripeChargeRefunded(event: { type?: string; data?: { object?: unknown } }): ParsedRefundEvent | null {
  if (event?.type !== 'charge.refunded') return null
  const charge = asRecord(event.data?.object)
  const chargeId = text(charge.id)
  if (!chargeId || (charge.object !== undefined && charge.object !== 'charge')) return null
  const intent = typeof charge.payment_intent === 'string' ? text(charge.payment_intent) : text(asRecord(charge.payment_intent).id)
  const problems: string[] = []
  const currency = text(charge.currency)?.toUpperCase() ?? ''
  if (!/^[A-Z]{3}$/.test(currency)) problems.push('The charge has no valid currency')

  const refunds: RefundItem[] = []
  const list = asRecord(charge.refunds).data
  const hasList = Array.isArray(list)
  if (hasList) {
    for (const r of list as unknown[]) {
      const refund = asRecord(r)
      const id = text(refund.id)
      if (!id || !isPositiveInt(refund.amount)) { problems.push('A refund in the list has no usable id or amount'); continue }
      if (refund.status !== undefined && refund.status !== 'succeeded') continue // pending or failed refunds are not credited
      if (typeof refund.currency === 'string' && refund.currency.toUpperCase() !== currency) { problems.push(`Refund ${id} is in a different currency`); continue }
      refunds.push({ refundRef: id, amountMinor: refund.amount, reason: text(refund.reason) })
    }
  }
  const cumulative = !hasList && isPositiveInt(charge.amount_refunded) ? { ref: chargeId, totalRefundedMinor: charge.amount_refunded } : null
  if (!hasList && !cumulative) problems.push('The event lists no refunds and no refunded amount')
  return {
    provider: 'stripe', lookupRefs: [intent, chargeId].filter((x): x is string => !!x),
    invoiceNumber: text(asRecord(charge.metadata).invoice_id), currency, refunds, cumulative, problems,
  }
}

/**
 * `refund.processed`. Paystack's own page documents `data.transaction_reference`, `data.refund_reference` and
 * `data.amount`; other write-ups show `data.transaction.reference`, `data.id` and `data.deducted_amount`. Both are read.
 */
export function parsePaystackRefundProcessed(event: { event?: string; data?: unknown }): ParsedRefundEvent | null {
  if (event?.event !== 'refund.processed') return null
  const data = asRecord(event.data)
  const transaction = asRecord(data.transaction)
  const reference = text(data.transaction_reference) ?? text(transaction.reference)
  if (!reference) return null
  const problems: string[] = []
  const currency = (text(data.currency) ?? text(transaction.currency) ?? '').toUpperCase()
  if (!/^[A-Z]{3}$/.test(currency)) problems.push('The refund has no valid currency')
  if (data.status !== undefined && data.status !== 'processed') problems.push(`The refund status is ${String(data.status)}, not processed`)
  const idRaw = data.refund_reference ?? data.id
  const refundRef = typeof idRaw === 'number' ? String(idRaw) : text(idRaw)
  const amount = Number(data.amount ?? data.deducted_amount)
  const refunds: RefundItem[] = []
  if (!refundRef) problems.push('The event has no refund id, so it cannot be recorded safely; issue the credit note by hand')
  else if (!isPositiveInt(amount)) problems.push('The event has no usable refund amount')
  else if (!problems.some(p => p.includes('not processed'))) refunds.push({ refundRef, amountMinor: amount, reason: null })
  return { provider: 'paystack', lookupRefs: [reference], invoiceNumber: text(asRecord(data.metadata).invoice_id), currency, refunds, cumulative: null, problems }
}

export type RefundSkip = 'payment_not_found' | 'currency_mismatch' | 'exceeds_payment' | 'nothing_new' | 'unusable_event'
export interface RefundOutcome { refundRef: string | null; result: 'recorded' | 'skipped'; skip?: RefundSkip; detail?: string; note?: BillingCreditNote }

export interface RefundDeps {
  findByProviderRef(provider: PaymentProvider, ref: string): Promise<BillingPayment | null>
  findByLinkedRef(provider: PaymentProvider, ref: string): Promise<BillingPayment | null>
  findByInvoiceNumber(invoiceNumber: string, provider: PaymentProvider): Promise<BillingPayment | null>
  creditedTotal(paymentId: string): Promise<number>
  issue(input: IssueCreditNoteInput): Promise<BillingCreditNote>
}

export async function findRefundedPayment(parsed: ParsedRefundEvent, deps: RefundDeps): Promise<BillingPayment | null> {
  for (const ref of parsed.lookupRefs) {
    const direct = await deps.findByProviderRef(parsed.provider, ref); if (direct) return direct
    const linked = await deps.findByLinkedRef(parsed.provider, ref); if (linked) return linked
  }
  return parsed.invoiceNumber ? deps.findByInvoiceNumber(parsed.invoiceNumber, parsed.provider) : null
}

/**
 * Records the credit notes a refund event calls for. Throws only on infrastructure failure (so the webhook answers 500
 * and the provider retries); every other outcome is final and returned.
 */
export async function applyRefundEvent(parsed: ParsedRefundEvent, deps: RefundDeps): Promise<RefundOutcome[]> {
  const unusable = (detail: string): RefundOutcome => ({ refundRef: null, result: 'skipped', skip: 'unusable_event', detail })
  if (parsed.refunds.length === 0 && !parsed.cumulative) return parsed.problems.length ? parsed.problems.map(unusable) : [unusable('The event has nothing to credit')]
  const outcomes: RefundOutcome[] = []

  const payment = await findRefundedPayment(parsed, deps)
  if (!payment) return [{ refundRef: parsed.refunds[0]?.refundRef ?? parsed.cumulative?.ref ?? null, result: 'skipped', skip: 'payment_not_found', detail: `No payment matches ${parsed.lookupRefs.join(', ')}` }]
  if (payment.currency.toUpperCase() !== parsed.currency) {
    return [{ refundRef: null, result: 'skipped', skip: 'currency_mismatch', detail: `Payment is in ${payment.currency}, the refund in ${parsed.currency}` }]
  }

  const items: RefundItem[] = [...parsed.refunds]
  if (parsed.cumulative) {
    const already = await deps.creditedTotal(payment.id)
    const delta = parsed.cumulative.totalRefundedMinor - already
    if (delta <= 0) return [{ refundRef: `${parsed.cumulative.ref}:${parsed.cumulative.totalRefundedMinor}`, result: 'skipped', skip: 'nothing_new', detail: 'These refunds already have credit notes' }]
    items.push({ refundRef: `${parsed.cumulative.ref}:${parsed.cumulative.totalRefundedMinor}`, amountMinor: delta, reason: null })
  }

  for (const item of items) {
    try {
      const note = await deps.issue({ paymentId: payment.id, refundRef: item.refundRef, amountMinor: item.amountMinor, reason: item.reason })
      outcomes.push({ refundRef: item.refundRef, result: 'recorded', note })
    } catch (error) {
      if (error instanceof CreditNoteError && error.code === 'exceeds_payment') {
        outcomes.push({ refundRef: item.refundRef, result: 'skipped', skip: 'exceeds_payment', detail: error.message })
      } else throw error
    }
  }
  return outcomes
}

const PAYMENT_COLUMNS = '*'

export const realRefundDeps: RefundDeps = {
  async findByProviderRef(provider, ref) {
    const { data, error } = await supabaseAdmin.from(TABLES.billing_payments).select(PAYMENT_COLUMNS).eq('provider', provider).eq('provider_ref', ref).maybeSingle()
    if (error) throw new Error(`Could not look up the payment: ${error.message}`)
    return (data as BillingPayment | null) ?? null
  },
  async findByLinkedRef(provider, ref) {
    const { data: link, error } = await supabaseAdmin.from(TABLES.billing_payment_refs).select('payment_id').eq('provider', provider).eq('ref', ref).maybeSingle()
    if (error) throw new Error(`Could not look up the payment reference: ${error.message}`)
    if (!link) return null
    const { data, error: payError } = await supabaseAdmin.from(TABLES.billing_payments).select(PAYMENT_COLUMNS).eq('id', (link as { payment_id: string }).payment_id).maybeSingle()
    if (payError) throw new Error(`Could not look up the payment: ${payError.message}`)
    return (data as BillingPayment | null) ?? null
  },
  async findByInvoiceNumber(invoiceNumber, provider) {
    const { data, error } = await supabaseAdmin.from(TABLES.billing_payments).select(PAYMENT_COLUMNS).eq('invoice_number', invoiceNumber).eq('provider', provider).maybeSingle()
    if (error) throw new Error(`Could not look up the payment: ${error.message}`)
    return (data as BillingPayment | null) ?? null
  },
  async creditedTotal(paymentId) {
    const { data, error } = await supabaseAdmin.from(TABLES.billing_credit_notes).select('amount_minor').eq('payment_id', paymentId)
    if (error) throw new Error(`Could not total the credit notes: ${error.message}`)
    return ((data ?? []) as Array<{ amount_minor: number }>).reduce((sum, row) => sum + Number(row.amount_minor), 0)
  },
  issue: input => issueCreditNote(input),
}

/**
 * Saves an extra provider id for a payment (Stripe's payment intent), so a later refund event can find it.
 * Safe to repeat. Throws if the id already belongs to a different payment, and on any database failure.
 */
export async function linkPaymentRef(paymentId: string, provider: PaymentProvider, ref: string): Promise<void> {
  const { error } = await supabaseAdmin.from(TABLES.billing_payment_refs).insert({ payment_id: paymentId, provider, ref })
  if (!error) return
  if (error.code === '23505') {
    const { data } = await supabaseAdmin.from(TABLES.billing_payment_refs).select('payment_id').eq('provider', provider).eq('ref', ref).maybeSingle()
    if ((data as { payment_id?: string } | null)?.payment_id === paymentId) return
    throw new Error(`Provider reference ${ref} already belongs to a different payment`)
  }
  throw new Error(`Could not save the provider reference: ${error.message}`)
}
