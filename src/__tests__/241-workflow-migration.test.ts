import { describe, expect, test } from 'bun:test'
import fs from 'node:fs'
import path from 'node:path'
import { importExternalWorkflow, type ExternalWorkflow } from '@/lib/external-workflow-importer'
import {
  analyzeWorkflowMigration,
  compareFixtureToNode,
  SOURCE_GENERIC_TYPE_UPGRADES,
  type MigrationFixture,
  type MigrationInput,
} from '@/services/workflow-migration'
import { listConnectors, listOperations } from '@/services/connectors/registry'
import { NODE_CREDENTIAL_REQUIREMENTS, emptyDraftReviewData, type DraftReviewData } from '@/services/ai/draft-review'
import type { WorkflowDefinition } from '@/lib/types'

const read = (file: string) => fs.readFileSync(path.join(process.cwd(), file), 'utf8')

// ─── Fixtures ────────────────────────────────────────────────────────────

const sourceWorkflow = (nodes: ExternalWorkflow['nodes'], connections: ExternalWorkflow['connections'] = {}): ExternalWorkflow =>
  ({ name: 'Charge and notify', nodes, connections })

const credentialData = (credentials: DraftReviewData['credentials']): DraftReviewData => ({
  ...emptyDraftReviewData(),
  credentials,
})

const run = (source: ExternalWorkflow, over: Partial<MigrationInput> = {}) => {
  const converted = importExternalWorkflow(source)
  return analyzeWorkflowMigration({
    source,
    definition: converted.definition,
    warnings: converted.warnings,
    dagValid: true,
    dagErrors: [],
    fixtures: [],
    data: credentialData([]),
    ...over,
  })
}

// ─── Upgrade table conformance ───────────────────────────────────────────

describe('first-class upgrade table', () => {
  test('every suggested integration exists in the connector registry', () => {
    const registryKeys = new Set(listConnectors().map(connector => connector.key))
    for (const [sourceType, upgrade] of Object.entries(SOURCE_GENERIC_TYPE_UPGRADES)) {
      expect(registryKeys.has(upgrade.integration)).toBe(true)
      expect(listOperations(upgrade.integration).length).toBeGreaterThan(0)
      expect(sourceType).toStartWith('n8n-nodes-base.')
    }
  })

  test('every suggested native node type enforces credentials via the canonical contract', () => {
    for (const upgrade of Object.values(SOURCE_GENERIC_TYPE_UPGRADES)) {
      if (upgrade.nativeNodeType) {
        expect(NODE_CREDENTIAL_REQUIREMENTS[upgrade.nativeNodeType]).toBeDefined()
      }
    }
  })

  test('the generic importer stand-ins never upgrade to themselves', () => {
    for (const upgrade of Object.values(SOURCE_GENERIC_TYPE_UPGRADES)) {
      expect(upgrade.integration).not.toBe('http_request')
    }
  })
})

// ─── Migration analysis ──────────────────────────────────────────────────

