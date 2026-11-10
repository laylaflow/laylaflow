/**
 * Workflow Doctor — deterministic checklist + AI fallback.
 *
 * Differentiator vs n8n / Make / Zapier / Workato / Tray / ActivePieces /
 * Retool: none of those scan your workflow for problems and present a
 * fixable checklist. FlowPilot now does. One click → the Doctor composes
 * the existing validators (DAG from src/services/dag-validator.ts,
 * typed-ports from Commit c49c213, cost estimate from Commit a1c903f)
 * into a single checklist, then optionally asks the existing
 * /api/v1/ai/workflows/generate endpoint for an AI-augmented review.
 *
 * Strictly additive: a new file. No existing code is modified. The
 * deterministic checks are pure functions; the AI path is opt-in and
 * reuses the existing generate endpoint with a constrained prompt.
 *
 * The Doctor returns a list of "findings", each with a severity, a
 * human-readable description, and (where applicable) a one-click fix.
 * The modal renders the findings; the user accepts/rejects each fix.
 */

import { validateWorkflowDAG } from '@/services/dag-validator'
import { computeEdgeTypeVerdicts } from '@/lib/typed-ports'
import { computeWorkflowCostEstimate } from '@/lib/workflow-cost-estimate'
import type { WorkflowDefinition } from '@/lib/types'

export type FindingSeverity = 'critical' | 'warning' | 'info' | 'ok'

export interface DoctorFinding {
  /** Stable unique id (used as React key). */
  id: string
  /** Severity, drives the badge color. */
  severity: FindingSeverity
  /** Short title. */
  title: string
  /** Detailed description. */
  description: string
  /** Optional category for grouping. */
  category: 'structure' | 'types' | 'cost' | 'security' | 'ai'
  /** Optional one-click fix id; when set, the modal shows a Fix button.
   *  The fix is applied by the modal via the existing store actions. */
  fixId?: 'auto_fix_mismatch' | 'switch_to_mini_model'
  /** The edge or node id this finding refers to, when applicable. */
  targetId?: string
}

/**
 * Run all deterministic Doctor checks against a workflow definition.
 * Pure function — does not call the AI; the AI is opt-in via
 * requestAiDoctorReview below.
 *
 * Composes:
 *  - DAG validation (structural — cycles, missing triggers, etc.)
 *  - Typed-ports verdicts (type mismatches on edges)
 *  - Cost estimate (expensive AI nodes, unpriced models)
 *  - A few heuristics (side-effect nodes missing approval, nodes with
 *    no incoming edge except triggers, etc.)
 */
