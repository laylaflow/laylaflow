/**
 * Workflow portfolio governance — service invariants (portfolio scan, policy
 * packs, duplicate clusters).
 *
 * The service is pure, so these tests run the real logic against fixtures:
 * every risk number must come from the canonical classifier / review builder
 * (never re-derived here), stored definitions that no longer parse must
 * fail conservative (one synthetic approval-gated write), policy evaluation
 * must be exhaustive and scope-exact, and duplicate clustering must be
 * deterministic.
 */

import { describe, expect, it } from 'bun:test'
import {
  EMPTY_GOVERNANCE_RULES,
  GovernanceRulesSchema,
  buildPortfolioOverview,
  duplicateSignature,
  evaluateGovernanceRules,
  evaluatePolicies,
  findDuplicateClusters,
  hasAtLeastOneRule,
  parseGovernanceRules,
  scanWorkflowRisk,
  type GovernancePolicyInput,
  type WorkflowScanRow,
} from '@/services/workflow-governance'
import { emptyDraftReviewData } from '@/services/ai/draft-review'
import type { WorkflowRiskScan } from '@/services/workflow-governance'

function node(id: string, type: string, data: Record<string, unknown> = {}) {
  return { id, type, position: { x: 0, y: 0 }, data }
}

function edge(id: string, source: string, target: string, sourceHandle?: string) {
  return { id, source, target, ...(sourceHandle ? { sourceHandle } : {}) }
}

function definition(nodes: Array<ReturnType<typeof node>>, edges: Array<ReturnType<typeof edge>> = []) {
  return { nodes, edges, variables: [] }
}

function row(overrides: Partial<WorkflowScanRow> = {}): WorkflowScanRow {
  return {
    id: 'wf-1',
    name: 'Test workflow',
    project_id: 'proj-1',
    is_active: false,
    is_valid: true,
    definition: definition([]),
    ...overrides,
  }
}

const DATA = emptyDraftReviewData()

function scan(overrides: Partial<WorkflowScanRow> = {}): WorkflowRiskScan {
  return scanWorkflowRisk(row(overrides), DATA)
}

describe('scanWorkflowRisk — classification comes from the canonical classifier', () => {
  it('flags an unguarded external write and its category', () => {
    const result = scan({ definition: definition([node('n1', 'slack_message', { label: 'Notify' })]) })
    expect(result.externalWriteCount).toBe(1)
    expect(result.unguardedWrites).toHaveLength(1)
    expect(result.unguardedWrites[0].nodeId).toBe('n1')
    expect(result.maxRiskTier).toBe('high')
    expect(result.categories).toEqual(['message'])
    expect(result.nodeCount).toBe(1)
  })

  it('sees a human_approval predecessor as guarding the write', () => {
    const result = scan({
      definition: definition(
        [node('t', 'manual_trigger'), node('a', 'human_approval'), node('n1', 'slack_message')],
        [edge('e1', 't', 'a'), edge('e2', 'a', 'n1', 'approved')],
      ),
    })
    expect(result.externalWriteCount).toBe(1)
    expect(result.unguardedWrites).toHaveLength(0)
    expect(result.financialNodes).toHaveLength(0)
    expect(result.destructiveNodes).toHaveLength(0)
  })

  it('classifies an http_request POST to a payment host as financial critical', () => {
    const result = scan({
      definition: definition([node('n1', 'http_request', { method: 'POST', url: 'https://api.stripe.com/v1/charges' })]),
    })
    expect(result.financialNodes).toHaveLength(1)
    expect(result.destructiveNodes).toHaveLength(0)
    expect(result.maxRiskTier).toBe('critical')
    expect(result.requiresMfaStepUp).toBe(true)
    expect(result.categories).toContain('payment')
    expect(result.categories).toContain('external_http')
  })

  it('classifies http_request GET as an approval-gated read, DELETE as destructive', () => {
    const read = scan({ definition: definition([node('n1', 'http_request', { method: 'GET', url: 'https://example.com/api' })]) })
    expect(read.externalReadCount).toBe(1)
    expect(read.maxRiskTier).toBe('medium')

    const del = scan({ definition: definition([node('n1', 'http_request', { method: 'DELETE', url: 'https://example.com/api/1' })]) })
    expect(del.destructiveNodes).toHaveLength(1)
    expect(del.maxRiskTier).toBe('critical')
  })

  it('picks up money movement through a connector operation', () => {
    const result = scan({
      definition: definition([node('n1', 'integration_action', { integration: 'stripe', operation: 'charge_customer', label: 'Charge' })]),
    })
    expect(result.financialNodes).toHaveLength(1)
    expect(result.maxRiskTier).toBe('critical')
    expect(result.requiresMfaStepUp).toBe(true)
  })

  it('treats a definition the canonical schema rejects as one conservative unknown write', () => {
    // A non-object definition cannot satisfy WorkflowDefinitionSchema — the
    // scan collapses it to a single synthetic unknown node instead of
    // under-reporting a corrupted row as risk-free.
    const result = scan({ definition: 'not-a-definition' as unknown as WorkflowScanRow['definition'] })
    expect(result.unparseableDefinition).toBe(true)
    expect(result.nodeCount).toBe(1)
    expect(result.unguardedWrites).toHaveLength(1)
    expect(result.maxRiskTier).toBe('high')
    expect(result.externalWriteCount).toBe(1)
  })

  it('delegates the parse decision to the canonical schema — unknown keys are stripped, defaults apply', () => {
    // { broken: true } passes the canonical schema (defaults fill nodes/edges)
    // so it scans as an empty workflow — the same reading every other
    // consumer of WorkflowDefinitionSchema has. The scan never invents a
    // stricter parser than the schema the writers already used.
    const result = scan({ definition: { broken: true } as unknown as WorkflowScanRow['definition'] })
    expect(result.unparseableDefinition).toBe(false)
    expect(result.nodeCount).toBe(0)
    expect(result.maxRiskTier).toBe('none')
  })

  it('reports credential gaps from the canonical review builder', () => {
    const result = scan({ definition: definition([node('n1', 'slack_message', { label: 'Notify' })]) })
    expect(result.missingCredentials).toHaveLength(1)
    expect(result.missingCredentials[0].requirement).toBe('Slack (OAuth2)')
    expect(result.requiresExplicitConfirmation).toBe(true)
  })

  it('excludes workflow candidates for sub_workflow gaps to its own project scope data', () => {
    const data = {
      credentials: [],
      customConnectors: [],
      workflows: [{ id: 'wf-target', name: 'Target', is_active: true, is_valid: true }],
      localRagProvider: false,
    }
    const result = scanWorkflowRisk(row({ definition: definition([node('n1', 'sub_workflow', { workflowId: 'wf-target' })]) }), data)
    expect(result.missingCredentials).toHaveLength(0)
    expect(result.missingConfiguration).toHaveLength(0)
  })
})

