import { createHash, createHmac, randomBytes } from 'node:crypto'
import { supabaseAdmin, TABLES } from '@/lib/db'
import { decodeSensitiveField } from '@/services/data-encryption'
import logger from '@/lib/logger'

/*
 * Copy-link approvals for form submissions. The owner creates a link for a pending form approval and
 * forwards it. Anyone with the link can view the submitted answers and approve or reject once. The
 * link token is random and only its SHA-256 hash is stored. The decision goes through the same
 * resolver as the owner route, so the run resumes through the existing code.
 */

export const CLIENT_LINK_TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/
const MAX_FIELDS = 50
const MAX_FIELD_CHARS = 1000
const MAX_FILE_NAMES = 20
export const MAX_NOTE_CHARS = 2000

export type ServiceFailure = { ok: false; status: 400 | 404 | 409 | 410 | 500; message: string }

export function newClientLinkToken(): string {
  return randomBytes(32).toString('base64url')
}

export function hashClientLinkToken(token: string): string {
  return createHash('sha256').update(token).digest('hex')
}

function isExpired(expiresAt: unknown): boolean {
  if (!expiresAt) return false
  const time = Date.parse(String(expiresAt))
  return !Number.isFinite(time) || time <= Date.now()
}

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {}
}

/** Creates a new link for a pending form approval in this organization. Any earlier link for it stops working. */
export async function createClientApprovalLinkForOrg(
  orgId: string,
  approvalId: string,
): Promise<{ ok: true; token: string; expiresAt: string | null } | ServiceFailure> {
  const { data: approval, error } = await supabaseAdmin.from(TABLES.human_approvals)
    .select('id, execution_id, org_id, status, expires_at')
    .eq('id', approvalId).eq('org_id', orgId)
    .maybeSingle()
  if (error) return { ok: false, status: 500, message: 'Could not load the approval' }
  if (!approval) return { ok: false, status: 404, message: 'Approval not found' }
  if (approval.status !== 'pending') return { ok: false, status: 409, message: 'Approval is no longer pending' }
  if (isExpired(approval.expires_at)) return { ok: false, status: 409, message: 'Approval has expired' }

  const { data: execution, error: executionError } = await supabaseAdmin.from(TABLES.executions)
    .select('id, triggered_by')
    .eq('id', String(approval.execution_id))
    .maybeSingle()
  if (executionError) return { ok: false, status: 500, message: 'Could not load the workflow run' }
  if (!execution || execution.triggered_by !== 'form') {
    return { ok: false, status: 400, message: 'Client links are only available for form approvals' }
  }

  const token = newClientLinkToken()
  const expiresAt = approval.expires_at ? String(approval.expires_at) : null
  const { error: deleteError } = await supabaseAdmin.from('client_approval_links').delete().eq('approval_id', approvalId)
  if (deleteError) return { ok: false, status: 500, message: 'Could not replace the existing link' }
  const { error: insertError } = await supabaseAdmin.from('client_approval_links').insert({
    token_hash: hashClientLinkToken(token),
    approval_id: approvalId,
    org_id: orgId,
    expires_at: expiresAt,
  })
  if (insertError) return { ok: false, status: 500, message: 'Could not create the link' }
  return { ok: true, token, expiresAt }
}

export interface LoadedClientApproval {
  approvalId: string
  orgId: string
  status: string
  expiresAt: string | null
  message: string
  rejectedLoop: { maxIterations: number } | null
  execution: { id: string; workflowId: string; projectId: string; createdBy: string | null; triggeredBy: string; triggerData: Record<string, unknown> }
}

/** The approval and its run for a link token, or null when the token matches nothing. */
export async function loadClientApprovalByToken(token: string): Promise<LoadedClientApproval | null> {
  if (!CLIENT_LINK_TOKEN_PATTERN.test(token)) return null
  const { data: link, error: linkError } = await supabaseAdmin.from('client_approval_links')
    .select('approval_id, org_id')
    .eq('token_hash', hashClientLinkToken(token))
    .maybeSingle()
  if (linkError) throw linkError
  if (!link) return null

  const { data: approval, error: approvalError } = await supabaseAdmin.from(TABLES.human_approvals)
    .select('id, execution_id, org_id, status, expires_at, message, request_data')
    .eq('id', String(link.approval_id)).eq('org_id', String(link.org_id))
    .maybeSingle()
  if (approvalError) throw approvalError
  if (!approval) return null

  const { data: execution, error: executionError } = await supabaseAdmin.from(TABLES.executions)
    .select('id, workflow_id, project_id, created_by, triggered_by, trigger_data')
    .eq('id', String(approval.execution_id))
    .maybeSingle()
  if (executionError) throw executionError
  if (!execution) return null

  const requestData = record(decodeSensitiveField('human_approvals', 'request_data', approval.request_data))
  const loop = record(requestData.rejected_loop)
  const maxIterations = Number(loop.maxIterations)
  return {
    approvalId: String(approval.id),
    orgId: String(approval.org_id),
    status: String(approval.status),
    expiresAt: approval.expires_at ? String(approval.expires_at) : null,
    message: String(approval.message || ''),
    rejectedLoop: Number.isFinite(maxIterations) && maxIterations >= 1 ? { maxIterations: Math.trunc(maxIterations) } : null,
    execution: {
      id: String(execution.id),
      workflowId: String(execution.workflow_id),
      projectId: String(execution.project_id),
      createdBy: execution.created_by ? String(execution.created_by) : null,
      triggeredBy: String(execution.triggered_by || ''),
      triggerData: record(decodeSensitiveField('executions', 'trigger_data', execution.trigger_data)),
    },
  }
}

