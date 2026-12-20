import { supabaseAdmin, TABLES } from '@/lib/db'

/**
 * Per-token workflow allowlist for the REST API. A token created with mcp_allowed_workflow_ids (the connect hub
 * always sets one) may change, publish, run or test only those workflows. A token without one keeps its scopes'
 * full reach, as before. Fails closed: if the allowlist cannot be read, the workflow is refused.
 */

export const MAX_TOKEN_ALLOWLIST = 50

export interface TokenWorkflowContext {
  orgId: string
  apiTokenId?: string
}

/** Pure decision: null means the token has no allowlist. */
export function allowlistPermits(allowlist: readonly string[] | null, workflowId: string): boolean {
  return allowlist === null || allowlist.includes(workflowId)
}

async function loadAllowlist(ctx: TokenWorkflowContext): Promise<string[] | null | 'unreadable'> {
  if (!ctx.apiTokenId) return null
  const { data, error } = await supabaseAdmin.from(TABLES.api_tokens)
    .select('mcp_allowed_workflow_ids')
    .eq('id', ctx.apiTokenId).eq('org_id', ctx.orgId).is('revoked_at', null)
    .maybeSingle()
  if (error || !data) return 'unreadable'
  const raw = (data as Record<string, unknown>).mcp_allowed_workflow_ids
  return Array.isArray(raw) ? raw.map(String) : null
}

/** True when the caller may use this workflow: any signed-in user, or an API token whose allowlist includes it. */
export async function tokenMayUseWorkflow(ctx: TokenWorkflowContext, workflowId: string): Promise<boolean> {
  const allowlist = await loadAllowlist(ctx)
  if (allowlist === 'unreadable') return false
  return allowlistPermits(allowlist, workflowId)
}

/** After a token creates a workflow, add it to the token's allowlist so the token can edit its own draft. */
export async function addWorkflowToTokenAllowlist(ctx: TokenWorkflowContext, workflowId: string): Promise<boolean> {
  const allowlist = await loadAllowlist(ctx)
  if (allowlist === 'unreadable') return false
  if (allowlist === null) return true
  if (allowlist.includes(workflowId)) return true
  if (allowlist.length >= MAX_TOKEN_ALLOWLIST) return false
  const { error } = await supabaseAdmin.from(TABLES.api_tokens)
    .update({ mcp_allowed_workflow_ids: [...allowlist, workflowId] })
    .eq('id', ctx.apiTokenId!).eq('org_id', ctx.orgId).is('revoked_at', null)
  return !error
}

/** For routes that act on an existing run (an approval decision, for example): checks the run's own workflow. */
export async function tokenMayUseExecution(ctx: TokenWorkflowContext, executionId: string): Promise<boolean> {
  if (!ctx.apiTokenId) return true
  const { data, error } = await supabaseAdmin.from(TABLES.executions)
    .select('workflow_id').eq('id', executionId).eq('org_id', ctx.orgId).maybeSingle()
  if (error) return false
  if (!data?.workflow_id) return true // no such run in this organization: the caller returns its normal not-found
  return tokenMayUseWorkflow(ctx, String(data.workflow_id))
}
