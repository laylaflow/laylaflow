import { describe, expect, test } from 'bun:test'
import fs from 'node:fs'
import path from 'node:path'

const root = process.cwd()
const read = (relative: string) => fs.readFileSync(path.join(root, relative), 'utf8')

describe('webhook reconciliation invoker security', () => {
  test('migration removes SECURITY DEFINER and pins the function search path', () => {
    const migration = read('supabase/migrations/0150_webhook_reconciliation_invoker_security.sql')
    expect(migration).toContain('SECURITY INVOKER')
    expect(migration).toContain('SET search_path = pg_catalog, public, pg_temp')
    expect(migration).toContain('FROM PUBLIC, anon, authenticated')
    expect(migration).toContain('TO service_role')
  })

  test('database regression test checks effective privileges and invoker mode', () => {
    const sqlTest = read('supabase/tests/0150_webhook_reconciliation_invoker_security.sql')
    expect(sqlTest).toContain('IF v_is_definer')
    expect(sqlTest).toContain('search_path=pg_catalog, public, pg_temp')
    expect(sqlTest).toContain("has_function_privilege('anon'")
    expect(sqlTest).toContain("has_function_privilege('authenticated'")
    expect(sqlTest).toContain("has_function_privilege('service_role'")
    expect(sqlTest).toContain("has_table_privilege('service_role'")
  })
})
