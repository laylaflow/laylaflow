/**
 * Workflow portfolio governance — the org-wide half of "review before
 * publish" (Track 3 follow-on).
 *
 * Track 3 answered the per-draft question: what does THIS draft do to the
 * outside world. Once an organization runs hundreds of workflows, the same
 * question has to be answered in aggregate: which workflows touch payments,
 * which delete provider data, which write without a human approval step,
 * which are one missing credential away from failing, and which are duplicates
 * of each other. This module computes that inventory and evaluates
 * organization-defined policy packs against it.
 *
 * Single-source discipline (the same rule Track 3 pinned): every per-node
 * risk number here comes from the canonical classifier
 * (classifyNodeSideEffect / isApprovalGuarded) and the canonical review
 * builder (buildDraftReview). This module aggregates and evaluates; it never
 * keeps its own node-type list and never re-derives risk from node shapes.
 *
 * Pure module: no database, no HTTP, no environment reads. Stored workflow
 * definitions were zod-validated when saved, but a scan reads rows straight
 * from the database, so a definition that no longer parses is treated
 * conservatively (one synthetic unknown node — an approval-gated write) and
 * flagged, never silently skipped. Policies whose stored rules object does
 * not parse are skipped by the route and reported in the scan meta — also
 * never guessed.
 */

import { z } from 'zod'
import { WorkflowDefinitionSchema } from '@/lib/validations'
import {
  classifyNodeSideEffect,
  isApprovalGuarded,
  type MinimalEdge,
  type MinimalWorkflowNode,
  type SideEffectCategory,
  type SideEffectRiskTier,
} from '@/services/workflow-side-effects'
import {
  buildDraftReview,
  type DraftReviewData,
} from '@/services/ai/draft-review'
import type { WorkflowDefinition } from '@/lib/types'

// ─── Governance rules ────────────────────────────────────────────────────

/**
 * The complete, closed set of portfolio rules. Every rule maps onto outputs
 * of the canonical classifier/review, so a rule can never drift from what
 * the publish gate enforces. Unknown or non-boolean rules are rejected —
 * a stored policy that predates a rule rename must fail loudly (the route
 * reports it as skipped), not silently evaluate to "no violations".
 */
export const GovernanceRulesSchema = z.object({
  /** Every money-movement node must sit behind a human_approval step. */
  requireApprovalBeforeFinancial: z.boolean(),
  /** Every destructive node (provider deletion, HTTP DELETE) must sit behind a human_approval step. */
  requireApprovalBeforeDestructive: z.boolean(),
  /** Every approval-requiring external write must sit behind a human_approval step. */
  requireApprovalForExternalWrites: z.boolean(),
  /** Destructive nodes are forbidden outright. */
  blockDestructiveOperations: z.boolean(),
  /** Active workflows must have every credential gap satisfied (a gap on an active workflow is a runtime failure waiting). */
  blockMissingCredentialsOnActive: z.boolean(),
}).strict()

export type GovernanceRules = z.infer<typeof GovernanceRulesSchema>
export type GovernanceRuleKey = keyof GovernanceRules

export const EMPTY_GOVERNANCE_RULES: GovernanceRules = {
  requireApprovalBeforeFinancial: false,
  requireApprovalBeforeDestructive: false,
  requireApprovalForExternalWrites: false,
  blockDestructiveOperations: false,
  blockMissingCredentialsOnActive: false,
}

export function parseGovernanceRules(input: unknown): { ok: true; rules: GovernanceRules } | { ok: false; error: string } {
  const parsed = GovernanceRulesSchema.safeParse(input)
  if (!parsed.success) {
    const issue = parsed.error.issues[0]
    const path = issue?.path?.length ? issue.path.join('.') : 'rules'
    return { ok: false, error: `Invalid governance rules: ${path} ${issue?.message || 'must be a boolean'}` }
  }
  return { ok: true, rules: parsed.data }
}

/** A policy pack must actually demand something — an all-false rules object is a no-op wearing a name. */
export function hasAtLeastOneRule(rules: GovernanceRules): boolean {
  return Object.values(rules).some(Boolean)
}

// ─── Per-workflow risk scan ──────────────────────────────────────────────

export interface WorkflowScanRow {
  id: string
  name: string
  project_id: string
  is_active: boolean
  is_valid: boolean
  definition: unknown
}

export interface RiskNodeRef {
  nodeId: string
  label: string
  summary: string
  approvalGuarded: boolean
}

