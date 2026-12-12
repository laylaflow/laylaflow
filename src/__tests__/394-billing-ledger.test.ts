// Payments ledger: tax maths, configuration parsing, receipt rendering, and the database function's guarantees (as written in the migration).
import { describe, expect, it } from 'bun:test'
import fs from 'node:fs'
import { computeTax, parseTaxRules, taxIncluded, toMinor, type TaxRule } from '@/services/billing-ledger'
import { escapeHtml, formatMinor, renderReceiptHtml, sellerFromEnv } from '@/services/billing-receipt'

const rules: Record<string, TaxRule> = {
  NG: { label: 'VAT', rateBps: 750, reverseCharge: false },
  DE: { label: 'VAT', rateBps: 1900, reverseCharge: true },
  ZA: { label: 'VAT', rateBps: 1500, reverseCharge: false },
}

describe('tax already inside a tax-inclusive price', () => {
  it('extracts gross*rate/(1+rate) and rounds to the minor unit', () => {
    expect(taxIncluded(10750, 750)).toBe(750)
    expect(taxIncluded(11900, 1900)).toBe(1900)
    expect(taxIncluded(2000, 1500)).toBe(261)
    expect(taxIncluded(2000, 0)).toBe(0)
    expect(taxIncluded(0, 1500)).toBe(0)
    expect(taxIncluded(-5, 1500)).toBe(0)
    expect(taxIncluded(10.5, 1500)).toBe(0)
  })
  it('never exceeds the amount paid, whatever the rate', () => {
    for (const rate of [1, 750, 1900, 10000]) for (const gross of [1, 2, 99, 2000, 260000]) {
      expect(taxIncluded(gross, rate)).toBeLessThanOrEqual(gross)
    }
  })
})

describe('which tax applies', () => {
  it('uses the customer country rule', () => {
    expect(computeTax(2000, { country: 'ZA', taxId: null }, rules)).toEqual({ taxMinor: 261, label: 'VAT', rateBps: 1500, note: null })
    expect(computeTax(2000, { country: 'za', taxId: null }, rules).taxMinor).toBe(261)
  })
  it('says so plainly when there is no rule or no country; never guesses', () => {
    expect(computeTax(2000, { country: 'FR', taxId: null }, rules)).toMatchObject({ taxMinor: 0, label: null, note: 'No tax collected' })
    expect(computeTax(2000, null, rules).note).toContain('country not provided')
    expect(computeTax(2000, { country: null, taxId: 'X' }, rules).taxMinor).toBe(0)
  })
  it('reverse charge applies only with a tax id, and only where the rule allows it', () => {
    expect(computeTax(2000, { country: 'DE', taxId: 'DE123456789' }, rules)).toMatchObject({ taxMinor: 0, rateBps: 0, note: expect.stringContaining('Reverse charge') })
    expect(computeTax(2000, { country: 'DE', taxId: null }, rules).taxMinor).toBeGreaterThan(0)
    expect(computeTax(2000, { country: 'NG', taxId: 'ABC' }, rules).taxMinor).toBeGreaterThan(0)
  })
})

describe('tax rule configuration', () => {
  it('parses valid rules and drops invalid ones', () => {
    const parsed = parseTaxRules(JSON.stringify({ ng: { label: 'VAT', rateBps: 750 }, KE: { rateBps: 1600 }, XX1: { rateBps: 5 }, DE: { rateBps: 99999 }, FR: { rateBps: 7.5 }, ZA: 'x', GB: { rateBps: 2000, reverseCharge: true, label: 'A very long label that gets cut' } }))
    expect(Object.keys(parsed).sort()).toEqual(['GB', 'KE', 'NG'])
    expect(parsed.KE.label).toBe('Tax')
    expect(parsed.GB.reverseCharge).toBe(true)
    expect(parsed.GB.label.length).toBeLessThanOrEqual(20)
  })
  it('treats missing or broken configuration as no rules', () => {
    expect(parseTaxRules(undefined)).toEqual({})
    expect(parseTaxRules('not json')).toEqual({})
    expect(parseTaxRules('[1]')).toEqual({})
  })
})

