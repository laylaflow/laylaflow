import type { BillingPayment } from '@/services/billing-ledger'

export interface Seller { name: string; address: string | null; taxId: string | null }

export function sellerFromEnv(env: Record<string, string | undefined> = process.env): Seller {
  return { name: env.BILLING_SELLER_NAME?.trim() || 'LaylaFlow', address: env.BILLING_SELLER_ADDRESS?.trim() || null, taxId: env.BILLING_SELLER_TAX_ID?.trim() || null }
}

export function escapeHtml(value: unknown): string {
  return String(value ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c] as string))
}

export function formatMinor(minor: number, currency: string): string {
  try { return new Intl.NumberFormat('en', { style: 'currency', currency }).format(minor / 100) } catch { return `${(minor / 100).toFixed(2)} ${currency}` }
}

const day = (iso: string) => iso.slice(0, 10)

/** A printable receipt. Every value from the database or the customer is escaped; there is no script and no outside resource. */
export function renderReceiptHtml(p: BillingPayment, seller: Seller): string {
  const c = p.customer_snapshot || {}
  const net = p.amount_minor - p.tax_minor
  const lines = [c.legalName, c.addressLine, [c.postalCode, c.city].filter(Boolean).join(' '), c.country, c.billingEmail].filter(Boolean)
  const row = (label: string, value: string, strong = false) => `<tr${strong ? ' class="total"' : ''}><td>${escapeHtml(label)}</td><td class="num">${escapeHtml(value)}</td></tr>`
  const taxRow = p.tax_label
    ? row(`${p.tax_label}${p.tax_rate_bps ? ` (${(p.tax_rate_bps / 100).toFixed(2).replace(/\.?0+$/, '')}%, included)` : ''}`, formatMinor(p.tax_minor, p.currency))
    : ''
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Receipt ${escapeHtml(p.invoice_number)}</title>
<style>body{font:15px/1.5 system-ui,sans-serif;color:#111;max-width:720px;margin:32px auto;padding:0 20px}h1{font-size:22px;margin:0}.meta{color:#555}.grid{display:grid;grid-template-columns:1fr 1fr;gap:24px;margin:24px 0}table{width:100%;border-collapse:collapse}td{padding:8px 0;border-bottom:1px solid #ddd}.num{text-align:right;font-variant-numeric:tabular-nums}.total td{font-weight:700;border-bottom:2px solid #111}.note{color:#555;font-size:13px;margin-top:16px}@media print{body{margin:0}}</style></head><body>
<h1>Receipt ${escapeHtml(p.invoice_number)}</h1><p class="meta">Paid ${escapeHtml(day(p.paid_at))} via ${escapeHtml(p.provider)} · reference ${escapeHtml(p.provider_ref)}</p>
<div class="grid"><div><strong>From</strong><br>${escapeHtml(seller.name)}${seller.address ? `<br>${escapeHtml(seller.address)}` : ''}${seller.taxId ? `<br>Tax ID: ${escapeHtml(seller.taxId)}` : ''}</div>
<div><strong>Billed to</strong><br>${lines.length ? lines.map(escapeHtml).join('<br>') : 'Not provided'}${c.taxId ? `<br>Tax ID: ${escapeHtml(c.taxId)}` : ''}</div></div>
<table>${row(`LaylaFlow ${p.plan} plan, ${day(p.period_start)} to ${day(p.period_end)}`, formatMinor(net, p.currency))}${taxRow}${row('Total paid', formatMinor(p.amount_minor, p.currency), true)}</table>
${p.tax_note ? `<p class="note">${escapeHtml(p.tax_note)}</p>` : ''}
<p class="note">This is a record of a payment received. Keep it for your accounts.</p></body></html>`
}
