/**
 * Payments ledger and tax: every verified payment becomes one numbered receipt row (see migration
 * 20261211210000_billing_ledger.sql), written once per provider reference, so a provider retry never makes a second receipt.
 *
 * Tax is configuration, not guesswork. Prices are tax-inclusive, so the receipt shows the tax portion extracted from what was paid.
 * Which countries are taxed, and at what rate, is set by the operator in BILLING_TAX_RULES, e.g.
 *   {"NG":{"label":"VAT","rateBps":750},"KE":{"label":"VAT","rateBps":1600},"DE":{"label":"VAT","rateBps":1900,"reverseCharge":true}}
 * A country with no rule gets a receipt that says no tax was collected. Rates and rules are the operator's decision with their accountant.
 */
import { supabaseAdmin, TABLES } from '@/lib/db'

export type PaymentProvider = 'stripe' | 'paystack' | 'flutterwave' | 'mpesa'
export interface TaxRule { label: string; rateBps: number; reverseCharge: boolean }
export interface BillingProfile { legalName: string | null; billingEmail: string | null; addressLine: string | null; city: string | null; postalCode: string | null; country: string | null; taxId: string | null }
export interface TaxResult { taxMinor: number; label: string | null; rateBps: number | null; note: string | null }
export const BILLING_PERIOD_DAYS = 30

/** Invalid entries are dropped, never guessed. */
export function parseTaxRules(raw: string | undefined = process.env.BILLING_TAX_RULES): Record<string, TaxRule> {
  if (!raw) return {}
  let parsed: unknown
  try { parsed = JSON.parse(raw) } catch { return {} }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {}
  const out: Record<string, TaxRule> = {}
  for (const [code, value] of Object.entries(parsed as Record<string, unknown>)) {
    const country = code.trim().toUpperCase()
    const v = value as { label?: unknown; rateBps?: unknown; reverseCharge?: unknown } | null
    if (!/^[A-Z]{2}$/.test(country) || !v || typeof v !== 'object') continue
    if (typeof v.rateBps !== 'number' || !Number.isInteger(v.rateBps) || v.rateBps < 0 || v.rateBps > 10000) continue
    const label = typeof v.label === 'string' && v.label.trim() ? v.label.trim().slice(0, 20) : 'Tax'
    out[country] = { label, rateBps: v.rateBps, reverseCharge: v.reverseCharge === true }
  }
  return out
}

/** Tax already inside a tax-inclusive amount: gross * rate / (1 + rate), rounded to the minor unit. */
export function taxIncluded(grossMinor: number, rateBps: number): number {
  if (!Number.isInteger(grossMinor) || grossMinor <= 0 || rateBps <= 0) return 0
  return Math.round((grossMinor * rateBps) / (10000 + rateBps))
}

export function computeTax(grossMinor: number, profile: Pick<BillingProfile, 'country' | 'taxId'> | null, rules: Record<string, TaxRule>): TaxResult {
  const country = profile?.country?.toUpperCase() ?? null
  if (!country) return { taxMinor: 0, label: null, rateBps: null, note: 'Customer country not provided; no tax calculated' }
  const rule = rules[country]
  if (!rule) return { taxMinor: 0, label: null, rateBps: null, note: 'No tax collected' }
  if (rule.reverseCharge && profile?.taxId) return { taxMinor: 0, label: rule.label, rateBps: 0, note: 'Reverse charge: the customer accounts for the tax' }
  return { taxMinor: taxIncluded(grossMinor, rule.rateBps), label: rule.label, rateBps: rule.rateBps, note: null }
}

/** Providers that report amounts in whole units (Flutterwave, M-Pesa) to minor units, without floating-point drift. */
export function toMinor(majorUnits: number): number {
  return Math.round(Number((majorUnits * 100).toFixed(4)))
}

export interface RecordPaymentInput {
  orgId: string
  provider: PaymentProvider
  providerRef: string
  plan: 'pro' | 'enterprise'
  currency: string
  amountMinor: number
  paidAt?: Date
}

export interface BillingPayment {
  id: string; org_id: string; provider: PaymentProvider; provider_ref: string; plan: string; currency: string
  amount_minor: number; tax_minor: number; tax_label: string | null; tax_rate_bps: number | null; tax_note: string | null
  invoice_number: string; period_start: string; period_end: string; paid_at: string; customer_snapshot: Partial<BillingProfile>; created_at: string
}

export async function loadBillingProfile(orgId: string): Promise<BillingProfile | null> {
  const { data, error } = await supabaseAdmin.from(TABLES.organization_billing_profiles)
    .select('legal_name, billing_email, address_line, city, postal_code, country, tax_id').eq('org_id', orgId).maybeSingle()
  if (error) throw error
  if (!data) return null
  const d = data as Record<string, string | null>
  return { legalName: d.legal_name ?? null, billingEmail: d.billing_email ?? null, addressLine: d.address_line ?? null, city: d.city ?? null, postalCode: d.postal_code ?? null, country: d.country?.trim() || null, taxId: d.tax_id ?? null }
}

/** Throws on failure so the webhook answers 500 and the provider retries; calling again for the same reference is safe. */
export async function recordBillingPayment(input: RecordPaymentInput): Promise<BillingPayment> {
  if (!Number.isInteger(input.amountMinor) || input.amountMinor <= 0) throw new Error('Payment amount must be a positive whole number of minor units')
  const paidAt = input.paidAt ?? new Date()
  const profile = await loadBillingProfile(input.orgId)
  const tax = computeTax(input.amountMinor, profile, parseTaxRules())
  const { data, error } = await supabaseAdmin.rpc('record_billing_payment', {
    p_org_id: input.orgId, p_provider: input.provider, p_provider_ref: input.providerRef, p_plan: input.plan,
    p_currency: input.currency.toUpperCase(), p_amount_minor: input.amountMinor,
    p_tax_minor: tax.taxMinor, p_tax_label: tax.label, p_tax_rate_bps: tax.rateBps, p_tax_note: tax.note,
    p_period_start: paidAt.toISOString(), p_period_end: new Date(paidAt.getTime() + BILLING_PERIOD_DAYS * 86_400_000).toISOString(),
    p_paid_at: paidAt.toISOString(), p_customer: profile ?? {},
  })
  if (error || !data) throw new Error(`Could not record the payment: ${error?.message ?? 'no row returned'}`)
  return data as BillingPayment
}
