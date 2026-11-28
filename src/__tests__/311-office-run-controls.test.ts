import { describe, expect, it } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const read = (p: string) => readFileSync(join(process.cwd(), p), 'utf8')

describe('office run controls', () => {
  const runtime = read('src/services/virtual-office-runtime.ts')

  it('gates every run through pause and per-workflow cap before inserting', () => {
    const gate = runtime.indexOf('await assertOfficeAcceptsRun(')
    const insert = runtime.indexOf(".from('virtual_office_runs').insert({")
    expect(gate).toBeGreaterThan(-1)
    expect(gate).toBeLessThan(insert)
    expect(runtime).toContain("'OFFICE_PAUSED'")
    expect(runtime).toContain("'OFFICE_WORKFLOW_BUSY'")
  })

  it('lets an idempotent replay of an existing run through', () => {
    const body = runtime.slice(runtime.indexOf('async function assertOfficeAcceptsRun'))
    expect(body.indexOf('idempotency_key')).toBeLessThan(body.indexOf('runs_paused_at'))
  })

  it('controls API restricts writes to owner/admin and rejects unknown fields', () => {
    const route = read('src/app/api/v1/virtual-office/controls/route.ts')
    expect(route).toContain(".strict()")
    expect(route).toMatch(/PATCH[\s\S]*requireOrgRole\(ctx, \['owner', 'admin'\]\)/)
    expect(route).toContain('apiTokenId')
  })

  it('webhook answers 429 when a workflow is at its cap', () => {
    expect(read('src/app/api/office-hooks/[token]/route.ts')).toContain("'OFFICE_WORKFLOW_BUSY' ? 429")
  })

  it('migration adds columns and is numbered 0190', () => {
    const sql = read('supabase/migrations/0190_office_run_controls.sql')
    expect(sql).toContain('runs_paused_at')
    expect(sql).toContain('max_concurrent_runs_per_workflow')
  })
})
