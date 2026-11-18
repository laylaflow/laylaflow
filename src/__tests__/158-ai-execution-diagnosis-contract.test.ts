import { describe, expect, test } from 'bun:test'
import fs from 'node:fs'
import path from 'node:path'

const root = process.cwd()

describe('production execution diagnosis contract', () => {
  test('diagnosis output is bounded and references only nodes in the saved workflow', () => {
    const route = fs.readFileSync(path.join(root, 'src/app/api/v1/ai/executions/debug/route.ts'), 'utf8')
    expect(route).toContain('function boundedString(value: unknown, maxLength: number)')
    expect(route).toContain('knownNodeIds.has(candidate)')
    expect(route).toContain('value.findings.length > 12')
    expect(route).toContain('value.suggestedFixes.length > 8')
    expect(route).toContain('item.requiresHumanReview !== true')
    expect(route).toContain('item.steps.length > 6')
    expect(route).toContain('parseDiagnosis(completion.content, knownNodeIds)')
    expect(route).toContain('redactSensitive')
    expect(route).toContain('verifyOrgAccess(TABLES.executions, executionId, ctx.orgId)')
  })

  test('execution UI exposes retry assessment as advisory and lets operators focus referenced nodes', () => {
    const ui = fs.readFileSync(path.join(root, 'src/components/executions/execution-detail-page.tsx'), 'utf8')
    expect(ui).toContain('Retry assessment:')
    expect(ui).toContain('runtime side-effect, reconciliation and retry guards remain authoritative')
    expect(ui).toContain('Focus {nodeId} in timeline')
    expect(ui).toContain('Human review required. No automatic workflow edits or retries are performed.')
  })
  test('diagnoses persist immutable incidents and only construct bounded retry-reduction diffs', () => {
    const route = fs.readFileSync(path.join(root, 'src/app/api/v1/ai/executions/debug/route.ts'), 'utf8')
    expect(route).toContain('create_execution_ai_incident')
    expect(route).toContain('p_proposal_diff: proposalDiff')
    expect(route).not.toContain('p_proposed_definition')
    expect(route).toContain('failedNodeIds.has(nodeId)')
    expect(route).toContain('nextRetries >= currentRetries')
    expect(route).toContain("path: 'data.maxRetries'")
    expect(route).toContain('WorkflowDefinitionSchema.safeParse')
    expect(route).toContain('validateWorkflowDAG')
    expect(route).toContain('evidenceSha256')
  })

  test('incident APIs enforce tenant access, reviewer roles, proposal integrity and version fencing', () => {
    const list = fs.readFileSync(path.join(root, 'src/app/api/v1/ai/executions/incidents/route.ts'), 'utf8')
    const review = fs.readFileSync(path.join(root, 'src/app/api/v1/ai/executions/incidents/[id]/route.ts'), 'utf8')
    const apply = fs.readFileSync(path.join(root, 'src/app/api/v1/ai/executions/incidents/[id]/apply/route.ts'), 'utf8')
    const migration = fs.readFileSync(path.join(root, 'supabase/migrations/0117_execution_ai_incidents.sql'), 'utf8')
    expect(list).toContain('verifyOrgAccess(TABLES.executions, executionId, ctx.orgId)')
    expect(list).toContain('redactSensitive')
    expect(list).not.toContain('proposed_definition')
    expect(review).toContain("requireOrgRole(ctx, ['owner', 'admin'])")
    expect(review).toContain('p_expected_proposal_sha256')
    expect(apply).toContain('WorkflowDefinitionSchema.safeParse')
    expect(apply).toContain('validateWorkflowDAG')
    expect(apply).toContain('apply_execution_ai_incident_repair')
    expect(migration).toContain('for update')
    expect(migration).toContain('base_workflow_sha256')
    expect(migration).toContain('different_reviewer_required')
    expect(migration).toContain('prevent_execution_ai_incident_evidence_mutation')
    expect(migration).toContain('proposal_base_mismatch')
    expect(migration).not.toContain('proposed_definition')
    expect(migration).toContain('revoke all on public.execution_ai_incidents, public.execution_ai_incident_events from public, anon, authenticated')
    expect(apply).toContain('proposal_diff')
    expect(apply).toContain('structuredClone(workflow.definition')
  })

  test('execution workspace loads durable incident history and supports review then explicit apply', () => {
    const ui = fs.readFileSync(path.join(root, 'src/components/executions/execution-detail-page.tsx'), 'utf8')
    expect(ui).toContain('/api/v1/ai/executions/incidents?executionId=')
    expect(ui).toContain('encodeURIComponent(incident.id)')
    expect(ui).toContain('Approve proposal')
    expect(ui).toContain('Apply approved repair')
    expect(ui).toContain('Existing executions keep their saved workflow snapshot')
    expect(ui).toContain('Incident history and repair approvals')
  })

  test('AI Operations dashboard is mounted and consumes the tenant-scoped incident feed', () => {
    const page = fs.readFileSync(path.join(root, 'src/components/ai-ops/ai-operations-page.tsx'), 'utf8')
    const sidebar = fs.readFileSync(path.join(root, 'src/components/layout/sidebar.tsx'), 'utf8')
    const shell = fs.readFileSync(path.join(root, 'src/components/layout/app-shell.tsx'), 'utf8')
    const types = fs.readFileSync(path.join(root, 'src/lib/types.ts'), 'utf8')
    expect(page).toContain("api.get<Incident[]>('/api/v1/ai/executions/incidents')")
    expect(page).toContain("navigate('execution-detail')")
    expect(page).toContain('Needs review')
    expect(sidebar).toContain("page: 'ai-operations'")
    expect(shell).toContain("case 'ai-operations': return <AiOperationsPage />")
    expect(types).toContain("| 'ai-operations'")
  })

  test('database lifecycle regression is wired into both disposable SQL runners', () => {
    const ci = fs.readFileSync(path.join(root, '.github/workflows/ci.yml'), 'utf8')
    const runner = fs.readFileSync(path.join(root, 'scripts/test-disposable-db.mjs'), 'utf8')
    const sql = fs.readFileSync(path.join(root, 'supabase/tests/0107_execution_ai_incidents.sql'), 'utf8')
    expect(ci).toContain('supabase/tests/0107_execution_ai_incidents.sql')
    expect(runner).toContain('supabase/tests/0107_execution_ai_incidents.sql')
    expect(sql).toContain('workflow_changed')
    expect(sql).toContain('already_applied')
    expect(sql).toContain('self_approved')
  })

})
