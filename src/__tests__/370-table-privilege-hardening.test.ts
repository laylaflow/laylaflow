import { describe, expect, it } from 'bun:test'
import { readFileSync } from 'node:fs'

const sql = readFileSync('supabase/migrations/0235_revoke_excess_table_privileges.sql', 'utf8')
const tables = ['marketplace_listings', 'node_comments', 'workflow_governance_policies', 'workflow_iterator_items', 'workflow_iterator_runs']

describe('table privilege hardening', () => {
  it('removes truncate, trigger and references from both public roles on every affected table', () => {
    const block = sql.slice(sql.indexOf('revoke truncate'), sql.indexOf('from anon, authenticated;'))
    for (const table of tables) expect(block).toContain(`public.${table}`)
    expect(block).toContain('truncate, trigger, references')
  })
  it('takes everything from anon except published marketplace reads', () => {
    expect(sql).toContain('revoke insert, update, delete on public.marketplace_listings from anon;')
    const anonAll = sql.slice(sql.indexOf('revoke all on'), sql.indexOf('from anon;'))
    expect(anonAll).not.toContain('marketplace_listings')
    expect(anonAll).toContain('node_comments')
  })
  it('never touches member read and write access, and documents a rollback', () => {
    expect(sql).not.toMatch(/revoke\s+(all|select|insert|update|delete)[^;]*from\s+(anon,\s*)?authenticated/i)
    expect(sql).toContain('Rollback')
  })
})
