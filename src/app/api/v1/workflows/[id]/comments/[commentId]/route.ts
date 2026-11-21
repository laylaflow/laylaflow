import { createHandlers, ok, badRequest, notFound, forbidden, verifyOrgAccess } from '@/lib/api-handler'
import { getComment, updateComment, deleteComment } from '@/services/node-comments-service'
import { TABLES } from '@/lib/db'
import { requestLogger } from '@/lib/logger'

/**
 * PATCH /api/v1/workflows/[id]/comments/[commentId] — update body or resolve/reopen
 * DELETE /api/v1/workflows/[id]/comments/[commentId] — delete a comment (+ replies)
 *
 * Tenant isolation: the comment service uses the service-role client (RLS bypassed), so
 * these routes first prove the workflow belongs to the caller's org, then scope every
 * comment query to that workflow. Editing the text and deleting are limited to the
 * comment's author or an org owner/admin; resolving/reopening is open to any org member.
 */

const handlers = createHandlers({
  async PATCH(req, ctx, params) {
    const log = requestLogger(req, ctx)
    const workflowId = params.id
    const commentId = params.commentId

    let body: Record<string, unknown>
    try { body = await req.json() } catch { return badRequest('Invalid JSON body') }

    const updates: { body?: string; status?: 'open' | 'resolved' } = {}
    if (typeof body.body === 'string') {
      if (body.body.length > 2000) return badRequest('Comment body must be 2000 characters or fewer')
      updates.body = body.body
    }
    if (typeof body.status === 'string' && (body.status === 'open' || body.status === 'resolved')) {
      updates.status = body.status
    }

    if (Object.keys(updates).length === 0) {
      return badRequest('Provide at least one of: body, status')
    }

    if (!(await verifyOrgAccess(TABLES.workflows, workflowId, ctx.orgId))) return notFound('Workflow not found')

    const comment = await getComment(workflowId, commentId)
    if (!comment) return notFound('Comment not found')

    const isAuthor = comment.authorId === ctx.userId
    const isOrgAdmin = ctx.role === 'owner' || ctx.role === 'admin'
    if (updates.body !== undefined && !isAuthor && !isOrgAdmin) {
      return forbidden('Only the author or an organization admin can edit this comment')
    }

    const success = await updateComment(workflowId, commentId, updates)
    if (!success) return badRequest('Could not update comment')

    log.info({ commentId, workflowId }, 'Updated node comment')
    return ok({ success: true })
  },

  async DELETE(req, ctx, params) {
    const log = requestLogger(req, ctx)
    const workflowId = params.id
    const commentId = params.commentId

    if (!(await verifyOrgAccess(TABLES.workflows, workflowId, ctx.orgId))) return notFound('Workflow not found')

    const comment = await getComment(workflowId, commentId)
    if (!comment) return notFound('Comment not found')

    const isAuthor = comment.authorId === ctx.userId
    const isOrgAdmin = ctx.role === 'owner' || ctx.role === 'admin'
    if (!isAuthor && !isOrgAdmin) {
      return forbidden('Only the author or an organization admin can delete this comment')
    }

    const success = await deleteComment(workflowId, commentId)
    if (!success) return badRequest('Could not delete comment')

    log.info({ commentId, workflowId }, 'Deleted node comment')
    return ok({ success: true })
  },
})

export const { PATCH, DELETE } = handlers
