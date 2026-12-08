/**
 * AI draft review — the deterministic backbone of "review before publish"
 * for the AI workflow builder (Track 3).
 *
 * The generator route returns a draft; the draft is untrusted model output
 * the user then edits. Before a draft can be saved and published, three
 * questions need precise answers, and generic per-node-type warnings are not
 * enough:
 *
 *   1. What does each node do outside LaylaFlow?  → classifyNodeSideEffect
 *      (src/services/workflow-side-effects.ts, the canonical classifier).
 *   2. Which credentials does the draft need, and does this project
 *      actually have them?  → analyzeCredentialGaps below: per node, the
 *      exact integration/auth-type the executor will enforce at runtime,
 *      matched against the project's real credential rows.
 *   3. What will publishing demand?  → payment-classified writes require an
 *      MFA step-up; any approval-requiring write that is not already guarded
 *      by a human_approval node requires explicit confirmation.
 *
 * Everything here is pure and deterministic — no LLM, no execution, no
 * secrets read. Data loading is injectable so tests exercise the real logic
 * against fixtures; the review route supplies real (org/project-scoped)
 * queries.
 */

import { loadIntegrationManifest } from '@/services/connector-sdk'
import { managedConnectionViolationReason, type ManagedConnectionMap } from '@/services/managed-connections'
import {
  classifyNodeSideEffect,
  isApprovalGuarded,
  type MinimalEdge,
  type MinimalWorkflowNode,
  type NodeSideEffect,
} from '@/services/workflow-side-effects'
import type { WorkflowDefinition } from '@/lib/types'

export interface DraftReviewNode {
  nodeId: string
  label: string
  type: string
  sideEffect: NodeSideEffect
}

export type CredentialRequirementKind = 'integration' | 'custom_connector' | 'sub_workflow' | 'none'

export interface CredentialRequirement {
  kind: CredentialRequirementKind
  /** Human-readable name of what must exist (e.g. "Slack (OAuth2)"). */
  label: string
  /** For kind 'integration': the credentials.integration_id the executor enforces. */
  integrationId?: string
  /** Any-of auth types; empty means the executor does not pin an auth type. */
  authTypes?: string[]
}

export interface CredentialCandidate {
  id: string
  name: string
  authType: string
  isValid: boolean
}

export interface CredentialGap {
  nodeId: string
  nodeLabel: string
  nodeType: string
  requirement: CredentialRequirement
  satisfied: boolean
  selectedCredentialId: string
  candidates: CredentialCandidate[]
  reason: string
}

export interface PublishRequirements {
  /** Money movement present — publish demands an MFA step-up. */
  requiresMfaStepUp: boolean
  mfaStepUpWrites: Array<{ nodeId: string; label: string; summary: string }>
  /** An approval-requiring write without a human_approval predecessor. */
  requiresExplicitConfirmation: boolean
  unapprovedWrites: Array<{ nodeId: string; label: string; summary: string }>
  approvalGuardedWrites: number
  /** Steps whose app is managed by the org but run on a non-company connection. */
  managedConnectionViolations: Array<{ nodeId: string; label: string; summary: string }>
}

export interface DraftReview {
  nodes: DraftReviewNode[]
  externalWrites: DraftReviewNode[]
  externalReads: DraftReviewNode[]
  dataEgress: DraftReviewNode[]
  missingCredentials: CredentialGap[]
  missingConfiguration: string[]
  publishRequirements: PublishRequirements
}

export interface DraftReviewData {
  credentials: Array<{ id: string; integration_id: string; name: string; auth_type: string; is_valid: boolean }>
  customConnectors: Array<{
    id: string
    name: string
    base_url: string
    auth_type: string
    status: string
    operations: Array<{ key: string; method?: string }>
  }>
  workflows: Array<{ id: string; name: string; is_active: boolean; is_valid: boolean }>
  /** The draft may be an edit of this workflow — exclude it from sub-workflow candidates. */
  excludeWorkflowId?: string
  /** RAG queries fall back to a local model endpoint on self-hosted deployments. */
  localRagProvider: boolean
  /** Org managed-connection designations; absent means no app is managed. */
  managedConnections?: ManagedConnectionMap
}

export function emptyDraftReviewData(): DraftReviewData {
  return { credentials: [], customConnectors: [], workflows: [], localRagProvider: false }
}

