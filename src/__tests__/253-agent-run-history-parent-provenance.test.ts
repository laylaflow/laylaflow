import { describe, expect, it } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

describe('agent run history parent provenance', () => {
  const source = readFileSync(join(process.cwd(), 'src/app/api/v1/ai/agent/runs/route.ts'), 'utf8')

  it('does not query parent_run_id from agent_runs', () => {
    const runsQuery = source.match(/from\('agent_runs'\)[\s\S]*?\.select\('([^']+)'/)
    expect(runsQuery).not.toBeNull()
    expect(runsQuery![1]).not.toContain('parent_run_id')
  })

  it('loads parent relationships from the tenant-scoped delegation table in one bounded query', () => {
    expect(source).toContain("from('agent_delegation_runs')")
    expect(source).toContain(".select('child_run_id, parent_run_id')")
    expect(source).toContain(".eq('org_id', ctx.orgId)")
    expect(source).toContain(".in('child_run_id', runIds)")
    expect(source).toContain('parentByRunId')
  })

  it('fails the history request if delegation provenance cannot be read', () => {
    expect(source).toContain('if (delegationsResult.error || actionsResult.error)')
    expect(source).toContain("return serverError('Could not load agent run history')")
  })

  it('queries task boards only for runs proven to be roots', () => {
    expect(source).toContain('!parentByRunId.has(String(run.id))')
    expect(source).toContain('parentRunId === null ?')
  })
})
