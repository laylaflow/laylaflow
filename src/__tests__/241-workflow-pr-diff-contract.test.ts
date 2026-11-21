/**
 * Workflow PR diff — Gap #3 item 2: "Workflow Diff & PR Reviews — Build
 * visual diffing directly into your Git sync flow so teams can review
 * node parameter changes before promoting workflows to production."
 *
 * Source-level contract tests for the new service, the git-sync
 * integration, and the two new API routes. Pure-function unit tests
 * for the diff service live in 242-workflow-pr-diff-unit.test.ts.
 */

import { describe, expect, it } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const ROOT = process.cwd()

function readSource(rel: string): string {
  return readFileSync(join(ROOT, rel), 'utf8')
}

describe('workflow-pr-diff service — source contract', () => {
  const source = () => readSource('src/services/workflow-pr-diff.ts')

  it('exports the pure diff function and the serialization helper', () => {
    const src = source()
    expect(src).toContain('export function computeWorkflowPrDiff')
    expect(src).toContain('export function serializePrDiffForGitSyncRun')
    expect(src).toContain('export function redactParameterValue')
    expect(src).toContain('export function computeNodeParameterDeltas')
  })

  it('exports the structured result interfaces', () => {
    const src = source()
    expect(src).toContain('export interface WorkflowPrDiff')
    expect(src).toContain('export interface NodeRiskDelta')
    expect(src).toContain('export interface NodeParameterDelta')
    expect(src).toContain('export interface PublishRequirementDelta')
    expect(src).toContain('export interface CredentialGapDelta')
    expect(src).toContain('export interface AiCostDelta')
  })

  it('reuses the canvas-level computeWorkflowDiff for the visual diff', () => {
    expect(source()).toContain("import { computeWorkflowDiff, type WorkflowDiff } from '@/lib/workflow-diff'")
  })

  it('uses classifyNodeSideEffect for the risk deltas', () => {
    expect(source()).toContain("import { classifyNodeSideEffect, type NodeSideEffect, type MinimalWorkflowNode } from '@/services/workflow-side-effects'")
  })

  it('uses analyzeCredentialGaps + buildDraftReview for publish-requirement and credential-gap deltas', () => {
    expect(source()).toContain("import { analyzeCredentialGaps, buildDraftReview, emptyDraftReviewData, type DraftReview, type DraftReviewData } from '@/services/ai/draft-review'")
  })

  it('redacts the same secret patterns the generator route strips (sk-*, ghp_*, xox-*, AIza*, PEM keys)', () => {
    const src = source()
    expect(src).toContain('sk-[A-Za-z0-9_-]{20,}')
    expect(src).toContain('gh[pousr]_[A-Za-z0-9]{20,}')
    expect(src).toContain('xox[baprs]-[A-Za-z0-9-]{15,}')
    expect(src).toContain('AIza[0-9A-Za-z_-]{30,}')
    expect(src).toContain('-----BEGIN [A-Z]+ PRIVATE KEY-----')
    expect(src).toContain("serialized.replace(SECRET_VALUE, '[REDACTED]')")
  })

  it('hides cosmetic fields (label, note) from parameter deltas', () => {
    expect(source()).toContain("DIFF_HIDDEN_FIELDS = new Set(['label', 'note']")
  })

  it('tracks AI cost across the three AI node types (ai_agent, openai_completion, rag_query)', () => {
    const src = source()
    expect(src).toContain("AI_NODE_TYPES = new Set(['ai_agent', 'openai_completion', 'rag_query'])")
  })

  it('builds a one-line human summary for the PR review UI header', () => {
    const src = source()
    // The summary is built from conditional parts.push calls.
    expect(src).toContain('parts.push(`${visual.summary.added} node(s) added`)')
    expect(src).toContain("parts.push('approval gate(s) added')")
    expect(src).toContain("parts.push('money-movement node(s) added')")
    expect(src).toContain("parts.push('destructive node(s) added')")
    expect(src).toContain("parts.push('new publish requirements')")
    expect(src).toContain('parts.push(`${newGapNodeIds.length} new credential gap(s)`)')
    expect(src).toContain('parts.push(`${modelChangedNodeIds.length} AI model swap(s)`)')
    expect(src).toContain("const summary = parts.length ? parts.join(', ') : 'no reviewable changes'")
  })

  it('serializePrDiffForGitSyncRun strips the visual diff and keeps the production-side metadata', () => {
    const src = source()
    expect(src).toContain('visualSummary: diff.visual.summary')
    expect(src).toContain('summary: diff.summary')
    expect(src).toContain('riskDeltas: diff.riskDeltas')
    expect(src).toContain('parameterDeltas: diff.parameterDeltas')
    // The visual diff is NOT serialized to the run row — the reviewer
    // re-computes it client-side from the workflow definition.
    expect(src).not.toMatch(/serializePrDiffForGitSyncRun[\s\S]*visual: diff\.visual\b/)
  })

  it('computeNodeParameterDeltas redacts secret-bearing fields and truncates long values', () => {
    const src = source()
    expect(src).toContain('redactParameterValue(baseValue)')
    expect(src).toContain('redactParameterValue(headValue)')
    expect(src).toContain('serialized.slice(0, 500) + \'…(truncated)\'')
  })
})

