import { describe, expect, test } from 'bun:test'
import fs from 'node:fs'
import path from 'node:path'
import {
  GOVERNANCE_RULE_DEFS,
  RISK_TIER_VIEWS,
  describeCluster,
  describeRules,
  describeScanTouch,
  emptyGovernancePolicyForm,
  formFromPolicyRow,
  groupViolations,
  isGovernanceRuleKey,
  overviewStats,
  patchFromForm,
  payloadFromForm,
  sortPortfolioEntries,
  type GovernancePolicyForm,
  type GovernancePolicyRow,
} from '@/services/workflow-governance-view'
import { GovernanceRulesSchema, type PolicyViolation, type WorkflowRiskScan } from '@/services/workflow-governance'

const read = (file: string) => fs.readFileSync(path.join(process.cwd(), file), 'utf8')

const errorOf = (built: { error: string } | { payload: unknown }): string => {
  if (!('error' in built)) throw new Error('expected an error')
  return built.error
}

const form = (over: Partial<GovernancePolicyForm> = {}) => ({
  ...emptyGovernancePolicyForm(),
  ...over,
})

const policyRow = (over: Partial<GovernancePolicyRow> = {}): GovernancePolicyRow => ({
  id: 'policy-1',
  project_id: null,
  name: 'Payments guardrail',
  description: 'No unapproved money movement',
  rules: { requireApprovalBeforeFinancial: true },
  enabled: true,
  ...over,
})

const scan = (over: Partial<WorkflowRiskScan> = {}): WorkflowRiskScan => ({
  workflowId: 'wf-1',
  workflowName: 'Nightly sync',
  projectId: 'proj-1',
  isActive: true,
  isValid: true,
  unparseableDefinition: false,
  nodeCount: 3,
  maxRiskTier: 'medium',
  categories: ['email'],
  externalWriteCount: 0,
  externalReadCount: 1,
  dataEgressCount: 0,
  financialNodes: [],
  destructiveNodes: [],
  unguardedWrites: [],
  missingCredentials: [],
  missingConfiguration: [],
  requiresMfaStepUp: false,
  requiresExplicitConfirmation: false,
  duplicateSignature: 'manual_trigger|set_variable',
  ...over,
})

const violation = (over: Partial<PolicyViolation> = {}): PolicyViolation => ({
  rule: 'requireApprovalBeforeFinancial',
  message: '1 money-movement node(s) without a human approval step before them',
  nodes: [{ nodeId: 'n1', label: 'Stripe charge', summary: 'Moves money' }],
  policyId: 'policy-1',
  policyName: 'Payments guardrail',
  workflowId: 'wf-1',
  workflowName: 'Nightly sync',
  workflowActive: true,
  ...over,
})

// ─── Rule catalog ────────────────────────────────────────────────────────

describe('governance rule catalog', () => {
  test('labels every server rule and only server rules', () => {
    const serverKeys = Object.keys(GovernanceRulesSchema.shape)
    const viewKeys: string[] = GOVERNANCE_RULE_DEFS.map(def => def.key)
    expect([...viewKeys].sort()).toEqual([...serverKeys].sort())
    expect(new Set(viewKeys).size).toBe(viewKeys.length)
    for (const def of GOVERNANCE_RULE_DEFS) {
      expect(def.label.length).toBeGreaterThan(0)
      expect(def.description.length).toBeGreaterThan(0)
    }
  })

  test('isGovernanceRuleKey accepts exactly the server keys', () => {
    for (const key of Object.keys(GovernanceRulesSchema.shape)) expect(isGovernanceRuleKey(key)).toBe(true)
    expect(isGovernanceRuleKey('requireApprovalBeforeRefunds')).toBe(false)
    expect(isGovernanceRuleKey('')).toBe(false)
  })

  test('every risk tier has a badge view', () => {
    expect(Object.keys(RISK_TIER_VIEWS).sort()).toEqual(['critical', 'high', 'low', 'medium', 'none'])
  })
})

// ─── Policy form payload ─────────────────────────────────────────────────