/**
 * The exact credential contract per first-party integration node type. Every
 * entry mirrors what the node executor enforces at runtime (the
 * `__integrationId` / `__authType` checks in
 * src/services/node-executors/*.ts) — the contract test in
 * 232-credential-gap-contract.test.ts pins this agreement to the executor
 * sources so the two cannot drift.
 */
export const NODE_CREDENTIAL_REQUIREMENTS: Record<string, CredentialRequirement> = {
  slack_message: { kind: 'integration', label: 'Slack (OAuth2)', integrationId: 'slack', authTypes: ['oauth2'] },
  whatsapp_message: { kind: 'integration', label: 'Twilio (Basic Auth or API key)', integrationId: 'twilio', authTypes: ['basic_auth', 'api_key'] },
  gmail_send: { kind: 'integration', label: 'Gmail (OAuth2)', integrationId: 'gmail', authTypes: ['oauth2'] },
  openai_completion: { kind: 'integration', label: 'OpenAI (API key)', integrationId: 'openai', authTypes: ['api_key'] },
  ai_agent: { kind: 'integration', label: 'OpenAI (API key)', integrationId: 'openai', authTypes: ['api_key'] },
  rag_query: { kind: 'integration', label: 'OpenAI (API key)', integrationId: 'openai', authTypes: ['api_key'] },
  spreadsheet: { kind: 'integration', label: 'Google Sheets', integrationId: 'google_sheets', authTypes: [] },
  github: { kind: 'integration', label: 'GitHub', integrationId: 'github', authTypes: [] },
  calendar_event: { kind: 'integration', label: 'Google Calendar', integrationId: 'google_calendar', authTypes: [] },
  zendesk_ticket: { kind: 'integration', label: 'Zendesk', integrationId: 'zendesk', authTypes: [] },
  freshdesk_ticket: { kind: 'integration', label: 'Freshdesk', integrationId: 'freshdesk', authTypes: [] },
  helpscout_conversation: { kind: 'integration', label: 'Help Scout', integrationId: 'helpscout', authTypes: [] },
}

function nodeLabel(node: MinimalWorkflowNode): string {
  return String(node.data?.label || node.type)
}

/**
 * The integration key a node's credential serves, so managed-connection
 * designations can be checked per step. Mirrors the runtime: first-party
 * executors pin one integration each (NODE_CREDENTIAL_REQUIREMENTS), and an
 * App Action node names its app in data.integration. Returns null for node
 * types that resolve no integration credential.
 */
function nodeIntegrationKey(node: MinimalWorkflowNode): string | null {
  const requirement = NODE_CREDENTIAL_REQUIREMENTS[node.type]
  if (requirement && requirement.kind === 'integration') return requirement.integrationId as string
  if (node.type === 'integration_action') {
    const key = String(node.data?.integration || '')
    return key || null
  }
  return null
}

function integrationCandidates(
  data: DraftReviewData,
  integrationId: string,
  authTypes: string[],
): CredentialCandidate[] {
  return data.credentials
    .filter(credential => credential.integration_id === integrationId)
    .filter(credential => authTypes.length === 0 || authTypes.includes(credential.auth_type))
    .map(credential => ({ id: credential.id, name: credential.name, authType: credential.auth_type, isValid: credential.is_valid }))
}

/**
 * Per-node credential gap analysis. A gap is `satisfied` when the project
 * already holds at least one credential of the required integration/auth
 * shape — or, when the node points at a specific credential, when that
 * credential is one of the matching candidates. The executor still enforces
 * the real check at run time; this is the early, human-facing projection.
 */
