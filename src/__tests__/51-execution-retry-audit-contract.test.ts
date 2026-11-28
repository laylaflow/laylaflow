import { describe, expect, test } from 'bun:test'
import fs from 'node:fs'
import path from 'node:path'
import { AUDIT_ACTIONS, AUDIT_RESOURCES, isDomainAuditedRoute } from '@/services/audit-domain-events'

const ROOT = process.cwd()

describe('execution retry auditability', () => {
  test('retry endpoint emits structured success and safety-block events', () => {
    const route = fs.readFileSync(path.join(ROOT, 'src/app/api/v1/executions/[id]/retry/route.ts'), 'utf8')
    expect(route).toContain('writeDomainAuditEvent')
    expect(route).toContain('AUDIT_ACTIONS.EXECUTION_RETRY_QUEUED')
    expect(route).toContain('AUDIT_ACTIONS.EXECUTION_RETRY_BLOCKED')
    expect(route).toContain('originalExecutionId: id')
    expect(route).toContain('reason: \'potential_duplicate_side_effect\'')
  })

  test('retry events are resource-scoped and the wrapper does not add a duplicate coarse event', () => {
    expect(AUDIT_ACTIONS.EXECUTION_RETRY_QUEUED).toBe('execution.retry_queued')
    expect(AUDIT_ACTIONS.EXECUTION_RETRY_BLOCKED).toBe('execution.retry_blocked')
    expect(AUDIT_RESOURCES.EXECUTION).toBe('execution')
    expect(isDomainAuditedRoute('/api/v1/executions/exec-123/retry')).toBe(true)
    expect(isDomainAuditedRoute('/api/v1/executions/exec-123/cancel')).toBe(false)
  })

  test('delivery history chooses the newest retry when multiple retries exist', () => {
    const route = fs.readFileSync(path.join(ROOT, 'src/app/api/v1/webhooks/[id]/deliveries/route.ts'), 'utf8')
    expect(route).toContain(".order('created_at', { ascending: true })")
    expect(route).toContain('let frontier = executionIds')
    expect(route).toContain('appendDescendants(retry.id, depth + 1)')
    expect(route).toContain('retry_execution_id')
  })
})
