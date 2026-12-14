// Credit notes for refunds: the database function's rules (as written in the migration), the service's refusals,
// the printable document, and who may issue or read one.
import { describe, expect, it } from 'bun:test'
import fs from 'node:fs'
import type { BillingPayment } from '@/services/billing-ledger'
import { CREDIT_NOTE_MESSAGES, CreditNoteError, creditNoteFailureFrom, issueCreditNote, renderCreditNoteHtml, type BillingCreditNote } from '@/services/billing-credit-note'

const migration = fs.readFileSync('supabase/migrations/20261213210000_billing_credit_notes.sql', 'utf8')
const issueRoute = fs.readFileSync('src/app/api/v1/billing/payments/[id]/credit-notes/route.ts', 'utf8')
const readRoute = fs.readFileSync('src/app/api/v1/billing/credit-notes/[id]/route.ts', 'utf8')
const listRoute = fs.readFileSync('src/app/api/v1/billing/credit-notes/route.ts', 'utf8')
const card = fs.readFileSync('src/components/settings/billing-details-card.tsx', 'utf8')

const payment: BillingPayment = {
  id: 'p1', org_id: 'org1', provider: 'stripe', provider_ref: 'cs_1', plan: 'pro', currency: 'USD', amount_minor: 10750,
  tax_minor: 750, tax_label: 'VAT', tax_rate_bps: 750, tax_note: null, invoice_number: 'LF-2026-000001',
  period_start: '2026-12-01T00:00:00Z', period_end: '2026-12-31T00:00:00Z', paid_at: '2026-12-01T00:00:00Z',
  customer_snapshot: { legalName: 'Acme <script>alert(1)</script> Ltd', country: 'NG' }, created_at: '2026-12-01T00:00:00Z',
}
const note: BillingCreditNote = {
  id: 'n1', org_id: 'org1', payment_id: 'p1', refund_ref: 're_1<b>', credit_note_number: 'LF-CN-2026-000001', currency: 'USD',
  amount_minor: 5000, tax_minor: 349, reason: 'Duplicate "charge" & <i>more</i>', issued_at: '2026-12-05T10:00:00Z', created_at: '2026-12-05T10:00:00Z',
}
const seller = { name: 'LaylaFlow', address: null, taxId: null }

function stubRpc(result: { data?: unknown; error?: { message: string } | null }) {
  const calls: Array<{ name: string; args: Record<string, any> }> = []
  const client = { rpc: async (name: string, args: Record<string, any>) => { calls.push({ name, args }); return { data: result.data ?? null, error: result.error ?? null } } }
  return { calls, client, restore: () => {} }
}

describe('the database function', () => {
  it('is the only writer: callers cannot touch the tables or run the function', () => {
    expect(migration).toContain('REVOKE ALL ON TABLE public.billing_credit_note_counters, public.billing_credit_notes FROM anon, authenticated')
    expect(migration).toContain('GRANT SELECT ON TABLE public.billing_credit_notes TO service_role')
    expect(migration).not.toMatch(/GRANT (INSERT|UPDATE|DELETE)/)
    expect(migration).toContain('REVOKE ALL ON FUNCTION public.issue_billing_credit_note(uuid,text,bigint,text,timestamptz) FROM PUBLIC, anon, authenticated')
    expect(migration).toContain('ENABLE ROW LEVEL SECURITY')
  })
  it('serialises refunds of one payment, refuses over-refunds and is safe to repeat', () => {
    expect(migration).toContain('FOR UPDATE')
    expect(migration).toContain('credit_note_exceeds_payment')
    expect(migration).toContain('UNIQUE (payment_id, refund_ref)')
    expect(migration).toContain('WHERE payment_id = p_payment_id AND refund_ref = p_refund_ref')
  })
  it('returns the tax that is left on the last refund so the notes add up to the receipt', () => {
    expect(migration).toContain('IF already + p_amount_minor = pay.amount_minor THEN')
  })
  it('keeps the payment row if a note exists (no cascade from payment to note)', () => {
    expect(migration).toContain('REFERENCES public.billing_payments(id) ON DELETE RESTRICT')
  })
})

