import { describe, expect, test } from 'bun:test'
import fs from 'node:fs'
import path from 'node:path'

const dir = path.join(process.cwd(), 'supabase/migrations')

// The latest migration that defines the function is the one the database runs.
function latestDefinition(name: string): { file: string; sql: string } {
  const files = fs.readdirSync(dir).filter(f => f.endsWith('.sql')).sort()
  let found: { file: string; sql: string } | null = null
  for (const file of files) {
    const sql = fs.readFileSync(path.join(dir, file), 'utf8')
    if (new RegExp(`CREATE OR REPLACE FUNCTION public\\.${name}\\(`).test(sql)) found = { file, sql }
  }
  if (!found) throw new Error(`no migration defines ${name}`)
  return found
}

describe('lease reconciliation function', () => {
  test('the live definition uses WITH RECURSIVE for its self-referencing descendants CTE', () => {
    const { sql } = latestDefinition('reconcile_agent_orchestration_leases')
    const start = sql.lastIndexOf('CREATE OR REPLACE FUNCTION public.reconcile_agent_orchestration_leases(')
    const body = sql.slice(start)
    expect(body).toMatch(/descendants\(run_id\) AS/)
    expect(body).toMatch(/WITH RECURSIVE stale AS/)
  })

  test('the fix keeps the hardened search_path and service-role-only access', () => {
    const { sql } = latestDefinition('reconcile_agent_orchestration_leases')
    expect(sql).toContain('SET search_path = pg_catalog, public, extensions, pg_temp')
    expect(sql).toContain('FROM PUBLIC, anon, authenticated')
    expect(sql).toContain('TO service_role')
  })
})
