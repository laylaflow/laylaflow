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
})
