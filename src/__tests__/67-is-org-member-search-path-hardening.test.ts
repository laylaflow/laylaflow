import { describe, expect, test } from 'bun:test'
import fs from 'node:fs'
import path from 'node:path'

const root = process.cwd()
const read = (relative: string) => fs.readFileSync(path.join(root, relative), 'utf8')

describe('organization membership RLS helper hardening', () => {
  test('membership lookup remains definer but uses a pinned path and qualified relation', () => {
    const migration = read('supabase/migrations/0151_is_org_member_search_path_hardening.sql')
    expect(migration).toContain('SECURITY DEFINER')
    expect(migration).toContain('SET search_path = pg_catalog, public, pg_temp')
    expect(migration).toContain('FROM public.organization_members AS m')
    expect(migration).toContain('auth.uid()')
    expect(migration).toContain('TO authenticated, service_role')
  })

  test('private migration moves the helper outside the exposed public schema', () => {
    const migration = read('supabase/migrations/20261209061624_move_org_membership_helper_private.sql')
    expect(migration).toContain('CREATE SCHEMA IF NOT EXISTS private')
    expect(migration).toContain('CREATE OR REPLACE FUNCTION private.is_org_member')
    expect(migration).toContain('private.is_org_member(')
    expect(migration).not.toContain("WHERE n.nspname = 'public'")
    expect(migration).toContain('DROP FUNCTION public.is_org_member(text)')
  })

  test('SQL regression test attempts caller-controlled temporary-table shadowing', () => {
    const sqlTest = read('supabase/tests/0151_is_org_member_search_path_hardening.sql')
    expect(sqlTest).toContain('CREATE TEMP TABLE organization_members')
    expect(sqlTest).toContain('SET LOCAL ROLE authenticated')
    expect(sqlTest).toContain('private.is_org_member(current_setting')
    expect(sqlTest).toContain('caller-controlled temporary membership table')
    expect(sqlTest).toContain('search_path=pg_catalog, public, pg_temp')
  })
})
