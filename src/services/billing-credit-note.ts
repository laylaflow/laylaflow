import { supabaseAdmin } from '@/lib/db'
import type { BillingPayment } from '@/services/billing-ledger'
import { escapeHtml, formatMinor, type Seller } from '@/services/billing-receipt'

export interface BillingCreditNote {
  id: string; org_id: string; payment_id: string; refund_ref: string; credit_note_number: string; currency: string
  amount_minor: number; tax_minor: number; reason: string | null; issued_at: string; created_at: string
}

export type CreditNoteFailure = 'amount_invalid' | 'payment_not_found' | 'exceeds_payment'

/** The message of each refusal the database function can give, in words an operator can act on. */
export const CREDIT_NOTE_MESSAGES: Record<CreditNoteFailure, string> = {
  amount_invalid: 'The refund amount must be a positive whole number of minor units.',
  payment_not_found: 'No payment with that id exists.',
  exceeds_payment: 'Credit notes for this payment would add up to more than was paid.',
}

export class CreditNoteError extends Error {
  constructor(readonly code: CreditNoteFailure) { super(CREDIT_NOTE_MESSAGES[code]) }
}

export function creditNoteFailureFrom(message: string | undefined): CreditNoteFailure | null {
  const m = /credit_note_(amount_invalid|payment_not_found|exceeds_payment)/.exec(message ?? '')
  return m ? (m[1] as CreditNoteFailure) : null
}

export interface IssueCreditNoteInput { paymentId: string; refundRef: string; amountMinor: number; reason?: string | null; issuedAt?: Date }

/**
 * Issues a credit note for part or all of a payment. Calling again with the same refund reference returns the
 * same note. Known refusals throw CreditNoteError; anything else throws a plain Error.
 */
export interface RpcClient { rpc: (name: string, args: Record<string, unknown>) => PromiseLike<{ data: unknown; error: { message: string } | null }> }

export async function issueCreditNote(input: IssueCreditNoteInput, client: RpcClient = supabaseAdmin as unknown as RpcClient): Promise<BillingCreditNote> {
  if (!Number.isSafeInteger(input.amountMinor) || input.amountMinor <= 0) throw new CreditNoteError('amount_invalid')
  const refundRef = input.refundRef.trim()
  if (!refundRef || refundRef.length > 200) throw new Error('The refund reference must be 1 to 200 characters')
  const reason = input.reason?.trim() ? input.reason.trim().slice(0, 300) : null
  const { data, error } = await client.rpc('issue_billing_credit_note', {
    p_payment_id: input.paymentId, p_refund_ref: refundRef, p_amount_minor: input.amountMinor,
    p_reason: reason, p_issued_at: (input.issuedAt ?? new Date()).toISOString(),
  })
  if (error) {
    const known = creditNoteFailureFrom(error.message)
    if (known) throw new CreditNoteError(known)
    throw new Error(`Could not issue the credit note: ${error.message}`)
  }
  if (!data) throw new Error('Could not issue the credit note: no row returned')
  return data as BillingCreditNote
}

const day = (iso: string) => iso.slice(0, 10)

/** A printable credit note. Same safety rules as the receipt: everything is escaped, no script, no outside resource. */
export function renderCreditNoteHtml(note: BillingCreditNote, payment: BillingPayment, seller: Seller): string {
  const c = payment.customer_snapshot || {}
  const lines = [c.legalName, c.addressLine, [c.postalCode, c.city].filter(Boolean).join(' '), c.country, c.billingEmail].filter(Boolean)
  const net = note.amount_minor - note.tax_minor
  const row = (label: string, value: string, strong = false) => `<tr${strong ? ' class="total"' : ''}><td>${escapeHtml(label)}</td><td class="num">${escapeHtml(value)}</td></tr>`
  const taxRow = payment.tax_label && note.tax_minor > 0 ? row(`${payment.tax_label} returned`, formatMinor(note.tax_minor, note.currency)) : ''
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Credit note ${escapeHtml(note.credit_note_number)}</title>
<style>body{font:15px/1.5 system-ui,sans-serif;color:#111;max-width:720px;margin:32px auto;padding:0 20px}h1{font-size:22px;margin:0}.meta{color:#555}.grid{display:grid;grid-template-columns:1fr 1fr;gap:24px;margin:24px 0}table{width:100%;border-collapse:collapse}td{padding:8px 0;border-bottom:1px solid #ddd}.num{text-align:right;font-variant-numeric:tabular-nums}.total td{font-weight:700;border-bottom:2px solid #111}.note{color:#555;font-size:13px;margin-top:16px}@media print{body{margin:0}}</style></head><body>
<h1>Credit note ${escapeHtml(note.credit_note_number)}</h1><p class="meta">Issued ${escapeHtml(day(note.issued_at))} · against receipt ${escapeHtml(payment.invoice_number)} · refund reference ${escapeHtml(note.refund_ref)}</p>
<div class="grid"><div><strong>From</strong><br>${escapeHtml(seller.name)}${seller.address ? `<br>${escapeHtml(seller.address)}` : ''}${seller.taxId ? `<br>Tax ID: ${escapeHtml(seller.taxId)}` : ''}</div>
<div><strong>Credited to</strong><br>${lines.length ? lines.map(escapeHtml).join('<br>') : 'Not provided'}${c.taxId ? `<br>Tax ID: ${escapeHtml(c.taxId)}` : ''}</div></div>
<table>${row(`Refund of LaylaFlow ${payment.plan} plan, ${day(payment.period_start)} to ${day(payment.period_end)}`, formatMinor(net, note.currency))}${taxRow}${row('Total refunded', formatMinor(note.amount_minor, note.currency), true)}</table>
${note.reason ? `<p class="note">Reason: ${escapeHtml(note.reason)}</p>` : ''}
<p class="note">This credit note reverses part or all of the receipt above. The original receipt is unchanged. Keep both for your accounts.</p></body></html>`
}
