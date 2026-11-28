import { describe, expect, it } from 'bun:test'
import fs from 'node:fs'
import path from 'node:path'

describe('database data-plane lockdown', () => {
  const root = path.resolve(import.meta.dir, '../..')
  const migration = fs.readFileSync(path.join(root, 'supabase/migrations/0018_rls_lockdown.sql'), 'utf8')

  it('revokes direct client table privileges', () => {
    expect(migration).toContain('revoke all on table %I from public, anon, authenticated')
    expect(migration).toContain("'credentials'")
    expect(migration).toContain("'webhooks'")
    expect(migration).toContain("'environments'")
  })

  it('allows mutation RPCs only through service_role', () => {
    expect(migration).toContain('revoke all on function public.create_workflow_with_version')
    expect(migration).toContain('to service_role;')
  })
})