export interface WorkflowRiskScan {
  workflowId: string
  workflowName: string
  projectId: string
  isActive: boolean
  isValid: boolean
  /** The stored definition did not parse against the workflow schema — risk below is the conservative default. */
  unparseableDefinition: boolean
  nodeCount: number
  maxRiskTier: SideEffectRiskTier
  /** Union of the categories every node in the workflow touches. */
  categories: SideEffectCategory[]
  externalWriteCount: number
  externalReadCount: number
  dataEgressCount: number
  financialNodes: RiskNodeRef[]
  destructiveNodes: RiskNodeRef[]
  /** Approval-requiring writes with no human_approval predecessor. */
  unguardedWrites: RiskNodeRef[]
  missingCredentials: Array<{ nodeId: string; nodeLabel: string; requirement: string }>
  missingConfiguration: string[]
  requiresMfaStepUp: boolean
  requiresExplicitConfirmation: boolean
  /** Stable shape fingerprint used to surface duplicate workflows. */
  duplicateSignature: string
}

const RISK_ORDER: Record<SideEffectRiskTier, number> = { none: 0, low: 1, medium: 2, high: 3, critical: 4 }

function nodeLabel(node: MinimalWorkflowNode): string {
  return String(node.data?.label || node.type)
}

function httpSignatureHost(url: unknown): string {
  try {
    return new URL(String(url)).hostname.toLowerCase()
  } catch {
    return 'invalid-url'
  }
}

/**
 * Deterministic shape fingerprint: the sorted multiset of what each node
 * does — node type for first-party types, integration + operation for
 * connector nodes, method + host for http_request. Two workflows with the
 * same fingerprint do the same things to the outside world, regardless of
 * labels or layout.
 */
export function duplicateSignature(nodes: MinimalWorkflowNode[]): string {
  return nodes
    .map(node => {
      if (node.type === 'integration_action') {
        return `integration_action:${String(node.data?.integration || '')}:${String(node.data?.operation || '')}`
      }
      if (node.type === 'custom_connector') {
        return `custom_connector:${String(node.data?.connectorId || '')}:${String(node.data?.operation || '')}`
      }
      if (node.type === 'http_request') {
        return `http_request:${String(node.data?.method || '').trim().toUpperCase()}:${httpSignatureHost(node.data?.url)}`
      }
      return node.type
    })
    .sort()
    .join('|')
}

function syntheticNode(index: number): MinimalWorkflowNode {
  return { id: `unparsed-node-${index}`, type: 'unknown', data: {} }
}

interface NormalizedDefinition {
  nodes: MinimalWorkflowNode[]
  edges: MinimalEdge[]
  unparseable: boolean
}

/**
 * Defense-in-depth normalization for rows read straight from the database.
 * A definition that zod-parses is used as-is; anything else collapses to one
 * synthetic unknown node — the classifier's conservative write — so a policy
 * scan can never under-report because a row was corrupted or written by an
 * older schema.
 */
function normalizeDefinition(definition: unknown): NormalizedDefinition {
  const parsed = WorkflowDefinitionSchema.safeParse(definition)
  if (parsed.success) {
    return { nodes: parsed.data.nodes as MinimalWorkflowNode[], edges: parsed.data.edges as MinimalEdge[], unparseable: false }
  }
  return { nodes: [syntheticNode(0)], edges: [], unparseable: true }
}

/**
 * Compute the full risk scan for one workflow row. Consumes the canonical
 * classifier per node and the canonical review builder for credential gaps
 * and publish requirements; nothing here derives risk independently.
 */
