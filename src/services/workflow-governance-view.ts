import type { PortfolioOverview, PolicyViolation, WorkflowRiskScan, GovernanceRuleKey, GovernanceRules } from '@/services/workflow-governance'
import type { SideEffectCategory, SideEffectRiskTier } from '@/services/workflow-side-effects'

/**
 * Pure view helpers for the workflow governance dashboard. Everything the
 * governance page renders or submits passes through here so the presentation
 * rules can be unit tested without mounting React. The server re-validates
 * every payload; nothing here weakens a server rule — the helpers mirror the
 * governance policy routes' zod schemas (name length, description length,
 * at-least-one-rule) so the user sees the same message the server would send.
 */

// ─── Risk tiers ──────────────────────────────────────────────────────────

export interface RiskTierView {
  label: string
  className: string
}

/** Badge presentation per canonical risk tier. Keys mirror SideEffectRiskTier. */
export const RISK_TIER_VIEWS: Record<SideEffectRiskTier, RiskTierView> = {
  none: { label: 'No side effects', className: 'bg-slate-100 text-slate-600' },
  low: { label: 'Low', className: 'bg-sky-100 text-sky-700' },
  medium: { label: 'Medium', className: 'bg-amber-100 text-amber-700' },
  high: { label: 'High', className: 'bg-orange-100 text-orange-700' },
  critical: { label: 'Critical', className: 'bg-red-100 text-red-700' },
}

const RISK_ORDER: Record<SideEffectRiskTier, number> = { none: 0, low: 1, medium: 2, high: 3, critical: 4 }

export function isRiskTier(value: string): value is SideEffectRiskTier {
  return value in RISK_ORDER
}

export type PortfolioSortKey = 'risk' | 'name' | 'writes'

/**
 * Stable entry ordering. 'risk' (the default) puts the dangerous portfolio
 * first: highest risk tier, then most unguarded writes, then name — so the
 * same scan always renders the same table regardless of row fetch order.
 */
export function sortPortfolioEntries(entries: WorkflowRiskScan[], key: PortfolioSortKey = 'risk'): WorkflowRiskScan[] {
  const byName = (a: WorkflowRiskScan, b: WorkflowRiskScan) =>
    a.workflowName.localeCompare(b.workflowName) || a.workflowId.localeCompare(b.workflowId)
  return [...entries].sort((a, b) => {
    if (key === 'name') return byName(a, b)
    if (key === 'writes') {
      const writes = b.externalWriteCount - a.externalWriteCount
      if (writes !== 0) return writes
      return byName(a, b)
    }
    const risk = RISK_ORDER[b.maxRiskTier] - RISK_ORDER[a.maxRiskTier]
    if (risk !== 0) return risk
    const unguarded = b.unguardedWrites.length - a.unguardedWrites.length
    if (unguarded !== 0) return unguarded
    return byName(a, b)
  })
}

// ─── Plain-language summaries ────────────────────────────────────────────

const CATEGORY_LABELS: Record<SideEffectCategory, string> = {
  message: 'messaging',
  email: 'email',
  payment: 'payments',
  provider_write: 'provider writes',
  destructive: 'deletions',
  external_http: 'external HTTP',
  ai_processing: 'AI processing',
  webhook_publish: 'webhook publishing',
}

export function categoryLabel(category: SideEffectCategory): string {
  return CATEGORY_LABELS[category] ?? category
}

/** One readable line describing what a workflow does to the outside world. */
export function describeScanTouch(scan: WorkflowRiskScan): string {
  const parts: string[] = [`${scan.nodeCount} node${scan.nodeCount === 1 ? '' : 's'}`]
  if (scan.externalWriteCount > 0) parts.push(`${scan.externalWriteCount} write${scan.externalWriteCount === 1 ? '' : 's'}`)
  if (scan.externalReadCount > 0) parts.push(`${scan.externalReadCount} read${scan.externalReadCount === 1 ? '' : 's'}`)
  if (scan.dataEgressCount > 0) parts.push(`${scan.dataEgressCount} data transfer${scan.dataEgressCount === 1 ? '' : 's'}`)
  if (scan.categories.length > 0) parts.push(scan.categories.map(categoryLabel).join(', '))
  return parts.join(' · ')
}

// ─── Governance rules ────────────────────────────────────────────────────

export interface GovernanceRuleDef {
  key: GovernanceRuleKey
  label: string
  description: string
}

