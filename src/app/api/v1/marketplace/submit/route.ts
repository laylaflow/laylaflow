import { createHandlers, badRequest, ok } from '@/lib/api-handler'
import { submitConnectorToMarketplace } from '@/services/marketplace-service'
import { validateConnectorManifest } from '@/services/extension-security'
import { supabaseAdmin, TABLES } from '@/lib/db'
import { NextResponse } from 'next/server'

/**
 * POST /api/v1/marketplace/submit
 *
 * Submit a custom connector to the marketplace for review.
 * The connector must be owned by the caller's org and in 'published' status.
 *
 * The connector's manifest is validated (SSRF on every URL field,
 * secret-like field names, structure) BEFORE the submission is persisted:
 * validation errors reject the request with 400 + the error list. Warnings
 * are included in the response but do not block the submission.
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

    // Validate the connector's manifest BEFORE persisting the submission.
    // Scoped to the caller's org so ownership is enforced here too; a
    // missing connector falls through to the service's own error.
    const { data: connectorManifest } = await supabaseAdmin
      .from(TABLES.custom_connectors)
      .select('name, key, base_url, auth_type, operations')
      .eq('id', connectorId)
      .eq('org_id', ctx.orgId)
      .maybeSingle()

    if (connectorManifest) {
      const validation = validateConnectorManifest({
        name: String(connectorManifest.name ?? ''),
        key: String(connectorManifest.key ?? ''),
        baseUrl: String(connectorManifest.base_url ?? ''),
        authType: String(connectorManifest.auth_type ?? ''),
        operations: Array.isArray(connectorManifest.operations) ? connectorManifest.operations : [],
        iconUrl,
      })
      if (!validation.valid) {
        return NextResponse.json(
          {
            success: false,
            error: 'Connector manifest failed validation',
            errors: validation.errors,
            warnings: validation.warnings,
          },
          { status: 400 },
        )
      }
    }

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
