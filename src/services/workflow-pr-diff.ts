/**
 * Workflow PR diff — production-side visual diff for Git sync PR review.
 *
 * Purpose: "Workflow Diff & PR Reviews" — build visual diffing directly into your Git sync
 * flow so teams can review node parameter changes before promoting
 * workflows to production."
 *
 * The canvas-side `computeWorkflowDiff` (src/lib/workflow-diff.ts)
 * answers "what changed on the canvas". This service answers the
 * production-side question a reviewer asks before promoting a draft:
 *
 *   - What SIDE EFFECTS were added or removed? (new write node, removed
 *     approval gate, new external HTTP target, new credential reference)
 *   - What PARAMETERS changed on each modified node? (redacted: secrets
 *     stripped, credential IDs shown as references not values)
 *   - What PUBLISH REQUIREMENTS changed? (new approval gates needed,
 *     new credentials needed, new MFA step-up needed for money movement)
 *   - What AI COST changed? (new AI node, model swap, maxTokens delta)
 *
 * The diff is a pure function of two WorkflowDefinitions; the route layer
 * loads them from the workflow_versions table (for version-vs-version
 * diffs) or from the workflows table (for published-vs-draft diffs) and
 * the git-sync flow records the diff in the git_sync_runs.report field
 * at export time.
 *
 * Security:
 *   - Parameter values are redacted: anything matching the secret
 *     patterns from the credential-vault path is replaced with
 *     '[REDACTED]'. Credential IDs are preserved (a reviewer needs to
 *     see WHICH credential a node talks to) but the credential's
 *     decrypted payload is never part of the diff.
 *   - The diff never includes the system prompt of an AI agent node
 *     verbatim if it matches a secret pattern; otherwise the system
 *     prompt is included because PR review needs to see prompt changes.
 *   - HTTP request bodies are included in the diff because a reviewer
 *     needs to see what payload a node sends; secrets inside the body
 *     are redacted by the same pattern.
 */

import type { WorkflowDefinition, WorkflowNode } from '@/lib/types'
import { computeWorkflowDiff, type WorkflowDiff } from '@/lib/workflow-diff'
import { classifyNodeSideEffect, type NodeSideEffect, type MinimalWorkflowNode } from '@/services/workflow-side-effects'
import { analyzeCredentialGaps, buildDraftReview, emptyDraftReviewData, type DraftReview, type DraftReviewData } from '@/services/ai/draft-review'

/** Match the same secret patterns the credential-vault generator route strips. */
const SECRET_VALUE = /(?:sk-[A-Za-z0-9_-]{20,}|gh[pousr]_[A-Za-z0-9]{20,}|xox[baprs]-[A-Za-z0-9-]{15,}|AIza[0-9A-Za-z_-]{30,}|-----BEGIN [A-Z]+ PRIVATE KEY-----)/

/** Field names that never appear in the diff (cosmetic / internal). */
const DIFF_HIDDEN_FIELDS = new Set(['label', 'note'])

/** Object keys whose values are always replaced, whatever they look like (header and config secrets have no fixed prefix). */
const SECRET_KEY_NAME = /(authorization|api[-_]?key|secret|password|passwd|token$|credential(?!_?id)|private[-_]?key|cookie|signature)/i
/** An HTTP-style credential inside plain text: "Authorization: Bearer abc", "Bearer abc", "Basic abc". */
const BEARER_TEXT = /\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{6,}/g
const AUTH_HEADER_TEXT = /(authorization|x-api-key|api[-_]?key)\s*[:=]\s*(?:(?:Bearer|Basic)\s+)?\S+/gi

export interface NodeParameterDelta {
  /** The node id this parameter belongs to. */
  nodeId: string
  /** The data key that changed. */
  key: string
  /** The base value (redacted, JSON-stringified, truncated to 500 chars). */
  baseValue: string | null
  /** The head value (redacted, JSON-stringified, truncated to 500 chars). */
  headValue: string | null
}

export interface NodeRiskDelta {
  nodeId: string
  /** The node type, so the UI can show an icon. */
  type: string
  /** The base side-effect classification (or null if the node was added). */
  baseEffect: NodeSideEffect | null
  /** The head side-effect classification (or null if the node was removed). */
  headEffect: NodeSideEffect | null
  /** True if the head version requires an approval gate that the base version did not. */
  approvalGateAdded: boolean
  /** True if the head version dropped an approval gate that the base version had. */
  approvalGateRemoved: boolean
  /** True if the head version references a credential that the base version did not. */
  credentialReferenceChanged: boolean
  /** True if the head version is financial (money movement) and the base version was not. */
  financialAdded: boolean
  /** True if the head version is destructive and the base version was not. */
  destructiveAdded: boolean
}

