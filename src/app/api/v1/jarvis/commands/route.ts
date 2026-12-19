import { NextResponse } from 'next/server'
import { z } from 'zod'
import { createHandlers, badRequest, rateLimited, requireOrgRole, serverError, serviceUnavailable } from '@/lib/api-handler'
import { readBoundedRequestJson, RequestBodyTooLargeError } from '@/services/http-utils'
import { checkRateLimit } from '@/services/rate-limiter'
import { dispatchJarvisCommand, JarvisDispatchError } from '@/services/jarvis-command-dispatch'
import { IdempotencyConflictError } from '@/services/execution-engine'
import logger from '@/lib/logger'

const CommandSchema = z.object({
  command: z.string().trim().min(1).max(10_000),
}).strict()

const handlers = createHandlers({
  async POST(req, ctx) {
    const denied = requireOrgRole(ctx, ['owner', 'admin', 'member'])
    if (denied) return denied

    let rate
    try {
      rate = await checkRateLimit(`jarvis:${ctx.userId}`, 10, 60_000)
    } catch {
      return serviceUnavailable('LayPilot rate limiter unavailable')
    }
    if (!rate.allowed) return rateLimited(Math.ceil((rate.resetAt - Date.now()) / 1000))

    const idempotencyKey = req.headers.get('idempotency-key')?.trim() || ''
    if (!idempotencyKey || idempotencyKey.length > 200 || /[\r\n]/.test(idempotencyKey)) {
      return badRequest('A valid Idempotency-Key header is required')
    }

    let body: unknown
    try {
      body = await readBoundedRequestJson(req, 16 * 1024)
    } catch (error) {
      if (error instanceof RequestBodyTooLargeError) {
        return NextResponse.json({ success: false, error: 'Request body exceeds the 16 KiB limit' }, { status: 413 })
      }
      return badRequest('Invalid JSON request body')
    }
    const parsed = CommandSchema.safeParse(body)
    if (!parsed.success) return badRequest(parsed.error.issues[0]?.message || 'Invalid LayPilot command')

    try {
      const result = await dispatchJarvisCommand({
        orgId: ctx.orgId,
        userId: ctx.userId,
        senderId: ctx.userId,
        command: parsed.data.command,
        channel: 'web',
        idempotencyKey,
      })
      if (result.status === 'no_match') {
        return NextResponse.json({ success: false, status: 'no_match', error: 'No active published LayPilot workflow matched this command.' }, { status: 404 })
      }
      if (result.status === 'ambiguous') {
        return NextResponse.json({ success: false, status: 'ambiguous', error: 'More than one published LayPilot workflow matched equally. Add more specific trigger keywords.' }, { status: 409 })
      }
      return NextResponse.json({ success: true, ...result, status: 'started' }, { status: 202, headers: { 'Cache-Control': 'no-store' } })
    } catch (error) {
      if (error instanceof IdempotencyConflictError) {
        return NextResponse.json({ success: false, error: error.message }, { status: 409 })
      }
      if (error instanceof JarvisDispatchError) {
        if (error.code === 'INVALID_INPUT') return badRequest(error.message)
        if (error.code === 'PLAN_LIMIT') return NextResponse.json({ success: false, error: error.message }, { status: 402 })
        return serviceUnavailable(error.message)
      }
      logger.error({ orgId: ctx.orgId, userId: ctx.userId, error }, 'Jarvis command request failed')
      return serverError('LayPilot could not start the requested workflow')
    }
  },
})

export const { POST } = handlers