describe('policy form payload', () => {
  test('an unnamed-but-ruleless form is an error with the server message, never a silently empty pack', () => {
    const built = payloadFromForm(form({ name: 'Guard' }))
    expect(built).toEqual({ error: 'Enable at least one rule — a policy pack with every rule off does nothing' })
  })

  test('name is trimmed, required and length-capped like the route schema', () => {
    expect(errorOf(payloadFromForm(form({ name: '   ' })))).toBe('Policy name is required')
    expect(errorOf(payloadFromForm(form({ name: 'x'.repeat(201) })))).toBe('Policy name must be 200 characters or fewer')
    const ok = payloadFromForm(form({ name: '  Guard  ', rules: { ...emptyGovernancePolicyForm().rules, blockDestructiveOperations: true } }))
    expect('payload' in ok && ok.payload.name).toBe('Guard')
  })

  test('description is length-capped like the route schema', () => {
    expect(errorOf(payloadFromForm(form({ name: 'Guard', description: 'x'.repeat(2001), rules: { ...emptyGovernancePolicyForm().rules, blockDestructiveOperations: true } }))))
      .toBe('Description must be 2000 characters or fewer')
  })

  test('a valid org-wide form maps empty scope to null projectId and only true rules ride', () => {
    const built = payloadFromForm(form({
      name: 'Guard',
      description: 'why',
      rules: { ...emptyGovernancePolicyForm().rules, requireApprovalBeforeFinancial: true, blockMissingCredentialsOnActive: true },
    }))
    if (!('payload' in built)) throw new Error('expected a payload')
    expect(built.payload).toEqual({
      name: 'Guard',
      description: 'why',
      projectId: null,
      rules: { requireApprovalBeforeFinancial: true, requireApprovalBeforeDestructive: false, requireApprovalForExternalWrites: false, blockDestructiveOperations: false, blockMissingCredentialsOnActive: true },
    })
  })

  test('a project scope rides as the project id', () => {
    const built = payloadFromForm(form({ name: 'Guard', scopeProjectId: 'proj-9', rules: { ...emptyGovernancePolicyForm().rules, requireApprovalForExternalWrites: true } }))
    if (!('payload' in built)) throw new Error('expected a payload')
    expect(built.payload.projectId).toBe('proj-9')
  })

  test('every payload the form accepts is accepted by the server schema, and false rules stay false', () => {
    const built = payloadFromForm(form({ name: 'Guard', scopeProjectId: 'proj-9', rules: { ...emptyGovernancePolicyForm().rules, blockDestructiveOperations: true } }))
    if (!('payload' in built)) throw new Error('expected a payload')
    const parsed = GovernanceRulesSchema.safeParse(built.payload.rules)
    expect(parsed.success).toBe(true)
    expect(Object.values(built.payload.rules).filter(Boolean).length).toBe(1)
  })

  test('patch payload keeps the same validation but targets the PATCH schema', () => {
    const bad = patchFromForm(form({ name: 'Guard' }))
    expect(bad).toEqual({ error: 'Enable at least one rule — a policy pack with every rule off does nothing' })
    const good = patchFromForm(form({ name: 'Guard', rules: { ...emptyGovernancePolicyForm().rules, requireApprovalBeforeDestructive: true } }))
    if (!('payload' in good)) throw new Error('expected a payload')
    expect(good.payload).toEqual({
      name: 'Guard',
      description: '',
      projectId: null,
      rules: { requireApprovalBeforeFinancial: false, requireApprovalBeforeDestructive: true, requireApprovalForExternalWrites: false, blockDestructiveOperations: false, blockMissingCredentialsOnActive: false },
    })
  })
})

// ─── Policy row → form ───────────────────────────────────────────────────

