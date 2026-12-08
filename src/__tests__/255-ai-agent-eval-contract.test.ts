/**
 * AI Agent Evaluation API — contract tests.
 *
 * POST /api/v1/ai/agent/eval — batch test against N sample inputs.
 */

import { describe, expect, it } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const ROOT = process.cwd()
function readSource(rel: string): string { return readFileSync(join(ROOT, rel), 'utf8') }

describe('POST /api/v1/ai/agent/eval — route contract', () => {
  const source = () => readSource('src/app/api/v1/ai/agent/eval/route.ts')

  it('uses the shared handler wrapper and exports POST', () => {
    expect(source()).toContain('const handlers = createHandlers({')
    expect(source()).toContain('export const { POST } = handlers')
  })

  it('is gated to owner/admin only', () => {
    expect(source()).toContain("requireOrgRole(ctx, ['owner', 'admin'])")
  })

  it('rate limits per user (10/60s)', () => {
    expect(source()).toContain("checkRateLimit(`agent-eval:${ctx.userId}`, 10, 60_000)")
  })

  it('bounds the request body to 1 MB', () => {
    expect(source()).toContain('readBoundedRequestJson(req, MAX_BODY_BYTES)')
    expect(source()).toContain('MAX_BODY_BYTES = 1 * 1024 * 1024')
  })

  it('requires either scenarios or fixtures array', () => {
    expect(source()).toContain('Provide either "scenarios" or "fixtures" array')
  })

  it('caps at 100 scenarios or fixtures per run', () => {
    const src = source()
    expect(src).toContain('Maximum 100 scenarios per evaluation run')
    expect(src).toContain('Maximum 100 fixtures per evaluation run')
  })

  it('delegates to runEvalScenario for scenario evaluation', () => {
    expect(source()).toContain('runEvalScenario(scenario)')
  })

  it('delegates to runQualitySuite for fixture evaluation', () => {
    expect(source()).toContain('runQualitySuite(fixtures)')
  })

  it('returns a scenario report with passRate and byCategory', () => {
    const src = source()
    expect(src).toContain('passRate')
    expect(src).toContain('byCategory')
    expect(src).toContain('failures')
  })

  it('returns a quality report with scores and graderSensitivity', () => {
    expect(source()).toContain('results.qualityReport')
  })

  it('validates fixtures via parseQualityFixture', () => {
    expect(source()).toContain('parseQualityFixture(raw)')
  })
})

describe('OpenAPI inventory — agent eval route', () => {
  it('declares the new route', () => {
    const spec = JSON.parse(readSource('src/app/api/v1/docs/openapi.generated.json'))
    expect(spec.paths['/api/v1/ai/agent/eval']).toBeDefined()
    expect(spec.paths['/api/v1/ai/agent/eval'].post).toBeDefined()
  })
})