describe('duplicateSignature', () => {
  it('is equal for workflows that do the same things and different otherwise', () => {
    const slackOnly = duplicateSignature([node('n1', 'slack_message')])
    const slackAgain = duplicateSignature([node('other-id', 'slack_message', { label: 'Different label' })])
    const gmail = duplicateSignature([node('n1', 'gmail_send')])
    expect(slackOnly).toBe(slackAgain)
    expect(slackOnly).not.toBe(gmail)
  })

  it('distinguishes connector operations and http method+host', () => {
    expect(duplicateSignature([node('n1', 'integration_action', { integration: 'slack', operation: 'post_message' })]))
      .not.toBe(duplicateSignature([node('n1', 'integration_action', { integration: 'slack', operation: 'list_channels' })]))
    expect(duplicateSignature([node('n1', 'http_request', { method: 'GET', url: 'https://a.example.com/x' })]))
      .not.toBe(duplicateSignature([node('n1', 'http_request', { method: 'POST', url: 'https://a.example.com/x' })]))
    expect(duplicateSignature([node('n1', 'http_request', { method: 'GET', url: 'https://a.example.com/x' })]))
      .toBe(duplicateSignature([node('n2', 'http_request', { method: 'GET', url: 'https://a.example.com/anything' })]))
  })

  it('is order-independent (sorted multiset)', () => {
    expect(duplicateSignature([node('a', 'slack_message'), node('b', 'gmail_send')]))
      .toBe(duplicateSignature([node('b', 'gmail_send'), node('a', 'slack_message')]))
  })
})

describe('governance rules schema', () => {
  it('accepts the full rule set and rejects unknown or non-boolean rules', () => {
    const full = { ...EMPTY_GOVERNANCE_RULES, requireApprovalBeforeFinancial: true }
    expect(GovernanceRulesSchema.safeParse(full).success).toBe(true)
    expect(GovernanceRulesSchema.safeParse({ ...full, madeUpRule: true }).success).toBe(false)
    expect(GovernanceRulesSchema.safeParse({ ...full, blockDestructiveOperations: 'yes' }).success).toBe(false)
    const parsed = parseGovernanceRules(full)
    expect(parsed.ok).toBe(true)
    if (parsed.ok) expect(parsed.rules.requireApprovalBeforeFinancial).toBe(true)
    expect(parseGovernanceRules({}).ok).toBe(false)
    expect(parseGovernanceRules(null).ok).toBe(false)
  })

  it('refuses an all-off rules object as a policy pack', () => {
    expect(hasAtLeastOneRule(EMPTY_GOVERNANCE_RULES)).toBe(false)
    expect(hasAtLeastOneRule({ ...EMPTY_GOVERNANCE_RULES, blockDestructiveOperations: true })).toBe(true)
  })
})

