/**
 * Agent tree + task board — human-facing read API for the virtual office.
 *
 * Closes Gap #5 from the n8n competitive breakdown: "Lean heavily into
 * making multi-agent collaboration feel visual and intuitive." The
 * virtual office already shows human members at their desks; this
 * service surfaces the AGENT side of multi-agent collaboration so the
 * UI can render agents at their desks, working on shared tasks, with
 * their parent → child delegation tree.
 *
 * Two read-only functions, both org-scoped via the run's org_id:
 *
 *   1. getAgentTree(rootRunId, orgId): returns the root agent run +
 *      every delegated child run (from agent_delegation_runs), with
 *      status, model, tool_calls, total_tokens, depth, and parent →
 *      child edges. The UI renders this as a tree alongside the task
 *      board so the user can see which agent owns which task and how
 *      the agents are connected.
 *
 *   2. getAgentTaskBoard(rootRunId, orgId): returns the shared task
 *      board for the run tree (from agent_board_tasks), with the
 *      creator_run_id and owner_run_id mapped to the agent tree so
 *      the UI can highlight which agent owns which task.
 *
 * Security:
 *   - Both functions verify the root run belongs to the caller's org
 *     before any data is returned. The agent_runs table is org-scoped;
 *     the agent_delegation_runs table inherits the org scope via the
 *     parent_run_id join; the agent_board_tasks table is org-scoped
 *     directly.
 *   - The returned data is metadata-only: no prompts, no tool
 *     arguments, no tool results. The agent_runs table never stores
 *     those (migration 0034); the agent_board_tasks table stores only
 *     bounded text (title 200, details 1000, result 1000).
 *   - The root_run_id is the durable anchor: a board belongs to one
 *     (org, root_run). Agents in that tree reach it only through
 *     server-built tools bound to those two values, so a model cannot
 *     name another org's or another run's board.
 */

import { supabaseAdmin, TABLES } from '@/lib/db'
import logger from '@/lib/logger'

export interface AgentTreeNode {
  runId: string
  parentRunId: string | null
  depth: number
  status: 'running' | 'completed' | 'failed' | 'refused'
  provider: string
  model: string
  toolCalls: number
  totalTokens: number
  startedAt: string
  finishedAt: string | null
  /** Child run ids (for the UI to render the tree edges). */
  childRunIds: string[]
  officeRoleId?: string | null
  officeRoleName?: string | null
}

export interface AgentTree {
  rootRunId: string
  orgId: string
  /** The root agent run. */
  root: AgentTreeNode
  /** All delegated child runs (depth 1 and 2). */
  children: AgentTreeNode[]
  /** Summary counts for the UI header. */
  summary: {
    totalAgents: number
    running: number
    completed: number
    failed: number
    totalToolCalls: number
    totalTokens: number
  }
}

export interface BoardTaskRow {
  seq: number
  title: string
  details: string | null
  status: 'todo' | 'in_progress' | 'done' | 'blocked'
  creatorRunId: string
  ownerRunId: string | null
  result: string | null
  createdAt: string
  updatedAt: string
}

export interface AgentTaskBoard {
  rootRunId: string
  orgId: string
  tasks: BoardTaskRow[]
  /** Summary counts for the UI header. */
  summary: {
    total: number
    todo: number
    inProgress: number
    done: number
    blocked: number
  }
}

/**
 * Get the agent tree for a run tree. Returns the root agent run + every
 * delegated child run, with parent → child edges. Returns null when the
 * root run does not exist or does not belong to the caller's org.
 */