/** True only while the approval is still pending and has not expired. */
export function isOpenForClientDecision(loaded: LoadedClientApproval): boolean {
  return loaded.status === 'pending' && !isExpired(loaded.expiresAt)
}

/** What the client may see: the submitted answers and file names from the form submission, never file contents. */
export function clientApprovalView(loaded: LoadedClientApproval) {
  const trigger = loaded.execution.triggerData
  const fields: Array<{ label: string; value: string }> = []
  if (loaded.execution.triggeredBy === 'form') {
    for (const [label, value] of Object.entries(record(trigger.fields))) {
      if (fields.length >= MAX_FIELDS) break
      if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
        fields.push({ label: label.slice(0, 200), value: String(value).slice(0, MAX_FIELD_CHARS) })
      }
    }
  }
  const files = Array.isArray(trigger.files)
    ? trigger.files
        .map(file => (typeof record(file).name === 'string' ? String(record(file).name).slice(0, 200) : null))
        .filter((name): name is string => name !== null)
        .slice(0, MAX_FILE_NAMES)
    : []
  return {
    message: loaded.message.slice(0, 2000),
    expiresAt: loaded.expiresAt,
    fields: loaded.execution.triggeredBy === 'form' ? fields : [],
    files: loaded.execution.triggeredBy === 'form' ? files : [],
  }
}

/** Applies the client's decision through the same resolver as the owner route. */
export async function resolveClientApproval(
  loaded: LoadedClientApproval,
  decision: 'approved' | 'rejected',
  note: string,
): Promise<{ ok: true; resolved: Record<string, unknown> } | ServiceFailure> {
  const rpcParams: Record<string, unknown> = {
    p_approval_id: loaded.approvalId,
    p_org_id: loaded.orgId,
    p_approver_id: null,
    p_status: decision,
    p_response_data: { client_decision: true, note },
  }
  if (loaded.rejectedLoop) {
    rpcParams.p_max_iterations = loaded.rejectedLoop.maxIterations
    rpcParams.p_allow_rejected_loop = true
  }
  const { data, error } = await supabaseAdmin.rpc('resolve_human_approval', rpcParams)
  if (error) {
    logger.error({ error, approvalId: loaded.approvalId }, 'Client approval resolution failed')
    return { ok: false, status: 500, message: 'Could not record the decision' }
  }
  const result = record(data)
  if (typeof result.error === 'string') {
    if (['approval_not_pending', 'approval_expired', 'execution_not_waiting', 'approval_node_not_waiting', 'approval_not_found', 'execution_not_found'].includes(result.error)) {
      return { ok: false, status: 410, message: 'This link has expired or the decision was already made' }
    }
    logger.warn({ approvalId: loaded.approvalId, error: result.error }, 'Client approval could not be resolved')
    return { ok: false, status: 409, message: 'This approval could not be resolved' }
  }
  return { ok: true, resolved: result }
}

/** A keyed hash of a request detail. The raw IP address or user agent is never stored. */
export function keyedDetailHash(value: string): string | null {
  const key = process.env.CREDENTIAL_ENCRYPTION_KEY
  if (!key || !value) return null
  return createHmac('sha256', key).update(value).digest('hex')
}

/** Writes the append-only audit record. Failure is logged loudly, because the decision has already been applied. */
export async function recordClientDecisionAudit(input: {
  approvalId: string
  orgId: string
  decision: 'approved' | 'rejected'
  note: string
  ip: string
  userAgent: string
}): Promise<boolean> {
  const { error } = await supabaseAdmin.from('client_approval_decisions').insert({
    approval_id: input.approvalId,
    org_id: input.orgId,
    decision: input.decision,
    note: input.note.slice(0, MAX_NOTE_CHARS),
    ip_hash: keyedDetailHash(input.ip),
    user_agent_hash: keyedDetailHash(input.userAgent),
  })
  if (error) {
    logger.error({ error, approvalId: input.approvalId }, 'Client decision was applied but its audit record was not written')
    return false
  }
  return true
}
