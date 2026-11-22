/**
 * Run evaluation route contracts — GET /api/v1/executions/[id]/eval.
 *
 * Source-level assertions (the repo's established convention for route
 * contracts) covering: the shared handler wrapper with GET only, role
 * gating at member and above, the fail-closed rate limit, org scoping
 * through verifyOrgAccess, the org-scoped + run-id-prefix ledger read, the
 * decode-then-redact read discipline for sealed node rows, the executed
 * definition snapshot as the judged definition with an honest fallback,
 * and one shared classification source — the route consumes the pure eval
 * service and echoes no raw node output.
 */

import { describe, expect, it } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const ROOT = process.cwd()

function readSource(rel: string): string {
  return readFileSync(join(ROOT, rel), 'utf8')
}

describe('GET /api/v1/executions/[id]/eval', () => {
  const source = () => readSource('src/app/api/v1/executions/[id]/eval/route.ts')

  it('uses the shared handler wrapper and exports only GET', () => {
    expect(source()).toContain('const handlers = createHandlers({')
    expect(source()).toContain('export const { GET } = handlers')
    expect(source()).not.toContain('export const { POST }')
    expect(source()).not.toContain('export const { PATCH }')
    expect(source()).not.toContain('export const { DELETE }')
  })

  it('gates members and above and fails closed when rate limiting is unavailable', () => {
    expect(source()).toContain("requireOrgRole(ctx, ['owner', 'admin', 'member'])")
    expect(source()).toContain('checkRateLimit(`execution-eval:${ctx.userId}`')
    expect(source()).toContain("serviceUnavailable('Run evaluation is temporarily unavailable')")
  })

  it('scopes the execution through verifyOrgAccess and 404s honestly', () => {
    expect(source()).toContain('verifyOrgAccess(TABLES.executions, params.id, ctx.orgId)')
    expect(source()).toContain("return notFound('Execution not found')")
  })

  it('reads the AI cost ledger org-scoped and only for this execution\u2019s run id prefix', () => {
    expect(source()).toContain(".from('ai_budget_reservations')")
    expect(source()).toContain(".eq('org_id', ctx.orgId)")
    expect(source()).toContain('.like(\'run_id\', `${params.id}:%`)')
  })

  it('decodes sealed node rows before redaction and redacts both error and output', () => {
    expect(source()).toContain("decodeSensitiveField('node_executions', 'error', row.error)")
    expect(source()).toContain("decodeSensitiveField('node_executions', 'output', row.output)")
    expect(source()).toMatch(/redactSensitive\(decodeSensitiveField\('node_executions', 'error'/)
    expect(source()).toMatch(/redactSensitive\(decodeSensitiveField\('node_executions', 'output'/)
    expect(source()).toMatch(/redactSensitive\(decodeSensitiveField\('executions', 'error'/)
  })

  it('judges the executed snapshot first and falls back honestly to the current definition', () => {
    expect(source()).toContain('WorkflowDefinitionSchema.safeParse(snapshot)')
    expect(source()).toContain("definitionSource = 'execution_snapshot'")
    expect(source()).toContain("definitionSource = 'current_definition'")
    expect(source()).toContain("let definitionSource: 'execution_snapshot' | 'current_definition' | 'unavailable' = 'unavailable'")
    expect(source()).toContain('verifyOrgAccess(TABLES.workflows, String(execution.workflow_id), ctx.orgId)')
  })

  it('returns only the eval service report — no raw node rows, outputs or ledger rows', () => {
    expect(source()).toMatch(/return ok\(\s*evaluateWorkflowRun\(/)
    expect(source()).not.toMatch(/return ok\(\{\s*nodes:\s*nodeRows/)
    expect(source()).not.toContain('ok({ nodeRows')
    expect(source()).not.toContain('...row.output')
    expect(source()).not.toContain('...row.error')
  })

  it('wires the pure eval service and nothing else decides risk or cost', () => {
    const code = source().split('\n').filter(line => {
      const trimmed = line.trim()
      return !trimmed.startsWith('*') && !trimmed.startsWith('/*') && !trimmed.startsWith('//')
    }).join('\n')
    expect(code).toContain("from '@/services/workflow-run-eval'")
    expect(code).toContain('evaluateWorkflowRun(')
    expect(code).not.toContain('classifyNodeSideEffect')
    expect(code).not.toContain('estimateAiCostMicrousd')
  })

  it('caps nothing silently — the route forwards every node row it loaded', () => {
    expect(source()).toContain('nodeExecutions: nodeRows')
    expect(source()).toContain('aiCostRows: costRows')
  })
})

describe('the eval service stays pure and honest at its seams', () => {
  const service = () => readSource('src/services/workflow-run-eval.ts')

  it('imports the canonical classifier and approval check — no node-type list of its own', () => {
    expect(service()).toContain("from './workflow-side-effects'")
    expect(service()).toContain('classifyNodeSideEffect')
    expect(service()).toContain('isApprovalGuarded')
    expect(service()).not.toMatch(/riskTier:\s*'(critical|high)'/)
  })

  it('never re-prices: cost numbers only ever come from ledger rows', () => {
    expect(service()).not.toContain('estimateAiCostMicrousd')
    expect(service()).not.toContain('AI_PRICING_CATALOG_VERSION')
    expect(service()).toMatch(/estimatedCostMicrousd: pricedTotal/)
  })

  it('has no DB, HTTP or env access', () => {
    expect(service()).not.toContain('supabase')
    expect(service()).not.toContain('fetch(')
    expect(service()).not.toContain('process.env')
  })

  it('skips checks it cannot support instead of passing them', () => {
    expect(service()).toContain('pass: null')
    expect(service()).toContain('Not evaluable')
  })
})

describe('the run eval card renders the canonical report only', () => {
  const card = () => readSource('src/components/executions/run-eval-card.tsx')

  it('is strictly additive and mounts on the execution detail page behind a finished-run guard', () => {
    const page = readSource('src/components/executions/execution-detail-page.tsx')
    expect(page).toContain("import { RunEvalCard } from '@/components/executions/run-eval-card'")
    expect(page).toContain('{!isRunning && selectedExecutionId && <RunEvalCard executionId={selectedExecutionId} />}')
  })

  it('fetches the eval route and renders verdict, checks and cost attribution', () => {
    expect(card()).toContain('/api/v1/executions/${encodeURIComponent(executionId)}/eval')
    expect(card()).toContain('Highest risk touched')
    expect(card()).toContain('AI cost attribution for this run')
    expect(card()).toContain('Unpriced models stay NULL, never guessed')
  })

  it('decides nothing about risk itself', () => {
    expect(card()).not.toContain('classifyNodeSideEffect')
    expect(card()).not.toContain('isApprovalGuarded')
  })
})
