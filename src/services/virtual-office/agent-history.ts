// ===== Virtual Office — what an agent has done =====
//
// Every desk run an AI Employee took part in, with the tokens and cost the AI ledger recorded.
// The ledger rows are written by the desk runner under office:<runId>:<nodeId>:… so cost is
// read back, never estimated here.

import { openStepData } from './office-run-data'
import { supabaseAdmin, TABLES } from '@/lib/db'

type Row = Record<string, unknown>

export interface AgentHistoryItem {
  stepId: string
  runId: string
  subject: string
  status: 'COMPLETED' | 'FAILED' | 'OTHER'
  startedAt: string
  model: string | null
  tokens: number
  /** US dollars, or null when the ledger could not price it. */
  costUsd: number | null
  preview: string
  error: string | null
}

export interface AgentHistory {
  items: AgentHistoryItem[]
  totals: { runs: number; failed: number; tokens: number; costUsd: number | null }
}

/** Sum the ledger rows that belong to one step (its model call and its knowledge searches). */
export function sumLedger(rows: Array<{ run_id: string; actual_tokens: number | null; estimated_cost_microusd: number | null; cost_status: string | null }>, runId: string, nodeId: string) {
  const prefix = `office:${runId}:${nodeId}:`
  let tokens = 0
  let micro = 0
  let priced = true
  let any = false
  for (const row of rows) {
    if (!row.run_id.startsWith(prefix)) continue
    any = true
    tokens += Number(row.actual_tokens ?? 0)
    if (row.cost_status === 'priced' && row.estimated_cost_microusd !== null) micro += Number(row.estimated_cost_microusd)
    else priced = false
  }
  return { tokens, costUsd: any && priced ? micro / 1_000_000 : null }
}

export async function loadAgentHistory(orgId: string, agentId: string, limit = 25): Promise<AgentHistory> {
  // The id goes into a filter, so only plain id characters are searched for.
  if (!/^[A-Za-z0-9_-]{1,100}$/.test(agentId)) return { items: [], totals: { runs: 0, failed: 0, tokens: 0, costUsd: null } }
  const { data: steps, error } = await supabaseAdmin
    .from(TABLES.office_run_steps)
    .select('id, run_id, node_id, status, input, output, error, started_at')
    .eq('org_id', orgId)
    .eq('node_type', 'agent')
    .or(`agent_id.eq.${agentId},output->>agentId.eq.${agentId}`)
    .order('started_at', { ascending: false })
    .limit(Math.max(1, Math.min(100, limit)))
  if (error) throw error
  const rows = (steps ?? []) as Row[]
  let ledger: Array<{ run_id: string; actual_tokens: number | null; estimated_cost_microusd: number | null; cost_status: string | null }> = []
  if (rows.length > 0) {
    const oldest = String(rows[rows.length - 1].started_at)
    const { data } = await supabaseAdmin
      .from('ai_budget_reservations')
      .select('run_id, actual_tokens, estimated_cost_microusd, cost_status')
      .eq('org_id', orgId)
      .like('run_id', 'office:%')
      .gte('created_at', oldest)
      .limit(1000)
    ledger = (data ?? []) as typeof ledger
  }
  const items = rows.map((row): AgentHistoryItem => {
    const openedOutput = openStepData('output', row.output)
    const openedInput = openStepData('input', row.input)
    const output = (openedOutput && typeof openedOutput === 'object' ? openedOutput : {}) as Row
    const input = (openedInput && typeof openedInput === 'object' ? openedInput : {}) as Row
    const { tokens, costUsd } = sumLedger(ledger, String(row.run_id), String(row.node_id))
    const status = row.status === 'COMPLETED' ? 'COMPLETED' : row.status === 'FAILED' ? 'FAILED' : 'OTHER'
    return {
      stepId: String(row.id),
      runId: String(row.run_id),
      subject: String(input.subject ?? ''),
      status,
      startedAt: String(row.started_at ?? ''),
      model: typeof output.model === 'string' ? output.model : null,
      tokens: tokens || Number(output.tokens ?? 0),
      costUsd,
      preview: typeof output.response === 'string' ? output.response.slice(0, 300) : '',
      error: row.error ? String(row.error).slice(0, 300) : null,
    }
  })
  const known = items.filter(item => item.costUsd !== null)
  return {
    items,
    totals: {
      runs: items.length,
      failed: items.filter(item => item.status === 'FAILED').length,
      tokens: items.reduce((sum, item) => sum + item.tokens, 0),
      costUsd: known.length === 0 ? null : known.reduce((sum, item) => sum + (item.costUsd ?? 0), 0),
    },
  }
}