describe('evaluateGovernanceRules', () => {
  const financialUnguarded = scan({
    definition: definition([node('pay', 'http_request', { method: 'POST', url: 'https://api.stripe.com/v1/charges' })]),
  })

  const financialGuarded = scan({
    definition: definition(
      [node('t', 'manual_trigger'), node('a', 'human_approval'), node('pay', 'http_request', { method: 'POST', url: 'https://api.stripe.com/v1/charges' })],
      [edge('e1', 't', 'a'), edge('e2', 'a', 'pay', 'approved')],
    ),
  })

  const destructive = scan({
    definition: definition([node('del', 'http_request', { method: 'DELETE', url: 'https://example.com/items/1' })]),
  })

  const missingCredsActive = scan({
    is_active: true,
    definition: definition([node('n1', 'slack_message')]),
  })

  it('requireApprovalBeforeFinancial fires only on unguarded money movement', () => {
    const findings = evaluateGovernanceRules({ ...EMPTY_GOVERNANCE_RULES, requireApprovalBeforeFinancial: true }, financialUnguarded)
    expect(findings).toHaveLength(1)
    expect(findings[0].rule).toBe('requireApprovalBeforeFinancial')
    expect(findings[0].nodes[0].nodeId).toBe('pay')

    expect(evaluateGovernanceRules({ ...EMPTY_GOVERNANCE_RULES, requireApprovalBeforeFinancial: true }, financialGuarded)).toHaveLength(0)
    expect(evaluateGovernanceRules({ ...EMPTY_GOVERNANCE_RULES }, financialUnguarded)).toHaveLength(0)
  })

  it('requireApprovalBeforeDestructive and blockDestructiveOperations are independent', () => {
    const guardOnly = evaluateGovernanceRules({ ...EMPTY_GOVERNANCE_RULES, requireApprovalBeforeDestructive: true }, destructive)
    expect(guardOnly).toHaveLength(1)
    expect(guardOnly[0].rule).toBe('requireApprovalBeforeDestructive')

    const blockOnly = evaluateGovernanceRules({ ...EMPTY_GOVERNANCE_RULES, blockDestructiveOperations: true }, financialGuarded)
    expect(blockOnly).toHaveLength(0)

    const blocked = evaluateGovernanceRules({ ...EMPTY_GOVERNANCE_RULES, blockDestructiveOperations: true }, destructive)
    expect(blocked).toHaveLength(1)
    expect(blocked[0].rule).toBe('blockDestructiveOperations')

    const both = evaluateGovernanceRules(
      { ...EMPTY_GOVERNANCE_RULES, requireApprovalBeforeDestructive: true, blockDestructiveOperations: true },
      destructive,
    )
    expect(both).toHaveLength(2)
  })

  it('requireApprovalForExternalWrites covers every unguarded approval-requiring write', () => {
    const result = scan({
      definition: definition([node('mail', 'gmail_send'), node('chat', 'slack_message')]),
    })
    const findings = evaluateGovernanceRules({ ...EMPTY_GOVERNANCE_RULES, requireApprovalForExternalWrites: true }, result)
    expect(findings).toHaveLength(1)
    expect(findings[0].nodes).toHaveLength(2)
  })

  it('blockMissingCredentialsOnActive applies to active workflows only', () => {
    const findings = evaluateGovernanceRules({ ...EMPTY_GOVERNANCE_RULES, blockMissingCredentialsOnActive: true }, missingCredsActive)
    expect(findings).toHaveLength(1)
    expect(findings[0].message).toContain('missing credential')

    const inactive = scan({ definition: definition([node('n1', 'slack_message')]) })
    expect(evaluateGovernanceRules({ ...EMPTY_GOVERNANCE_RULES, blockMissingCredentialsOnActive: true }, inactive)).toHaveLength(0)
  })
})

