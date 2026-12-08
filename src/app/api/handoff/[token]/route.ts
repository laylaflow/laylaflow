import { NextResponse } from 'next/server'
import { supabaseAdmin, TABLES } from '@/lib/db'
import { requeue } from '@/services/queue-manager'
import { decodeSensitiveField } from '@/services/data-encryption'
import { buildPlatformDeepLink, normalizeSocialPlatform } from '@/services/manual-handoff'
import logger from '@/lib/logger'
import { getClientIp } from '@/lib/client-ip'
import { readBoundedRequestJson } from '@/services/http-utils'
import { checkPublicHandoffIpRateLimit, checkPublicHandoffTokenRateLimit } from '@/services/rate-limiter'

type HandoffApproval = {
  id: string
  org_id: string
  execution_id: string
  status: string
  expires_at: string
  request_data: unknown
}

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {}
}

function validToken(token: string): boolean {
  return /^apr-[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(token)
}

function tokenError(message: string, status: number, retryAfterSeconds?: number) {
  const headers: Record<string, string> = { 'Cache-Control': 'no-store, private' }
  if (retryAfterSeconds !== undefined) headers['Retry-After'] = String(Math.max(1, retryAfterSeconds))
  return NextResponse.json({ error: message }, { status, headers })
}

async function enforceHandoffIpLimit(request: Request): Promise<NextResponse | null> {
  try {
    const result = await checkPublicHandoffIpRateLimit(getClientIp(request.headers))
    if (!result.allowed) return tokenError('Too many requests. Please retry later.', 429, Math.ceil((result.resetAt - Date.now()) / 1000))
    return null
  } catch (error) {
    logger.error({ err: error }, 'Public hand-off rate limiter unavailable')
    return tokenError('Rate limiting service unavailable', 503)
  }
}

async function enforceHandoffTokenLimit(token: string): Promise<NextResponse | null> {
  try {
    const result = await checkPublicHandoffTokenRateLimit(token)
    if (!result.allowed) return tokenError('Too many requests for this hand-off. Please retry later.', 429, Math.ceil((result.resetAt - Date.now()) / 1000))
    return null
  } catch (error) {
    logger.error({ err: error }, 'Public hand-off token limiter unavailable')
    return tokenError('Rate limiting service unavailable', 503)
  }
}

async function loadHandoff(token: string): Promise<{ approval: HandoffApproval; handoff: Record<string, unknown>; preview: Record<string, unknown> } | null> {
  const { data, error } = await supabaseAdmin.from(TABLES.human_approvals)
    .select('id,org_id,execution_id,status,expires_at,request_data')
    .eq('id', token).maybeSingle()
  if (error) throw error
  if (!data) return null
  const approval = data as HandoffApproval
  const requestData = record(decodeSensitiveField('human_approvals', 'request_data', approval.request_data))
  const handoff = record(requestData.manual_handoff)
  if (handoff.type !== 'social') return null
  const preview = record(requestData.preview_metadata)
  return { approval, handoff, preview }
}

function handoffPayload(value: Awaited<ReturnType<typeof loadHandoff>>) {
  if (!value) return null
  const { approval, handoff, preview } = value
  const constraints = record(preview.constraints)
  const editable = record(preview.editable_fields)
  const platform = normalizeSocialPlatform(String(handoff.platform || ''))
  const mediaValue = String(handoff.media_url || editable.media_url || '')
  const mediaUrl = /^https:\/\//i.test(mediaValue) ? mediaValue.slice(0, 2000) : ''
  return {
    platform,
    action: String(handoff.action || 'Complete this action manually').slice(0, 300),
    recipient: String(handoff.recipient || '').slice(0, 300),
    instructions: String(handoff.instructions || '').slice(0, 2000),
    account_handle: String(handoff.account_handle || '').slice(0, 120),
    caption: String(handoff.caption || editable.caption || '').slice(0, 5000),
    media_url: mediaUrl,
    deep_link: buildPlatformDeepLink(platform),
    max_chars: Number.isInteger(Number(constraints.max_chars)) ? Number(constraints.max_chars) : null,
    expires_at: approval.expires_at,
  }
}

function unavailableStatus(approval: HandoffApproval): number {
  if (approval.status !== 'pending') return 410
  if (!Number.isFinite(Date.parse(approval.expires_at)) || Date.parse(approval.expires_at) <= Date.now()) return 410
  return 200
}

export async function GET(request: Request, context: { params: Promise<{ token: string }> }) {
  const ipLimit = await enforceHandoffIpLimit(request)
  if (ipLimit) return ipLimit
  const { token } = await context.params
  if (!validToken(token)) return tokenError('Hand-off link is invalid or unavailable', 404)
  try {
    const loaded = await loadHandoff(token)
    if (!loaded) return tokenError('Hand-off link is invalid or unavailable', 404)
    const tokenLimit = await enforceHandoffTokenLimit(token)
    if (tokenLimit) return tokenLimit
    if (unavailableStatus(loaded.approval) !== 200) return tokenError('Hand-off link has expired or has already been used', 410)
    return NextResponse.json({ handoff: handoffPayload(loaded) }, { headers: { 'Cache-Control': 'no-store, private' } })
  } catch (error) {
    logger.error({ error }, 'Could not load manual hand-off link')
    return tokenError('Could not load hand-off', 500)
  }
}

export async function POST(request: Request, context: { params: Promise<{ token: string }> }) {
  const ipLimit = await enforceHandoffIpLimit(request)
  if (ipLimit) return ipLimit
  const { token } = await context.params
  if (!validToken(token)) return tokenError('Hand-off link is invalid or unavailable', 404)
  let body: unknown
  try { body = await readBoundedRequestJson<Record<string, unknown>>(request, 16 * 1024) } catch { return tokenError('Invalid or oversized request body', 400) }
  const bodyRecord = record(body)
  const caption = typeof bodyRecord.caption === 'string' ? bodyRecord.caption : ''
  if (Buffer.byteLength(JSON.stringify(bodyRecord), 'utf8') > 16 * 1024 || caption.length > 5000) return tokenError('Hand-off response is too large', 400)
  try {
    const loaded = await loadHandoff(token)
    if (!loaded) return tokenError('Hand-off link is invalid or unavailable', 404)
    const tokenLimit = await enforceHandoffTokenLimit(token)
    if (tokenLimit) return tokenLimit
    if (unavailableStatus(loaded.approval) !== 200) return tokenError('Hand-off link has expired or has already been used', 410)
    if (Object.keys(loaded.preview).length) {
      const constraints = record(loaded.preview.constraints)
      const editable = record(loaded.preview.editable_fields)
      const maxChars = Number(constraints.max_chars)
      if (typeof editable.caption !== 'string' || !caption.trim()) return tokenError('Caption is required for this hand-off', 400)
      if (!Number.isInteger(maxChars) || maxChars < 1 || caption.length > maxChars) return tokenError('Caption exceeds the platform character limit', 400)
    }
    const { data: execution, error: executionError } = await supabaseAdmin.from(TABLES.executions)
      .select('id,workflow_id,project_id,created_by,trigger_data')
      .eq('id', loaded.approval.execution_id).maybeSingle()
    if (executionError) throw executionError
    if (!execution) return tokenError('Workflow execution could not be resolved for this hand-off', 409)
    const { data: resolution, error: resolveError } = await supabaseAdmin.rpc('resolve_human_approval', {
      p_approval_id: loaded.approval.id,
      p_org_id: loaded.approval.org_id,
      p_approver_id: null,
      p_status: 'approved',
      p_response_data: { manual_handoff: true, caption },
    })
    if (resolveError) {
      logger.error({ error: resolveError, executionId: execution.id }, 'Manual hand-off resolution failed')
      return tokenError('Could not mark hand-off as posted', 500)
    }
    const result = record(resolution)
    if (typeof result.error === 'string') {
      if (result.error === 'approval_not_pending' || result.error === 'approval_expired' || result.error === 'execution_not_waiting' || result.error === 'approval_node_not_waiting') return tokenError('Hand-off link has expired or is no longer pending', 410)
      logger.warn({ executionId: execution.id, error: result.error }, 'Manual hand-off could not be resolved')
      return tokenError('Could not mark hand-off as posted', 409)
    }
    const resolvedExecution = record(result.execution)
    if (!Object.keys(resolvedExecution).length || result.should_resume !== true) {
      return NextResponse.json({ posted: true, resumed: false }, { headers: { 'Cache-Control': 'no-store, private' } })
    }
    const executionId = String(resolvedExecution.id)
    try {
      const resumedTriggerData = decodeSensitiveField('executions', 'trigger_data', resolvedExecution.trigger_data)
      await requeue('executions', executionId, {
        executionId,
        workflowId: String(resolvedExecution.workflow_id),
        projectId: String(resolvedExecution.project_id),
        userId: resolvedExecution.created_by ? String(resolvedExecution.created_by) : undefined,
        triggeredBy: 'approval_resume',
        triggerData: resumedTriggerData && typeof resumedTriggerData === 'object' ? resumedTriggerData as Record<string, unknown> : {},
        timeoutMs: 300000,
      })
      return NextResponse.json({ posted: true, resumed: true }, { headers: { 'Cache-Control': 'no-store, private' } })
    } catch (queueError) {
      logger.error({ queueError, executionId }, 'Manual hand-off resolved; execution resume deferred to recovery')
      return NextResponse.json({ posted: true, resumed: false, resumePendingRecovery: true }, { status: 202, headers: { 'Cache-Control': 'no-store, private' } })
    }
  } catch (error) {
    logger.error({ error }, 'Manual hand-off completion failed')
    return tokenError('Could not complete hand-off', 500)
  }
}
