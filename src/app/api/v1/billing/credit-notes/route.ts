import { createHandlers, ok, forbidden, serverError } from '@/lib/api-handler'
import { supabaseAdmin, TABLES } from '@/lib/db'
import { requestLogger } from '@/lib/logger'

/** The organization's credit notes (refunds), newest first (last 100). Owners and admins only. */
const handlers = createHandlers({
  async GET(req, ctx) {
    if (!['owner', 'admin'].includes(ctx.role)) return forbidden('Only owners and admins can view credit notes')
    const { data, error } = await supabaseAdmin.from(TABLES.billing_credit_notes)
      .select('id, payment_id, credit_note_number, currency, amount_minor, tax_minor, reason, issued_at')
      .eq('org_id', ctx.orgId).order('issued_at', { ascending: false }).limit(100)
    if (error) { requestLogger(req, ctx).error({ error }, 'Could not list credit notes'); return serverError('Could not load credit notes') }
    return ok(data ?? [])
  },
})

export const { GET } = handlers
