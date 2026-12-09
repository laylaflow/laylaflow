import { badRequest, createHandlers, notFound, ok, serverError } from '@/lib/api-handler'
import { AgentOutcomeError, recordThumb } from '@/services/virtual-office/agent-outcomes'

// POST /api/v1/virtual-office/feedback { stepId, rating: 'up' | 'down', reason? } — a thumbs up or down on one finished agent result.
export const { POST } = createHandlers({
  async POST(req, ctx) {
    let body: Record<string, unknown>
    try { body = (await req.json()) as Record<string, unknown> } catch { return badRequest('Invalid JSON body') }
    const stepId = typeof body.stepId === 'string' ? body.stepId : ''
    if (!/^[A-Za-z0-9_-]{1,100}$/.test(stepId)) return badRequest('stepId is required')
    if (body.rating !== 'up' && body.rating !== 'down') return badRequest('rating must be up or down')
    try {
      await recordThumb({ orgId: ctx.orgId, userId: ctx.userId, stepId, up: body.rating === 'up', reason: body.reason })
      return ok({ saved: true })
    } catch (error) {
      if (error instanceof AgentOutcomeError) return error.code === 'not_found' ? notFound(error.message) : badRequest(error.message)
      return serverError('Could not save the rating')
    }
  },
})
