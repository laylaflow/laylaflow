import { supabaseAdmin, TABLES } from '@/lib/db'
import { hashMcpArguments } from '@/services/mcp-server-registry'

/**
 * Approval gate for runs started over FlowPilot's own MCP endpoint. A token with
 * mcp_runs_need_approval holds each run_workflow call as a request until an owner or admin
 * approves it. The request freezes the workflow id and the exact input (and their SHA-256).
 */
export type RunRequestStatus = 'pending' | 'starting' | 'started' | 'failed' | 'rejected' | 'expired'

export interface RunRequestRow {
  id: string
  workflowId: string
  status: RunRequestStatus
  executionId: string | null
  error: string | null
  requestSha256: string
  expiresAt: string
}

export class RunRequestCapError extends Error {}

export interface RunGateStore {
  /** Null means the setting could not be read (callers fail closed). */
  needsApproval(tokenId: string, orgId: string): Promise<boolean | null>
  /** Creates the request, or returns the existing one for the same token and key. */
  createRequest(input: { orgId: string; tokenId: string; workflowId: string; projectId: string; triggerData: Record<string, unknown>; requestSha256: string; idempotencyKey: string; requestedBy: string | null }): Promise<{ row: RunRequestRow; created: boolean }>
  getForToken(tokenId: string, orgId: string, requestId: string): Promise<RunRequestRow | null>
}

export function hashRunRequest(workflowId: string, triggerData: Record<string, unknown>): string {
  return hashMcpArguments({ workflowId, triggerData })
}

const COLUMNS = 'id,workflow_id,status,execution_id,error,request_sha256,expires_at'

export function toRunRequestRow(data: Record<string, unknown>): RunRequestRow {
  const expiresAt = String(data.expires_at)
  const status = String(data.status) as RunRequestStatus
  // A request nobody decided in time reads as expired even before anything rewrites the row.
  const effective: RunRequestStatus = status === 'pending' && new Date(expiresAt).getTime() <= Date.now() ? 'expired' : status
  return {
    id: String(data.id), workflowId: String(data.workflow_id), status: effective,
    executionId: data.execution_id == null ? null : String(data.execution_id),
    error: data.error == null ? null : String(data.error),
    requestSha256: String(data.request_sha256), expiresAt,
  }
}

export const supabaseRunGateStore: RunGateStore = {
  async needsApproval(tokenId, orgId) {
    const { data, error } = await supabaseAdmin.from(TABLES.api_tokens)
      .select('mcp_runs_need_approval').eq('id', tokenId).eq('org_id', orgId).is('revoked_at', null).maybeSingle()
    if (error || !data || typeof (data as Record<string, unknown>).mcp_runs_need_approval !== 'boolean') return null
    return (data as Record<string, unknown>).mcp_runs_need_approval as boolean
  },
  async createRequest(input) {
    const { data, error } = await supabaseAdmin.from(TABLES.mcp_run_requests).insert({
      org_id: input.orgId, api_token_id: input.tokenId, workflow_id: input.workflowId, project_id: input.projectId,
      trigger_data: input.triggerData, request_sha256: input.requestSha256, idempotency_key: input.idempotencyKey,
      requested_by: input.requestedBy,
    }).select(COLUMNS).single()
    if (!error && data) return { row: toRunRequestRow(data as Record<string, unknown>), created: true }
    if (error?.message?.includes('mcp_run_requests_cap')) throw new RunRequestCapError('Too many runs are waiting for approval. Ask an owner or admin to review them.')
    if (error?.code === '23505') {
      const { data: existing, error: readError } = await supabaseAdmin.from(TABLES.mcp_run_requests).select(COLUMNS)
        .eq('api_token_id', input.tokenId).eq('org_id', input.orgId).eq('idempotency_key', input.idempotencyKey).maybeSingle()
      if (!readError && existing) return { row: toRunRequestRow(existing as Record<string, unknown>), created: false }
    }
    throw new Error('Could not queue the run request')
  },
  async getForToken(tokenId, orgId, requestId) {
    const { data, error } = await supabaseAdmin.from(TABLES.mcp_run_requests).select(COLUMNS)
      .eq('id', requestId).eq('api_token_id', tokenId).eq('org_id', orgId).maybeSingle()
    if (error) throw new Error('Could not read the run request')
    return data ? toRunRequestRow(data as Record<string, unknown>) : null
  },
}