describe('migration analysis', () => {
  test('rows follow source node order and name the converted type', () => {
    const report = run(sourceWorkflow([
      { id: '1', name: 'Start', type: 'n8n-nodes-base.manualTrigger' },
      { id: '2', name: 'Charge', type: 'n8n-nodes-base.httpRequest', parameters: { method: 'POST', url: 'https://api.stripe.com/v1/charges' } },
      { id: '3', name: 'Tell the team', type: 'n8n-nodes-base.slack', parameters: { channelId: 'C1', text: 'Charged' } },
    ]))
    expect(report.nodes.map(row => row.sourceName)).toEqual(['Start', 'Charge', 'Tell the team'])
    expect(report.nodes.map(row => row.laylaNodeType)).toEqual(['manual_trigger', 'http_request', 'slack_message'])
    expect(report.workflowName).toBe('Charge and notify')
  })

  test('slack converts first-class and demands its canonical credential', () => {
    const report = run(sourceWorkflow([
      { id: '1', name: 'Tell the team', type: 'n8n-nodes-base.slack', parameters: { text: 'hi' } },
    ]))
    const row = report.nodes[0]
    expect(row.mappingStatus).toBe('first_class')
    expect(row.credentialStatus).toBe('attach')
    expect(row.credentialRequirement).toBe(NODE_CREDENTIAL_REQUIREMENTS.slack_message.label)
    expect(row.credentialSatisfied).toBe(false)
    expect(report.cutover.ready).toBe(false)
    expect(report.cutover.manualSteps.join(' ')).toContain('Slack (OAuth2)')
  })

  test('a matching credential satisfies the requirement through the canonical gap analysis', () => {
    const report = run(sourceWorkflow([
      { id: '1', name: 'Tell the team', type: 'n8n-nodes-base.slack', parameters: { text: 'hi' } },
    ]), {
      data: credentialData([{ id: 'cred-1', integration_id: 'slack', name: 'Team Slack', auth_type: 'oauth2', is_valid: true }]),
    })
    expect(report.nodes[0].credentialStatus).toBe('required')
    expect(report.nodes[0].credentialSatisfied).toBe(true)
    expect(report.cutover.totals.credentialsToAttach).toBe(0)
  })

  test('the stripe stand-in gets a registry-verified upgrade suggestion with a known operation', () => {
    const report = run(sourceWorkflow([
      { id: '1', name: 'Charge', type: 'n8n-nodes-base.stripe', parameters: { operation: 'Create Charge' } },
    ]))
    const row = report.nodes[0]
    expect(row.mappingStatus).toBe('registry_connector')
    expect(row.suggestedIntegration).toBe('stripe')
    expect(row.suggestedOperationKnown).toBe(true)
    expect(row.suggestedOperation).toBe('create_charge')
    expect(report.cutover.manualSteps.join(' ')).toContain('first-class stripe integration_action')
    expect(report.cutover.totals.upgradesAvailable).toBe(1)
  })

  test('a connector operation the registry does not know is reported as pick-one, never guessed', () => {
    const report = run(sourceWorkflow([
      { id: '1', name: 'Charge', type: 'n8n-nodes-base.stripe', parameters: { operation: 'refunderize' } },
    ]))
    expect(report.nodes[0].suggestedOperationKnown).toBe(false)
    expect(report.nodes[0].suggestedOperation).toBeNull()
  })

  test('an unknown source type upgrades only when its suffix names a real connector', () => {
    const report = run(sourceWorkflow([
      { id: '1', name: 'Task', type: 'n8n-nodes-base.asana', parameters: {} },
      { id: '2', name: 'Mystery', type: 'n8n-nodes-base.hyperspaceEngine', parameters: {} },
    ]))
    expect(report.nodes[0].mappingStatus).toBe('registry_connector')
    expect(report.nodes[0].suggestedIntegration).toBe('asana')
    expect(report.nodes[1].mappingStatus).toBe('generic_http')
    expect(report.nodes[1].suggestedIntegration).toBeNull()
  })

  test('a hand-built definition surfaces canonical risk: financial nodes demand MFA step-up', () => {
    const definition: WorkflowDefinition = {
      nodes: [
        { id: 'node-a', type: 'manual_trigger', position: { x: 0, y: 0 }, data: { label: 'Start' } },
        { id: 'node-b', type: 'integration_action', position: { x: 100, y: 0 }, data: { label: 'Charge', integration: 'stripe', operation: 'create_charge', credentialId: '' } },
      ],
      edges: [{ id: 'e-1', source: 'node-a', target: 'node-b' }],
      variables: [],
    }
    const sourceExport = sourceWorkflow([
      { id: '1', name: 'Start', type: 'n8n-nodes-base.manualTrigger' },
      { id: '2', name: 'Charge', type: 'n8n-nodes-base.stripe', parameters: {} },
    ])
    const converted = importExternalWorkflow(sourceExport)
    const report = analyzeWorkflowMigration({
      source: sourceExport,
      definition,
      warnings: converted.warnings,
      dagValid: true,
      dagErrors: [],
      fixtures: [],
      data: credentialData([]),
    })
    expect(report.risk.financialNodes).toHaveLength(1)
    expect(report.risk.requiresMfaStepUp).toBe(true)
    expect(report.cutover.totals.financialNodes).toBe(1)
    expect(report.cutover.manualSteps.join(' ')).toContain('MFA step-up')
  })

  test('an invalid DAG is a cutover blocker with the validator\'s message', () => {
    const report = run(sourceWorkflow([
      { id: '1', name: 'Start', type: 'n8n-nodes-base.manualTrigger' },
    ]), { dagValid: false, dagErrors: ['Cycle detected between 2 nodes'] })
    expect(report.cutover.ready).toBe(false)
    expect(report.cutover.blockers.join(' ')).toContain('not a valid workflow')
    expect(report.cutover.blockers.join(' ')).toContain('Cycle detected')
  })

  test('a node that did not convert at all is a blocker, never a silent skip', () => {
    const report = run(sourceWorkflow([
      { id: '1', name: 'Ghost', type: 'n8n-nodes-base.httpRequest', parameters: {} },
    ]), {
      definition: { nodes: [], edges: [], variables: [] },
    })
    expect(report.nodes[0].laylaNodeId).toBeNull()
    expect(report.cutover.blockers.join(' ')).toContain('did not convert at all')
    expect(report.cutover.ready).toBe(false)
  })
})

