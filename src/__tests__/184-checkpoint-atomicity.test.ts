import { describe, expect, test } from 'bun:test'
import fs from 'node:fs'
import path from 'node:path'

const root = process.cwd()
const migration = fs.readFileSync(path.join(root, 'supabase/migrations/0119_atomic_execution_checkpoints.sql'), 'utf8')
const integration = fs.readFileSync(path.join(root, 'supabase/tests/0119_atomic_execution_checkpoints.sql'), 'utf8')
const runner = fs.readFileSync(path.join(root, 'scripts/test-disposable-db.mjs'), 'utf8')

describe('atomic execution checkpoint persistence', () => {
  test('locks and validates the parent execution before changing a node checkpoint', () => {
    for (const fn of ['checkpoint_node_success', 'fail_node_and_execution']) {
      const start = migration.indexOf(`function public.${fn}(`)
      const end = migration.indexOf('$$;', start)
      const body = migration.slice(start, end)
      expect(start).toBeGreaterThan(-1)
      expect(body.indexOf('for update')).toBeGreaterThan(-1)
      expect(body.indexOf('execution_row.status <> \'running\'')).toBeGreaterThan(-1)
      expect(body.indexOf('execution_row.worker_lease_id is distinct from p_worker_id')).toBeGreaterThan(-1)
      expect(body).toContain('if p_worker_id is null or execution_row.worker_lease_id is distinct from p_worker_id then')
      expect(body).not.toContain('(p_worker_id is null or worker_lease_id = p_worker_id)')
      expect(body.indexOf('update public.node_executions')).toBeLessThan(body.indexOf('update public.executions'))
      expect(body).toContain('CHECKPOINT_PARENT_UPDATE_FAILED')
    }
  })

  test('unexpected parent update failure raises so the whole RPC statement rolls back', () => {
    expect(migration.match(/errcode = '40001'/g)?.length).toBe(2)
    expect(integration).toContain('TEST_PARENT_CHECKPOINT_WRITE_REJECTED')
    expect(integration).toContain('success node update leaked despite parent update failure')
    expect(integration).toContain('failure node update leaked despite parent update failure')
    expect(integration).toContain('wrong worker lease must be rejected')
  })

  test('the disposable database runner executes the rollback integration test', () => {
    expect(runner).toContain("'supabase/tests/0119_atomic_execution_checkpoints.sql'")
  })
})
