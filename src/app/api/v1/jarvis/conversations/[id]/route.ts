import { z } from 'zod'
import { createHandlers, badRequest, notFound, ok, rateLimited, requireOrgRole, serverError, serviceUnavailable } from '@/lib/api-handler'
import logger from '@/lib/logger'
import { checkRateLimit } from '@/services/rate-limiter'
import { deleteConversation, getConversation, supabaseConversationStore } from '@/services/laypilot-conversations'

const IdSchema = z.string().uuid()

/** One saved LayPilot (internal name: jarvis) conversation. Another person's id looks exactly like a missing one. */
const handlers = createHandlers({
  async GET(_req, ctx, params) {
    const denied = requireOrgRole(ctx, ['owner', 'admin', 'member'])
    if (denied) return denied
    const id = IdSchema.safeParse(params.id)
    if (!id.success) return badRequest('Invalid conversation id')
    try {
      const limit = await checkRateLimit(`jarvis-conversations:${ctx.userId}`, 60, 60_000)
      if (!limit.allowed) return rateLimited(Math.max(1, Math.ceil((limit.resetAt - Date.now()) / 1000)))
    } catch {
      return serviceUnavailable('LayPilot is temporarily unavailable')
    }
    try {
      const conversation = await getConversation(supabaseConversationStore, ctx.orgId, ctx.userId, id.data)
      return conversation ? ok({ conversation }) : notFound('Conversation not found')
    } catch (error) {
      logger.error({ orgId: ctx.orgId, userId: ctx.userId, error }, 'LayPilot conversation load failed')
      return serverError('Could not load this LayPilot conversation')
    }
  },

  async DELETE(_req, ctx, params) {
    const denied = requireOrgRole(ctx, ['owner', 'admin', 'member'])
    if (denied) return denied
    const id = IdSchema.safeParse(params.id)
    if (!id.success) return badRequest('Invalid conversation id')
    try {
      const limit = await checkRateLimit(`jarvis-conversations-delete:${ctx.userId}`, 30, 60_000)
      if (!limit.allowed) return rateLimited(Math.max(1, Math.ceil((limit.resetAt - Date.now()) / 1000)))
    } catch {
      return serviceUnavailable('LayPilot is temporarily unavailable')
    }
    try {
      return (await deleteConversation(supabaseConversationStore, ctx.orgId, ctx.userId, id.data)) ? ok({ deleted: true }) : notFound('Conversation not found')
    } catch (error) {
      logger.error({ orgId: ctx.orgId, userId: ctx.userId, error }, 'LayPilot conversation delete failed')
      return serverError('Could not delete this LayPilot conversation')
    }
  },
})

export const { GET, DELETE } = handlers