describe('policy row form state', () => {
  test('true server rules become checked switches; unknown or non-boolean keys are dropped', () => {
    const state = formFromPolicyRow(policyRow({ rules: { requireApprovalBeforeFinancial: true, requireApprovalBeforeRefunds: true, blockDestructiveOperations: 'yes' } }), [])
    expect(state.rules.requireApprovalBeforeFinancial).toBe(true)
    expect(state.rules.blockDestructiveOperations).toBe(false)
    expect(Object.keys(state.rules)).toEqual(Object.keys(emptyGovernancePolicyForm().rules))
  })

  test('missing description and null scope round-trip cleanly', () => {
    const state = formFromPolicyRow(policyRow({ description: null, name: 'Guard' }), [])
    expect(state.description).toBe('')
    expect(state.scopeProjectId).toBe('')
    const built = payloadFromForm(state)
    expect('payload' in built).toBe(true)
  })

  test('a scope pointing at an invisible project falls back to org-wide instead of a dead select', () => {
    const projects = [{ id: 'proj-1', name: 'Ops' }]
    expect(formFromPolicyRow(policyRow({ project_id: 'proj-1' }), projects).scopeProjectId).toBe('proj-1')
    expect(formFromPolicyRow(policyRow({ project_id: 'proj-deleted' }), projects).scopeProjectId).toBe('')
  })

  test('loading a saved pack and saving it again is stable', () => {
    const projects = [{ id: 'proj-1', name: 'Ops' }]
    const row = policyRow({ project_id: 'proj-1', rules: { requireApprovalBeforeFinancial: true, requireApprovalForExternalWrites: true } })
    const state = formFromPolicyRow(row, projects)
    const built = payloadFromForm(state)
    if (!('payload' in built)) throw new Error('expected a payload')
    expect(built.payload.projectId).toBe('proj-1')
    expect(Object.fromEntries(Object.entries(built.payload.rules).filter(([, value]) => value)))
      .toEqual({ requireApprovalBeforeFinancial: true, requireApprovalForExternalWrites: true })
  })
})

// ─── Portfolio presentation ──────────────────────────────────────────────

describe('portfolio entry presentation', () => {
  test('risk sorting puts critical first, then unguarded writes, then name — and never mutates the input', () => {
    const a = scan({ workflowId: 'wf-a', workflowName: 'Beta', maxRiskTier: 'high' })
    const b = scan({ workflowId: 'wf-b', workflowName: 'Alpha', maxRiskTier: 'critical' })
    const c = scan({ workflowId: 'wf-c', workflowName: 'Gamma', maxRiskTier: 'high', externalWriteCount: 1, unguardedWrites: [{ nodeId: 'n', label: 'Post', summary: 'writes', approvalGuarded: false }] })
    const input = [a, b, c]
    const sorted = sortPortfolioEntries(input)
    expect(sorted.map(entry => entry.workflowId)).toEqual(['wf-b', 'wf-c', 'wf-a'])
    expect(sortPortfolioEntries([a, c], 'name').map(entry => entry.workflowName)).toEqual(['Beta', 'Gamma'])
    expect(sortPortfolioEntries([a, c], 'writes').map(entry => entry.workflowId)).toEqual(['wf-c', 'wf-a'])
    expect(input.map(entry => entry.workflowId)).toEqual(['wf-a', 'wf-b', 'wf-c'])
  })

  test('name ties break by workflow id so the table is stable across scans', () => {
    const first = scan({ workflowId: 'wf-2', workflowName: 'Same' })
    const second = scan({ workflowId: 'wf-1', workflowName: 'Same' })
    expect(sortPortfolioEntries([first, second], 'name').map(entry => entry.workflowId)).toEqual(['wf-1', 'wf-2'])
  })

  test('the touch summary counts writes, reads and transfers with singular/plural', () => {
    expect(describeScanTouch(scan({ nodeCount: 1, externalWriteCount: 1, externalReadCount: 0, categories: [] }))).toBe('1 node · 1 write')
    expect(describeScanTouch(scan({ externalWriteCount: 2, externalReadCount: 3, dataEgressCount: 1 }))).toBe('3 nodes · 2 writes · 3 reads · 1 data transfer · email')
    expect(describeScanTouch(scan({ categories: ['payment', 'email'] }))).toBe('3 nodes · 1 read · payments, email')
  })
})

describe('violation grouping', () => {
  test('groups by policy then workflow, preserving first-appearance order', () => {
    const groups = groupViolations([
      violation({ policyId: 'p2', policyName: 'Second', workflowId: 'wf-2', workflowName: 'Other' }),
      violation({ policyId: 'p1', policyName: 'First', workflowId: 'wf-1', workflowName: 'Nightly sync', rule: 'blockDestructiveOperations' }),
      violation({ policyId: 'p1', policyName: 'First', workflowId: 'wf-1', workflowName: 'Nightly sync', rule: 'requireApprovalBeforeFinancial' }),
      violation({ policyId: 'p1', policyName: 'First', workflowId: 'wf-2', workflowName: 'Other' }),
    ])
    expect(groups.map(group => group.policyId)).toEqual(['p2', 'p1'])
    expect(groups[1].workflows.map(workflow => workflow.workflowId)).toEqual(['wf-1', 'wf-2'])
    expect(groups[1].workflows[0].findings.map(finding => finding.rule)).toEqual(['blockDestructiveOperations', 'requireApprovalBeforeFinancial'])
  })

  test('an empty violation list renders no groups', () => {
    expect(groupViolations([])).toEqual([])
  })
})