/**
 * The five closed portfolio rules, in the order the form presents them.
 * A test keeps this key set equal to the server's GovernanceRulesSchema keys,
 * so a rule added server-side cannot ship without a label here (and vice
 * versa — an unknown key here would render a checkbox the server rejects).
 */
export const GOVERNANCE_RULE_DEFS: GovernanceRuleDef[] = [
  {
    key: 'requireApprovalBeforeFinancial',
    label: 'Approval before money movement',
    description: 'Every payment, refund or payout node must sit behind a human approval step.',
  },
  {
    key: 'requireApprovalBeforeDestructive',
    label: 'Approval before destructive actions',
    description: 'Every provider deletion or HTTP DELETE must sit behind a human approval step.',
  },
  {
    key: 'requireApprovalForExternalWrites',
    label: 'Approval for external writes',
    description: 'Every approval-requiring write without a human approval step upstream is a violation.',
  },
  {
    key: 'blockDestructiveOperations',
    label: 'Block destructive operations',
    description: 'Destructive nodes are forbidden outright — not even behind an approval step.',
  },
  {
    key: 'blockMissingCredentialsOnActive',
    label: 'No missing credentials on active workflows',
    description: 'An active workflow with a credential gap is a runtime failure waiting — flag it.',
  },
]

export function isGovernanceRuleKey(key: string): key is GovernanceRuleKey {
  return GOVERNANCE_RULE_DEFS.some(def => def.key === key)
}

/** Plain-language rule summary for a policy row, e.g. "approval before money movement · blocks deletions". */
export function describeRules(rules: Partial<GovernanceRules> | null | undefined): string {
  const enabled = GOVERNANCE_RULE_DEFS.filter(def => rules?.[def.key] === true)
  if (enabled.length === 0) return 'no rules enabled'
  return enabled.map(def => def.label.toLowerCase()).join(' · ')
}

// ─── Policy form ─────────────────────────────────────────────────────────

export interface GovernancePolicyForm {
  name: string
  description: string
  /** '' = org-wide scope; otherwise the project id the pack is bound to. */
  scopeProjectId: string
  rules: GovernanceRules
}

export interface GovernancePolicyRow {
  id: string
  project_id: string | null
  name: string
  description: string | null
  rules: unknown
  enabled: boolean
  created_at?: string
  updated_at?: string
}

export function emptyGovernancePolicyForm(): GovernancePolicyForm {
  return { name: '', description: '', scopeProjectId: '', rules: { requireApprovalBeforeFinancial: false, requireApprovalBeforeDestructive: false, requireApprovalForExternalWrites: false, blockDestructiveOperations: false, blockMissingCredentialsOnActive: false } }
}

/**
 * Stored policy row → form state. Rules come from the server as a strict
 * parsed object; unknown or non-boolean keys are dropped rather than trusted,
 * and missing keys default to off — the form can never render a checkbox the
 * server would reject on save.
 */
export function formFromPolicyRow(row: GovernancePolicyRow, projects: Array<{ id: string; name: string }>): GovernancePolicyForm {
  const rules = { ...emptyGovernancePolicyForm().rules }
  if (row.rules && typeof row.rules === 'object') {
    for (const def of GOVERNANCE_RULE_DEFS) {
      if ((row.rules as Record<string, unknown>)[def.key] === true) rules[def.key] = true
    }
  }
  // A scope pointing at a project the user cannot see (deleted, or from
  // another org through a bug) falls back to org-wide instead of a dead select.
  const scopeProjectId = row.project_id && projects.some(project => project.id === row.project_id) ? row.project_id : ''
  return {
    name: row.name ?? '',
    description: row.description ?? '',
    scopeProjectId,
    rules,
  }
}

export interface GovernancePolicyPayload {
  name: string
  description: string
  projectId: string | null
  rules: GovernanceRules
}

/**
 * Form → POST /api/v1/governance/policies payload. Mirrors the route's zod
 * schema: trimmed non-empty name ≤ 200 chars, description ≤ 2000 chars, and
 * at least one rule enabled ("a policy pack with every rule off does
 * nothing"). Returns the same user-facing message the server would send.
 */