describe('amounts', () => {
  it('converts whole units to minor units without floating-point drift', () => {
    expect(toMinor(2600)).toBe(260000)
    expect(toMinor(19.99)).toBe(1999)
    expect(toMinor(0.1 + 0.2)).toBe(30)
    expect(toMinor(1.005)).toBe(101)
  })
})

describe('receipt', () => {
  const payment = {
    id: 'p1', org_id: 'org1', provider: 'stripe' as const, provider_ref: 'cs_<1>', plan: 'pro', currency: 'USD', amount_minor: 2000, tax_minor: 261, tax_label: 'VAT', tax_rate_bps: 1500, tax_note: null,
    invoice_number: 'LF-2026-000007', period_start: '2026-12-05T10:00:00Z', period_end: '2027-01-04T10:00:00Z', paid_at: '2026-12-05T10:00:00Z', created_at: '2026-12-05T10:00:01Z',
    customer_snapshot: { legalName: 'Acme <script>alert(1)</script> Ltd', addressLine: '1 "Main" St', city: 'Lagos', country: 'NG', taxId: 'TIN-1', billingEmail: 'a@acme.com', postalCode: null },
  }
  const html = renderReceiptHtml(payment, { name: 'LaylaFlow Inc', address: null, taxId: null })
  it('shows number, split of net, tax and total', () => {
    expect(html).toContain('LF-2026-000007')
    expect(html).toContain('$17.39')
    expect(html).toContain('$2.61')
    expect(html).toContain('$20.00')
    expect(html).toContain('VAT (15%, included)')
    expect(html).toContain('2026-12-05 to 2027-01-04')
  })
  it('escapes everything that came from a customer or provider', () => {
    expect(html).not.toContain('<script>')
    expect(html).toContain('Acme &lt;script&gt;')
    expect(html).toContain('cs_&lt;1&gt;')
    expect(html).toContain('1 &quot;Main&quot; St')
    expect(escapeHtml(`<>&"'`)).toBe('&lt;&gt;&amp;&quot;&#39;')
    expect(html).not.toMatch(/<script|<img|<link|src=|href=/)
  })
  it('states when no tax was collected', () => {
    const none = renderReceiptHtml({ ...payment, tax_minor: 0, tax_label: null, tax_rate_bps: null, tax_note: 'No tax collected' }, sellerFromEnv({}))
    expect(none).toContain('No tax collected')
    expect(none).not.toContain('included)')
    expect(none).toContain('LaylaFlow')
  })
  it('formats money safely even for an unknown currency code', () => {
    expect(formatMinor(1999, 'USD')).toBe('$19.99')
    expect(formatMinor(1999, 'ZZZ!')).toContain('19.99')
  })
})

describe('database guarantees written in the migration', () => {
  const sql = fs.readFileSync('supabase/migrations/20261211210000_billing_ledger.sql', 'utf8')
  it('one receipt per provider reference, gapless numbers taken in the same transaction', () => {
    expect(sql).toContain('UNIQUE (provider, provider_ref)')
    expect(sql).toContain('pg_advisory_xact_lock')
    expect(sql).toContain("'LF-' || yr || '-' || lpad(n::text, 6, '0')")
    expect(sql).toContain('invoice_number text NOT NULL UNIQUE')
  })
  it('is append-only and writable only through the function', () => {
    expect(sql).toContain('GRANT SELECT ON TABLE public.billing_payments TO service_role')
    expect(sql).not.toMatch(/GRANT[^;]*(UPDATE|DELETE)[^;]*billing_payments/)
    expect(sql).toContain('FROM PUBLIC, anon, authenticated')
    expect(sql).toContain('ENABLE ROW LEVEL SECURITY')
    expect(sql).toContain('tax_minor <= amount_minor')
  })
  it('every payment webhook records a receipt after granting the plan', () => {
    for (const [file, provider] of [['stripe/webhook', 'stripe'], ['paystack/webhook', 'paystack'], ['flutterwave/webhook', 'flutterwave'], ['mpesa/callback', 'mpesa']]) {
      const src = fs.readFileSync(`src/app/api/v1/billing/${file}/route.ts`, 'utf8')
      expect(src).toContain('recordBillingPayment(')
      expect(src).toContain(`provider: '${provider}'`)
      expect(src.indexOf('recordBillingPayment(')).toBeGreaterThan(src.indexOf('restorePlanPausedWorkflows('))
    }
  })
})
