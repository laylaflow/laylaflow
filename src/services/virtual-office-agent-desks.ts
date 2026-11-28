/**
 * Virtual Office Agent Desks — provision and lifecycle for agent
 * desks on the office grid alongside human desks.
 *
 * Closes the gap from the n8n competitive breakdown: "Lean heavily into
 * making multi-agent collaboration feel visual and intuitive." The
 * Virtual Office currently shows human members at their desks; this
 * service adds agent desks so active AI agent runs appear on the same
 * grid, visually alongside the humans who launched them.
 *
 * Lifecycle:
 *   provision → active → completed/failed (desk stays on the grid)
 *
 * The desk is keyed by agent_run_id (the root run of an orchestration
 * tree). Delegated child runs also get their own desks, linked to the
 * parent run via parent_run_id and placed next to the parent desk so
 * the floor can draw live delegation lines between them.
 *
 * Security:
 *   - All RPCs are SECURITY DEFINER and org-scoped via p_org_id.
 *   - The provision RPC requires the launching member to have a human
 *     desk in the office — an agent desk must be placed relative to a
 *     human, not floating on its own.
 */

import { supabaseAdmin, TABLES } from '@/lib/db'
import logger from '@/lib/logger'
import { ensureVirtualOffice } from '@/lib/virtual-office'

export interface AgentDesk {
  id: string
  officeId: string
  orgId: string
  agentRunId: string
  /** Parent agent run for delegated sub-agent desks; null for root desks. */
  parentRunId: string | null
  memberId: string
  departmentId: string | null
  model: string
  provider: string
  positionX: number
  positionY: number
  revision: number
  status: 'active' | 'completed' | 'failed'
  toolCalls: number
  totalTokens: number
  childCount: number
  createdAt: string
  updatedAt: string
}

export interface ProvisionResult {
  ok: boolean
  deskId?: string
  positionX?: number
  positionY?: number
  alreadyProvisioned?: boolean
  error?: string
}

const AGENT_DESK_SELECT = 'id, office_id, org_id, agent_run_id, parent_run_id, member_id, department_id, model, provider, position_x, position_y, revision, status, tool_calls, total_tokens, child_count, created_at, updated_at'

/**
 * Provision an agent desk for an agent run. Atomically places the desk near
 * the anchor desk (tries adjacent cells first, then falls back to a sequential
 * scan). Roots anchor on the launching member's human desk; delegated children
 * anchor on their parent agent desk so manager and specialists sit together.
 * Idempotent — if the run already has a desk, returns ok with
 * alreadyProvisioned=true.
 *
 * Called from the agent orchestration executor when a run starts.
 */
export async function provisionAgentDesk(params: {
  orgId: string
  agentRunId: string
  memberId: string
  model: string
  provider: string
  parentRunId?: string
}): Promise<ProvisionResult> {
  const callRpc = () => supabaseAdmin.rpc('provision_agent_desk', {
    p_org_id: params.orgId,
    p_agent_run_id: params.agentRunId,
    p_member_id: params.memberId,
    p_model: params.model,
    p_provider: params.provider,
    ...(params.parentRunId ? { p_parent_run_id: params.parentRunId } : {}),
  })
  try {
    let { data, error } = await callRpc()
    // P0002: the office or the member's human desk does not exist yet (nobody opened the
    // office page since the org or member was created). Create both, then retry once.
    if (error && error.code === 'P0002') {
      const office = await ensureVirtualOffice(supabaseAdmin, params.orgId)
      const { error: ensureError } = await supabaseAdmin.rpc('ensure_virtual_office_desks', { p_org_id: params.orgId })
      if (ensureError) {
        logger.error({ error: ensureError, orgId: params.orgId, officeId: office.id }, 'Failed to provision human desks for agent desk')
        return { ok: false, error: 'Failed to provision agent desk' }
      }
      ;({ data, error } = await callRpc())
    }
    if (error) {
      logger.error({ error, ...params }, 'Failed to provision agent desk')
      return { ok: false, error: 'Failed to provision agent desk' }
    }
    const result = data as Record<string, unknown> | null
    if (!result || result.ok !== true) {
      return { ok: false, error: 'Agent desk provision returned non-ok' }
    }
    return {
      ok: true,
      deskId: String(result.id || ''),
      positionX: Number(result.position_x ?? 0),
      positionY: Number(result.position_y ?? 0),
      alreadyProvisioned: Boolean(result.already_provisioned),
    }
  } catch (err) {
    logger.error({ error: err, ...params }, 'Agent desk provision RPC threw')
    return { ok: false, error: 'Agent desk provision failed' }
  }
}

/**
 * Mark an agent desk as completed or failed when the agent run
 * finishes. Does NOT remove the desk from the grid — the desk stays
 * as a record. Updates the tool_calls, total_tokens, and child_count
 * snapshot.
 *
 * Called from the agent orchestration executor when a run finishes.
 */
export async function completeAgentDesk(params: {
  orgId: string
  agentRunId: string
  status: 'completed' | 'failed'
  toolCalls?: number
  totalTokens?: number
  childCount?: number
}): Promise<boolean> {
  try {
    const { data, error } = await supabaseAdmin.rpc('complete_agent_desk', {
      p_org_id: params.orgId,
      p_agent_run_id: params.agentRunId,
      p_status: params.status,
      p_tool_calls: params.toolCalls ?? 0,
      p_total_tokens: params.totalTokens ?? 0,
      p_child_count: params.childCount ?? 0,
    })
    if (error) {
      logger.error({ error, ...params }, 'Failed to complete agent desk')
      return false
    }
    return Boolean(data)
  } catch (err) {
    logger.error({ error: err, ...params }, 'Agent desk completion RPC threw')
    return false
  }
}

/**
 * List all agent desks for an office, including both active and
 * completed desks. Called from the GET /virtual-office route so the
 * UI can render agent desks alongside human desks.
 */
export async function listAgentDesks(orgId: string, officeId: string, onError?: () => void): Promise<AgentDesk[]> {
  const { data, error } = await supabaseAdmin
    .from(TABLES.virtual_office_agent_desks)
    .select(AGENT_DESK_SELECT)
    .eq('org_id', orgId)
    .eq('office_id', officeId)
    .order('position_y', { ascending: true })
    .order('position_x', { ascending: true })
  if (error) {
    logger.error({ error, orgId, officeId }, 'Failed to list agent desks')
    onError?.()
    return []
  }
  return (data || []).map(rowToAgentDesk)
}

function rowToAgentDesk(row: Record<string, unknown>): AgentDesk {
  return {
    id: String(row.id),
    officeId: String(row.office_id),
    orgId: String(row.org_id),
    agentRunId: String(row.agent_run_id),
    parentRunId: row.parent_run_id ? String(row.parent_run_id) : null,
    memberId: String(row.member_id),
    departmentId: row.department_id ? String(row.department_id) : null,
    model: String(row.model || ''),
    provider: String(row.provider || ''),
    positionX: Number(row.position_x),
    positionY: Number(row.position_y),
    revision: Number(row.revision),
    status: String(row.status) as AgentDesk['status'],
    toolCalls: Number(row.tool_calls || 0),
    totalTokens: Number(row.total_tokens || 0),
    childCount: Number(row.child_count || 0),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  }
}
