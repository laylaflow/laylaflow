import { describe, expect, test } from 'bun:test'
import fs from 'node:fs'
import path from 'node:path'

const read = (file: string) => fs.readFileSync(path.join(process.cwd(), file), 'utf8')

// The behaviour itself is proven against a real PostgreSQL in supabase/tests/0091_erase_removed_member_memories.sql.
// These checks only make sure that proof stays wired in and the migration keeps the pieces that matter.
describe('removing a member erases their private agent notes', () => {
  const migration = read('supabase/migrations/0091_erase_removed_member_memories.sql')
  test('the removal function erases only that person\'s private notes in this organization, in the same transaction', () => {
    const body = migration.slice(migration.indexOf('delete from organization_members'))
    expect(body).toMatch(/update agent_memories\s+set content = null, status = 'deleted', deleted_at = now\(\), deleted_by = p_actor_user_id\s+where org_id = p_org_id and scope_kind = 'user' and user_id = p_user_id and status <> 'deleted'/)
    expect(migration).toContain('create or replace function public.remove_organization_member')
  })
  test('the function stays service_role only', () => {
    expect(migration).toContain('revoke all on function public.remove_organization_member(text, uuid, uuid) from public, anon, authenticated;')
    expect(migration).toContain('grant execute on function public.remove_organization_member(text, uuid, uuid) to service_role;')
  })
  test('it keeps the earlier authorization checks', () => {
    for (const guard of ['actor is not authorized', 'cannot remove yourself', 'only owner may remove an owner', 'organization must retain at least one active owner']) {
      expect(migration).toContain(guard)
    }
  })
  test('the real-database test exists and is part of the disposable database suite', () => {
    expect(fs.existsSync(path.join(process.cwd(), 'supabase/tests/0091_erase_removed_member_memories.sql'))).toBe(true)
    expect(read('scripts/test-disposable-db.mjs')).toContain("'supabase/tests/0091_erase_removed_member_memories.sql'")
  })
})
