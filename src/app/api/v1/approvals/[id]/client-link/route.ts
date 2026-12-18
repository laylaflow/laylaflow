import { badRequest, createHandlers, forbidden, notFound, requireOrgRole, serverError, ok } from '@/lib/api-handler'
import { supabaseAdmin, TABLES } from '@/lib/db'
import { createClientApprovalLinkForOrg } from '@/services/client-approvals'
import { tokenMayUseExecution } from '@/services/token-workflow-allowlist'

// POST /api/v1/approvals/[id]/client-link — creates a copy-link for a pending form approval. The link is
// shown once here; creating another link for the same approval stops the earlier one from working.
export const { POST } = createHandlers({
  async POST(_req, ctx, params) {
    const denial = requireOrgRole(ctx, ['owner', 'admin']); if (denial) return denial
    const { data: approval, error } = await supabaseAdmin.from(TABLES.human_approvals)
      .select('execution_id').eq('id', params.id).eq('org_id', ctx.orgId).maybeSingle()
    if (error) return serverError('Failed to load approval')
    if (!approval) return notFound('Approval not found')
    if (!(await tokenMayUseExecution(ctx, String(approval.execution_id)))) {
      return forbidden('This API token is not allowed to manage this workflow run')
    }
    const appUrl = (process.env.NEXT_PUBLIC_APP_URL || '').trim().replace(/\/+$/, '')
    if (!appUrl) return serverError('NEXT_PUBLIC_APP_URL is not configured')

    const result = await createClientApprovalLinkForOrg(ctx.orgId, params.id)
    if (!result.ok) {
      if (result.status === 500) return serverError(result.message)
      if (result.status === 404) return notFound(result.message)
      return badRequest(result.message)
    }
    return ok({
      url: `${appUrl}/approve/${encodeURIComponent(result.token)}`,
      expiresAt: result.expiresAt,
    })
  },
})
