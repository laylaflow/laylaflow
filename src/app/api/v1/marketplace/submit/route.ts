import { createHandlers, badRequest, serverError, ok } from '@/lib/api-handler'
import { submitConnectorToMarketplace } from '@/services/marketplace-service'
import { supabaseAdmin, TABLES } from '@/lib/db'
import { NextResponse } from 'next/server'

/**
 * POST /api/v1/marketplace/submit
 *
 * Submit a custom connector to the marketplace for review.
 * The connector must be owned by the caller's org and in 'published' status.
 *
 * Body:
 *   { connectorId, marketplaceDescription, marketplaceCategory, iconUrl? }
 */

const handlers = createHandlers({
  async POST(req, ctx) {
    let body: Record<string, unknown>
    try { body = await req.json() } catch { return badRequest('Invalid JSON body') }

    const connectorId = typeof body.connectorId === 'string' ? body.connectorId : ''
    const marketplaceDescription = typeof body.marketplaceDescription === 'string' ? body.marketplaceDescription : ''
    const marketplaceCategory = typeof body.marketplaceCategory === 'string' ? body.marketplaceCategory : 'general'
    const iconUrl = typeof body.iconUrl === 'string' ? body.iconUrl : undefined

    if (!connectorId) return badRequest('connectorId is required')

    // Fetch the user's email for the publisher record.
    const { data: profile } = await supabaseAdmin
      .from(TABLES.profiles)
      .select('email, display_name')
      .eq('id', ctx.userId)
      .maybeSingle()

    const result = await submitConnectorToMarketplace({
      connectorId,
      orgId: ctx.orgId,
      publisherName: profile?.display_name || 'Unknown',
      publisherEmail: profile?.email || '',
      marketplaceDescription,
      marketplaceCategory,
      iconUrl,
    })

    if (!result.success) {
      return NextResponse.json({ success: false, error: result.error }, { status: 400 })
    }

    return ok({ message: 'Connector submitted for review' })
  },
})

export const { POST } = handlers
