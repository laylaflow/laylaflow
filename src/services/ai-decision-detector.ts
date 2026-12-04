/**
 * Duplicate decision detection — when an AI step keeps reaching the same
 * decision, surface a deterministic replacement instead of paying for the
 * same model call every run.
 *
 * The detector fingerprints each successful AI step output across a
 * workflow's recent completed runs. When one normalized answer dominates the
 * window (>= MIN_RATIO of >= MIN_WINDOW runs), the scan offers to pin that
 * answer on the step: the executor then returns the pinned decision without
 * calling the model, costing zero tokens, and downstream steps that read
 * `$["<nodeId>"].response` / `.text` / `.json` keep working unchanged.
 *
 * Proposals are created through the create_ai_decision_proposal RPC
 * (migration 0220), which fences on the live workflow version, verifies the
 * node is still the scanned AI step without a pinned answer, computes the
 * base hash server-side, and keeps at most one pending offer per step.
 */

import { createHash } from 'node:crypto'
import { supabaseAdmin, TABLES } from '@/lib/db'
import { decodeSensitiveField } from './data-encryption'
import logger from '@/lib/logger'
import type { WorkflowDefinition } from '@/lib/types'

export const AI_DECISION_NODE_TYPES = ['ai_agent', 'openai_completion'] as const
export type AiDecisionNodeType = (typeof AI_DECISION_NODE_TYPES)[number]

/** How many recent completed runs the detector looks at per workflow. */
export const SCAN_WINDOW = 12
/** A decision only counts as repeating once the window holds at least this many runs. */
export const MIN_WINDOW = 5
/** The dominant answer must account for at least this share of the window. */
export const MIN_RATIO = 0.8

const MAX_DECISION_CHARS = 4000

export interface DecisionObservation {
  nodeId: string
  nodeType: AiDecisionNodeType
  value: string
  rawOutput: Record<string, unknown>
}

export interface DecisionCandidate {
  nodeId: string
  nodeLabel: string
  nodeType: AiDecisionNodeType
  decisionValue: string
  decisionFingerprint: string
  suggestedOutput: Record<string, unknown>
  occurrences: number
  windowTotal: number
}

/** Collapse whitespace and cap length so trivial formatting never hides a repeat. */
export function normalizeDecisionText(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const normalized = value.replace(/\s+/g, ' ').trim()
  if (!normalized) return null
  return normalized.slice(0, MAX_DECISION_CHARS)
}

/**
 * The decision an AI step produced in one run, from its persisted output.
 * `ai_agent` steps decide through `response`; `openai_completion` steps
 * decide through their structured `json` when present, else their `text`.
 */
export function extractDecision(
  nodeType: string,
  output: Record<string, unknown>,
): { value: string; rawOutput: Record<string, unknown> } | null {
  if (!output || typeof output !== 'object' || Array.isArray(output)) return null
  if (nodeType === 'ai_agent') {
    const value = normalizeDecisionText(output.response)
    return value ? { value, rawOutput: output } : null
  }
  if (nodeType === 'openai_completion') {
    if (output.json !== undefined && output.json !== null) {
      let serialized: string
      try {
        serialized = JSON.stringify(output.json)
      } catch {
        return null
      }
      const value = normalizeDecisionText(serialized)
      return value ? { value, rawOutput: output } : null
    }
    const value = normalizeDecisionText(output.text)
    return value ? { value, rawOutput: output } : null
  }
  return null
}

/**
 * The output shape a pinned step returns: exactly the keys downstream steps
 * reference (`response` for agents, `text`/`json` for completions), with the
 * model artifacts of the original run (usage, self-heal counters, pricing
 * metadata) deliberately dropped — a pinned step makes no provider call.
 */
export function suggestedOutputFor(nodeType: string, rawOutput: Record<string, unknown>): Record<string, unknown> | null {
  if (nodeType === 'ai_agent') {
    const response = normalizeDecisionText(rawOutput.response)
    return response ? { response } : null
  }
  if (nodeType === 'openai_completion') {
    const text = normalizeDecisionText(rawOutput.text)
    if (rawOutput.json !== undefined && rawOutput.json !== null) {
      const value = normalizeDecisionText(JSON.stringify(rawOutput.json))
      if (!value) return null
      return { text: text ?? '', json: rawOutput.json }
    }
    return text ? { text } : null
  }
  return null
}

function fingerprint(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex')
}

function isAiDecisionNode(node: { type: string; data?: Record<string, unknown> }): node is { type: AiDecisionNodeType; data?: Record<string, unknown> } {
  return (AI_DECISION_NODE_TYPES as readonly string[]).includes(node.type)
}

/**
 * Pure detection core: given the AI nodes of a definition and the successful
 * AI step outputs observed across its recent runs, produce deterministic-
 * replacement candidates. Nodes that are already pinned or produced no
 * readable decision are excluded; a node qualifies when its dominant answer
 * covers >= MIN_RATIO of a window of >= MIN_WINDOW decisions.
 */
