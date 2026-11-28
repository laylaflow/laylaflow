/**
 * Publish checklist view helpers — "AI you can approve" (Play 3).
 *
 * The canvas's publish moment had no surface: the Activate switch flipped
 * straight into PATCH /api/v1/workflows/[id], where the publish gate does
 * its fail-closed work. This module gives that moment a checklist: the UI
 * calls the existing deterministic review endpoint (POST /api/v1/ai/
 * workflows/review) and this module groups its canonical outputs for
 * rendering. It decides nothing about risk — every label, tier and gap
 * comes from the review payload the server built.
 *
 * Lives in services (not lib) so it can type-reference the draft-review
 * contract without extending the frozen lib->services lint allowlist,
 * mirroring workflow-governance-view.ts.
 *
 * Pure: no DB, no HTTP, no env.
 */

import type { DraftReview } from './ai/draft-review'

export interface ReviewDag {
  isValid: boolean
  errors: string[]
  warnings: string[]
}

export interface ReviewResponse {
  review: DraftReview
  dag: ReviewDag
  changed?: boolean
}

export interface ChecklistSideEffectGroup {
  /** Canonical group key — the render maps it to a fixed label. */
  key: 'financial' | 'destructive' | 'external_write' | 'external_read' | 'none'
  label: string
  nodes: Array<{ nodeId: string; label: string; summary: string; riskTier: string; requiresApproval: boolean }>
}

const GROUP_LABELS: Record<ChecklistSideEffectGroup['key'], string> = {
  financial: 'Moves money',
  destructive: 'Deletes or destroys provider data',
  external_write: 'Writes to external systems',
  external_read: 'Reads from external systems',
  none: 'No external effects',
}

const GROUP_ORDER: Array<ChecklistSideEffectGroup['key']> = ['financial', 'destructive', 'external_write', 'external_read', 'none']

/**
 * Group the review's per-node side effects into the checklist's fixed
 * sections. A node lands in the strongest group it belongs to (financial
 * before destructive before write before read); groups with no nodes are
 * omitted so the checklist only ever shows sections that exist.
 */
export function groupSideEffects(review: DraftReview): ChecklistSideEffectGroup[] {
  const buckets: Record<ChecklistSideEffectGroup['key'], ChecklistSideEffectGroup['nodes']> = {
    financial: [], destructive: [], external_write: [], external_read: [], none: [],
  }
  for (const node of review.nodes) {
    const sideEffect = node.sideEffect
    const entry = { nodeId: node.nodeId, label: node.label, summary: sideEffect.summary, riskTier: sideEffect.riskTier, requiresApproval: sideEffect.requiresApproval }
    if (sideEffect.financial) buckets.financial.push(entry)
    else if (sideEffect.destructive) buckets.destructive.push(entry)
    else if (sideEffect.effect === 'external_write' || sideEffect.effect === 'external_transfer') buckets.external_write.push(entry)
    else if (sideEffect.effect === 'external_read') buckets.external_read.push(entry)
    else buckets.none.push(entry)
  }
  return GROUP_ORDER
    .filter(key => buckets[key].length > 0)
    .map(key => ({ key, label: GROUP_LABELS[key], nodes: buckets[key] }))
}

export interface PublishChecklist {
  dag: ReviewDag
  groups: ChecklistSideEffectGroup[]
  missingCredentials: DraftReview['missingCredentials']
  missingConfiguration: string[]
  requirements: DraftReview['publishRequirements']
  schemaEnforcedAiNodes: Array<{ nodeId: string; label: string }>
  externalWritesCount: number
}

/**
 * Build the checklist payload the dialog renders. Reads only canonical
 * review outputs; the one derived fact (which AI nodes declared schema
 * enforcement) comes from the review node list itself.
 */
export function buildPublishChecklist(response: ReviewResponse): PublishChecklist {
  const schemaEnforcedAiNodes = response.review.nodes
    .filter(node => node.type === 'openai_completion' || node.type === 'ai_agent' || node.type === 'rag_query')
    .map(node => ({ nodeId: node.nodeId, label: node.label }))
  return {
    dag: response.dag,
    groups: groupSideEffects(response.review),
    missingCredentials: response.review.missingCredentials,
    missingConfiguration: response.review.missingConfiguration,
    requirements: response.review.publishRequirements,
    schemaEnforcedAiNodes,
    externalWritesCount: response.review.externalWrites.length,
  }
}

/**
 * Mirror of the review route's request rules (trimmed projectId ≤200,
 * optional workflowId ≤200, definition object). Building the request body
 * through this helper keeps the UI and the route in lock-step: a change to
 * the route's rules is a change here too, and the route contract test pins
 * both sides.
 */
export function publishChecklistRequestPayload(input: {
  projectId: string
  workflowId: string
  definition: unknown
}): { ok: true; payload: { projectId: string; workflowId: string; definition: unknown } } | { ok: false; error: string } {
  const projectId = input.projectId.trim()
  const workflowId = input.workflowId.trim()
  if (!projectId) return { ok: false, error: 'projectId is required' }
  if (projectId.length > 200) return { ok: false, error: 'projectId is too long' }
  if (workflowId.length > 200) return { ok: false, error: 'workflowId is too long' }
  if (!input.definition || typeof input.definition !== 'object' || Array.isArray(input.definition)) {
    return { ok: false, error: 'definition is required' }
  }
  return { ok: true, payload: { projectId, workflowId, definition: input.definition } }
}

export const PUBLISH_CHECKLIST_COPY = {
  title: 'Review before publishing',
  description: 'Publishing activates this workflow so webhooks, schedules and API/MCP runs can trigger it. Everything below is what the server will re-check at publish — this checklist cannot grant what the gate will demand.',
  confirm: 'Publish workflow',
  cancel: 'Not yet',
  mfaNote: 'Money movement: publishing will demand a two-factor step-up and is refused without an enrolled factor.',
  approvalNote: 'An approval-requiring write without a human approval node in front of it: publishing will demand your explicit confirmation.',
} as const