export function scanWorkflowRisk(row: WorkflowScanRow, data: DraftReviewData): WorkflowRiskScan {
  const { nodes, edges, unparseable } = normalizeDefinition(row.definition)

  const financialNodes: RiskNodeRef[] = []
  const destructiveNodes: RiskNodeRef[] = []
  const unguardedWrites: RiskNodeRef[] = []
  const categories = new Set<SideEffectCategory>()
  let maxRisk: SideEffectRiskTier = 'none'
  let externalWriteCount = 0
  let externalReadCount = 0
  let dataEgressCount = 0

  for (const node of nodes) {
    const sideEffect = classifyNodeSideEffect(node)
    if (RISK_ORDER[sideEffect.riskTier] > RISK_ORDER[maxRisk]) maxRisk = sideEffect.riskTier
    for (const category of sideEffect.categories) categories.add(category)
    if (sideEffect.effect === 'external_write') externalWriteCount += 1
    if (sideEffect.effect === 'external_read') externalReadCount += 1
    if (sideEffect.effect === 'external_transfer') dataEgressCount += 1

    const guarded = isApprovalGuarded(nodes, edges, node.id)
    if (sideEffect.financial) {
      financialNodes.push({ nodeId: node.id, label: nodeLabel(node), summary: sideEffect.summary, approvalGuarded: guarded })
    }
    if (sideEffect.destructive) {
      destructiveNodes.push({ nodeId: node.id, label: nodeLabel(node), summary: sideEffect.summary, approvalGuarded: guarded })
    }
    if (sideEffect.requiresApproval && !guarded) {
      unguardedWrites.push({ nodeId: node.id, label: nodeLabel(node), summary: sideEffect.summary, approvalGuarded: false })
    }
  }

  // The parsed path holds real WorkflowNode rows; the synthetic path holds
  // minimal nodes. buildDraftReview only inspects nodes/edges shape — cast at
  // this one boundary instead of weakening the canonical review's signature.
  const review = buildDraftReview(
    { nodes, edges } as unknown as Pick<WorkflowDefinition, 'nodes' | 'edges'>,
    data,
  )

  return {
    workflowId: row.id,
    workflowName: row.name,
    projectId: row.project_id,
    isActive: row.is_active,
    isValid: row.is_valid,
    unparseableDefinition: unparseable,
    nodeCount: nodes.length,
    maxRiskTier: maxRisk,
    categories: [...categories].sort(),
    externalWriteCount,
    externalReadCount,
    dataEgressCount,
    financialNodes,
    destructiveNodes,
    unguardedWrites,
    missingCredentials: review.missingCredentials.map(gap => ({
      nodeId: gap.nodeId,
      nodeLabel: gap.nodeLabel,
      requirement: gap.requirement.label,
    })),
    missingConfiguration: review.missingConfiguration,
    requiresMfaStepUp: review.publishRequirements.requiresMfaStepUp,
    requiresExplicitConfirmation: review.publishRequirements.requiresExplicitConfirmation,
    duplicateSignature: duplicateSignature(nodes),
  }
}

// ─── Policy evaluation ───────────────────────────────────────────────────

export interface GovernancePolicyInput {
  id: string
  name: string
  /** null = org-wide: the policy applies to every workflow in the organization. */
  projectId: string | null
  rules: GovernanceRules
}

export interface RuleFinding {
  rule: GovernanceRuleKey
  message: string
  nodes: Array<{ nodeId: string; label: string; summary: string }>
}

export interface PolicyViolation extends RuleFinding {
  policyId: string
  policyName: string
  workflowId: string
  workflowName: string
  workflowActive: boolean
}

/** Violations list at most this many nodes each — a workflow with 50 unguarded writes still yields a readable report. */
export const MAX_VIOLATION_NODES = 10

/**
 * Evaluate one rule set against one workflow scan. Pure and exhaustive: each
 * enabled rule is checked independently (a workflow can violate several rules
 * of the same policy at once).
 */
export function evaluateGovernanceRules(rules: GovernanceRules, scan: WorkflowRiskScan): RuleFinding[] {
  const findings: RuleFinding[] = []

  if (rules.requireApprovalBeforeFinancial) {
    const offenders = scan.financialNodes.filter(node => !node.approvalGuarded)
    if (offenders.length > 0) {
      findings.push({
        rule: 'requireApprovalBeforeFinancial',
        message: `${offenders.length} money-movement node(s) without a human approval step before them`,
        nodes: offenders.slice(0, MAX_VIOLATION_NODES).map(node => ({ nodeId: node.nodeId, label: node.label, summary: node.summary })),
      })
    }
  }

  if (rules.requireApprovalBeforeDestructive) {
    const offenders = scan.destructiveNodes.filter(node => !node.approvalGuarded)
    if (offenders.length > 0) {
      findings.push({
        rule: 'requireApprovalBeforeDestructive',
        message: `${offenders.length} destructive node(s) without a human approval step before them`,
        nodes: offenders.slice(0, MAX_VIOLATION_NODES).map(node => ({ nodeId: node.nodeId, label: node.label, summary: node.summary })),
      })
    }
  }

  if (rules.requireApprovalForExternalWrites) {
    if (scan.unguardedWrites.length > 0) {
      findings.push({
        rule: 'requireApprovalForExternalWrites',
        message: `${scan.unguardedWrites.length} external write(s) without a human approval step before them`,
        nodes: scan.unguardedWrites.slice(0, MAX_VIOLATION_NODES).map(node => ({ nodeId: node.nodeId, label: node.label, summary: node.summary })),
      })
    }
  }

  if (rules.blockDestructiveOperations) {
    if (scan.destructiveNodes.length > 0) {
      findings.push({
        rule: 'blockDestructiveOperations',
        message: `${scan.destructiveNodes.length} destructive node(s) present; policy forbids destructive operations`,
        nodes: scan.destructiveNodes.slice(0, MAX_VIOLATION_NODES).map(node => ({ nodeId: node.nodeId, label: node.label, summary: node.summary })),
      })
    }
  }

  if (rules.blockMissingCredentialsOnActive && scan.isActive && scan.missingCredentials.length > 0) {
    findings.push({
      rule: 'blockMissingCredentialsOnActive',
      message: `${scan.missingCredentials.length} missing credential(s) on an active workflow`,
      nodes: scan.missingCredentials.slice(0, MAX_VIOLATION_NODES).map(gap => ({
        nodeId: gap.nodeId,
        label: gap.nodeLabel,
        summary: `Missing: ${gap.requirement}`,
      })),
    })
  }

  return findings
}

