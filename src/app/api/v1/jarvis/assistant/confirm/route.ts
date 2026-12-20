import { NextResponse } from 'next/server'
import { z } from 'zod'
import { createHandlers, badRequest, forbidden, notFound, ok, rateLimited, requireOrgRole, serverError, serviceUnavailable } from '@/lib/api-handler'
import logger from '@/lib/logger'
import { checkRateLimit } from '@/services/rate-limiter'
import { readBoundedRequestJson, RequestBodyTooLargeError } from '@/services/http-utils'
import { isAutomationPaused, AUTOMATION_PAUSED_MESSAGE } from '@/services/org-automation-pause'
import { confirmJarvisAction, JarvisActionError } from '@/services/jarvis-assistant'

const BodySchema = z.object({ token: z.string().min(20).max(20_000) }).strict()

const handlers = createHandlers({
  async POST(req, ctx) {
    const denied = requireOrgRole(ctx, ['owner', 'admin', 'member'])
    if (denied) return denied

    try {
      const limit = await checkRateLimit(`jarvis-confirm:${ctx.userId}`, 20, 60_000)
      if (!limit.allowed) return rateLimited(Math.max(1, Math.ceil((limit.resetAt - Date.now()) / 1000)))
    } catch {
      return serviceUnavailable('LayPilot is temporarily unavailable')
    }

    let raw: unknown
    try { raw = await readBoundedRequestJson(req, 32 * 1024) } catch (error) {
      if (error instanceof RequestBodyTooLargeError) return NextResponse.json({ success: false, error: 'Request body exceeds the 32 KiB limit' }, { status: 413 })
      return badRequest('Invalid JSON request body')
    }
    const parsed = BodySchema.safeParse(raw)
    if (!parsed.success) return badRequest('A confirmation token is required')

    try {
      if (await isAutomationPaused(ctx.orgId)) return forbidden(AUTOMATION_PAUSED_MESSAGE)
      const result = await confirmJarvisAction({ token: parsed.data.token, orgId: ctx.orgId, userId: ctx.userId })
      return ok(result, 200)
    } catch (error) {
      if (error instanceof JarvisActionError) {
        switch (error.code) {
          case 'INVALID': case 'EXPIRED': return badRequest(error.message)
          case 'FORBIDDEN': return forbidden(error.message)
          case 'NOT_FOUND': return notFound(error.message)
          case 'PLAN_LIMIT': return NextResponse.json({ success: false, error: error.message }, { status: 402 })
          case 'CONFLICT': return NextResponse.json({ success: false, error: error.message }, { status: 409 })
          default: return serviceUnavailable(error.message)
        }
      }
      logger.error({ orgId: ctx.orgId, userId: ctx.userId, error }, 'Jarvis confirmation failed')
      return serverError('LayPilot could not complete that action')
    }
  },
})

export const { POST } = handlers
