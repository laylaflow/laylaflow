/**
 * AI draft review + generation — API route contracts (Track 3, increment 1).
 *
 * Source-level assertions (the repo's established convention for route
 * contracts) that the review endpoint and the upgraded generator follow the
 * handler conventions: createHandlers with the auth context, org-role gates,
 * fail-closed rate limits, bounded bodies, zod validation of untrusted
 * drafts, org/project-scoped evidence queries, and — the substance of the
 * increment — one shared classification source for approval insertion and
 * review, plus review data on both responses.
 */

import { describe, expect, it } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const ROOT = process.cwd()

function readSource(rel: string): string {
  return readFileSync(join(ROOT, rel), 'utf8')
}

describe('POST /api/v1/ai/workflows/review', () => {
  const source = () => readSource('src/app/api/v1/ai/workflows/review/route.ts')

  it('uses the shared handler wrapper and exports only POST', () => {
    expect(source()).toContain('const handlers = createHandlers({')
    expect(source()).toContain('export const { POST } = handlers')
  })

  it('gates members and above', () => {
    expect(source()).toContain("requireOrgRole(ctx, ['owner', 'admin', 'member'])")
  })

  it('rate limits per user, fail-closed', () => {
    expect(source()).toContain('checkRateLimit(`ai-workflow-review:${ctx.userId}`')
    expect(source()).toContain("serviceUnavailable('Workflow review is temporarily unavailable')")
  })

  it('bounds the request body and zod-parses the untrusted draft', () => {
    expect(source()).toContain('readBoundedRequestJson(req, 256 * 1024)')
    expect(source()).toContain('WorkflowDefinitionSchema.safeParse(definitionInput)')
    expect(source()).toContain('Draft definition does not match the LaylaFlow workflow schema')
  })

  it('checks org membership before touching data', () => {
    expect(source()).toContain('getOrgProjectIds(ctx.orgId)')
    expect(source()).toContain("if (!projectIds.includes(projectId)) return forbidden('Project not found in your organization')")
  })

  it('scopes every evidence query to the org or the gated project', () => {
    expect(source()).toContain(".eq('project_id', projectId)")
    expect(source()).toContain(".eq('org_id', ctx.orgId)")
    expect(source()).toMatch(/TABLES\.credentials/)
    expect(source()).toMatch(/TABLES\.custom_connectors/)
    expect(source()).toMatch(/TABLES\.workflows/)
  })

  it('type-allowlists the draft before classification', () => {
    expect(source()).toContain('REVIEW_NODE_TYPES.has(type)')
    expect(source()).toContain('unsupported node types')
  })

  it('returns the deterministic review without executing or saving anything', () => {
    expect(source()).toContain('buildDraftReview(definition')
    expect(source()).toContain('changed: false')
    expect(source()).not.toMatch(/execution-engine|startExecution|enqueueExecution/)
  })
})

describe('POST /api/v1/ai/workflows/generate — Track 3 wiring', () => {
  const source = () => readSource('src/app/api/v1/ai/workflows/generate/route.ts')

  it('no longer keeps a local side-effect node list — classification is shared', () => {
    expect(source()).not.toContain('SIDE_EFFECT_TYPES')
    expect(source()).toContain("import { classifyNodeSideEffect } from '@/services/workflow-side-effects'")
    expect(source()).toContain('filter(node => classifyNodeSideEffect(node).requiresApproval)')
  })

  it('imports the draft review service for gaps and the response review', () => {
    expect(source()).toContain("import { analyzeCredentialGaps, buildDraftReview } from '@/services/ai/draft-review'")
    expect(source()).toContain('buildDraftReview(definition, draftReviewData)')
  })

  it('loads project credentials for gap analysis and reports only unsatisfied gaps', () => {
    expect(source()).toContain(".from(TABLES.credentials)")
    expect(source()).toContain('.eq(\'project_id\', projectId)')
    expect(source()).toContain('if (!gap.satisfied) configurationWarnings.push')
  })

  it('returns the review and publish requirements alongside the draft', () => {
    expect(source()).toContain('review,')
    expect(source()).toContain('publishRequirements: review.publishRequirements,')
  })

  it('keeps the existing guards: role gate, rate limit, bounded body, project membership', () => {
    expect(source()).toContain("requireOrgRole(ctx, ['owner', 'admin', 'member'])")
    expect(source()).toContain('checkRateLimit(`ai-workflow-generate:${ctx.userId}`')
    expect(source()).toContain('readBoundedRequestJson(req, 64 * 1024)')
    expect(source()).toContain("if (!projectIds.includes(projectId)) return forbidden('Project not found in your organization')")
  })

  it('still strips model-supplied credential references', () => {
    expect(source()).toContain('node.data.credentialId = \'\'')
    expect(source()).toContain('delete node.data.credential_id')
  })
})

describe('review service imports stay cheap and side-effect free', () => {
  it('the draft review service imports no execution or delivery machinery', () => {
    const source = () => readSource('src/services/ai/draft-review.ts')
    expect(source()).not.toMatch(/execution-engine|queue-manager|safe-fetch|webhook-handler/)
    expect(source()).toContain('loadIntegrationManifest')
    expect(source()).toContain('classifyNodeSideEffect')
  })

  it('the classifier imports only the registries it introspects', () => {
    const source = () => readSource('src/services/workflow-side-effects.ts')
    expect(source()).not.toMatch(/from '\.\/db'|supabaseAdmin|execution-engine/)
    // Pure on purpose (the canvas imports it in the browser): the audits against the registries live in workflow-side-effects-audit.ts.
    expect(source()).not.toMatch(/from '\.\/connectors\/registry'|from '\.\/node-executor-registry'/)
    expect(readSource('src/services/workflow-side-effects-audit.ts')).toContain('registry')
  })
})
