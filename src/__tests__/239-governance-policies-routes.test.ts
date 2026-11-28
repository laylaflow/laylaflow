/**
 * Workflow portfolio governance — API route contracts.
 *
 * Source-level assertions (the repo's established convention for route
 * contracts) that the portfolio scan and the governance policy pack routes
 * follow the handler conventions: createHandlers with the auth context,
 * role gates (owner/admin for governance writes), fail-closed rate limits,
 * bounded bodies, strict zod parsing of stored and incoming rules, org/
 * project-scoped queries, the scan bound with an honest truncation flag,
 * and — the substance of the increment — one shared classification source:
 * the portfolio consumes the canonical classifier and review builder and
 * keeps no node-type list of its own.
 */

import { describe, expect, it } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const ROOT = process.cwd()

function readSource(rel: string): string {
  return readFileSync(join(ROOT, rel), 'utf8')
}

describe('GET /api/v1/workflows/portfolio', () => {
  const source = () => readSource('src/app/api/v1/workflows/portfolio/route.ts')

  it('uses the shared handler wrapper and exports only GET', () => {
    expect(source()).toContain('const handlers = createHandlers({')
    expect(source()).toContain('export const { GET } = handlers')
  })

  it('gates members and above and fails closed when rate limiting is unavailable', () => {
    expect(source()).toContain("requireOrgRole(ctx, ['owner', 'admin', 'member'])")
    expect(source()).toContain('checkRateLimit(`workflow-portfolio:${ctx.userId}`')
    expect(source()).toContain("serviceUnavailable('Portfolio governance is temporarily unavailable')")
  })

  it('checks org membership and validates the optional project filter', () => {
    expect(source()).toContain('getOrgProjectIds(ctx.orgId)')
    expect(source()).toContain("if (!projectIds.includes(projectId)) return forbidden('Project not found in your organization')")
    expect(source()).toContain("if (projectId.length > 200) return badRequest('projectId is too long')")
  })

  it('scopes every evidence query to the caller\u0027s org or the gated project ids', () => {
    expect(source()).toContain(".in('project_id', scopeProjectIds)")
    expect(source()).toContain(".eq('org_id', ctx.orgId)")
    expect(source()).toMatch(/TABLES\.workflows/)
    expect(source()).toMatch(/TABLES\.credentials/)
    expect(source()).toMatch(/TABLES\.custom_connectors/)
    expect(source()).toMatch(/TABLES\.workflow_governance_policies/)
  })

  it('bounds the scan and reports truncation honestly', () => {
    expect(source()).toContain('.limit(MAX_PORTFOLIO_WORKFLOWS + 1)')
    expect(source()).toContain('const truncated = workflowRows.length > MAX_PORTFOLIO_WORKFLOWS')
    expect(source()).toContain('truncated,')
  })

  it('derives all risk from the canonical classifier and review builder — no local node-type list', () => {
    expect(source()).toContain('scanWorkflowRisk(row')
    expect(source()).toContain("from '@/services/workflow-governance'")
    expect(source()).not.toMatch(/SIDE_EFFECT_TYPES|classifyNodeSideEffect|classifyConnectorOperation/)
    expect(source()).not.toMatch(/NODE_PROFILES|WRITE_PREFIXES/)
  })

  it('skips malformed stored rules instead of guessing, evaluates enabled packs only', () => {
    expect(source()).toContain('parseGovernanceRules(row.rules)')
    expect(source()).toContain('skippedPolicies += 1')
    expect(source()).toContain("parsedPolicies.filter(policy => policy.enabled)")
  })

  it('analyzes only — never executes or persists anything', () => {
    expect(source()).not.toMatch(/execution-engine|startExecution|enqueueExecution/)
    expect(source()).not.toMatch(/\.insert\(|\.update\(|\.delete\(/)
  })
})

describe('POST/GET /api/v1/governance/policies', () => {
  const source = () => readSource('src/app/api/v1/governance/policies/route.ts')

  it('uses the shared handler wrapper and exports GET and POST', () => {
    expect(source()).toContain('const handlers = createHandlers({')
    expect(source()).toContain('export const { GET, POST } = handlers')
  })

  it('opens reads to members, restricts writes to owner/admin', () => {
    expect(source()).toContain("requireOrgRole(ctx, ['owner', 'admin', 'member'])")
    expect(source()).toContain("requireOrgRole(ctx, ['owner', 'admin'])")
  })

  it('rate limits policy writes per user, fail-closed', () => {
    expect(source()).toContain('checkRateLimit(`governance-policy-write:${ctx.userId}`')
    expect(source()).toContain("serviceUnavailable('Policy management is temporarily unavailable')")
  })

  it('bounds the request body and parses the untrusted payload with the strict rules schema', () => {
    expect(source()).toContain('readBoundedRequestJson(req, POLICY_BODY_LIMIT)')
    expect(source()).toContain('CreatePolicySchema.safeParse(body)')
    expect(source()).toContain('GovernanceRulesSchema')
    expect(source()).toContain('hasAtLeastOneRule')
    expect(source()).toContain('.strict()')
  })

  it('validates project scope membership before binding a pack to a project', () => {
    expect(source()).toContain('const projectIds = await getOrgProjectIds(ctx.orgId)')
    expect(source()).toContain("if (!projectIds.includes(projectId)) return forbidden('Project not found in your organization')")
    expect(source()).toContain('project_id: resolvedProjectId')
  })

  it('inserts org-scoped rows with an attributable creator and maps unique-name conflicts to 400', () => {
    expect(source()).toContain('org_id: ctx.orgId')
    expect(source()).toContain('created_by: ctx.userId')
    expect(source()).toContain("error.code === '23505'")
    expect(source()).toContain('A policy with this name already exists at this scope')
  })
})

describe('PATCH/DELETE /api/v1/governance/policies/{id}', () => {
  const source = () => readSource('src/app/api/v1/governance/policies/[id]/route.ts')

  it('uses the shared handler wrapper and exports PATCH and DELETE', () => {
    expect(source()).toContain('const handlers = createHandlers({')
    expect(source()).toContain('export const { PATCH, DELETE } = handlers')
  })

  it('restricts mutations to owner/admin and gates the row by org', () => {
    expect(source()).toContain("requireOrgRole(ctx, ['owner', 'admin'])")
    expect(source()).toContain('verifyOrgAccess(TABLES.workflow_governance_policies, id, ctx.orgId)')
    expect(source()).toContain("notFound('Policy not found')")
  })

  it('bounds the body, parses strictly, and rejects empty patches', () => {
    expect(source()).toContain('readBoundedRequestJson(req, POLICY_BODY_LIMIT)')
    expect(source()).toContain('UpdatePolicySchema.safeParse(body)')
    expect(source()).toContain('.strict()')
    expect(source()).toContain("badRequest('Nothing to update')")
  })

  it('re-pins org_id on every follow-up write and maps unique-name conflicts to 400', () => {
    expect(source()).toContain(".eq('id', id)")
    expect(source()).toContain(".eq('org_id', ctx.orgId)")
    expect(source()).toContain("error.code === '23505'")
  })

  it('supports scope moves: null rebinds to org-wide, a project id rebinds after a membership check', () => {
    expect(source()).toContain('update.project_id = null')
    expect(source()).toContain('update.project_id = patch.projectId')
  })
})

describe('single-source and persistence wiring', () => {
  it('the governance service imports no execution machinery and no database client', () => {
    const source = readSource('src/services/workflow-governance.ts')
    expect(source).not.toMatch(/@\/lib\/db|supabaseAdmin|execution-engine/)
    expect(source).toContain("from '@/services/workflow-side-effects'")
    expect(source).toContain("from '@/services/ai/draft-review'")
    expect(source).toContain('classifyNodeSideEffect')
    expect(source).toContain('buildDraftReview')
    expect(source).not.toMatch(/NODE_PROFILES\s*[:=]|WRITE_PREFIXES\s*[:=]/)
  })

  it('the policy table is registered in the TABLES map and the org-scoped access gate', () => {
    expect(readSource('src/lib/db.ts')).toContain("workflow_governance_policies: 'workflow_governance_policies'")
    const apiHandler = readSource('src/lib/api-handler.ts')
    expect(apiHandler).toContain("[TABLES.workflow_governance_policies]: 'id, org_id, project_id, name, description, rules, enabled, created_by, created_at, updated_at'")
    expect(apiHandler).toContain('TABLES.workflow_governance_policies,')
  })

  it('the migration creates the table with tenancy, RLS, uniqueness and the updated_at trigger', () => {
    const migration = readSource('supabase/migrations/0142_workflow_governance_policies.sql')
    expect(migration).toContain('create table if not exists workflow_governance_policies (')
    expect(migration).toContain('org_id text not null references organizations(id) on delete cascade')
    expect(migration).toContain('project_id text references projects(id) on delete cascade')
    expect(migration).toContain('alter table workflow_governance_policies enable row level security')
    expect(migration).toContain('is_org_member(org_id)')
    expect(migration).toContain('create unique index if not exists idx_wgp_org_scope_name')
    expect(migration).toContain('execute function public.set_updated_at()')
  })

  it('rule evaluation is exhaustive over the closed rule set', () => {
    const source = readSource('src/services/workflow-governance.ts')
    for (const rule of [
      'requireApprovalBeforeFinancial',
      'requireApprovalBeforeDestructive',
      'requireApprovalForExternalWrites',
      'blockDestructiveOperations',
      'blockMissingCredentialsOnActive',
    ]) {
      expect(source).toContain(`rules.${rule}`)
    }
  })
})