export function analyzeCredentialGaps(
  definition: Pick<WorkflowDefinition, 'nodes' | 'edges'>,
  data: DraftReviewData,
): { gaps: CredentialGap[]; missingConfiguration: string[] } {
  const gaps: CredentialGap[] = []
  const missingConfiguration: string[] = []

  for (const node of definition.nodes) {
    const label = nodeLabel(node)
    const selectedCredentialId = String(node.data?.credentialId || node.data?.credential_id || '')
    const managedReason = (() => {
      if (!data.managedConnections) return null
      const integrationKey = nodeIntegrationKey(node)
      if (!integrationKey) return null
      return managedConnectionViolationReason(data.managedConnections, integrationKey, selectedCredentialId)
    })()

    // First-party integration nodes.
    const requirement = NODE_CREDENTIAL_REQUIREMENTS[node.type]
    if (requirement) {
      const effectiveRequirement = node.type === 'rag_query' && data.localRagProvider
        ? { kind: 'none' as const, label: 'Local model endpoint' }
        : requirement
      if (effectiveRequirement.kind === 'none') continue
      const candidates = integrationCandidates(data, effectiveRequirement.integrationId as string, effectiveRequirement.authTypes as string[])
      const selectedMatches = selectedCredentialId
        ? candidates.some(candidate => candidate.id === selectedCredentialId)
        : false
      const satisfied = selectedCredentialId ? selectedMatches : candidates.length > 0
      gaps.push({
        nodeId: node.id,
        nodeLabel: label,
        nodeType: node.type,
        requirement: effectiveRequirement,
        satisfied: managedReason ? false : satisfied,
        selectedCredentialId,
        candidates,
        reason: managedReason ?? (satisfied
          ? `${effectiveRequirement.label} credential available in this project`
          : selectedCredentialId
            ? `The selected credential is not a ${effectiveRequirement.label} connection`
            : `No ${effectiveRequirement.label} credential exists in this project yet`),
      })
      continue
    }

    // integration_action: registry integration + operation + a scoped credential.
    if (node.type === 'integration_action') {
      const integrationKey = String(node.data?.integration || '')
      const operationKey = String(node.data?.operation || '')
      if (!integrationKey || !operationKey) {
        missingConfiguration.push(`${label} needs an app and an operation selected`)
        continue
      }
      const manifest = loadIntegrationManifest(integrationKey)
      if (!manifest) {
        missingConfiguration.push(`${label} references unknown app "${integrationKey}"`)
        continue
      }
      const operationExists = manifest.operations.some(operation => operation.key === operationKey)
      if (!operationExists) {
        missingConfiguration.push(`${label} needs a supported operation selected for ${integrationKey}`)
      }
      const candidates = integrationCandidates(data, integrationKey, [])
      const selectedMatches = selectedCredentialId
        ? candidates.some(candidate => candidate.id === selectedCredentialId)
        : false
      const satisfied = selectedCredentialId ? selectedMatches : candidates.length > 0
      gaps.push({
        nodeId: node.id,
        nodeLabel: label,
        nodeType: node.type,
        requirement: { kind: 'integration', label: `${manifest.name} credential`, integrationId: integrationKey, authTypes: [] },
        satisfied: managedReason ? false : satisfied,
        selectedCredentialId,
        candidates,
        reason: managedReason ?? (satisfied
          ? `${manifest.name} credential available in this project`
          : selectedCredentialId
            ? `The selected credential is not a ${manifest.name} connection`
            : `No ${manifest.name} credential exists in this project yet`),
      })
      continue
    }

    // custom_connector: org-owned connector row; auth-bearing connectors need
    // a project credential of the matching auth type.
    if (node.type === 'custom_connector') {
      const connectorId = String(node.data?.connectorId || '')
      const operationKey = String(node.data?.operation || '')
      const connector = data.customConnectors.find(item => item.id === connectorId && item.status === 'published')
      if (!connector) {
        missingConfiguration.push(`${label} needs an existing published custom connector selected`)
        continue
      }
      const operationExists = connector.operations.some(operation => operation.key === operationKey)
      if (!operationExists) {
        missingConfiguration.push(`${label} needs a supported operation selected for its custom connector`)
      }
      if (connector.auth_type === 'none') continue
      const candidates = data.credentials
        .filter(credential => credential.auth_type === connector.auth_type)
        .map(credential => ({ id: credential.id, name: credential.name, authType: credential.auth_type, isValid: credential.is_valid }))
      const selectedMatches = selectedCredentialId
        ? candidates.some(candidate => candidate.id === selectedCredentialId)
        : false
      const satisfied = selectedCredentialId ? selectedMatches : candidates.length > 0
      gaps.push({
        nodeId: node.id,
        nodeLabel: label,
        nodeType: node.type,
        requirement: { kind: 'custom_connector', label: `Custom connector credential (${connector.auth_type})`, authTypes: [connector.auth_type] },
        satisfied,
        selectedCredentialId,
        candidates,
        reason: satisfied
          ? `A ${connector.auth_type} credential exists in this project for the custom connector`
          : selectedCredentialId
            ? `The selected credential does not use ${connector.auth_type} authentication`
            : `No ${connector.auth_type} credential exists in this project for the custom connector`,
      })
      continue
    }

    // sub_workflow: the target must be an active, valid workflow in this project.
    if (node.type === 'sub_workflow') {
      const targetId = String(node.data?.workflowId || '')
      const candidates = data.workflows
        .filter(workflow => workflow.is_active && workflow.is_valid && workflow.id !== data.excludeWorkflowId)
        .map(workflow => ({ id: workflow.id, name: workflow.name, authType: '', isValid: true }))
      const satisfied = candidates.some(candidate => candidate.id === targetId)
      if (!targetId) missingConfiguration.push(`${label} needs an existing active workflow selected`)
      gaps.push({
        nodeId: node.id,
        nodeLabel: label,
        nodeType: node.type,
        requirement: { kind: 'sub_workflow', label: 'Active workflow in this project' },
        satisfied,
        selectedCredentialId: targetId,
        candidates,
        reason: satisfied
          ? 'Target workflow exists, is active and valid'
          : targetId
            ? 'The selected workflow is missing, inactive or invalid'
            : 'No target workflow selected yet',
      })
    }
  }

  return { gaps, missingConfiguration }
}

