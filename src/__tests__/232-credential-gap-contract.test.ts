/**
 * Credential gap analysis contract (Track 3, increment 1).
 *
 * Two layers:
 *   1. A static contract: the integration ids and auth types in
 *      NODE_CREDENTIAL_REQUIREMENTS must be the ones the node executors
 *      actually enforce at runtime. If an executor's credential check
 *      changes and the analysis does not, the editor would tell users a
 *      draft is ready when it is not — this test fails first.
 *   2. Unit tests of the real analyzeCredentialGaps / buildDraftReview
 *      against fixture drafts and fixture project data (no database).
 */

import { describe, expect, it } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  NODE_CREDENTIAL_REQUIREMENTS,
  analyzeCredentialGaps,
  buildDraftReview,
  type DraftReviewData,
} from '@/services/ai/draft-review'
import type { WorkflowDefinition } from '@/lib/types'

const ROOT = process.cwd()

function readSource(rel: string): string {
  return readFileSync(join(ROOT, rel), 'utf8')
}

/** nodeType → executor file + the integration id the executor enforces. */
const EXECUTOR_ENFORCEMENT: Array<{ nodeType: string; file: string; integrationId: string }> = [
  { nodeType: 'slack_message', file: 'src/services/node-executors/integrations.ts', integrationId: 'slack' },
  { nodeType: 'whatsapp_message', file: 'src/services/node-executors/integrations.ts', integrationId: 'twilio' },
  { nodeType: 'gmail_send', file: 'src/services/node-executors/integrations.ts', integrationId: 'gmail' },
  { nodeType: 'openai_completion', file: 'src/services/node-executors/ai.ts', integrationId: 'openai' },
  { nodeType: 'ai_agent', file: 'src/services/node-executors/ai.ts', integrationId: 'openai' },
  { nodeType: 'rag_query', file: 'src/services/node-executors/ai.ts', integrationId: 'openai' },
  { nodeType: 'spreadsheet', file: 'src/services/spreadsheet-node.ts', integrationId: 'google_sheets' },
  { nodeType: 'github', file: 'src/services/github-node.ts', integrationId: 'github' },
  { nodeType: 'calendar_event', file: 'src/services/calendar-node.ts', integrationId: 'google_calendar' },
  { nodeType: 'zendesk_ticket', file: 'src/services/zendesk-node.ts', integrationId: 'zendesk' },
  { nodeType: 'freshdesk_ticket', file: 'src/services/freshdesk-node.ts', integrationId: 'freshdesk' },
  { nodeType: 'helpscout_conversation', file: 'src/services/helpscout-node.ts', integrationId: 'helpscout' },
]

describe('credential requirement contract', () => {
  it('offers only exact connector matches in the canvas credential selector', () => {
    const source = readSource('src/components/canvas/property-panel.tsx')
    expect(source).toContain('allowed.includes(credential.integrationId.toLowerCase())')
    expect(source).not.toContain('credential.integrationId.toLowerCase().includes(value)')
  })

  it('has an entry for every executor-enforced integration node', () => {
    const missing = EXECUTOR_ENFORCEMENT.filter(entry => !NODE_CREDENTIAL_REQUIREMENTS[entry.nodeType])
    expect(missing.map(entry => entry.nodeType)).toEqual([])
  })

  it('pins the executor-enforced integration ids', () => {
    for (const entry of EXECUTOR_ENFORCEMENT) {
      const source = readSource(entry.file)
      const required = NODE_CREDENTIAL_REQUIREMENTS[entry.nodeType]
      expect(required.integrationId).toBe(entry.integrationId)
      const enforcedInSource = source.includes(`__integrationId !== '${entry.integrationId}'`)
        || source.includes(`integrationId: '${entry.integrationId}'`)
      expect({ nodeType: entry.nodeType, enforcedInSource }).toEqual({ nodeType: entry.nodeType, enforcedInSource: true })
    }
  })

  it('pins the executor-enforced auth types', () => {
    const integrationsSource = readSource('src/services/node-executors/integrations.ts')
    const aiSource = readSource('src/services/node-executors/ai.ts')
    expect(NODE_CREDENTIAL_REQUIREMENTS.slack_message.authTypes).toEqual(['oauth2'])
    expect(NODE_CREDENTIAL_REQUIREMENTS.gmail_send.authTypes).toEqual(['oauth2'])
    expect(integrationsSource).toContain("'oauth2'")
    expect(NODE_CREDENTIAL_REQUIREMENTS.whatsapp_message.authTypes).toEqual(['basic_auth', 'api_key'])
    expect(integrationsSource).toContain("'twilio'")
    expect(integrationsSource).toContain('basic_auth')
    expect(NODE_CREDENTIAL_REQUIREMENTS.openai_completion.authTypes).toEqual(['api_key'])
    expect(aiSource).toContain("'api_key'")
  })

  it('does not pin auth types where the executor scopes by integration id only', () => {
    for (const nodeType of ['spreadsheet', 'github', 'calendar_event', 'zendesk_ticket', 'freshdesk_ticket', 'helpscout_conversation']) {
      expect(NODE_CREDENTIAL_REQUIREMENTS[nodeType].authTypes).toEqual([])
    }
  })
})

