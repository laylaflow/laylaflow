/**
 * Workflow Doctor — deterministic checklist + AI fallback.
 *
 * LaylaFlow now does. One click → the Doctor composes the existing
 * validators (DAG from src/services/dag-validator.ts, typed-ports from
 * Commit c49c213, cost estimate from Commit a1c903f) into a single
 * checklist, then optionally asks the existing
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

import { analyzeRateLimitRisk } from '@/services/rate-limit-awareness'
import { readFormConfig } from '@/lib/form-trigger'
import { readChatConfig } from '@/lib/chat-trigger'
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
  category: 'structure' | 'types' | 'cost' | 'security' | 'ai' | 'limits'
  /** Optional one-click fix id; when set, the modal shows a Fix button.
   *  The fix is applied by the modal via the existing store actions. */
  fixId?: 'auto_fix_mismatch'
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
      description: `${cost.aiNodeCount} AI node${cost.aiNodeCount === 1 ? '' : 's'} on this canvas, but at least one uses a model not in the LaylaFlow pricing catalog. The total $/run is unknown.`,
      category: 'cost',
    })
  } else if (cost.totalUsd !== null && cost.totalUsd > 0.05) {
    findings.push({
      id: 'cost-high',
      severity: 'info',
      title: 'High per-run cost',
      description: `This workflow's worst-case cost is $${cost.totalUsd.toFixed(4)}/run. Consider switching AI nodes to gpt-4o-mini (the cheapest tier) where you don't need GPT-4o quality.`,
      category: 'cost',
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
  const SIDE_EFFECT_TYPES = new Set(['http_request', 'gmail_send', 'slack_message', 'whatsapp_message', 'integration_action', 'custom_connector', 'spreadsheet', 'github', 'calendar_event', 'zendesk_ticket', 'freshdesk_ticket', 'helpscout_conversation'])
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
      if (node.type === 'slack_message' || node.type === 'whatsapp_message' || node.type === 'integration_action' || node.type === 'gmail_send' || node.type === 'custom_connector' || (node.type === 'spreadsheet' && node.data?.operation === 'append_row') || (node.type === 'github' && node.data?.operation === 'comment_pr') || node.type === 'calendar_event' || ((node.type === 'zendesk_ticket' || node.type === 'freshdesk_ticket') && String(node.data?.operation || 'read_ticket') !== 'read_ticket') || (node.type === 'helpscout_conversation' && String(node.data?.operation || 'read_conversation') !== 'read_conversation')) {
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

  // ── Rate limits: "Run once per item" steps that may outrun a service's limit ──
  for (const warning of analyzeRateLimitRisk(definition)) {
    findings.push({
      id: `rate-limit-${warning.nodeIds[0]}`,
      severity: 'warning',
      title: 'May hit a rate limit',
      description: warning.message,
      category: 'limits',
      targetId: warning.nodeIds[0],
    })
  }

  // ── Public form: anyone with the link can start a run ──
  for (const node of definition.nodes) {
    if (node.type !== 'webhook_trigger') continue
    const form = readFormConfig(node.data as Record<string, unknown>)
    if (!form?.enabled) continue
    findings.push({
      id: `public-form-${node.id}`,
      severity: 'info',
      title: 'Public form',
      description: `Anyone with the link /f/${String(node.data?.path ?? '')} can submit this form and start a run. Submissions are rate limited, but treat every value as untrusted input and keep side-effect steps behind an approval.`,
      category: 'security',
      targetId: node.id,
    })
  }

  // ── Public chat: anyone with the link can start a run per message ──
  for (const node of definition.nodes) {
    if (node.type !== 'webhook_trigger') continue
    const chat = readChatConfig(node.data as Record<string, unknown>)
    if (!chat?.enabled) continue
    findings.push({
      id: `public-chat-${node.id}`,
      severity: 'info',
      title: 'Public chat',
      description: `Anyone with the link /c/${String(node.data?.path ?? '')} can send messages and start a run each time. Messages are rate limited, but treat every message as untrusted input, keep side-effect steps behind an approval, and remember each message uses AI credits.`,
      category: 'security',
      targetId: node.id,
    })
  }

  return findings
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