export function scanDefinitionDecisions(
  definition: Pick<WorkflowDefinition, 'nodes'>,
  observations: DecisionObservation[],
): DecisionCandidate[] {
  const eligible = new Map<string, { label: string; nodeType: AiDecisionNodeType }>()
  for (const node of definition.nodes) {
    if (!isAiDecisionNode(node)) continue
    if (node.data?.deterministicOutput) continue
    eligible.set(node.id, { label: String(node.data?.label || node.type), nodeType: node.type })
  }

  const byNode = new Map<string, Array<{ value: string; rawOutput: Record<string, unknown> }>>()
  for (const observation of observations) {
    if (!eligible.has(observation.nodeId)) continue
    if (observation.nodeType !== eligible.get(observation.nodeId)!.nodeType) continue
    const list = byNode.get(observation.nodeId) ?? []
    list.push({ value: observation.value, rawOutput: observation.rawOutput })
    byNode.set(observation.nodeId, list)
  }

  const candidates: DecisionCandidate[] = []
  for (const [nodeId, decisions] of byNode) {
    if (decisions.length < MIN_WINDOW) continue
    const counts = new Map<string, { count: number; rawOutput: Record<string, unknown> }>()
    for (const decision of decisions) {
      const existing = counts.get(decision.value)
      if (existing) existing.count += 1
      else counts.set(decision.value, { count: 1, rawOutput: decision.rawOutput })
    }
    let dominant: { value: string; count: number; rawOutput: Record<string, unknown> } | null = null
    for (const [value, entry] of counts) {
      if (!dominant || entry.count > dominant.count) dominant = { value, count: entry.count, rawOutput: entry.rawOutput }
    }
    if (!dominant) continue
    if (dominant.count / decisions.length < MIN_RATIO) continue

    const meta = eligible.get(nodeId)!
    const suggestedOutput = suggestedOutputFor(meta.nodeType, dominant.rawOutput)
    if (!suggestedOutput) continue
    candidates.push({
      nodeId,
      nodeLabel: meta.label,
      nodeType: meta.nodeType,
      decisionValue: dominant.value,
      decisionFingerprint: fingerprint(dominant.value),
      suggestedOutput,
      occurrences: dominant.count,
      windowTotal: decisions.length,
    })
  }
  return candidates
}

export interface DetectionScanResult {
  workflowId: string
  scans: number
  created: number
  skipped: number
}

/**
 * Scan one workflow's recent completed runs and file deterministic-
 * replacement proposals through the fencing RPC. Safe to run repeatedly:
 * the RPC dedupes to one pending offer per step.
 */
export async function detectForWorkflow(workflowId: string, actorId?: string | null): Promise<DetectionScanResult> {
  const result: DetectionScanResult = { workflowId, scans: 0, created: 0, skipped: 0 }

  const { data: workflow, error: workflowError } = await supabaseAdmin
    .from(TABLES.workflows)
    .select('id, project_id, version, definition, projects!inner(org_id)')
    .eq('id', workflowId)
    .maybeSingle()
  if (workflowError || !workflow) return { ...result, skipped: result.skipped + 1 }
  const orgId = String(((workflow.projects ?? null) as unknown as Record<string, unknown> | null)?.org_id || '')
  if (!orgId) return { ...result, skipped: result.skipped + 1 }

  const { data: recentExecutions, error: executionsError } = await supabaseAdmin
    .from(TABLES.executions)
    .select('id')
    .eq('workflow_id', workflowId)
    .eq('status', 'completed')
    .order('created_at', { ascending: false })
    .limit(SCAN_WINDOW)
  if (executionsError) return { ...result, skipped: result.skipped + 1 }
  const executionIds = ((recentExecutions || []) as unknown as Array<Record<string, unknown>>).map(row => String(row.id))
  if (executionIds.length < MIN_WINDOW) return { ...result, skipped: result.skipped + 1 }

  const { data: aiRuns, error: runsError } = await supabaseAdmin
    .from(TABLES.node_executions)
    .select('node_id, node_type, output')
    .in('execution_id', executionIds)
    .in('node_type', [...AI_DECISION_NODE_TYPES])
    .eq('status', 'success')
  if (runsError) return { ...result, skipped: result.skipped + 1 }

  const observations: DecisionObservation[] = []
  for (const row of ((aiRuns || []) as unknown as Array<Record<string, unknown>>)) {
    const nodeType = String(row.node_type)
    if (!(AI_DECISION_NODE_TYPES as readonly string[]).includes(nodeType)) continue
    const output = decodeSensitiveField('node_executions', 'output', row.output) as Record<string, unknown> | null
    if (!output || typeof output !== 'object') continue
    const decision = extractDecision(nodeType, output)
    if (!decision) continue
    observations.push({ nodeId: String(row.node_id), nodeType: nodeType as AiDecisionNodeType, value: decision.value, rawOutput: decision.rawOutput })
  }

  const definition = workflow.definition as Pick<WorkflowDefinition, 'nodes'> | null
  if (!definition || !Array.isArray(definition.nodes)) return { ...result, skipped: result.skipped + 1 }
  const candidates = scanDefinitionDecisions(definition, observations)
  result.scans = candidates.length

  for (const candidate of candidates) {
    const { data, error } = await supabaseAdmin.rpc('create_ai_decision_proposal', {
      p_org_id: orgId,
      p_project_id: String(workflow.project_id),
      p_workflow_id: workflowId,
      p_node_id: candidate.nodeId,
      p_node_label: candidate.nodeLabel,
      p_node_type: candidate.nodeType,
      p_decision_fingerprint: candidate.decisionFingerprint,
      p_decision_value: candidate.decisionValue,
      p_suggested_output: candidate.suggestedOutput,
      p_occurrences: candidate.occurrences,
      p_window_total: candidate.windowTotal,
      p_base_workflow_version: Number(workflow.version),
      p_estimated_tokens_per_run: null,
      p_actor_id: actorId ?? null,
    })
    if (error) {
      logger.warn({ workflowId, nodeId: candidate.nodeId, error }, 'Decision proposal creation failed')
      result.skipped += 1
      continue
    }
    const verdict = (data ?? {}) as Record<string, unknown>
    if (verdict.error) {
      result.skipped += 1
      continue
    }
    if (verdict.existing === true) result.skipped += 1
    else result.created += 1
  }
  return result
}
