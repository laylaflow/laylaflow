import { describe, expect, test } from 'bun:test'
import fs from 'node:fs'
import path from 'node:path'

const ROOT = process.cwd()

describe('webhook delivery retry controls', () => {
  test('delivery API exposes only the directly linked retry execution', () => {
    const route = fs.readFileSync(path.join(ROOT, 'src/app/api/v1/webhooks/[id]/deliveries/route.ts'), 'utf8')
    expect(route).toContain(".in('replay_of', executionIds)")
    expect(route).toContain('retry_execution_id')
    expect(route).toContain('retry_status')
    expect(route).toContain(".eq('webhook_id', webhookId)")
    expect(route).toContain('.limit(50)')
  })

  test('workspace retries failed deliveries through the guarded execution retry API', () => {
    const ui = fs.readFileSync(path.join(ROOT, 'src/components/webhooks/webhooks-page.tsx'), 'utf8')
    expect(ui).toContain('/api/v1/executions/')
    expect(ui).toContain('/retry')
    expect(ui).toContain('delivery.execution_status === \'failed\'')
    expect(ui).toContain('delivery.retry_execution_id')
    expect(ui).toContain('RETRY_MAY_DUPLICATE_SIDE_EFFECT')
    expect(ui).toContain('Retry workflow')
  })

  test('execution retry endpoint retains the server-side side-effect safety gate', () => {
    const route = fs.readFileSync(path.join(ROOT, 'src/app/api/v1/executions/[id]/retry/route.ts'), 'utf8')
    expect(route).toContain('findUnsafeWorkflowRetryNode')
    expect(route).toContain('RETRY_MAY_DUPLICATE_SIDE_EFFECT')
    expect(route).toContain('retryRequestKey')
    expect(route).toContain('verifyOrgAccess')
  })
})
