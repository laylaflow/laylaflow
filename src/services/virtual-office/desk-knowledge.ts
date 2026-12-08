// ===== Virtual Office — desk knowledge search =====
//
// A desk searches the organization's real knowledge base (the canvas knowledge-base
// engine, tags sop / pricing / brand-voice) before it writes, and the matching station
// on the floor pulses for that real query. Nothing here fails a run: when there is no
// knowledge base, key or budget, the desk is told so and the reason shows in the trace.

import { supabaseAdmin, TABLES } from '@/lib/db'
import { ragQueryExecutor } from '@/services/node-executors/ai'
import { estimateWorkflowAiNodeBudget, estimateWorkflowAiNodeTokenEstimate, reserveAiRunBudget, finalizeAiRunBudget, reportedWorkflowAiUsageTokens, extractAiUsageDetails } from '@/services/ai-budget'
import { gateAiModel } from '@/services/ai-model-gate'
import { KNOWLEDGE_STATIONS, type KnowledgeStationKey } from './desk-agent-model'
import { pulseKnowledgeStation } from './office-runs'
import { recallForWorkflowStep } from '@/services/workflow-memory'

export interface KnowledgeLookup {
  notes: Array<{ station: string; text: string }>
  toolCalls: Array<{ tool: string; summary: string; status: 'ok' | 'error' }>
}

/** The organization's project that actually holds knowledge-base documents. */
async function findKnowledgeProject(orgId: string): Promise<string | null> {
  const { data: projects } = await supabaseAdmin.from(TABLES.projects).select('id').eq('org_id', orgId).limit(50)
  for (const project of projects ?? []) {
    const { count } = await supabaseAdmin.from(TABLES.knowledge_base).select('id', { count: 'exact', head: true }).eq('project_id', String((project as { id: string }).id)).eq('status', 'ready')
    if ((count ?? 0) > 0) return String((project as { id: string }).id)
  }
  return null
}

export async function consultKnowledge(input: {
  orgId: string
  runId: string
  stepKey: string
  desk: { id: string; deskCode: string }
  query: string
  stations: KnowledgeStationKey[]
}): Promise<KnowledgeLookup> {
  const out: KnowledgeLookup = { notes: [], toolCalls: [] }
  if (input.stations.length === 0 || !input.query.trim()) return out
  let projectId: string | null = null
  try { projectId = await findKnowledgeProject(input.orgId) } catch { projectId = null }
  if (!projectId) {
    out.toolCalls.push({ tool: 'knowledge.search', summary: 'Skipped: no documents in your knowledge base yet. Add some under Knowledge.', status: 'error' })
    return out
  }
  for (const key of input.stations) {
    const station = KNOWLEDGE_STATIONS[key]
    const tool = `knowledge.${key}`
    const data = { query: input.query.slice(0, 4000), topK: 4, minScore: 0.5, tags: [station.tag], model: 'gpt-4o-mini' }
    const context = { subject: input.query }
    const reservationId = `office:${input.runId}:${input.stepKey}:kb:${key}`
    const tokens = estimateWorkflowAiNodeBudget('rag_query', data, context)
    const estimate = estimateWorkflowAiNodeTokenEstimate('rag_query', data, context)
    try {
      const gate = await gateAiModel({ orgId: input.orgId, provider: 'openai', model: 'gpt-4o-mini', estimatedInputTokens: estimate?.estimatedInputTokens ?? 327_680, maxOutputTokens: estimate?.maxOutputTokensPerCall ?? tokens, task: 'rag' })
      if (!gate.ok) { out.toolCalls.push({ tool, summary: `Skipped: ${gate.message}`.slice(0, 300), status: 'error' }); continue }
      const reservation = await reserveAiRunBudget(input.orgId, reservationId, tokens, { operation: 'office_knowledge_search', provider: 'openai', model: 'gpt-4o-mini' })
      if (!reservation.allowed) { out.toolCalls.push({ tool, summary: 'Skipped: the daily AI budget is used up.', status: 'error' }); continue }
    } catch (error) {
      out.toolCalls.push({ tool, summary: `Skipped: ${error instanceof Error ? error.message : 'AI budget unavailable'}`.slice(0, 300), status: 'error' })
      continue
    }
    const result = await ragQueryExecutor.execute({
      node: { id: `office-kb-${key}`, type: 'rag_query', data },
      context,
      orgId: input.orgId,
      projectId,
      executionId: input.runId,
      signal: AbortSignal.timeout(60_000),
    } as Parameters<typeof ragQueryExecutor.execute>[0])
    try {
      await finalizeAiRunBudget(input.orgId, reservationId, result.error ? tokens : reportedWorkflowAiUsageTokens(result.output, tokens), result.error ? 'failed' : 'completed', extractAiUsageDetails(result.output))
    } catch { /* left for reconciliation */ }
    if (result.error) { out.toolCalls.push({ tool, summary: `Search failed: ${result.error.message}`.slice(0, 300), status: 'error' }); continue }
    const sources = Array.isArray(result.output.sources) ? result.output.sources : []
    await pulseKnowledgeStation(input.orgId, input.runId, key, station.name, { id: input.desk.id, code: input.desk.deskCode })
    if (sources.length === 0) { out.toolCalls.push({ tool, summary: `Searched ${station.name}: nothing matched.`, status: 'ok' }); continue }
    out.notes.push({ station: station.name, text: String(result.output.answer ?? '') })
    out.toolCalls.push({ tool, summary: `Searched ${station.name}: ${sources.length} passage${sources.length === 1 ? '' : 's'} found.`, status: 'ok' })
  }
  return out
}

/**
 * Shared memory: the organization's approved notes (read-only, never private ones), the same governed
 * store canvas Memory uses. Off unless the organization turned agent memory on; the trace says so.
 */
export async function recallSharedMemory(orgId: string, query: string): Promise<KnowledgeLookup> {
  const out: KnowledgeLookup = { notes: [], toolCalls: [] }
  if (!query.trim()) return out
  const recall = await recallForWorkflowStep({ orgId, query: query.slice(0, 4000), settings: { scopes: 'org', limit: 5 } })
  if (!recall.ok) {
    out.toolCalls.push({ tool: 'memory.recall', summary: `Skipped: ${recall.message}`.slice(0, 300), status: 'error' })
    return out
  }
  if (recall.entries.length === 0) {
    out.toolCalls.push({ tool: 'memory.recall', summary: 'Checked shared memory: nothing relevant.', status: 'ok' })
    return out
  }
  out.notes.push({ station: 'Shared organization memory', text: JSON.stringify(recall.context.retrieved_memory) })
  out.toolCalls.push({ tool: 'memory.recall', summary: `Recalled ${recall.entries.length} shared note${recall.entries.length === 1 ? '' : 's'}.`, status: 'ok' })
  return out
}