// ─── Shadow compare (recorded fixtures only) ─────────────────────────────

describe('shadow compare', () => {
  test('a recorded request that survived conversion verbatim is verified', () => {
    const row = run(sourceWorkflow([
      { id: '1', name: 'Charge', type: 'n8n-nodes-base.httpRequest', parameters: { method: 'POST', url: 'https://api.stripe.com/v1/charges' } },
    ]), { fixtures: [{ node: 'Charge', request: { method: 'POST', url: 'https://api.stripe.com/v1/charges' } }] }).nodes[0]
    expect(row.shadow).toBe('verified')
    expect(row.shadowDetail).toContain('POST')
    expect(row.shadowDetail).toContain('api.stripe.com')
  })

  test('a conversion that changes method or host diverges and blocks cutover', () => {
    const fixture: MigrationFixture = { node: 'Charge', request: { method: 'GET', url: 'https://api.stripe.com/v1/charges' } }
    const report = run(sourceWorkflow([
      { id: '1', name: 'Charge', type: 'n8n-nodes-base.httpRequest', parameters: { method: 'POST', url: 'https://api.stripe.com/v1/charges' } },
    ]), { fixtures: [fixture] })
    expect(report.nodes[0].shadow).toBe('diverged')
    expect(report.nodes[0].shadowDetail).toContain('GET')
    expect(report.cutover.blockers.join(' ')).toContain('Charge')
    expect(report.cutover.ready).toBe(false)

    const hostChange = run(sourceWorkflow([
      { id: '1', name: 'Charge', type: 'n8n-nodes-base.httpRequest', parameters: { method: 'POST', url: 'https://api.other.com/v1/charges' } },
    ]), { fixtures: [fixture] })
    expect(hostChange.nodes[0].shadow).toBe('diverged')
    expect(hostChange.nodes[0].shadowDetail).toContain('host')
  })

  test('a recorded source tool error is reported, not hidden, and is a manual step', () => {
    const report = run(sourceWorkflow([
      { id: '1', name: 'Charge', type: 'n8n-nodes-base.httpRequest', parameters: { method: 'POST', url: 'https://api.stripe.com/v1/charges' } },
    ]), { fixtures: [{ node: 'Charge', error: '402 card declined' }] })
    expect(report.nodes[0].shadow).toBe('errored_in_source')
    expect(report.cutover.manualSteps.join(' ')).toContain('errored')
  })

  test('an http node with a recording but no request signature verifies presence honestly', () => {
    const compared = compareFixtureToNode({ node: 'Charge', outputPresent: true }, 'http_request', { method: 'POST', url: 'https://api.stripe.com/v1/charges' })
    expect(compared.status).toBe('verified')
    expect(compared.detail).toContain('no recorded request signature')
  })

  test('non-http nodes verify presence and defer parameter review to the manual steps', () => {
    const compared = compareFixtureToNode({ node: 'Tell the team', outputPresent: true }, 'slack_message', { text: 'hi' })
    expect(compared.status).toBe('verified')
    expect(compared.detail).toContain('review parameters before cutover')
  })

  test('nodes without recordings say so — unverified is honest, not failure', () => {
    const report = run(sourceWorkflow([
      { id: '1', name: 'Charge', type: 'n8n-nodes-base.httpRequest', parameters: { method: 'POST', url: 'https://api.stripe.com/v1/charges' } },
    ]))
    expect(report.nodes[0].shadow).toBe('not_recorded')
    expect(report.cutover.blockers).toHaveLength(0)
  })

  test('duplicate fixture names keep the first record and junk names are dropped', () => {
    const report = run(sourceWorkflow([
      { id: '1', name: 'Charge', type: 'n8n-nodes-base.httpRequest', parameters: { method: 'GET', url: 'https://api.stripe.com/v1/charges' } },
    ]), {
      fixtures: [
        { node: 'Charge', request: { method: 'GET', url: 'https://api.stripe.com/v1/charges' } },
        { node: 'Charge', request: { method: 'DELETE', url: 'https://api.stripe.com/v1/charges' } },
        { node: '   ', request: { method: 'POST', url: 'https://x' } },
      ],
    })
    expect(report.nodes[0].shadow).toBe('verified')
  })
})