describe('git-sync integration — diff recorded on export', () => {
  const source = () => readSource('src/services/git-sync.ts')

  it('imports the workflow-pr-diff service and the draft-review helpers', () => {
    const src = source()
    expect(src).toContain("import { computeWorkflowPrDiff, serializePrDiffForGitSyncRun } from './workflow-pr-diff'")
    expect(src).toContain("import { emptyDraftReviewData, type DraftReviewData } from './ai/draft-review'")
  })

  it('adds a computeExportDiffs helper that loads evidence data and computes per-workflow diffs', () => {
    const src = source()
    expect(src).toContain('async function computeExportDiffs(')
    expect(src).toContain('computeWorkflowPrDiff(baseDefinition, headDefinition, evidenceData)')
    expect(src).toContain('serializePrDiffForGitSyncRun(prDiff)')
  })

  it('the export flow calls computeExportDiffs and stores the result in report.diffs', () => {
    const src = source()
    expect(src).toContain('const diffs = await computeExportDiffs(params.orgId, selected)')
    expect(src).toContain('diffs,')
    // The diffs field is added to the report object that recordRun
    // persists to the git_sync_runs row.
    const diffsIdx = src.indexOf('report: {')
    const afterDiffsIdx = src.indexOf('diffs,', diffsIdx)
    expect(afterDiffsIdx).toBeGreaterThan(diffsIdx)
  })

  it('loads evidence data once per export (linear cost in workflow count, not quadratic)', () => {
    const src = source()
    expect(src).toContain('let evidenceData: DraftReviewData = emptyDraftReviewData()')
    expect(src).toContain('Loading\n  // once per export keeps the cost linear')
  })

  it('looks up the previous published version via workflow_versions for the diff base', () => {
    const src = source()
    expect(src).toContain("from(TABLES.workflow_versions)")
    expect(src).toContain(".eq('workflow_id', workflowId)")
    expect(src).toContain(".eq('version', version - 1)")
  })

  it('uses an empty definition as the base when no previous version exists (first publish)', () => {
    expect(source()).toContain("baseDefinition: WorkflowDefinition = { nodes: [], edges: [], variables: [] }")
  })
})

