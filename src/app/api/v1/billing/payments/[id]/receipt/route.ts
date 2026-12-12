import { NextResponse } from 'next/server'
import { createHandlers, notFound, forbidden, serverError } from '@/lib/api-handler'
import { supabaseAdmin, TABLES } from '@/lib/db'
import { requestLogger } from '@/lib/logger'
import type { BillingPayment } from '@/services/billing-ledger'
import { renderReceiptHtml, sellerFromEnv } from '@/services/billing-receipt'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** A printable receipt for one payment of this organization. The page has no script and the browser is told to treat it as inert. */
const handlers = createHandlers({
  async GET(req, ctx, params) {
    if (!['owner', 'admin'].includes(ctx.role)) return forbidden('Only owners and admins can view receipts')
    if (!UUID.test(params.id)) return notFound('Receipt not found')
    const { data, error } = await supabaseAdmin.from(TABLES.billing_payments).select('*').eq('id', params.id).eq('org_id', ctx.orgId).maybeSingle()
    if (error) { requestLogger(req, ctx).error({ error }, 'Could not load receipt'); return serverError('Could not load the receipt') }
    if (!data) return notFound('Receipt not found')
    return new NextResponse(renderReceiptHtml(data as BillingPayment, sellerFromEnv()), {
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