describe('duplicates and overview', () => {
  test('cluster description counts members and names the shared shape', () => {
    expect(describeCluster({ signature: 'manual_trigger|set_variable', workflowIds: ['a', 'b'], workflowNames: ['A', 'B'] }))
      .toBe('2 workflows do the same things outside: manual_trigger, set_variable')
    expect(describeCluster({ signature: 'a|b|c|d', workflowIds: ['a'], workflowNames: ['A'] }))
      .toBe('1 workflow does the same things outside: a, b, c')
  })

  test('describeRules reads as plain language and an empty pack admits it', () => {
    expect(describeRules(null)).toBe('no rules enabled')
    expect(describeRules({})).toBe('no rules enabled')
    expect(describeRules({ requireApprovalBeforeFinancial: true, blockDestructiveOperations: true }))
      .toBe('approval before money movement · block destructive operations')
  })

  test('overview stats surface the governance numbers in render order, with truncation last', () => {
    const overview = {
      totalWorkflows: 120, activeWorkflows: 90, inactiveWorkflows: 30, invalidWorkflows: 4, unparseableDefinitions: 1,
      byRiskTier: { none: 40, low: 30, medium: 20, high: 15, critical: 15 },
      financialWorkflows: 12, destructiveWorkflows: 5, workflowsWithMissingCredentials: 8, workflowsWithUnguardedWrites: 3, duplicateClusterCount: 2,
    }
    const stats = overviewStats(overview, { truncated: false })
    expect(stats.map(stat => stat.label)).toEqual([
      'Workflows scanned', 'Active', 'High or critical risk', 'Touch payments', 'Destructive nodes',
      'Unguarded writes', 'Missing credentials', 'Invalid definitions', 'Unparseable definitions', 'Duplicate clusters',
    ])
    expect(stats.map(stat => stat.value)).toEqual([120, 90, 30, 12, 5, 3, 8, 4, 1, 2])
    const truncated = overviewStats(overview, { truncated: true })
    expect(truncated[truncated.length - 1]).toEqual({ label: 'Scan truncated', value: 1, tone: 'danger' })
  })
})

// ─── Page wiring ─────────────────────────────────────────────────────────

describe('governance page wiring', () => {
  const page = read('src/components/governance/governance-page.tsx')

  test('is reachable from the page type, the shell and the sidebar', () => {
    expect(read('src/lib/types.ts')).toContain("'workflow-governance'")
    expect(read('src/components/layout/app-shell.tsx')).toContain("case 'workflow-governance'")
    expect(read('src/components/layout/app-shell.tsx')).toContain("import('@/components/governance/governance-page')")
    expect(read('src/components/layout/sidebar.tsx')).toContain("page: 'workflow-governance'")
  })

  test('members can read the portfolio — the sidebar does not hide it behind the admin-only gate', () => {
    const sidebar = read('src/components/layout/sidebar.tsx')
    expect(sidebar).not.toMatch(/item\.page === 'workflow-governance'/)
  })

  test('talks to the portfolio scan and the policy routes with real CRUD', () => {
    for (const call of [
      '/api/v1/workflows/portfolio${query}',
      "'/api/v1/governance/policies'",
      '/api/v1/governance/policies/${editingId}',
      'api.post(',
      'api.patch(',
      'api.delete(',
      'window.confirm(',
    ]) expect(page).toContain(call)
  })

  test('policy writes are locked for non-admins and confirmed before deletion', () => {
    expect(page).toContain('{isAdmin && (')
    expect(page).toContain('disabled={busy || !isAdmin}')
    expect(page).toContain('Delete policy pack')
  })

  test('renders the canonical scan outputs, not its own risk logic', () => {
    for (const marker of ['duplicateClusters', 'violations', 'maxRiskTier', 'unguardedWrites', 'missingCredentials', 'describeScanTouch(', 'sortPortfolioEntries(']) {
      expect(page).toContain(marker)
    }
    expect(page).not.toContain('dangerouslySetInnerHTML')
  })

  test('the page drives workflow deep-links through the canvas navigation', () => {
    expect(page).toContain('selectWorkflow(workflowId)')
    expect(page).toContain("navigate('canvas')")
  })
})