export async function getAgentTree(rootRunId: string, orgId: string): Promise<AgentTree | null> {
  if (!rootRunId || rootRunId.length > 200 || !orgId) return null

  // Load the root agent run.
  const { data: rootRow, error: rootError } = await supabaseAdmin
    .from(TABLES.agent_runs)
    .select('id, org_id, provider, model, status, tool_count, total_tokens, started_at, finished_at')
    .eq('id', rootRunId)
    .eq('org_id', orgId)
    .maybeSingle()
  if (rootError || !rootRow) return null

  // Load all delegated child runs whose parent_run_id is the root OR
  // a descendant of the root. The agent_delegation_runs table holds
  // (child_run_id, parent_run_id, depth). A run tree can be up to
  // depth 2 (root → child → grandchild), so we load depth 1 and 2
  // children and build the tree from the parent_run_id edges.
  // Load the delegation tree in two steps:
  //   1. Depth-1 children whose parent_run_id is the root.
  //   2. Depth-2 children whose parent_run_id is one of the depth-1 children.
  // This avoids the PostgREST `.or()` subquery syntax (which is NOT
  // supported for nested subselects) and avoids string-interpolating
  // orgId into a filter (which would be a SQL injection risk even
  // though orgId is server-controlled).
  const { data: depth1Data, error: depth1Error } = await supabaseAdmin
    .from(TABLES.agent_delegation_runs)
    .select('child_run_id, parent_run_id, depth, status, tool_calls, total_tokens, started_at, finished_at, office_role_id')
    .eq('org_id', orgId)
    .eq('parent_run_id', rootRunId)
  if (depth1Error) {
    logger.error({ rootRunId, orgId, error: depth1Error }, 'Failed to load agent delegation tree (depth 1)')
    return null
  }
  const depth1Rows = (depth1Data || []) as Record<string, unknown>[]
  const depth1ChildIds = depth1Rows.map((r: Record<string, unknown>) => String(r.child_run_id))
  let depth2Rows: Record<string, unknown>[] = []
  if (depth1ChildIds.length > 0) {
    const { data: depth2Data, error: depth2Error } = await supabaseAdmin
      .from(TABLES.agent_delegation_runs)
      .select('child_run_id, parent_run_id, depth, status, tool_calls, total_tokens, started_at, finished_at, office_role_id')
      .eq('org_id', orgId)
      .in('parent_run_id', depth1ChildIds)
    if (!depth2Error && depth2Data) {
      depth2Rows = depth2Data as Record<string, unknown>[]
    }
  }
  // Merge depth-1 and depth-2 rows. Deduplicate by child_run_id (a
  // child could appear in both if the subquery worked).
  const allDelegationRows = [...depth1Rows, ...depth2Rows]
  const seen = new Set<string>()
  const deduped: Record<string, unknown>[] = []
  for (const row of allDelegationRows) {
    const id = String(row.child_run_id)
    if (!seen.has(id)) { seen.add(id); deduped.push(row) }
  }
  // Load the agent_runs rows for every child so we can surface the
  // model + provider. The agent_delegation_runs table does NOT store
  // the model; the agent_runs table does.
  const childRunIds = deduped.map(r => String(r.child_run_id))
  let childRunRows: Record<string, unknown>[] = []
  if (childRunIds.length > 0) {
    const { data: childRunsData, error: childRunsError } = await supabaseAdmin
      .from(TABLES.agent_runs)
      .select('id, provider, model, status, tool_count, total_tokens')
      .in('id', childRunIds)
      .eq('org_id', orgId)
    if (!childRunsError && childRunsData) {
      childRunRows = childRunsData as Record<string, unknown>[]
    }
  }
  const childRunById = new Map(childRunRows.map(r => [String(r.id), r]))

  // Build the tree nodes.
  const root: AgentTreeNode = {
    runId: String(rootRow.id),
    parentRunId: null,
    depth: 0,
    status: String(rootRow.status) as AgentTreeNode['status'],
    provider: String(rootRow.provider || ''),
    model: String(rootRow.model || ''),
    toolCalls: Number(rootRow.tool_count || 0),
    totalTokens: Number(rootRow.total_tokens || 0),
    startedAt: String(rootRow.started_at),
    finishedAt: rootRow.finished_at ? String(rootRow.finished_at) : null,
    childRunIds: [],
    officeRoleId: null,
    officeRoleName: null,
  }
  const officeRoleIds = [...new Set(deduped.map(row => row.office_role_id ? String(row.office_role_id) : '').filter(Boolean))]
  let officeRoleRows: Record<string, unknown>[] = []
  if (officeRoleIds.length > 0) {
    const { data: rolesData, error: rolesError } = await supabaseAdmin.from(TABLES.office_agent_roles)
      .select('id,name').eq('org_id', orgId).in('id', officeRoleIds)
    if (rolesError) logger.error({ rootRunId, orgId, error: rolesError }, 'Failed to load delegated office specialist names')
    else officeRoleRows = (rolesData || []) as Record<string, unknown>[]
  }
  const officeRoleNameById = new Map(officeRoleRows.map(row => [String(row.id), String(row.name || '')]))
  const children: AgentTreeNode[] = []
  for (const row of deduped) {
    const childRunId = String(row.child_run_id)
    const parentRunId = String(row.parent_run_id)
    const childRun = childRunById.get(childRunId) as Record<string, unknown> | undefined
    const node: AgentTreeNode = {
      runId: childRunId,
      parentRunId,
      depth: Number(row.depth),
      status: String(row.status) as AgentTreeNode['status'],
      provider: String(childRun?.provider || ''),
      model: String(childRun?.model || ''),
      toolCalls: Number(row.tool_calls || childRun?.tool_count || 0),
      totalTokens: Number(row.total_tokens || childRun?.total_tokens || 0),
      startedAt: String(row.started_at),
      finishedAt: row.finished_at ? String(row.finished_at) : null,
      childRunIds: [],
      officeRoleId: row.office_role_id ? String(row.office_role_id) : null,
      officeRoleName: row.office_role_id ? officeRoleNameById.get(String(row.office_role_id)) || null : null,
    }
    children.push(node)
  }
  // Wire the parent → child edges on each node.
  const nodeByRunId = new Map<string, AgentTreeNode>()
  nodeByRunId.set(root.runId, root)
  for (const child of children) nodeByRunId.set(child.runId, child)
  for (const child of children) {
    const parent = nodeByRunId.get(child.parentRunId || '')
    if (parent) parent.childRunIds.push(child.runId)
  }
  // Summary counts.
  const all = [root, ...children]
  const summary: AgentTree['summary'] = {
    totalAgents: all.length,
    running: all.filter(n => n.status === 'running').length,
    completed: all.filter(n => n.status === 'completed').length,
    failed: all.filter(n => n.status === 'failed' || n.status === 'refused').length,
    totalToolCalls: all.reduce((sum, n) => sum + n.toolCalls, 0),
    totalTokens: all.reduce((sum, n) => sum + n.totalTokens, 0),
  }
  return {
    rootRunId,
    orgId,
    root,
    children,
    summary,
  }
}