export interface PublishRequirementDelta {
  /** The base publish requirements (or empty if the base had none). */
  base: DraftReview['publishRequirements']
  /** The head publish requirements (or empty if the head has none). */
  head: DraftReview['publishRequirements']
  /** True if the head introduces requirements the base did not have. */
  requirementsAdded: boolean
  /** True if the head drops requirements the base had. */
  requirementsRemoved: boolean
}

export interface CredentialGapDelta {
  /** Credential gaps in the base version (or empty). */
  baseGaps: Array<{ nodeId: string; nodeLabel: string; reason: string; satisfied: boolean }>
  /** Credential gaps in the head version (or empty). */
  headGaps: Array<{ nodeId: string; nodeLabel: string; reason: string; satisfied: boolean }>
  /** Node ids whose credential gap is new in the head (not present in the base). */
  newGapNodeIds: string[]
  /** Node ids whose credential gap was resolved in the head (present in base, gone in head). */
  resolvedGapNodeIds: string[]
}

export interface AiCostDelta {
  /** AI node ids present in the base, with their model and maxTokens (or null). */
  baseAiNodes: Array<{ nodeId: string; model: string | null; maxTokens: number | null }>
  /** AI node ids present in the head, with their model and maxTokens (or null). */
  headAiNodes: Array<{ nodeId: string; model: string | null; maxTokens: number | null }>
  /** Node ids whose AI model changed between base and head. */
  modelChangedNodeIds: string[]
  /** Node ids whose maxTokens changed between base and head. */
  maxTokensChangedNodeIds: string[]
  /** Node ids that are new AI nodes in the head (no counterpart in base). */
  newAiNodeIds: string[]
  /** Node ids that were AI nodes in the base but are gone in the head. */
  removedAiNodeIds: string[]
}

export interface WorkflowPrDiff {
  /** The visual diff (reuses the canvas-level computeWorkflowDiff). */
  visual: WorkflowDiff
  /** Per-node risk deltas (side-effect classification, approval-gate, credential-reference changes). */
  riskDeltas: NodeRiskDelta[]
  /** Per-node parameter deltas (redacted values). */
  parameterDeltas: NodeParameterDelta[]
  /** Publish-requirement deltas (new approvals needed, new credentials needed). */
  publishRequirements: PublishRequirementDelta
  /** Credential-gap deltas (which credential gaps are new, which are resolved). */
  credentialGaps: CredentialGapDelta
  /** AI-cost deltas (model swaps, maxTokens changes, new/removed AI nodes). */
  aiCost: AiCostDelta
  /** One-line human summary for the PR review UI header. */
  summary: string
}

/** AI node types that contribute to AI cost. */
const AI_NODE_TYPES = new Set(['ai_agent', 'openai_completion', 'rag_query'])

/**
 * Redact a value for inclusion in a parameter delta. Replaces secret-
 * matching substrings with '[REDACTED]' and truncates to 500 chars.
 * Credential IDs are preserved (the reviewer needs to see WHICH
 * credential a node references); the credential payload itself is
 * never part of the diff.
 */
export function redactParameterValue(value: unknown): string | null {
  if (value === null || value === undefined) return null
  let serialized: string
  try {
    // Mask values under secret-looking key names before serializing, at any depth.
    serialized = typeof value === 'string'
      ? value
      : JSON.stringify(value, (key, inner) => (key && SECRET_KEY_NAME.test(key) && inner !== null && typeof inner !== 'object' ? '[REDACTED]' : inner))
  } catch {
    return '[non-serializable]'
  }
  // Strip secret patterns. Replace each match with '[REDACTED]'.
  serialized = serialized.replace(SECRET_VALUE, '[REDACTED]').replace(AUTH_HEADER_TEXT, '$1: [REDACTED]').replace(BEARER_TEXT, '$1 [REDACTED]')
  if (serialized.length > 500) {
    return serialized.slice(0, 500) + '…(truncated)'
  }
  return serialized
}

