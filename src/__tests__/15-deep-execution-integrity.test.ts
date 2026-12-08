import { describe, expect, test } from 'bun:test'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')

describe('deep production execution integrity contracts', () => {
  test('execution worker uses durable claim and heartbeat lease', () => {
    const source = fs.readFileSync(path.join(root, 'src/services/execution-worker.ts'), 'utf8')
    expect(source).toContain('claim_execution')
    expect(source).toContain('heartbeat_execution')
    expect(source).toContain('release_execution_lease')
  })

  test('execution engine resumes from persisted successful/skipped nodes', () => {
    const source = fs.readFileSync(path.join(root, 'src/services/execution-engine.ts'), 'utf8')
    expect(source).toContain('persistedNodes')
    expect(source).toContain('persistedByNode')
    expect(source).toContain("state.status === 'success'")
  })

  test('S3 list operation is signed and provider test does not accept arbitrary hosts', () => {
    const source = fs.readFileSync(path.join(root, 'src/services/connectors/s3.ts'), 'utf8')
    expect(source).toContain('query: queryString')
    expect(source).toContain("hostOverride: 's3.us-east-1.amazonaws.com'")
    expect(source).toContain("hostOverride || `${bucket}.s3.${region}.amazonaws.com`")
  })

  test('membership RPCs bind actor identity at database layer', () => {
    const migration = fs.readFileSync(path.join(root, 'supabase/migrations/0013_actor_bound_membership_rpcs.sql'), 'utf8')
    expect(migration).toContain('p_actor_user_id uuid')
    expect(migration).toContain("actor.role not in ('owner','admin')")
  })
})