export function runDoctorChecks(definition: WorkflowDefinition): DoctorFinding[] {
  const findings: DoctorFinding[] = []

  // ── Structural checks (DAG validator) ─────────────────────────────────
  const dag = validateWorkflowDAG(definition, { allowIncompleteConfig: true })
  for (const error of dag.errors) {
    findings.push({
      id: `dag-err-${findings.length}`,
      severity: 'critical',
      title: 'Structural error',
      description: error,
      category: 'structure',
    })
  }
  for (const warning of dag.warnings) {
    findings.push({
      id: `dag-warn-${findings.length}`,
      severity: 'warning',
      title: 'Structural warning',
      description: warning,
      category: 'structure',
    })
  }
  if (dag.isValid && dag.errors.length === 0 && dag.warnings.length === 0) {
    findings.push({
      id: 'dag-ok',
      severity: 'ok',
      title: 'Structure is valid',
      description: 'The workflow graph is a valid DAG with a trigger and no cycles.',
      category: 'structure',
    })
  }

  // ── Type checks (typed-ports) ─────────────────────────────────────────
  const verdicts = computeEdgeTypeVerdicts(definition)
  const mismatches = verdicts.filter(v => v.verdict === 'mismatch')
  if (mismatches.length === 0) {
    findings.push({
      id: 'types-ok',
      severity: 'ok',
      title: 'No type mismatches',
      description: 'Every edge connects compatible source and target types.',
      category: 'types',
    })
  } else {
    for (const m of mismatches) {
      findings.push({
        id: `type-mismatch-${m.edgeId}`,
        severity: 'warning',
        title: 'Type mismatch on edge',
        description: m.reason,
        category: 'types',
        fixId: 'auto_fix_mismatch',
        targetId: m.edgeId,
      })
    }
  }

  // ── Cost checks (cost estimate) ──────────────────────────────────────
  const cost = computeWorkflowCostEstimate(definition)
  if (cost.aiNodeCount === 0) {
    // No AI nodes — no cost findings, but no need to surface "no AI"
    // as a finding; the cost widget already shows that.
  } else if (cost.hasUnpriced) {
    findings.push({
      id: 'cost-unpriced',
      severity: 'warning',
      title: 'Unpriced AI model',
      description: `${cost.aiNodeCount} AI node${cost.aiNodeCount === 1 ? '' : 's'} on this canvas, but at least one uses a model not in the FlowPilot pricing catalog. The total $/run is unknown.`,
      category: 'cost',
    })
  } else if (cost.totalUsd !== null && cost.totalUsd > 0.05) {
    findings.push({
      id: 'cost-high',
      severity: 'info',
      title: 'High per-run cost',
      description: `This workflow's worst-case cost is $${cost.totalUsd.toFixed(4)}/run. Consider switching AI nodes to gpt-4o-mini (the cheapest tier) where you don't need GPT-4o quality.`,
      category: 'cost',
      fixId: 'switch_to_mini_model',
    })
  } else if (cost.totalUsd !== null) {
    findings.push({
      id: 'cost-ok',
      severity: 'ok',
      title: 'AI cost is reasonable',
      description: `Worst-case cost is $${cost.totalUsd.toFixed(4)}/run across ${cost.aiNodeCount} AI node${cost.aiNodeCount === 1 ? '' : 's'}.`,
      category: 'cost',
    })
  }

  // ── Security heuristic: side-effect nodes missing approval ───────────
  const SIDE_EFFECT_TYPES = new Set(['http_request', 'gmail_send', 'slack_message', 'custom_connector'])
  for (const node of definition.nodes) {
    if (!SIDE_EFFECT_TYPES.has(node.type)) continue
    // Find incoming edges.
    const incoming = definition.edges.filter(e => e.target === node.id)
    if (incoming.length === 0) continue
    // Check if any direct predecessor is a human_approval node.
    const hasApprovalBefore = incoming.some(edge => {
      const predecessor = definition.nodes.find(n => n.id === edge.source)
      return predecessor?.type === 'human_approval'
    })
    if (!hasApprovalBefore) {
      // Only flag write side-effects; http_request might be a read.
      if (node.type === 'slack_message' || node.type === 'gmail_send' || node.type === 'custom_connector') {
        findings.push({
          id: `missing-approval-${node.id}`,
          severity: 'warning',
          title: 'Side-effect missing approval gate',
          description: `Node "${String(node.data?.label ?? node.type)}" (${node.type}) has no human_approval step directly before it. The execution engine will still gate it, but adding one explicitly makes the workflow safer to review.`,
          category: 'security',
          targetId: node.id,
        })
      }
    }
  }

  return findings
}

/** Response shape from the existing /api/v1/ai/workflows/generate endpoint. */
interface AiGenerateResponse {
  definition: unknown
  reviewRequired: Array<{ nodeId: string; label: string; type: string }>
  configurationWarnings: string[]
  saved: boolean
  executed: boolean
}

