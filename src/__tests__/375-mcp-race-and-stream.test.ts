import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'

const read = (p: string) => readFileSync(p, 'utf8')

describe('assistant saves are refused inside the database when the workflow is on', () => {
  const migration = read('supabase/migrations/0234_save_revision_if_inactive.sql')
  test('the wrapper locks the row, refuses active workflows and delegates to the normal save', () => {
    expect(migration).toContain('for update')
    expect(migration).toContain('if locked_active then raise exception')
    expect(migration.indexOf('if locked_active')).toBeLessThan(migration.indexOf('public.save_workflow_revision('))
    expect(migration).toContain('grant execute on function public.save_workflow_revision_if_inactive')
    expect(migration).toContain('to service_role')
    expect(migration).toContain('from public, anon, authenticated')
  })
  test('both assistant write paths use the wrapper, not the plain save', () => {
    for (const f of ['src/services/mcp-build-write-tools.ts', 'src/services/mcp-inspect-tools.ts']) {
      const src = read(f)
      expect(src).toContain("rpc('save_workflow_revision_if_inactive'")
      expect(src).not.toContain("rpc('save_workflow_revision'")
    }
  })
})

describe('progress streams', () => {
  const route = read('src/app/api/v1/mcp/route.ts')
  test('stop writing and clear the keepalive when the client disconnects', () => {
    expect(route).toContain('cancel() { stop() }')
    expect(route).toContain('clearInterval(keepalive)')
    expect(route).toContain(': keepalive')
  })
  test('a notification without an id is never streamed', () => {
    expect(route).toContain('.id !== undefined')
  })
})
