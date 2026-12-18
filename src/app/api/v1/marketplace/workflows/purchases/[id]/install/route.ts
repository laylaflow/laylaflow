import { createHandlers, ok, badRequest, forbidden, serverError } from '@/lib/api-handler'
import { requestLogger } from '@/lib/logger'
import { readBoundedRequestJson } from '@/services/http-utils'
import { validateInput, InstallMarketplacePurchaseSchema } from '@/lib/validations'
import { checkRateLimit } from '@/services/rate-limiter'
import { installMarketplacePurchase } from '@/services/marketplace-install'
import { writeAuditLog } from '@/services/audit-log'

/**
 * POST /api/v1/marketplace/workflows/purchases/[id]/install — 1-click install
 * of a purchased listing into the buyer's project. The license must be
 * COMPLETED and belong to the caller's organization (a 403 covers both an
 * unpurchased paid listing and someone else's license). Installs an INACTIVE
 * clone of the exact purchased snapshot, provisions the required Data Stores,
 * and returns the post-install setup checklist.
 */
export const { POST } = createHandlers({
  async POST(req, ctx, params) {
    const log = requestLogger(req, ctx)
    const denied = ctx.apiTokenId ? forbidden('Marketplace installs require a signed-in person, not an API token') : null
    if (denied) return denied
    const limit = await checkRateLimit(`marketplace-install:${ctx.orgId}`, 10, 60_000)
    if (!limit.allowed) return badRequest('Too many install attempts; try again in a minute')

    let body: Record<string, unknown> = {}
    try {
      body = await readBoundedRequestJson<Record<string, unknown>>(req, 16 * 1024) ?? {}
    } catch {
      return badRequest('Invalid or oversized JSON body')
    }
    const parsed = validateInput(InstallMarketplacePurchaseSchema, body)
    if ('error' in parsed) return badRequest(parsed.error)

    try {
      const outcome = await installMarketplacePurchase({
        purchaseId: params.id,
        orgId: ctx.orgId,
        userId: ctx.userId,
        projectId: parsed.data.projectId,
        name: parsed.data.name,
      })
      if (!outcome.ok) {
        if (outcome.status === 403) return forbidden(outcome.message)
        if (outcome.status === 402) return badRequest(outcome.message)
        if (outcome.status === 404) return badRequest(outcome.message)
        if (outcome.status === 409) return badRequest(outcome.message)
        return serverError(outcome.message)
      }
      try {
        await writeAuditLog({
          orgId: ctx.orgId,
          userId: ctx.userId,
          action: 'marketplace_workflow_installed',
          resourceType: 'marketplace_purchase',
          resourceId: params.id,
          metadata: { workflowId: outcome.workflowId, projectId: parsed.data.projectId },
        })
      } catch (auditError) {
        log.warn({ err: auditError }, 'Marketplace install audit write failed')
      }
      return ok({ workflowId: outcome.workflowId, checklist: outcome.checklist })
    } catch (error) {
      log.error({ err: error, purchaseId: params.id }, 'Marketplace install crashed')
      return serverError('Could not install the listing; please try again')
    }
  },
})
