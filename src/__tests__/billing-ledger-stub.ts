// Shared by the payment-webhook tests: an in-memory stand-in for the record_billing_payment database function,
// so a webhook test can check that a receipt was recorded (once per provider reference) without a database.
import { supabaseAdmin } from '@/lib/db'

export const receipts: Array<Record<string, any>> = []

export function stubLedgerRpc(): () => void {
  receipts.length = 0
  const original = (supabaseAdmin as any).rpc
  ;(supabaseAdmin as any).rpc = async (name: string, args: Record<string, any>) => {
    if (name !== 'record_billing_payment') return original.call(supabaseAdmin, name, args)
    let row = receipts.find(r => r.provider === args.p_provider && r.provider_ref === args.p_provider_ref)
    if (!row) {
      row = { provider: args.p_provider, provider_ref: args.p_provider_ref, org_id: args.p_org_id, plan: args.p_plan, currency: args.p_currency, amount_minor: args.p_amount_minor, tax_minor: args.p_tax_minor, invoice_number: `LF-TEST-${String(receipts.length + 1).padStart(6, '0')}` }
      receipts.push(row)
    }
    return { data: row, error: null }
  }
  return () => { ;(supabaseAdmin as any).rpc = original }
}
