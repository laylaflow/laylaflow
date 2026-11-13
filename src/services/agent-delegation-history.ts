import { supabaseAdmin, TABLES } from '@/lib/db'

/**
 * Read-only history of delegated child agent runs (metadata only: no prompts,
 * tool arguments or results are ever stored). Owners and admins see every
 * delegation in their organization. Anyone else sees only delegations whose
 * root run they started themselves; a delegation whose root cannot be resolved
 * is hidden from non-admins (fail closed).
 */
export interface DelegationRow {
  child_run_id: string
  parent_run_id: string
  depth: number
  tool_names: string[] | null
  status: string
  error_code: string | null
  total_tokens: number | null
  tool_calls: number | null
  started_at: string
  finished_at: string | null
  trace?: unknown
}

export interface DelegationEntry {
  childRunId: string
  parentRunId: string
  rootRunId: string
  depth: number
  toolNames: string[]
  status: 'running' | 'completed' | 'failed' | 'refused'
  errorCode: string | null
  totalTokens: number | null
  toolCalls: number | null
  startedAt: string
  finishedAt: string | null
  startedByMe: boolean
  /** Secret-free decision trail of the child (see agent-run-trace.ts); null for children that predate it. */
  trace: unknown | null
}

export const DELEGATION_HISTORY_LIMIT = 100
const STATUSES = new Set(['running', 'completed', 'failed', 'refused'])

/** Walk parents (at most two hops: depth-2 children hang off depth-1 children) to the run a person started. */
export function rootRunId(row: Pick<DelegationRow, 'parent_run_id'>, byChildId: Map<string, Pick<DelegationRow, 'parent_run_id'>>): string {
  let current = row.parent_run_id
  for (let hops = 0; hops < 3; hops++) {
    const parent = byChildId.get(current)
    if (!parent) return current
    current = parent.parent_run_id
  }
  return current
}

export function buildDelegationHistory(rows: DelegationRow[], runOwners: Map<string, string>, actor: { userId: string; isAdmin: boolean }): DelegationEntry[] {
  const byChildId = new Map(rows.map(row => [row.child_run_id, row]))
  const out: DelegationEntry[] = []
  for (const row of rows) {
    const root = rootRunId(row, byChildId)
    const startedByMe = runOwners.get(root) === actor.userId
    if (!actor.isAdmin && !startedByMe) continue
    out.push({
      childRunId: row.child_run_id, parentRunId: row.parent_run_id, rootRunId: root, depth: row.depth,
      toolNames: (row.tool_names ?? []).slice(0, 20), status: (STATUSES.has(row.status) ? row.status : 'failed') as DelegationEntry['status'],
      errorCode: row.error_code, totalTokens: row.total_tokens, toolCalls: row.tool_calls,
      startedAt: row.started_at, finishedAt: row.finished_at, startedByMe, trace: row.trace ?? null,
    })
  }
  return out.sort((a, b) => Date.parse(b.startedAt) - Date.parse(a.startedAt) || a.childRunId.localeCompare(b.childRunId))
}

export async function loadDelegationHistory(ctx: { orgId: string; userId: string; role?: string }): Promise<DelegationEntry[]> {
  const { data, error } = await supabaseAdmin.from(TABLES.agent_delegation_runs)
    .select('child_run_id,parent_run_id,depth,tool_names,status,error_code,total_tokens,tool_calls,started_at,finished_at,trace')
    .eq('org_id', ctx.orgId).order('started_at', { ascending: false }).limit(DELEGATION_HISTORY_LIMIT)
  if (error) throw new Error('Delegation history is unavailable')
  const rows = (data ?? []) as DelegationRow[]
  const byChildId = new Map(rows.map(row => [row.child_run_id, row]))
  const roots = [...new Set(rows.map(row => rootRunId(row, byChildId)))]
  const runOwners = new Map<string, string>()
  if (roots.length > 0) {
    const { data: runs, error: runError } = await supabaseAdmin.from('agent_runs').select('id,user_id').eq('org_id', ctx.orgId).in('id', roots)
    if (runError) throw new Error('Delegation history is unavailable')
    const wanted = new Set(roots)
    for (const run of (runs ?? []) as Array<{ id: string; user_id: string }>) if (wanted.has(run.id)) runOwners.set(run.id, run.user_id)
  }
  return buildDelegationHistory(rows, runOwners, { userId: ctx.userId, isAdmin: ctx.role === 'owner' || ctx.role === 'admin' })
}