// ─── Fixtures ────────────────────────────────────────────

function definition(nodes: Array<Record<string, unknown>>, edges: Array<{ id: string; source: string; target: string; sourceHandle?: string }> = []): WorkflowDefinition {
  return {
    nodes: nodes.map(node => ({
      id: String(node.id),
      type: String(node.type),
      position: { x: 0, y: 0 },
      data: (node.data || {}) as Record<string, unknown>,
    })),
    edges,
    variables: [],
  } as unknown as WorkflowDefinition
}

function data(overrides: Partial<DraftReviewData> = {}): DraftReviewData {
  return {
    credentials: [],
    customConnectors: [],
    workflows: [],
    localRagProvider: false,
    ...overrides,
  }
}

describe('analyzeCredentialGaps', () => {
  it('reports a satisfied Slack requirement when a matching oauth2 credential exists', () => {
    const def = definition([{ id: 'n1', type: 'slack_message', data: { label: 'Notify team' } }])
    const { gaps } = analyzeCredentialGaps(def, data({
      credentials: [{ id: 'c1', integration_id: 'slack', name: 'Team Slack', auth_type: 'oauth2', is_valid: true }],
    }))
    expect(gaps).toHaveLength(1)
    expect(gaps[0].satisfied).toBe(true)
    expect(gaps[0].requirement.integrationId).toBe('slack')
    expect(gaps[0].candidates[0].name).toBe('Team Slack')
  })

  it('reports an unsatisfied requirement with a precise reason when the vault is empty', () => {
    const def = definition([{ id: 'n1', type: 'gmail_send', data: { label: 'Send report' } }])
    const { gaps } = analyzeCredentialGaps(def, data())
    expect(gaps[0].satisfied).toBe(false)
    expect(gaps[0].reason).toContain('No Gmail (OAuth2) credential exists')
  })

  it('rejects a selected credential of the wrong integration', () => {
    const def = definition([{ id: 'n1', type: 'slack_message', data: { credentialId: 'wrong' } }])
    const { gaps } = analyzeCredentialGaps(def, data({
      credentials: [{ id: 'wrong', integration_id: 'gmail', name: 'Mail', auth_type: 'oauth2', is_valid: true }],
    }))
    expect(gaps[0].satisfied).toBe(false)
    expect(gaps[0].reason).toContain('not a Slack (OAuth2) connection')
  })

  it('accepts either auth type for the Twilio-backed WhatsApp node', () => {
    const def = definition([{ id: 'n1', type: 'whatsapp_message', data: {} }])
    const { gaps } = analyzeCredentialGaps(def, data({
      credentials: [
        { id: 'c1', integration_id: 'twilio', name: 'Twilio basic', auth_type: 'basic_auth', is_valid: true },
        { id: 'c2', integration_id: 'twilio', name: 'Twilio key', auth_type: 'api_key', is_valid: true },
      ],
    }))
    expect(gaps[0].satisfied).toBe(true)
    expect(gaps[0].candidates).toHaveLength(2)
  })

  it('does not accept a wrong auth type for oauth2-pinned nodes', () => {
    const def = definition([{ id: 'n1', type: 'slack_message', data: {} }])
    const { gaps } = analyzeCredentialGaps(def, data({
      credentials: [{ id: 'c1', integration_id: 'slack', name: 'Slack api key', auth_type: 'api_key', is_valid: true }],
    }))
    expect(gaps[0].satisfied).toBe(false)
    expect(gaps[0].candidates).toHaveLength(0)
  })

  it('skips the RAG requirement when a local model endpoint is configured', () => {
    const def = definition([{ id: 'n1', type: 'rag_query', data: {} }])
    const { gaps } = analyzeCredentialGaps(def, data({ localRagProvider: true }))
    expect(gaps).toHaveLength(0)
  })

  it('requires an OpenAI credential for RAG on hosted deployments', () => {
    const def = definition([{ id: 'n1', type: 'rag_query', data: {} }])
    const { gaps } = analyzeCredentialGaps(def, data())
    expect(gaps[0].satisfied).toBe(false)
    expect(gaps[0].requirement.integrationId).toBe('openai')
  })

  it('matches integration_action credentials by connector key and validates the manifest operation', () => {
    const def = definition([
      { id: 'n1', type: 'integration_action', data: { label: 'Charge card', integration: 'stripe', operation: 'create_charge' } },
      { id: 'n2', type: 'integration_action', data: { label: 'Broken op', integration: 'shopify', operation: 'definitely_not_an_op' } },
    ])
    const { gaps, missingConfiguration } = analyzeCredentialGaps(def, data({
      credentials: [{ id: 'c1', integration_id: 'stripe', name: 'Acme Stripe', auth_type: 'api_key', is_valid: true }],
    }))
    const stripeGap = gaps.find(gap => gap.nodeId === 'n1')
    expect(stripeGap?.satisfied).toBe(true)
    expect(stripeGap?.requirement.label).toContain('Stripe')
    const shopifyGap = gaps.find(gap => gap.nodeId === 'n2')
    expect(shopifyGap?.satisfied).toBe(false)
    expect(missingConfiguration.join(' ')).toContain('needs a supported operation selected for shopify')
  })

  it('flags integration_action nodes that reference an unknown app', () => {
    const def = definition([{ id: 'n1', type: 'integration_action', data: { integration: 'not-a-connector', operation: 'x' } }])
    const { gaps, missingConfiguration } = analyzeCredentialGaps(def, data())
    expect(gaps).toHaveLength(0)
    expect(missingConfiguration.join(' ')).toContain('unknown app')
  })

  it('requires published custom connectors and matching auth-type credentials', () => {
    const def = definition([{ id: 'n1', type: 'custom_connector', data: { connectorId: 'cc-1', operation: 'send_invoice' } }])
    const connectors = [{
      id: 'cc-1', name: 'Acme ERP', base_url: 'https://erp.example', auth_type: 'api_key', status: 'published',
      operations: [{ key: 'send_invoice' }],
    }]
    const { gaps } = analyzeCredentialGaps(def, data({ customConnectors: connectors }))
    expect(gaps[0].satisfied).toBe(false)
    expect(gaps[0].requirement.kind).toBe('custom_connector')

    const satisfied = analyzeCredentialGaps(def, data({
      customConnectors: connectors,
      credentials: [{ id: 'c9', integration_id: 'anything', name: 'ERP key', auth_type: 'api_key', is_valid: true }],
    }))
    expect(satisfied.gaps[0].satisfied).toBe(true)
  })

  it('does not require a credential for auth-free custom connectors', () => {
    const def = definition([{ id: 'n1', type: 'custom_connector', data: { connectorId: 'cc-1', operation: 'lookup' } }])
    const { gaps } = analyzeCredentialGaps(def, data({
      customConnectors: [{ id: 'cc-1', name: 'Public API', base_url: 'https://api.example', auth_type: 'none', status: 'published', operations: [{ key: 'lookup' }] }],
    }))
    expect(gaps).toHaveLength(0)
  })

  it('flags unpublished or missing custom connectors as missing configuration', () => {
    const def = definition([{ id: 'n1', type: 'custom_connector', data: { connectorId: 'cc-missing', operation: 'x' } }])
    const { missingConfiguration } = analyzeCredentialGaps(def, data())
    expect(missingConfiguration.join(' ')).toContain('published custom connector')
  })

  it('only offers active valid workflows as sub-workflow candidates and can exclude the current one', () => {
    const def = definition([{ id: 'n1', type: 'sub_workflow', data: { workflowId: 'wf-1' } }])
    const workflows = [
      { id: 'wf-1', name: 'Target', is_active: true, is_valid: true },
      { id: 'wf-2', name: 'Inactive', is_active: false, is_valid: true },
    ]
    const { gaps } = analyzeCredentialGaps(def, data({ workflows }))
    expect(gaps[0].satisfied).toBe(true)

    const selfReference = analyzeCredentialGaps(def, data({ workflows, excludeWorkflowId: 'wf-1' }))
    expect(selfReference.gaps[0].satisfied).toBe(false)
  })

  it('reports no gaps for a credential-free draft', () => {
    const def = definition([
      { id: 't', type: 'manual_trigger', data: {} },
      { id: 'n', type: 'condition', data: {} },
      { id: 's', type: 'set_variable', data: {} },
    ], [
      { id: 'e1', source: 't', target: 'n' },
      { id: 'e2', source: 'n', target: 's' },
    ])
    const { gaps, missingConfiguration } = analyzeCredentialGaps(def, data())
    expect(gaps).toHaveLength(0)
    expect(missingConfiguration).toEqual([])
  })
})