/**
 * Compute the parameter deltas for a single node. Returns one entry per
 * data key whose value differs between base and head. Cosmetic fields
 * (label, note) are skipped; secret-bearing fields are redacted.
 */
export function computeNodeParameterDeltas(
  nodeId: string,
  baseData: Record<string, unknown>,
  headData: Record<string, unknown>,
): NodeParameterDelta[] {
  const keys = new Set([...Object.keys(baseData), ...Object.keys(headData)])
  const deltas: NodeParameterDelta[] = []
  for (const key of keys) {
    if (DIFF_HIDDEN_FIELDS.has(key)) continue
    const baseValue = baseData[key]
    const headValue = headData[key]
    // Reference equality first (covers object/array identity).
    if (baseValue === headValue) continue
    // JSON equality for primitives.
    let equal = false
    try {
      equal = JSON.stringify(baseValue) === JSON.stringify(headValue)
    } catch {
      equal = false
    }
    if (equal) continue
    deltas.push({
      nodeId,
      key,
      baseValue: redactParameterValue(baseValue),
      headValue: redactParameterValue(headValue),
    })
  }
  return deltas
}

function toMinimalNode(node: WorkflowNode): MinimalWorkflowNode {
  return { id: node.id, type: node.type, data: node.data ?? {} }
}

function classifySideEffect(node: WorkflowNode | undefined): NodeSideEffect | null {
  if (!node) return null
  return classifyNodeSideEffect(toMinimalNode(node))
}

function credentialReferenceOf(node: WorkflowNode | undefined): string {
  if (!node || !node.data) return ''
  const id = node.data.credentialId || node.data.credential_id
  return typeof id === 'string' ? id : ''
}

function aiModelOf(node: WorkflowNode | undefined): string | null {
  if (!node || !AI_NODE_TYPES.has(node.type) || !node.data) return null
  const model = node.data.model
  return typeof model === 'string' && model ? model : null
}

function aiMaxTokensOf(node: WorkflowNode | undefined): number | null {
  if (!node || !AI_NODE_TYPES.has(node.type) || !node.data) return null
  const mt = node.data.maxTokens
  return typeof mt === 'number' && Number.isFinite(mt) ? Math.trunc(mt) : null
}

/**
 * Compute the production-side workflow diff between two definitions.
 * Pure function — the route layer loads the definitions, this service
 * computes the structured diff for the PR review UI.
 *
 * The `evidenceData` argument is the data the credential-gap analyzer
 * needs (project credentials, custom connectors, available workflows).
 * The route layer loads it; the diff service uses it to compute the
 * publish-requirement deltas and the credential-gap deltas.
 */