describe('GET /api/v1/workflows/{id}/diff — route contract', () => {
  const source = () => readSource('src/app/api/v1/workflows/[id]/diff/route.ts')

  it('uses the shared handler wrapper and exports GET', () => {
    expect(source()).toContain('const handlers = createHandlers({')
    expect(source()).toContain('export const { GET } = handlers')
  })

  it('authorizes through verifyOrgAccess before any work', () => {
    const src = source()
    expect(src).toContain("verifyOrgAccess(TABLES.workflows, id, ctx.orgId)")
    expect(src).toContain("notFound('Workflow not found')")
  })

  it('supports two modes: published-vs-draft and version-vs-version', () => {
    const src = source()
    expect(src).toContain("baseMode = url.searchParams.get('base')")
    expect(src).toContain("headMode = url.searchParams.get('head')")
    expect(src).toContain("baseVersionRaw = url.searchParams.get('baseVersion')")
    expect(src).toContain("headVersionRaw = url.searchParams.get('headVersion')")
  })

  it('rejects using both modes at once', () => {
    expect(source()).toContain('Use either base/head modes or baseVersion/headVersion, not both')
  })

  it('rejects missing both modes', () => {
    expect(source()).toContain('Provide base and head query params')
  })

  it('validates baseVersion and headVersion are positive integers in [1, 100000]', () => {
    const src = source()
    expect(src).toContain('baseVersion must be a positive integer between 1 and 100000')
    expect(src).toContain('headVersion must be a positive integer between 1 and 100000')
  })

  it('rejects baseVersion === headVersion', () => {
    expect(source()).toContain('baseVersion and headVersion must be different')
  })

  it('schema-validates both definitions before computing the diff', () => {
    const src = source()
    expect(src).toContain('WorkflowDefinitionSchema.safeParse(baseDefinition)')
    expect(src).toContain('WorkflowDefinitionSchema.safeParse(headDefinition)')
  })

  it('loads evidence data (credentials, custom connectors, workflows) for the credential-gap analyzer', () => {
    const src = source()
    expect(src).toContain("from(TABLES.credentials)")
    expect(src).toContain("from(TABLES.custom_connectors)")
    expect(src).toContain("from(TABLES.workflows)")
  })

  it('delegates to computeWorkflowPrDiff', () => {
    expect(source()).toContain('computeWorkflowPrDiff(baseParsed.data as WorkflowDefinition, headParsed.data as WorkflowDefinition, evidenceData)')
  })

  it('returns the diff with workflowId, base label, head label, and the diff payload', () => {
    const src = source()
    expect(src).toContain('workflowId: id')
    expect(src).toContain('base: { label: baseVersionLabel }')
    expect(src).toContain('head: { label: headVersionLabel }')
    expect(src).toContain('diff,')
  })

  it('excludes the current workflow from sub-workflow candidates via excludeWorkflowId', () => {
    expect(source()).toContain('excludeWorkflowId: id')
  })
})

describe('GET /api/v1/git-sync/runs/{runId}/diff — route contract', () => {
  const source = () => readSource('src/app/api/v1/git-sync/runs/[runId]/diff/route.ts')

  it('uses the shared handler wrapper and exports GET', () => {
    expect(source()).toContain('const handlers = createHandlers({')
    expect(source()).toContain('export const { GET } = handlers')
  })

  it('is gated to owner/admin only', () => {
    expect(source()).toContain("requireOrgRole(ctx, ['owner', 'admin'])")
  })

  it('scopes the run lookup to the org via .eq(\'org_id\', ctx.orgId)', () => {
    expect(source()).toContain(".eq('org_id', ctx.orgId)")
  })

  it('rejects import runs (only export runs record a diff)', () => {
    expect(source()).toContain('Only export runs record a diff; import runs do not have one')
  })

  it('returns 404 with a clear message when no diff payload was recorded', () => {
    expect(source()).toContain('No diff payload was recorded on this run')
  })

  it('returns the diffs as recorded on the run row (no re-computation)', () => {
    const src = source()
    expect(src).toContain('report.diffs')
    expect(src).toContain('return ok({')
    expect(src).toContain('diffs,')
  })

  it('returns the run metadata (runId, direction, status, workflowCount, commitSha, createdAt)', () => {
    const src = source()
    expect(src).toContain('runId: String(run.id)')
    expect(src).toContain('direction: String(run.direction)')
    expect(src).toContain('status: String(run.status)')
    expect(src).toContain('workflowCount: Number(run.workflow_count ?? 0)')
    expect(src).toContain('commitSha: run.commit_sha ?? null')
    expect(src).toContain('createdAt: run.created_at')
  })
})

describe('OpenAPI inventory — workflow diff routes', () => {
  it('declares the two new routes', () => {
    const spec = JSON.parse(readSource('src/app/api/v1/docs/openapi.generated.json'))
    expect(spec.paths['/api/v1/workflows/{id}/diff']).toBeDefined()
    expect(spec.paths['/api/v1/workflows/{id}/diff'].get).toBeDefined()
    expect(spec.paths['/api/v1/git-sync/runs/{runId}/diff']).toBeDefined()
    expect(spec.paths['/api/v1/git-sync/runs/{runId}/diff'].get).toBeDefined()
  })
})