/**
 * Evaluate a set of policy packs against a set of scans. Scope resolution is
 * explicit: org-wide policies (projectId null) apply to every scan,
 * project-scoped policies only to that project's workflows. Disabled policies
 * must be filtered out by the caller — this function evaluates what it is
 * given, so the route cannot accidentally enable a disabled pack by passing it in.
 */
export function evaluatePolicies(policies: GovernancePolicyInput[], scans: WorkflowRiskScan[]): PolicyViolation[] {
  const violations: PolicyViolation[] = []
  for (const scan of scans) {
    for (const policy of policies) {
      if (policy.projectId !== null && policy.projectId !== scan.projectId) continue
      for (const finding of evaluateGovernanceRules(policy.rules, scan)) {
        violations.push({
          ...finding,
          policyId: policy.id,
          policyName: policy.name,
          workflowId: scan.workflowId,
          workflowName: scan.workflowName,
          workflowActive: scan.isActive,
        })
      }
    }
  }
  return violations
}

// ─── Portfolio aggregation ───────────────────────────────────────────────

export const MAX_PORTFOLIO_WORKFLOWS = 1000

export interface PortfolioOverview {
  totalWorkflows: number
  activeWorkflows: number
  inactiveWorkflows: number
  invalidWorkflows: number
  unparseableDefinitions: number
  byRiskTier: Record<SideEffectRiskTier, number>
  financialWorkflows: number
  destructiveWorkflows: number
  workflowsWithMissingCredentials: number
  workflowsWithUnguardedWrites: number
  duplicateClusterCount: number
}

export interface DuplicateCluster {
  signature: string
  workflowIds: string[]
  workflowNames: string[]
}

/**
 * Group scans by their shape fingerprint. A cluster means "these workflows do
 * the same things to the outside world" — candidates for consolidation, and a
 * governance smell at Trendyol-scale adoption (hundreds of near-copies nobody
 * owns). Sorted largest-first, then by signature, so the output is stable.
 */
export function findDuplicateClusters(scans: WorkflowRiskScan[]): DuplicateCluster[] {
  const groups = new Map<string, WorkflowRiskScan[]>()
  for (const scan of scans) {
    const list = groups.get(scan.duplicateSignature) || []
    list.push(scan)
    groups.set(scan.duplicateSignature, list)
  }
  const clusters: DuplicateCluster[] = []
  for (const [signature, members] of groups) {
    if (members.length < 2) continue
    // Member order must not depend on the caller's scan order — sort by id.
    const ordered = [...members].sort((x, y) => (x.workflowId < y.workflowId ? -1 : 1))
    clusters.push({
      signature,
      workflowIds: ordered.map(member => member.workflowId),
      workflowNames: ordered.map(member => member.workflowName),
    })
  }
  clusters.sort((a, b) => b.workflowIds.length - a.workflowIds.length || (a.signature < b.signature ? -1 : 1))
  return clusters
}

export function buildPortfolioOverview(scans: WorkflowRiskScan[], duplicateClusterCount?: number): PortfolioOverview {
  const byRiskTier: Record<SideEffectRiskTier, number> = { none: 0, low: 0, medium: 0, high: 0, critical: 0 }
  for (const scan of scans) byRiskTier[scan.maxRiskTier] += 1

  return {
    totalWorkflows: scans.length,
    activeWorkflows: scans.filter(scan => scan.isActive).length,
    inactiveWorkflows: scans.filter(scan => !scan.isActive).length,
    invalidWorkflows: scans.filter(scan => !scan.isValid).length,
    unparseableDefinitions: scans.filter(scan => scan.unparseableDefinition).length,
    byRiskTier,
    financialWorkflows: scans.filter(scan => scan.financialNodes.length > 0).length,
    destructiveWorkflows: scans.filter(scan => scan.destructiveNodes.length > 0).length,
    workflowsWithMissingCredentials: scans.filter(scan => scan.missingCredentials.length > 0).length,
    workflowsWithUnguardedWrites: scans.filter(scan => scan.unguardedWrites.length > 0).length,
    duplicateClusterCount: duplicateClusterCount ?? findDuplicateClusters(scans).length,
  }
}