// ─── Route wiring ────────────────────────────────────────────────────────

describe('migration route wiring', () => {
  const route = read('src/app/api/v1/workflows/migrations/external/route.ts')

  test('is registered in the OpenAPI inventory', () => {
    const openapi = read('src/app/api/v1/docs/openapi.generated.json')
    expect(openapi).toContain('/api/v1/workflows/migrations/external')
  })

  test('gates roles, rate-limits fail-closed and bounds the untrusted body', () => {
    expect(route).toContain("requireOrgRole(ctx, ['owner', 'admin', 'member'])")
    expect(route).toContain('checkRateLimit(`workflow-migration:${ctx.userId}`, 10, 60_000)')
    expect(route).toContain('readBoundedRequestJson(req, MAX_REQUEST_BYTES)')
    expect(route).toContain('MAX_REQUEST_BYTES = 6 * 1024 * 1024')
    expect(route).toContain('MAX_FIXTURES = 500')
    expect(route).toContain('.strict()')
  })

  test('scopes every evidence query to the caller\'s org and projects', () => {
    expect(route).toContain('getOrgProjectIds(ctx.orgId)')
    expect(route).toContain(".in('project_id', scopeProjectIds)")
    expect(route).toContain(".eq('org_id', ctx.orgId)")
    expect(route).toContain("badRequest('Project not found in your organization.')")
  })

  test('converts only through the importer and persists only through the atomic RPC', () => {
    expect(route).toContain('importExternalWorkflow(workflow)')
    expect(route).toContain("'source workflow'")
    expect(route).toContain('create_workflow_with_version')
    expect(route).toContain('WorkflowDefinitionSchema.safeParse')
    expect(route).toContain('validateWorkflowDAG')
  })

  test('the report is analysis-only: no execution engine, no external calls', () => {
    expect(route).not.toContain('runWorkflowExecution')
    expect(route).not.toContain('fetch(')
    expect(route).toContain('RECORDED fixtures only')
    const service = read('src/services/workflow-migration.ts')
    expect(service).not.toContain('fetch(')
    expect(service).not.toContain('supabaseAdmin')
    expect(service).not.toContain('runWorkflowExecution')
  })
})

// ─── UI wiring ───────────────────────────────────────────────────────────

describe('migration ui wiring', () => {
  const modal = read('src/components/canvas/import-workflow-modal.tsx')
  const report = read('src/components/canvas/workflow-migration-report.tsx')

  test('the import modal calls the migration route and renders the report', () => {
    expect(modal).toContain("'/api/v1/workflows/migrations/external'")
    expect(modal).toContain('MigrationReportView')
    expect(modal).toContain('Migration report')
    expect(modal).not.toContain('dangerouslySetInnerHTML')
  })

  test('the report renders readiness, blockers, manual steps and per-node rows', () => {
    expect(report).toContain('Cutover-ready')
    expect(report).toContain('blockers')
    expect(report).toContain('Before cutover')
    expect(report).toContain('per-node migration detail')
    expect(report).toContain('report.risk.maxRiskTier')
    expect(report).not.toContain('dangerouslySetInnerHTML')
  })
})
