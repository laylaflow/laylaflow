import { expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { mockProviderDns } from './provider-test-dns'

mockProviderDns()

const root = process.cwd()
const read = (path: string) => readFileSync(`${root}/${path}`, 'utf8')

test('logger always has a UUID implementation', () => {
  const logger = read('src/lib/logger.ts')
  expect(logger).toContain("import crypto from 'node:crypto'")
  expect(logger).toContain('crypto.randomUUID()')
})

test('production proxy cannot select an upstream port from the request', () => {
  const caddy = read('Caddyfile')
  expect(caddy).not.toContain('XTransformPort')
  expect(caddy).not.toMatch(/reverse_proxy\s+localhost:\{query\./)
})

test('invitation bootstrap is wired into the database migration', () => {
  const migration = read('supabase/migrations/0010_invitation_and_membership_integrity.sql')
  expect(migration).toContain("raw_user_meta_data->>'invited_org_id'")
  expect(migration).toContain("status = 'invited'")
  expect(migration).toContain('on conflict (id) do update')
})

test('membership role/removal transitions are transactional RPCs', () => {
  const service = read('src/lib/supabase-service.ts')
  expect(service).toContain("rpc('update_organization_member_role'")
  expect(service).toContain("rpc('remove_organization_member'")
})

test('invite email lookup escapes LIKE wildcards so `%`/`_` in an email match literally', () => {
  const service = read('src/lib/supabase-service.ts')
  expect(service).toContain(".ilike('email', escapeLike(normalizedEmail))")
  expect(service).toMatch(/function escapeLike\(value: string\)/)
  expect(service).toMatch(/replace\(\/\[\\\\%_\]\//)
})

test('managed AI routes do not accept arbitrary base URLs', () => {
  const agent = read('src/app/api/v1/ai/agent/run/route.ts')
  const rag = read('src/app/api/v1/ai/rag/query/route.ts')
  expect(agent).toContain('Custom baseUrl is only supported for the explicitly configured local provider')
  // The RAG route destructures an explicit field list, so a client baseUrl is never read.
  expect(rag).not.toMatch(/baseUrl|base_url/)
})