function toReviewNode(node: MinimalWorkflowNode, sideEffect: NodeSideEffect): DraftReviewNode {
  return { nodeId: node.id, label: nodeLabel(node), type: node.type, sideEffect }
}

/**
 * Build the full draft review: classification for every node, the grouped
 * external-impact lists, credential gaps, and the publish requirements the
 * next increment's publish gate will enforce server-side.
 */
export function buildDraftReview(
  definition: Pick<WorkflowDefinition, 'nodes' | 'edges'>,
  data: DraftReviewData,
): DraftReview {
  const nodes: DraftReviewNode[] = []
  const externalWrites: DraftReviewNode[] = []
  const externalReads: DraftReviewNode[] = []
  const dataEgress: DraftReviewNode[] = []
  const mfaStepUpWrites: Array<{ nodeId: string; label: string; summary: string }> = []
  const unapprovedWrites: Array<{ nodeId: string; label: string; summary: string }> = []
  let approvalGuardedWrites = 0

  for (const node of definition.nodes) {
    const sideEffect = classifyNodeSideEffect(node)
    const reviewNode = toReviewNode(node, sideEffect)
    nodes.push(reviewNode)
    if (sideEffect.effect === 'external_write') externalWrites.push(reviewNode)
    if (sideEffect.effect === 'external_read') externalReads.push(reviewNode)
    if (sideEffect.effect === 'external_transfer') dataEgress.push(reviewNode)

    if (sideEffect.financial) {
      mfaStepUpWrites.push({ nodeId: node.id, label: reviewNode.label, summary: sideEffect.summary })
    }
    if (sideEffect.requiresApproval) {
      const guarded = isApprovalGuarded(definition.nodes as MinimalWorkflowNode[], definition.edges as MinimalEdge[], node.id)
      if (guarded) approvalGuardedWrites += 1
      else unapprovedWrites.push({ nodeId: node.id, label: reviewNode.label, summary: sideEffect.summary })
    }
  }

  const { gaps, missingConfiguration } = analyzeCredentialGaps(definition, data)

  // Managed connections: a step whose app is designated by the org must name
  // the company connection. This is the publish-gate-facing projection of the
  // same rule the runtime enforces beside CREDENTIAL_SCOPE_CHANGED.
  const managedConnectionViolations: Array<{ nodeId: string; label: string; summary: string }> = []
  if (data.managedConnections) {
    for (const node of definition.nodes) {
      const integrationKey = nodeIntegrationKey(node)
      if (!integrationKey) continue
      const selectedCredentialId = String(node.data?.credentialId || node.data?.credential_id || '')
      const reason = managedConnectionViolationReason(data.managedConnections, integrationKey, selectedCredentialId)
      if (!reason) continue
      managedConnectionViolations.push({
        nodeId: node.id,
        label: nodeLabel(node),
        summary: reason,
      })
    }
  }

  return {
    nodes,
    externalWrites,
    externalReads,
    dataEgress,
    missingCredentials: gaps.filter(gap => !gap.satisfied),
    missingConfiguration,
    publishRequirements: {
      requiresMfaStepUp: mfaStepUpWrites.length > 0,
      mfaStepUpWrites,
      requiresExplicitConfirmation: unapprovedWrites.length > 0,
      unapprovedWrites,
      approvalGuardedWrites,
      managedConnectionViolations,
    },
  }
}

/**
 * Node types a draft may contain: every registered executor plus the three
 * orchestrated canvas-only types. Anything else is rejected before review —
 * the classifier's conservative "unknown = write" default then applies only
 * to types that are genuinely registered.
 */
export function draftNodeTypeAllowlist(): Set<string> {
  return new Set(['manual_trigger', 'human_approval', 'sub_workflow'])
}
