import { z } from 'zod'
import { createHandlers, badRequest, notFound, ok, rateLimited, requireOrgRole, serverError, serviceUnavailable } from '@/lib/api-handler'
import logger from '@/lib/logger'
import { forgetMyNote, realLayPilotMemoryDeps } from '@/services/laypilot-memory'
import { checkRateLimit } from '@/services/rate-limiter'

const IdSchema = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._:-]{0,119}$/)

/** Forget one of the person's own LayPilot notes. Someone else's id, or a shared note, looks exactly like a missing one. */
export const { DELETE } = createHandlers({
  async DELETE(_req, ctx, params) {
    const denied = requireOrgRole(ctx, ['owner', 'admin', 'member'])
    if (denied) return denied
    const id = IdSchema.safeParse(params.id)
    if (!id.success) return badRequest('Invalid note id')
    try {
      const limit = await checkRateLimit(`jarvis-memory-delete:${ctx.userId}`, 30, 60_000)
      if (!limit.allowed) return rateLimited(Math.max(1, Math.ceil((limit.resetAt - Date.now()) / 1000)))
    } catch {
      return serviceUnavailable('LayPilot is temporarily unavailable')
    }
    try {
      return (await forgetMyNote(realLayPilotMemoryDeps(), ctx.orgId, ctx.userId, ctx.role, id.data)) ? ok({ deleted: true }) : notFound('Note not found')
    } catch (error) {
      logger.error({ orgId: ctx.orgId, userId: ctx.userId, error }, 'LayPilot note delete failed')
      return serverError('Could not forget this note')
    }
  },
})