describe('buildDraftReview publish requirements', () => {
  it('demands an MFA step-up for money movement and reports it as approval-guarded', () => {
    const def = definition([
      { id: 't', type: 'manual_trigger', data: {} },
      { id: 'ap', type: 'human_approval', data: {} },
      { id: 'charge', type: 'integration_action', data: { label: 'Charge card', integration: 'stripe', operation: 'create_charge' } },
    ], [
      { id: 'e1', source: 't', target: 'ap' },
      { id: 'e2', source: 'ap', target: 'charge', sourceHandle: 'approved' },
    ])
    const review = buildDraftReview(def, data({
      credentials: [{ id: 'c1', integration_id: 'stripe', name: 'Acme Stripe', auth_type: 'api_key', is_valid: true }],
    }))
    expect(review.publishRequirements.requiresMfaStepUp).toBe(true)
    expect(review.publishRequirements.mfaStepUpWrites[0].nodeId).toBe('charge')
    expect(review.publishRequirements.unapprovedWrites).toEqual([])
    expect(review.publishRequirements.approvalGuardedWrites).toBe(1)
    expect(review.externalWrites).toHaveLength(1)
  })

  it('demands explicit confirmation for approval-requiring writes without an approval node', () => {
    const def = definition([
      { id: 't', type: 'manual_trigger', data: {} },
      { id: 'post', type: 'http_request', data: { method: 'POST', url: 'https://example.com/webhook' } },
    ], [{ id: 'e1', source: 't', target: 'post' }])
    const review = buildDraftReview(def, data())
    expect(review.publishRequirements.requiresExplicitConfirmation).toBe(true)
    expect(review.publishRequirements.unapprovedWrites[0].nodeId).toBe('post')
    expect(review.publishRequirements.requiresMfaStepUp).toBe(false)
  })

  it('groups AI egress separately from writes', () => {
    const def = definition([{ id: 't', type: 'manual_trigger', data: {} }, { id: 'ai', type: 'openai_completion', data: {} }])
    const review = buildDraftReview(def, data())
    expect(review.dataEgress).toHaveLength(1)
    expect(review.externalWrites).toHaveLength(0)
    expect(review.publishRequirements.requiresExplicitConfirmation).toBe(false)
  })

  it('surfaces unsatisfied credential gaps in missingCredentials only', () => {
    const def = definition([
      { id: 'ok', type: 'slack_message', data: {} },
      { id: 'missing', type: 'github', data: {} },
    ])
    const review = buildDraftReview(def, data({
      credentials: [{ id: 'c1', integration_id: 'slack', name: 'Team Slack', auth_type: 'oauth2', is_valid: true }],
    }))
    expect(review.missingCredentials).toHaveLength(1)
    expect(review.missingCredentials[0].nodeId).toBe('missing')
    expect(review.nodes).toHaveLength(2)
  })
})