/**
 * Get the shared task board for a run tree. Returns all tasks with
 * their creator/owner run ids, status, and result. The board is
 * scoped to (org_id, root_run_id); the caller's org must match.
 */
export async function getAgentTaskBoard(rootRunId: string, orgId: string): Promise<AgentTaskBoard | null> {
  if (!rootRunId || rootRunId.length > 200 || !orgId) return null

  // Verify the root run belongs to the caller's org (same check as
  // getAgentTree — the board is meaningful only when the run exists).
  const { data: rootRow, error: rootError } = await supabaseAdmin
    .from(TABLES.agent_runs)
    .select('id')
    .eq('id', rootRunId)
    .eq('org_id', orgId)
    .maybeSingle()
  if (rootError || !rootRow) return null

  // Load the board tasks. The agent_board_tasks table is keyed by
  // (org_id, root_run_id, seq). Order by seq for stable display.
  const { data: taskRows, error: tasksError } = await supabaseAdmin
    .from(TABLES.agent_board_tasks)
    .select('seq, title, details, status, creator_run_id, owner_run_id, result, created_at, updated_at')
    .eq('org_id', orgId)
    .eq('root_run_id', rootRunId)
    .order('seq', { ascending: true })
  if (tasksError) {
    logger.error({ rootRunId, orgId, error: tasksError }, 'Failed to load agent task board')
    return null
  }
  const tasks: BoardTaskRow[] = (taskRows || []).map((row: Record<string, unknown>) => ({
    seq: Number(row.seq),
    title: String(row.title || ''),
    details: row.details ? String(row.details) : null,
    status: String(row.status) as BoardTaskRow['status'],
    creatorRunId: String(row.creator_run_id || ''),
    ownerRunId: row.owner_run_id ? String(row.owner_run_id) : null,
    result: row.result ? String(row.result) : null,
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  }))
  const summary: AgentTaskBoard['summary'] = {
    total: tasks.length,
    todo: tasks.filter(t => t.status === 'todo').length,
    inProgress: tasks.filter(t => t.status === 'in_progress').length,
    done: tasks.filter(t => t.status === 'done').length,
    blocked: tasks.filter(t => t.status === 'blocked').length,
  }
  return {
    rootRunId,
    orgId,
    tasks,
    summary,
  }
}
