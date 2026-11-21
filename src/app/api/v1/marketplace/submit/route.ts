import { createHandlers, badRequest, forbidden, ok, rateLimited } from '@/lib/api-handler'
import { submitConnectorToMarketplace } from '@/services/marketplace-service'
import { validateConnectorManifest } from '@/services/extension-security'
import { checkRateLimit } from '@/services/rate-limiter'
import { supabaseAdmin, TABLES } from '@/lib/db'
import { writeAuditLog } from '@/services/audit-log'
import { readBoundedRequestJson } from '@/services/http-utils'

/**
 * POST /api/v1/marketplace/submit — submit a custom connector to the
 * marketplace for review.
 *
 * The connector must be owned by the caller's org and in 'published'
 * status. The submission declares the immutable semver the listing will
 * carry once approved (validated as semantic versioning — the approved
 * listing freezes it; a changed connector means a new submission with a
 * new semver, never an edit of a published listing).
 *
 * The connector's manifest is validated (SSRF on every URL field,
 * secret-like field names, structure) BEFORE the submission is
 * persisted: validation errors reject the request with 400 + the error
 * list. Warnings are included in the response but do not block the
 * submission. The submission also freezes the Track 3 side-effect
 * classification of every operation — the reviewer and, later, the
 * listing itself carry that evidence.
 *
 * Mutations are person actions: API service tokens are denied.
 *
 * Body:
 *   { connectorId, marketplaceDescription, marketplaceCategory, marketplaceSemver, iconUrl? }
 */

const handlers = createHandlers({
  async POST(req, ctx) {
    if (ctx.apiTokenId) {
      return forbidden('Marketplace submissions must be made by a signed-in person')
    }

    let body: Record<string, unknown>
    try { body = await readBoundedRequestJson(req, 64 * 1024) }
    catch { return badRequest('Invalid or oversized JSON body') }

    try {
      const limit = await checkRateLimit(`marketplace-submit:${ctx.orgId}`, 10, 60_000)
      if (!limit.allowed) return rateLimited(Math.max(1, Math.ceil((limit.resetAt - Date.now()) / 1000)))
    } catch {
      return forbidden('Submission is temporarily unavailable')
    }

    const connectorId = typeof body.connectorId === 'string' ? body.connectorId : ''
    const marketplaceDescription = typeof body.marketplaceDescription === 'string' && body.marketplaceDescription.length <= 2000
      ? body.marketplaceDescription
      : ''
    const marketplaceCategory = typeof body.marketplaceCategory === 'string' && body.marketplaceCategory.length <= 60
      ? body.marketplaceCategory.trim()
      : 'general'
    const marketplaceSemver = typeof body.marketplaceSemver === 'string' ? body.marketplaceSemver.trim() : ''
    const iconUrl = typeof body.iconUrl === 'string' ? body.iconUrl : undefined

    if (!connectorId) return badRequest('connectorId is required')
    if (!marketplaceSemver) return badRequest('marketplaceSemver is required — the approved listing freezes this immutable version')
    if (marketplaceDescription.length < 20) {
      return badRequest('marketplaceDescription must be at least 20 characters — installers read this before trusting the connector')
    }

    // Validate the connector's manifest BEFORE persisting the submission.
    // Scoped to the caller's org so ownership is enforced here too; a
    // missing connector falls through to the service's own error.
    const { data: connectorManifest } = await supabaseAdmin
      .from(TABLES.custom_connectors)
      .select('name, key, base_url, auth_type, operations')
      .eq('id', connectorId)
      .eq('org_id', ctx.orgId)
      .maybeSingle()

    if (!connectorManifest) {
      return badRequest('Connector not found or not owned by this org')
    }

    const validation = validateConnectorManifest({
      name: String(connectorManifest.name ?? ''),
      key: String(connectorManifest.key ?? ''),
      baseUrl: String(connectorManifest.base_url ?? ''),
      authType: String(connectorManifest.auth_type ?? ''),
      operations: Array.isArray(connectorManifest.operations) ? connectorManifest.operations : [],
      iconUrl,
    })
    if (!validation.valid) {
      return badRequest('Connector manifest failed validation', {
        errors: validation.errors,
        warnings: validation.warnings,
      })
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
      marketplaceSemver,
      iconUrl,
    })

    try {
      await writeAuditLog({
        orgId: ctx.orgId,
        userId: ctx.userId,
        action: 'marketplace.submitted',
        resourceType: 'marketplace_submission',
        resourceId: connectorId,
        metadata: {
          marketplaceSemver,
          marketplaceCategory,
          submissionAccepted: result.success,
          serviceError: result.success ? null : result.error ?? null,
        },
      })
    } catch {
      // Audit write failures never fail the request.
    }

    if (!result.success) {
      return badRequest(result.error ?? 'Submission failed')
    }

    return ok({
      message: 'Connector submitted for review',
      semver: marketplaceSemver,
      warnings: validation.warnings,
    })
  },
})

export const { POST } = handlers
