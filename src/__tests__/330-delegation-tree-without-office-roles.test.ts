import { describe, expect, it } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const read = (p: string) => readFileSync(join(import.meta.dir, '..', '..', p), 'utf8')

// Migration 0191 retired the old Office schema and dropped agent_delegation_runs.office_role_id.
// Anything that still names that column makes the delegation tree and run recording fail in production.
describe('agent delegation after the old Office schema was retired', () => {
  it('no longer reads or writes the dropped office_role_id column', () => {
    for (const file of ['src/services/agent-tree-board.ts', 'src/services/agent-run-extensions.ts']) {
      expect(read(file)).not.toContain('office_role_id')
    }
  })
  it('the migration that dropped it is the reason', () => {
    expect(read('supabase/migrations/0191_retire_legacy_virtual_office.sql')).toContain('drop column if exists office_role_id')
  })
})