export function payloadFromForm(form: GovernancePolicyForm): { error: string } | { payload: GovernancePolicyPayload } {
  const name = form.name.trim()
  if (!name) return { error: 'Policy name is required' }
  if (name.length > 200) return { error: 'Policy name must be 200 characters or fewer' }
  const description = form.description.trim()
  if (description.length > 2000) return { error: 'Description must be 2000 characters or fewer' }
  const rules = { ...emptyGovernancePolicyForm().rules }
  for (const def of GOVERNANCE_RULE_DEFS) {
    if (form.rules[def.key] === true) rules[def.key] = true
  }
  if (!Object.values(rules).some(Boolean)) {
    return { error: 'Enable at least one rule — a policy pack with every rule off does nothing' }
  }
  return {
    payload: {
      name,
      description,
      projectId: form.scopeProjectId || null,
      rules,
    },
  }
}

/** Rules → PATCH payload (partial by construction: only touched fields). */
export function patchFromForm(form: GovernancePolicyForm): { error: string } | { payload: Partial<GovernancePolicyPayload> } {
  const built = payloadFromForm(form)
  if ('error' in built) return built
  return { payload: { name: built.payload.name, description: built.payload.description, projectId: built.payload.projectId, rules: built.payload.rules } }
}

// ─── Violation grouping ──────────────────────────────────────────────────

export interface ViolationWorkflowGroup {
  workflowId: string
  workflowName: string
  workflowActive: boolean
  findings: PolicyViolation[]
}

export interface ViolationPolicyGroup {
  policyId: string
  policyName: string
  workflows: ViolationWorkflowGroup[]
}

/**
 * Group flat violations for rendering: policy pack → workflow → findings.
 * Input order is preserved inside each group (the scan's own ordering), and
 * groups keep first-appearance order, so the report is deterministic for a
 * given scan response without re-sorting away from the server's intent.
 */
export function groupViolations(violations: PolicyViolation[]): ViolationPolicyGroup[] {
  const byPolicy = new Map<string, ViolationPolicyGroup>()
  for (const violation of violations) {
    let policyGroup = byPolicy.get(violation.policyId)
    if (!policyGroup) {
      policyGroup = { policyId: violation.policyId, policyName: violation.policyName, workflows: [] }
      byPolicy.set(violation.policyId, policyGroup)
    }
    let workflowGroup = policyGroup.workflows.find(group => group.workflowId === violation.workflowId)
    if (!workflowGroup) {
      workflowGroup = { workflowId: violation.workflowId, workflowName: violation.workflowName, workflowActive: violation.workflowActive, findings: [] }
      policyGroup.workflows.push(workflowGroup)
    }
    workflowGroup.findings.push(violation)
  }
  return [...byPolicy.values()]
}

// ─── Duplicate clusters ──────────────────────────────────────────────────

/** Human label for a cluster: member count plus the first, shortest signature segment. */
export function describeCluster(cluster: { signature: string; workflowIds: string[]; workflowNames: string[] }): string {
  const count = cluster.workflowIds.length
  const shape = cluster.signature
    .split('|')
    .filter(Boolean)
    .slice(0, 3)
    .join(', ')
  const subject = `${count} workflow${count === 1 ? '' : 's'} ${count === 1 ? 'does' : 'do'} the same things outside`
  return `${subject}: ${shape || cluster.signature}`
}

// ─── Overview formatting ─────────────────────────────────────────────────

export interface OverviewStat {
  label: string
  value: number
  tone: 'neutral' | 'warning' | 'danger'
}

/** The headline numbers, in render order. Danger numbers get red, warning amber. */
export function overviewStats(overview: PortfolioOverview, meta: { truncated: boolean }): OverviewStat[] {
  return [
    { label: 'Workflows scanned', value: overview.totalWorkflows, tone: 'neutral' },
    { label: 'Active', value: overview.activeWorkflows, tone: 'neutral' },
    { label: 'High or critical risk', value: overview.byRiskTier.high + overview.byRiskTier.critical, tone: 'danger' },
    { label: 'Touch payments', value: overview.financialWorkflows, tone: 'warning' },
    { label: 'Destructive nodes', value: overview.destructiveWorkflows, tone: 'warning' },
    { label: 'Unguarded writes', value: overview.workflowsWithUnguardedWrites, tone: 'danger' },
    { label: 'Missing credentials', value: overview.workflowsWithMissingCredentials, tone: 'warning' },
    { label: 'Invalid definitions', value: overview.invalidWorkflows, tone: 'warning' },
    { label: 'Unparseable definitions', value: overview.unparseableDefinitions, tone: 'danger' },
    { label: 'Duplicate clusters', value: overview.duplicateClusterCount, tone: 'warning' },
    ...(meta.truncated ? [{ label: 'Scan truncated', value: 1, tone: 'danger' as const }] : []),
  ]
}
