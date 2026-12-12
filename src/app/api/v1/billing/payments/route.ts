import { createHandlers, ok, forbidden, serverError } from '@/lib/api-handler'
import { supabaseAdmin, TABLES } from '@/lib/db'
import { requestLogger } from '@/lib/logger'

/** The organization's payment history, newest first (last 100). Owners and admins only. */
const handlers = createHandlers({
  async GET(req, ctx) {
    if (!['owner', 'admin'].includes(ctx.role)) return forbidden('Only owners and admins can view payments')
    const { data, error } = await supabaseAdmin.from(TABLES.billing_payments)
      .select('id, invoice_number, provider, plan, currency, amount_minor, tax_minor, tax_label, paid_at')
      .eq('org_id', ctx.orgId).order('paid_at', { ascending: false }).limit(100)
    if (error) { requestLogger(req, ctx).error({ error }, 'Could not list payments'); return serverError('Could not load payments') }
    return ok(data ?? [])
  },
})

export const { GET } = handlers