export function computeWorkflowPrDiff(
  base: WorkflowDefinition,
  head: WorkflowDefinition,
  evidenceData: DraftReviewData = emptyDraftReviewData(),
): WorkflowPrDiff {
  // Visual diff — reuses the canvas-level computeWorkflowDiff.
  const visual = computeWorkflowDiff(base, head)

  // Build node-id → node maps for both sides.
  const baseNodes = new Map(base.nodes.map(n => [n.id, n]))
  const headNodes = new Map(head.nodes.map(n => [n.id, n]))

  // Per-node risk deltas. One entry per node that appears in either side
  // (added, removed, or modified). Unchanged nodes are skipped.
  const riskDeltas: NodeRiskDelta[] = []
  const allNodeIds = new Set([...baseNodes.keys(), ...headNodes.keys()])
  for (const nodeId of allNodeIds) {
    const baseNode = baseNodes.get(nodeId)
    const headNode = headNodes.get(nodeId)
    const baseEffect = classifySideEffect(baseNode)
    const headEffect = classifySideEffect(headNode)
    // Skip unchanged nodes: same effect, same credential reference, no parameter changes.
    if (baseNode && headNode) {
      const baseCred = credentialReferenceOf(baseNode)
      const headCred = credentialReferenceOf(headNode)
      const effectsEqual = baseEffect && headEffect
        && baseEffect.effect === headEffect.effect
        && baseEffect.riskTier === headEffect.riskTier
        && baseEffect.requiresApproval === headEffect.requiresApproval
        && baseEffect.financial === headEffect.financial
        && baseEffect.destructive === headEffect.destructive
      if (effectsEqual && baseCred === headCred && visual.nodes[nodeId]?.change === 'unchanged') {
        continue
      }
    }
    // approvalGateAdded is true when the head version has a node that
    // requires approval and the base version did not have a node at
    // that id requiring approval. This covers both:
    //   - the node was added in head (baseEffect is null)
    //   - the node was modified in head to require approval
    const approvalGateAdded = Boolean(
      headEffect?.requiresApproval
      && (!baseEffect || !baseEffect.requiresApproval),
    )
    const approvalGateRemoved = Boolean(
      baseEffect?.requiresApproval
      && (!headEffect || !headEffect.requiresApproval),
    )
    const credentialReferenceChanged = credentialReferenceOf(baseNode) !== credentialReferenceOf(headNode)
    const financialAdded = Boolean(baseEffect && headEffect && !baseEffect.financial && headEffect.financial)
    const destructiveAdded = Boolean(baseEffect && headEffect && !baseEffect.destructive && headEffect.destructive)
    riskDeltas.push({
      nodeId,
      type: (headNode || baseNode)!.type,
      baseEffect,
      headEffect,
      approvalGateAdded,
      approvalGateRemoved,
      credentialReferenceChanged,
      financialAdded,
      destructiveAdded,
    })
  }

  // Per-node parameter deltas. Only for modified nodes (the visual diff
  // already classified them); added/removed nodes are covered by the
  // risk deltas and the visual diff summary.
  const parameterDeltas: NodeParameterDelta[] = []
  for (const [nodeId, entry] of Object.entries(visual.nodes)) {
    if (entry.change !== 'modified') continue
    const baseNode = baseNodes.get(nodeId)
    const headNode = headNodes.get(nodeId)
    if (!baseNode || !headNode) continue
    parameterDeltas.push(...computeNodeParameterDeltas(nodeId, baseNode.data ?? {}, headNode.data ?? {}))
  }

  // Publish-requirement deltas. The draft-review service computes
  // publishRequirements for a single definition; we compute it for both
  // sides and diff.
  const baseReview = buildDraftReview(base, evidenceData)
  const headReview = buildDraftReview(head, evidenceData)
  const baseReqs = baseReview.publishRequirements
  const headReqs = headReview.publishRequirements
  const requirementsAdded = Boolean(
    (!baseReqs.requiresMfaStepUp && headReqs.requiresMfaStepUp) ||
    (!baseReqs.requiresExplicitConfirmation && headReqs.requiresExplicitConfirmation) ||
    (baseReqs.unapprovedWrites.length < headReqs.unapprovedWrites.length) ||
    (baseReqs.mfaStepUpWrites.length < headReqs.mfaStepUpWrites.length),
  )
  const requirementsRemoved = Boolean(
    (baseReqs.requiresMfaStepUp && !headReqs.requiresMfaStepUp) ||
    (baseReqs.requiresExplicitConfirmation && !headReqs.requiresExplicitConfirmation) ||
    (baseReqs.unapprovedWrites.length > headReqs.unapprovedWrites.length) ||
    (baseReqs.mfaStepUpWrites.length > headReqs.mfaStepUpWrites.length),
  )

  // Credential-gap deltas. analyzeCredentialGaps returns
  // { gaps, missingConfiguration }; we use the gaps array. We compare
  // the node-id set of the UNSATISFIED gaps to find new and resolved
  // gaps. A credential that was missing on base and is now satisfied
  // on head is "resolved"; a credential that was satisfied on base
  // and is now missing on head is "new".
  const baseGapsResult = analyzeCredentialGaps(base, evidenceData)
  const headGapsResult = analyzeCredentialGaps(head, evidenceData)
  const baseGaps = baseGapsResult.gaps
  const headGaps = headGapsResult.gaps
  const baseGapNodeIds = new Set(baseGaps.filter(g => !g.satisfied).map(g => g.nodeId))
  const headGapNodeIds = new Set(headGaps.filter(g => !g.satisfied).map(g => g.nodeId))
  const newGapNodeIds = [...headGapNodeIds].filter(id => !baseGapNodeIds.has(id))
  const resolvedGapNodeIds = [...baseGapNodeIds].filter(id => !headGapNodeIds.has(id))

  // AI-cost deltas. Per AI node, track model and maxTokens changes.
  const baseAiNodes = base.nodes.filter(n => AI_NODE_TYPES.has(n.type)).map(n => ({
    nodeId: n.id, model: aiModelOf(n), maxTokens: aiMaxTokensOf(n),
  }))
  const headAiNodes = head.nodes.filter(n => AI_NODE_TYPES.has(n.type)).map(n => ({
    nodeId: n.id, model: aiModelOf(n), maxTokens: aiMaxTokensOf(n),
  }))
  const baseAiNodeIds = new Set(baseAiNodes.map(n => n.nodeId))
  const headAiNodeIds = new Set(headAiNodes.map(n => n.nodeId))
  const modelChangedNodeIds: string[] = []
  const maxTokensChangedNodeIds: string[] = []
  for (const headNode of headAiNodes) {
    const baseNode = baseAiNodes.find(n => n.nodeId === headNode.nodeId)
    if (!baseNode) continue
    if (baseNode.model !== headNode.model) modelChangedNodeIds.push(headNode.nodeId)
    if (baseNode.maxTokens !== headNode.maxTokens) maxTokensChangedNodeIds.push(headNode.nodeId)
  }
  const newAiNodeIds = [...headAiNodeIds].filter(id => !baseAiNodeIds.has(id))
  const removedAiNodeIds = [...baseAiNodeIds].filter(id => !headAiNodeIds.has(id))

  // One-line summary for the PR review UI header.
  const parts: string[] = []
  if (visual.summary.added) parts.push(`${visual.summary.added} node(s) added`)
  if (visual.summary.removed) parts.push(`${visual.summary.removed} node(s) removed`)
  if (visual.summary.modified) parts.push(`${visual.summary.modified} node(s) modified`)
  if (visual.summary.moved) parts.push(`${visual.summary.moved} node(s) moved`)
  if (visual.summary.edgesAdded) parts.push(`${visual.summary.edgesAdded} edge(s) added`)
  if (visual.summary.edgesRemoved) parts.push(`${visual.summary.edgesRemoved} edge(s) removed`)
  if (visual.summary.edgesModified) parts.push(`${visual.summary.edgesModified} edge(s) modified`)
  if (riskDeltas.some(d => d.approvalGateAdded)) parts.push('approval gate(s) added')
  if (riskDeltas.some(d => d.approvalGateRemoved)) parts.push('approval gate(s) removed')
  if (riskDeltas.some(d => d.financialAdded)) parts.push('money-movement node(s) added')
  if (riskDeltas.some(d => d.destructiveAdded)) parts.push('destructive node(s) added')
  if (requirementsAdded) parts.push('new publish requirements')
  if (newGapNodeIds.length) parts.push(`${newGapNodeIds.length} new credential gap(s)`)
  if (modelChangedNodeIds.length) parts.push(`${modelChangedNodeIds.length} AI model swap(s)`)
  const summary = parts.length ? parts.join(', ') : 'no reviewable changes'

  return {
    visual,
    riskDeltas,
    parameterDeltas,
    publishRequirements: {
      base: baseReqs,
      head: headReqs,
      requirementsAdded,
      requirementsRemoved,
    },
    credentialGaps: {
      baseGaps: baseGaps.map(g => ({ nodeId: g.nodeId, nodeLabel: g.nodeLabel, reason: g.reason, satisfied: g.satisfied })),
      headGaps: headGaps.map(g => ({ nodeId: g.nodeId, nodeLabel: g.nodeLabel, reason: g.reason, satisfied: g.satisfied })),
      newGapNodeIds,
      resolvedGapNodeIds,
    },
    aiCost: {
      baseAiNodes,
      headAiNodes,
      modelChangedNodeIds,
      maxTokensChangedNodeIds,
      newAiNodeIds,
      removedAiNodeIds,
    },
    summary,
  }
}

/**
 * Compute a compact JSON-serializable payload of the diff for storage
 * in the git_sync_runs.report field at export time. Strips the visual
 * diff (the reviewer re-computes that client-side) and keeps only the
 * production-side risk deltas, parameter deltas, and metadata.
 */
export function serializePrDiffForGitSyncRun(diff: WorkflowPrDiff): Record<string, unknown> {
  return {
    summary: diff.summary,
    riskDeltas: diff.riskDeltas,
    parameterDeltas: diff.parameterDeltas,
    publishRequirements: {
      base: diff.publishRequirements.base,
      head: diff.publishRequirements.head,
      requirementsAdded: diff.publishRequirements.requirementsAdded,
      requirementsRemoved: diff.publishRequirements.requirementsRemoved,
    },
    credentialGaps: diff.credentialGaps,
    aiCost: diff.aiCost,
    visualSummary: diff.visual.summary,
  }
}
