import { NextResponse } from 'next/server'
import { createHandlers, notFound, forbidden, serverError } from '@/lib/api-handler'
import { supabaseAdmin, TABLES } from '@/lib/db'
import { requestLogger } from '@/lib/logger'
import type { BillingPayment } from '@/services/billing-ledger'
import { renderCreditNoteHtml, type BillingCreditNote } from '@/services/billing-credit-note'
import { sellerFromEnv } from '@/services/billing-receipt'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** A printable credit note for one refund of this organization. Served inert, like the receipt. */
const handlers = createHandlers({
  async GET(req, ctx, params) {
    if (!['owner', 'admin'].includes(ctx.role)) return forbidden('Only owners and admins can view credit notes')
    if (!UUID.test(params.id)) return notFound('Credit note not found')
    const { data: note, error } = await supabaseAdmin.from(TABLES.billing_credit_notes).select('*').eq('id', params.id).eq('org_id', ctx.orgId).maybeSingle()
    if (error) { requestLogger(req, ctx).error({ error }, 'Could not load credit note'); return serverError('Could not load the credit note') }
    if (!note) return notFound('Credit note not found')
    const { data: payment, error: payError } = await supabaseAdmin.from(TABLES.billing_payments).select('*').eq('id', (note as BillingCreditNote).payment_id).eq('org_id', ctx.orgId).maybeSingle()
    if (payError || !payment) { requestLogger(req, ctx).error({ error: payError }, 'Could not load payment for credit note'); return serverError('Could not load the credit note') }
    return new NextResponse(renderCreditNoteHtml(note as BillingCreditNote, payment as BillingPayment, sellerFromEnv()), {
      headers: {
        'Content-Type': 'text/html; charset=utf-8',
        'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; sandbox",
        'Cache-Control': 'private, no-store',
        'X-Content-Type-Options': 'nosniff',
      },
    })
  },
})

export const { GET } = handlers
