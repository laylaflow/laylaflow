import { NextResponse } from 'next/server'
import { createHandlers, badRequest, forbidden, ok, rateLimited, serverError, serviceUnavailable, verifyOrgAccess } from '@/lib/api-handler'
import { TABLES } from '@/lib/db'
import { checkRateLimit } from '@/services/rate-limiter'
import { readBoundedRequestJson } from '@/services/http-utils'
import { diagnoseExecution } from '@/services/execution-diagnosis'

// The diagnosis itself (evidence, model policy, token budget, validation, repair diff, incident) lives in
// src/services/execution-diagnosis.ts so the automatic diagnosis sweep goes through exactly the same limits.
export const { POST } = createHandlers({
  async POST(req, ctx) {
    let limit
    try {
      limit = await checkRateLimit(`ai-execution-debug:${ctx.userId}`, 5, 60_000)
    } catch {
      return serviceUnavailable('AI debugging is temporarily unavailable')
    }
    if (!limit.allowed) return rateLimited(Math.max(1, Math.ceil((limit.resetAt - Date.now()) / 1000)))

    let body: Record<string, unknown>
    try {
      body = await readBoundedRequestJson(req, 16 * 1024)
    } catch {
      return badRequest('Invalid or oversized JSON body')
    }
    const executionId = typeof body.executionId === 'string' ? body.executionId.trim() : ''
    const credentialId = body.credentialId === undefined ? undefined : typeof body.credentialId === 'string' ? body.credentialId : null
    if (credentialId === null || (credentialId && credentialId.length > 200)) return badRequest('Invalid credentialId')
    if (!executionId || executionId.length > 200) return badRequest('executionId is required')

    let execution: Record<string, unknown> | null
    try {
      execution = await verifyOrgAccess(TABLES.executions, executionId, ctx.orgId)
    } catch {
      return serverError('Unable to verify execution access')
    }
    if (!execution) return forbidden('Execution not found in your organization')

    const outcome = await diagnoseExecution({ orgId: ctx.orgId, actorId: ctx.userId, execution, source: 'manual', credentialId })
    if (outcome.ok) return ok({ executionId: outcome.executionId, diagnosis: outcome.diagnosis, incident: outcome.incident, applied: false, executionChanged: false })
    switch (outcome.kind) {
      case 'bad_request': return badRequest(outcome.error)
      case 'forbidden': return forbidden(outcome.error)
      case 'unavailable': return serviceUnavailable(outcome.error)
      case 'raw': return NextResponse.json({ success: false, error: outcome.error, code: outcome.code }, { status: outcome.status ?? 500 })
      default: return serverError(outcome.error)
    }
  },
})
