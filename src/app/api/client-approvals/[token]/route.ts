import { NextResponse } from 'next/server'
import logger from '@/lib/logger'
import { getClientIp } from '@/lib/client-ip'
import { readBoundedRequestJson } from '@/services/http-utils'
import { checkPublicHandoffIpRateLimit, checkPublicHandoffTokenRateLimit } from '@/services/rate-limiter'
import { requeue } from '@/services/queue-manager'
import { decodeSensitiveField } from '@/services/data-encryption'
import {
  CLIENT_LINK_TOKEN_PATTERN,
  MAX_NOTE_CHARS,
  clientApprovalView,
  isOpenForClientDecision,
  loadClientApprovalByToken,
  recordClientDecisionAudit,
  resolveClientApproval,
} from '@/services/client-approvals'

// Public: anyone with the link can view the submitted answers and decide once. The link token is the only credential.
const NO_STORE = { 'Cache-Control': 'no-store, private' }
type Ctx = { params: Promise<{ token: string }> }

function fail(message: string, status: number, retryAfterSeconds?: number) {
  const headers: Record<string, string> = { ...NO_STORE }
  if (retryAfterSeconds !== undefined) headers['Retry-After'] = String(Math.max(1, retryAfterSeconds))
  return NextResponse.json({ error: message }, { status, headers })
}

async function enforceIpLimit(request: Request): Promise<NextResponse | null> {
  try {
    const result = await checkPublicHandoffIpRateLimit(getClientIp(request.headers))
    if (!result.allowed) return fail('Too many requests. Please retry later.', 429, Math.ceil((result.resetAt - Date.now()) / 1000))
    return null
  } catch (error) {
    logger.error({ err: error }, 'Public approval IP limiter unavailable')
    return fail('Rate limiting service unavailable', 503)
  }
}

async function enforceTokenLimit(token: string): Promise<NextResponse | null> {
  try {
    const result = await checkPublicHandoffTokenRateLimit(token)
    if (!result.allowed) return fail('Too many requests for this approval. Please retry later.', 429, Math.ceil((result.resetAt - Date.now()) / 1000))
    return null
  } catch (error) {
    logger.error({ err: error }, 'Public approval token limiter unavailable')
    return fail('Rate limiting service unavailable', 503)
  }
}

const UNAVAILABLE = 'This link is invalid or unavailable'
const CLOSED = 'This link has expired or the decision was already made'

// GET /api/client-approvals/[token] — the approval message, the submitted answers, and the file names.
export async function GET(request: Request, context: Ctx) {
  const ipLimit = await enforceIpLimit(request)
  if (ipLimit) return ipLimit
  const { token } = await context.params
  if (!CLIENT_LINK_TOKEN_PATTERN.test(token)) return fail(UNAVAILABLE, 404)
  try {
    const loaded = await loadClientApprovalByToken(token)
    if (!loaded) return fail(UNAVAILABLE, 404)
    const tokenLimit = await enforceTokenLimit(token)
    if (tokenLimit) return tokenLimit
    if (!isOpenForClientDecision(loaded)) return fail(CLOSED, 410)
    return NextResponse.json({ approval: clientApprovalView(loaded) }, { headers: NO_STORE })
  } catch (error) {
    logger.error({ error }, 'Could not load client approval')
    return fail('Could not load this approval', 500)
  }
}

// POST /api/client-approvals/[token] { decision: 'approved' | 'rejected', note? } — decides once, then resumes the run.
export async function POST(request: Request, context: Ctx) {
  const ipLimit = await enforceIpLimit(request)
  if (ipLimit) return ipLimit
  const { token } = await context.params
  if (!CLIENT_LINK_TOKEN_PATTERN.test(token)) return fail(UNAVAILABLE, 404)

  let body: unknown
  try {
    body = await readBoundedRequestJson<Record<string, unknown>>(request, 4 * 1024)
  } catch {
    return fail('Invalid or oversized request body', 400)
  }
  const input = body && typeof body === 'object' && !Array.isArray(body) ? body as Record<string, unknown> : {}
  if (input.decision !== 'approved' && input.decision !== 'rejected') return fail('Choose approve or reject', 400)
  const decision = input.decision
  const note = typeof input.note === 'string' ? input.note.trim() : ''
  if (note.length > MAX_NOTE_CHARS) return fail(`The note must be at most ${MAX_NOTE_CHARS} characters`, 400)

  try {
    const loaded = await loadClientApprovalByToken(token)
    if (!loaded) return fail(UNAVAILABLE, 404)
    const tokenLimit = await enforceTokenLimit(token)
    if (tokenLimit) return tokenLimit
    if (!isOpenForClientDecision(loaded)) return fail(CLOSED, 410)

    const resolution = await resolveClientApproval(loaded, decision, note)
    if (!resolution.ok) return fail(resolution.message, resolution.status)

    const auditRecorded = await recordClientDecisionAudit({
      approvalId: loaded.approvalId,
      orgId: loaded.orgId,
      decision,
      note,
      ip: getClientIp(request.headers),
      userAgent: request.headers.get('user-agent') || '',
    })

    const resolvedExecution = resolution.resolved.execution && typeof resolution.resolved.execution === 'object'
      ? resolution.resolved.execution as Record<string, unknown>
      : {}
    if (resolution.resolved.should_resume !== true || !Object.keys(resolvedExecution).length) {
      return NextResponse.json({ decision, resumed: false, auditRecorded }, { headers: NO_STORE })
    }

    const executionId = String(resolvedExecution.id)
    try {
      const triggerData = decodeSensitiveField('executions', 'trigger_data', resolvedExecution.trigger_data)
      await requeue('executions', executionId, {
        executionId,
        workflowId: String(resolvedExecution.workflow_id),
        projectId: String(resolvedExecution.project_id),
        userId: resolvedExecution.created_by ? String(resolvedExecution.created_by) : undefined,
        triggeredBy: 'approval_resume',
        triggerData: triggerData && typeof triggerData === 'object' ? triggerData as Record<string, unknown> : {},
        timeoutMs: 300000,
      })
      return NextResponse.json({ decision, resumed: true, auditRecorded }, { headers: NO_STORE })
    } catch (queueError) {
      logger.error({ queueError, executionId }, 'Client decision recorded; execution resume deferred to recovery')
      return NextResponse.json({ decision, resumed: false, resumePendingRecovery: true, auditRecorded }, { status: 202, headers: NO_STORE })
    }
  } catch (error) {
    logger.error({ error }, 'Client approval decision failed')
    return fail('Could not record the decision', 500)
  }
}