describe('issuing a credit note', () => {
  it('maps the database refusals to known failures', () => {
    expect(creditNoteFailureFrom('credit_note_exceeds_payment')).toBe('exceeds_payment')
    expect(creditNoteFailureFrom('error: credit_note_payment_not_found (x)')).toBe('payment_not_found')
    expect(creditNoteFailureFrom('credit_note_amount_invalid')).toBe('amount_invalid')
    expect(creditNoteFailureFrom('connection reset')).toBeNull()
    expect(creditNoteFailureFrom(undefined)).toBeNull()
  })
  it('rejects a bad amount before asking the database', async () => {
    const stub = stubRpc({ data: note })
    try {
      for (const amountMinor of [0, -5, 1.5, NaN, Number.MAX_SAFE_INTEGER + 2]) {
        await expect(issueCreditNote({ paymentId: 'p1', refundRef: 're_1', amountMinor }, stub.client)).rejects.toBeInstanceOf(CreditNoteError)
      }
      expect(stub.calls.length).toBe(0)
    } finally { stub.restore() }
  })
  it('rejects an empty or oversized refund reference', async () => {
    const stub = stubRpc({ data: note })
    try {
      await expect(issueCreditNote({ paymentId: 'p1', refundRef: '   ', amountMinor: 100 }, stub.client)).rejects.toThrow('refund reference')
      await expect(issueCreditNote({ paymentId: 'p1', refundRef: 'x'.repeat(201), amountMinor: 100 }, stub.client)).rejects.toThrow('refund reference')
      expect(stub.calls.length).toBe(0)
    } finally { stub.restore() }
  })
  it('passes trimmed values to the function and returns its row', async () => {
    const stub = stubRpc({ data: note })
    try {
      const out = await issueCreditNote({ paymentId: 'p1', refundRef: '  re_1  ', amountMinor: 5000, reason: '  Duplicate  ', issuedAt: new Date('2026-12-05T10:00:00Z') }, stub.client)
      expect(out).toBe(note)
      expect(stub.calls[0]).toEqual({ name: 'issue_billing_credit_note', args: { p_payment_id: 'p1', p_refund_ref: 're_1', p_amount_minor: 5000, p_reason: 'Duplicate', p_issued_at: '2026-12-05T10:00:00.000Z' } })
    } finally { stub.restore() }
  })
  it('turns a known refusal into a CreditNoteError and any other failure into a plain error', async () => {
    let stub = stubRpc({ error: { message: 'credit_note_exceeds_payment' } })
    try {
      const err = await issueCreditNote({ paymentId: 'p1', refundRef: 're_1', amountMinor: 100 }, stub.client).catch(e => e)
      expect(err).toBeInstanceOf(CreditNoteError)
      expect(err.code).toBe('exceeds_payment')
      expect(err.message).toBe(CREDIT_NOTE_MESSAGES.exceeds_payment)
    } finally { stub.restore() }
    stub = stubRpc({ error: { message: 'connection reset' } })
    try {
      const err = await issueCreditNote({ paymentId: 'p1', refundRef: 're_1', amountMinor: 100 }, stub.client).catch(e => e)
      expect(err).not.toBeInstanceOf(CreditNoteError)
      expect(String(err.message)).toContain('connection reset')
    } finally { stub.restore() }
  })
})

describe('the printable credit note', () => {
  const html = renderCreditNoteHtml(note, payment, seller)
  it('shows the numbers, the original receipt and the amounts', () => {
    expect(html).toContain('Credit note LF-CN-2026-000001')
    expect(html).toContain('against receipt LF-2026-000001')
    expect(html).toContain('$50.00')
    expect(html).toContain('$3.49')
    expect(html).toContain('VAT returned')
    expect(html).toContain('Total refunded')
    expect(html).toContain('$46.51')
  })
  it('escapes everything that came from a customer, a provider or an operator', () => {
    expect(html).not.toContain('<script>')
    expect(html).not.toContain('<i>')
    expect(html).not.toContain('re_1<b>')
    expect(html).toContain('&lt;script&gt;')
    expect(html).toContain('re_1&lt;b&gt;')
    expect(html).toContain('&quot;charge&quot; &amp; &lt;i&gt;more&lt;/i&gt;')
  })
  it('has no script and no outside resource', () => {
    expect(html).not.toMatch(/<script|<link|<img|<iframe|src=|href=/i)
  })
  it('leaves out the tax line when no tax came back', () => {
    const out = renderCreditNoteHtml({ ...note, tax_minor: 0 }, payment, seller)
    expect(out).not.toContain('returned')
  })
})

describe('who can issue and read credit notes', () => {
  it('only a platform operator can issue one, and everyone else gets a 404', () => {
    const gate = issueRoute.indexOf('isPlatformOperator(ctx.email)')
    expect(gate).toBeGreaterThan(-1)
    expect(issueRoute.slice(gate, gate + 60)).toContain('return notFound()')
    expect(gate).toBeLessThan(issueRoute.indexOf('requireOrgRole(ctx'))
    expect(gate).toBeLessThan(issueRoute.indexOf('readBoundedRequestJson(req'))
  })
  it('reading is limited to the organization that owns the note, for owners and admins', () => {
    expect(readRoute).toContain("['owner', 'admin'].includes(ctx.role)")
    expect(readRoute).toContain(".eq('org_id', ctx.orgId)")
    expect((readRoute.match(/\.eq\('org_id', ctx\.orgId\)/g) || []).length).toBe(2)
  })
  it('the printable page is served inert', () => {
    expect(readRoute).toContain("default-src 'none'")
    expect(readRoute).toContain('sandbox')
    expect(readRoute).toContain("'Cache-Control': 'private, no-store'")
  })
})

describe('finding credit notes in the app', () => {
  it('lists only this organization\'s notes, for owners and admins', () => {
    expect(listRoute).toContain("['owner', 'admin'].includes(ctx.role)")
    expect(listRoute).toContain(".eq('org_id', ctx.orgId)")
    expect(listRoute).toContain('.limit(100)')
    expect(listRoute).not.toContain("'*'")
  })
  it('the billing card loads the list and opens a note through the signed-in fetch, not a bare link', () => {
    expect(card).toContain("api.get<CreditNote[]>('/api/v1/billing/credit-notes')")
    expect(card).toContain('`/api/v1/billing/credit-notes/${encodeURIComponent(id)}`')
    expect(card).toContain('Authorization: `Bearer ${getAccessToken()')
    expect(card).toContain('creditNotes.length > 0')
  })
})
