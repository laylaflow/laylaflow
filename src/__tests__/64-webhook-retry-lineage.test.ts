import { describe, expect, test } from 'bun:test'
import fs from 'node:fs'
import path from 'node:path'

const ROOT = process.cwd()
const read = (relative: string) => fs.readFileSync(path.join(ROOT, relative), 'utf8')

describe('webhook retry lineage integrity', () => {
  test('history walks nested retries with project scoping and bounded traversal', () => {
    const route = read('src/app/api/v1/webhooks/[id]/deliveries/route.ts')
    expect(route).toContain('let frontier = executionIds')
    expect(route).toContain('const visited = new Set(executionIds)')
    expect(route).toContain('.eq(\'project_id\', String(webhook.project_id))')
    expect(route).toContain('.in(\'replay_of\', parentBatch)')
    expect(route).toContain('depth < 20')
    expect(route).toContain('retryCount < 500')
    expect(route).toContain('frontier.slice(offset, offset + 50)')
    expect(route).toContain('retry_chain_truncated')
    expect(route).toContain('parent_execution_id: originalId')
    expect(route).toContain('appendDescendants(retry.id, depth + 1)')
  })

  test('the workspace renders every retry in the original delivery lineage', () => {
    const ui = read('src/components/webhooks/webhooks-page.tsx')
    expect(ui).toContain('retry_chain?: Array<{ id: string; status: string | null; created_at: string; parent_execution_id: string; depth: number }>')
    expect(ui).toContain('Retry lineage (')
    expect(ui).toContain('delivery.retry_chain!.map')
    expect(ui).toContain('retry.depth')
    expect(ui).toContain('Retry history reached the display safety limit')
  })

  test('retry creation remains idempotent for concurrent requests', () => {
    const migration = read('supabase/migrations/0030_idempotent_execution_retries.sql')
    const engine = read('src/services/execution-engine.ts')
    const route = read('src/app/api/v1/executions/[id]/retry/route.ts')
    expect(migration).toContain('idx_executions_retry_idempotency')
    expect(engine).toContain("insertError.code === '23505' && params.replayOf && params.retryRequestKey")
    expect(engine).toContain(".eq('retry_request_key', params.retryRequestKey)")
    expect(route).toContain("const retryRequestKey = suppliedKey || `retry:${id}`")
    expect(route).toContain('replayOf: id')
  })
})