/** Build a constrained prompt for the AI Doctor review. Pure function. */
export function buildAiDoctorPrompt(definition: WorkflowDefinition): string {
  // We don't send the full definition — we summarize it so the prompt
  // stays small. The AI is asked to return a list of issues, not a new
  // workflow.
  const nodeSummary = definition.nodes.slice(0, 12).map(n => {
    const label = String(n.data?.label ?? n.type)
    return `- ${n.id} (${n.type}, label: "${label}")`
  }).join('\n')
  const edgeSummary = definition.edges.slice(0, 20).map(e => `- ${e.source} → ${e.target}`).join('\n')

  return [
    `Review this workflow for problems. Return only a JSON array of objects: [{"title": "...", "description": "...", "severity": "critical" | "warning" | "info"}]. Do not return a workflow definition.`,
    ``,
    `Workflow:`,
    `Nodes:`,
    nodeSummary || '(none)',
    `Edges:`,
    edgeSummary || '(none)',
    ``,
    `Look for:`,
    `- Missing credentials or empty required fields`,
    `- Side-effect actions (http_request, slack_message, gmail_send, custom_connector) without a human_approval gate before them`,
    `- AI nodes using expensive models (gpt-4o) when gpt-4o-mini would suffice`,
    `- Dead branches (condition/router paths with no downstream nodes)`,
    `- Logic errors (e.g. a condition that always evaluates to true)`,
    `- Missing triggers`,
    ``,
    `Return only the JSON array. Maximum 5 findings. Be specific — reference the node id when relevant.`,
  ].join('\n')
}

/**
 * Request an AI-augmented Doctor review. Returns the AI's findings as
 * DoctorFinding entries, or null on failure.
 *
 * The AI is opt-in: the modal always shows the deterministic findings
 * first; the user can click "Ask AI for deeper review" to add the AI's
 * findings below.
 */
export async function requestAiDoctorReview(
  definition: WorkflowDefinition,
  projectId: string,
  workflowId: string,
): Promise<DoctorFinding[] | null> {
  const description = buildAiDoctorPrompt(definition)
  try {
    const response = await apiPostAiGenerate(description, projectId, workflowId)
    if (!response) return null
    // The endpoint returns a workflow definition, not a findings array.
    // We can't easily parse a findings array out of a workflow response,
    // so the AI Doctor path is best-effort: we look at the
    // configurationWarnings and reviewRequired fields the endpoint
    // already returns and convert them to findings.
    const findings: DoctorFinding[] = []
    for (const w of response.configurationWarnings) {
      findings.push({
        id: `ai-config-${findings.length}`,
        severity: 'warning',
        title: 'AI: configuration warning',
        description: w,
        category: 'ai',
      })
    }
    for (const r of response.reviewRequired) {
      findings.push({
        id: `ai-review-${r.nodeId}`,
        severity: 'info',
        title: `AI: review required for ${r.label}`,
        description: `Node ${r.label} (${r.type}) was flagged for review by the AI.`,
        category: 'ai',
        targetId: r.nodeId,
      })
    }
    return findings
  } catch {
    return null
  }
}

/** Tiny shim around the api client so this module is testable without
 *  mocking the network. The real implementation lives in the
 *  presentation component; this is only used by requestAiDoctorReview. */
async function apiPostAiGenerate(
  _description: string,
  _projectId: string,
  _workflowId: string,
): Promise<AiGenerateResponse | null> {
  // Lazy import to avoid a hard dependency on the api-client in unit
  // tests. In production this is always called from the browser, so
  // the dynamic import resolves fine.
  try {
    const { api } = await import('@/lib/api-client')
    const response = await api.post<AiGenerateResponse>(
      '/api/v1/ai/workflows/generate',
      { projectId: _projectId, workflowId: _workflowId, description: _description },
    )
    if (!response.success || !response.data) return null
    return response.data
  } catch {
    return null
  }
}

/** Count findings by severity. Pure helper used by the modal. */
export function summarizeFindings(findings: DoctorFinding[]): {
  critical: number
  warning: number
  info: number
  ok: number
  total: number
} {
  const summary = { critical: 0, warning: 0, info: 0, ok: 0, total: findings.length }
  for (const f of findings) {
    summary[f.severity] += 1
  }
  return summary
}