describe('evaluatePolicies — scope and reporting', () => {
  const scanProj1 = scan({ id: 'wf-a', name: 'A', project_id: 'proj-1', definition: definition([node('pay', 'http_request', { method: 'POST', url: 'https://api.stripe.com/v1/charges' })]) })
  const scanProj2 = scan({ id: 'wf-b', name: 'B', project_id: 'proj-2', definition: definition([node('pay2', 'http_request', { method: 'POST', url: 'https://api.stripe.com/v1/charges' })]) })

  const orgWide: GovernancePolicyInput = {
    id: 'pol-1', name: 'Money needs approval', projectId: null,
    rules: { ...EMPTY_GOVERNANCE_RULES, requireApprovalBeforeFinancial: true },
  }
  const proj1Only: GovernancePolicyInput = { ...orgWide, id: 'pol-2', name: 'Proj 1 only', projectId: 'proj-1' }

  it('org-wide policies apply to every project', () => {
    const violations = evaluatePolicies([orgWide], [scanProj1, scanProj2])
    expect(violations).toHaveLength(2)
    expect(new Set(violations.map(v => v.workflowId))).toEqual(new Set(['wf-a', 'wf-b']))
    expect(violations.every(v => v.policyId === 'pol-1')).toBe(true)
  })

  it('project-scoped policies apply only to that project', () => {
    const violations = evaluatePolicies([proj1Only], [scanProj1, scanProj2])
    expect(violations).toHaveLength(1)
    expect(violations[0].workflowId).toBe('wf-a')
    expect(violations[0].policyName).toBe('Proj 1 only')
  })

  it('carries the workflow state and the offending nodes, capped per violation', () => {
    const many = scan({
      id: 'wf-many',
      name: 'Many writes',
      project_id: 'proj-1',
      definition: definition(Array.from({ length: 15 }, (_, i) => node(`n${i}`, 'slack_message'))),
    })
    const writesPolicy: GovernancePolicyInput = {
      id: 'pol-3', name: 'Writes need approval', projectId: 'proj-1',
      rules: { ...EMPTY_GOVERNANCE_RULES, requireApprovalForExternalWrites: true },
    }
    const violations = evaluatePolicies([writesPolicy], [many])
    expect(violations).toHaveLength(1)
    expect(violations[0].nodes).toHaveLength(10)
    expect(violations[0].workflowActive).toBe(false)
  })
})

describe('duplicate clusters and portfolio overview', () => {
  const a = scan({ id: 'wf-a', name: 'A', definition: definition([node('t', 'manual_trigger'), node('n', 'slack_message')]) })
  const aCopy = scan({ id: 'wf-a2', name: 'A copy', project_id: 'proj-2', definition: definition([node('t2', 'manual_trigger'), node('n2', 'slack_message')]) })
  const b = scan({ id: 'wf-b', name: 'B', definition: definition([node('t3', 'manual_trigger'), node('n3', 'gmail_send')]) })

  it('clusters only identical shapes, largest first, deterministically regardless of scan order', () => {
    const clusters = findDuplicateClusters([b, aCopy, a])
    expect(clusters).toHaveLength(1)
    expect(clusters[0].workflowIds).toEqual(['wf-a', 'wf-a2'])
    expect(clusters[0].workflowNames).toEqual(['A', 'A copy'])
    const reordered = findDuplicateClusters([aCopy, a, b])
    expect(reordered).toEqual(clusters)
  })

  it('aggregates the overview', () => {
    const activeFinancial = scan({
      id: 'wf-c', name: 'C', project_id: 'proj-2', is_active: true, is_valid: false,
      definition: definition([node('pay', 'http_request', { method: 'POST', url: 'https://api.stripe.com/v1/charges' })]),
    })
    const clusters = findDuplicateClusters([a, aCopy, b, activeFinancial])
    const overview = buildPortfolioOverview([a, aCopy, b, activeFinancial], clusters.length)

    expect(overview.totalWorkflows).toBe(4)
    expect(overview.activeWorkflows).toBe(1)
    expect(overview.inactiveWorkflows).toBe(3)
    expect(overview.invalidWorkflows).toBe(1)
    expect(overview.unparseableDefinitions).toBe(0)
    expect(overview.byRiskTier.critical).toBe(1)
    expect(overview.byRiskTier.high).toBe(3)
    expect(overview.financialWorkflows).toBe(1)
    expect(overview.workflowsWithUnguardedWrites).toBe(4)
    expect(overview.workflowsWithMissingCredentials).toBe(3)
    expect(overview.duplicateClusterCount).toBe(1)
  })

  it('computes the duplicate count itself when not given', () => {
    expect(buildPortfolioOverview([a, aCopy, b]).duplicateClusterCount).toBe(1)
    expect(buildPortfolioOverview([]).totalWorkflows).toBe(0)
    expect(buildPortfolioOverview([], 0).duplicateClusterCount).toBe(0)
  })
})
