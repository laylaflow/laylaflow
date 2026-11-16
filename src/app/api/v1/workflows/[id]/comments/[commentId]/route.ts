import { createHandlers, ok, badRequest } from '@/lib/api-handler'
import { updateComment, deleteComment } from '@/services/node-comments-service'
import { requestLogger } from '@/lib/logger'

/**
 * PATCH /api/v1/workflows/[id]/comments/[commentId] — update body or resolve/reopen
 * DELETE /api/v1/workflows/[id]/comments/[commentId] — delete a comment (+ replies)
 *
 * Strictly additive: new routes. No existing route is modified.
 */

const handlers = createHandlers({
  async PATCH(req, ctx, params) {
    const log = requestLogger(req, ctx)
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

    const success = await updateComment(commentId, updates)
    if (!success) return badRequest('Could not update comment')

    log.info({ commentId }, 'Updated node comment')
    return ok({ success: true })
  },

  async DELETE(req, ctx, params) {
    const log = requestLogger(req, ctx)
    const commentId = params.commentId

    const success = await deleteComment(commentId)
    if (!success) return badRequest('Could not delete comment')

    log.info({ commentId }, 'Deleted node comment')
    return ok({ success: true })
  },
})

export const { PATCH, DELETE } = handlers
