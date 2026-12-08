import { createHandlers, badRequest, notFound, ok, requireOrgRole, serverError } from '@/lib/api-handler'
import { supabaseAdmin, TABLES } from '@/lib/db'
import { readBoundedRequestJson } from '@/services/http-utils'
import { requestLogger } from '@/lib/logger'
import { z } from 'zod'

/**
 * PATCH /api/v1/ai/decisions/{id} — dismiss a pending deterministic-
 * replacement offer. Members and above can dismiss (it is a no-op on the
 * workflow); only the apply route changes the workflow itself.
 */

const BODY_LIMIT = 4 * 1024

const DismissSchema = z.object({
  status: z.literal('dismissed'),
}).strict()

const handlers = createHandlers({
  async PATCH(req, ctx, params) {
    const log = requestLogger(req, ctx)
    const denied = requireOrgRole(ctx, ['owner', 'admin', 'member'])
    if (denied) return denied

    let body: Record<string, unknown>
    try { body = await readBoundedRequestJson(req, BODY_LIMIT) } catch { return badRequest('Invalid or oversized JSON body') }
    const parsed = DismissSchema.safeParse(body)
    if (!parsed.success) return badRequest('Only { status: "dismissed" } is accepted', parsed.error.issues)

    const id = params.id
    const { data, error } = await supabaseAdmin
      .from(TABLES.ai_decision_proposals)
      .update({ status: 'dismissed', reviewed_by: ctx.userId, reviewed_at: new Date().toISOString() })
      .eq('id', id)
      .eq('org_id', ctx.orgId)
      .eq('status', 'pending')
      .select('id, status')
      .maybeSingle()
    if (error) {
      log.error({ error, proposalId: id }, 'Failed to dismiss decision proposal')
      return serverError('Failed to dismiss the decision proposal')
    }
    if (!data) return notFound('Pending decision proposal not found')

    log.info({ proposalId: id }, 'Decision proposal dismissed')
    return ok(data)
  },
})

export const { PATCH } = handlers
