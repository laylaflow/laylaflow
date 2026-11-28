import { describe, expect, test } from 'bun:test'
import fs from 'node:fs'
import path from 'node:path'

const root = process.cwd()
const panel = fs.readFileSync(path.join(root, 'src/components/executions/queue-operations-panel.tsx'), 'utf8')
const history = fs.readFileSync(path.join(root, 'src/components/executions/execution-history-page.tsx'), 'utf8')
const diagnosticsRoute = fs.readFileSync(path.join(root, 'src/app/api/v1/executions/queue-diagnostics/route.ts'), 'utf8')
const deadLettersRoute = fs.readFileSync(path.join(root, 'src/app/api/v1/executions/dead-letters/route.ts'), 'utf8')

describe('queue operations workspace panel', () => {
  test('is mounted inside the existing execution history workspace', () => {
    expect(history).toContain("import QueueOperationsPanel from '@/components/executions/queue-operations-panel'")
    expect(history).toContain('<QueueOperationsPanel />')
  })

  test('consumes the existing org-scoped diagnostics and dead-letter APIs', () => {
    expect(panel).toContain('/api/v1/executions/queue-diagnostics')
    expect(panel).toContain('/api/v1/executions/dead-letters?page=1&pageSize=5')
    expect(diagnosticsRoute).toContain('getOrgProjectIds(ctx.orgId)')
    expect(deadLettersRoute).toContain('getOrgProjectIds(ctx.orgId)')
  })

  test('shows exact totals and explicitly labels bounded per-row sampling', () => {
    expect(panel).toContain('snapshot.pending.total')
    expect(panel).toContain('snapshot.running.total')
    expect(panel).toContain('snapshot.deadLetters.total')
    expect(panel).toContain('snapshot.pending.sampled')
    expect(panel).toContain('snapshot.running.sampled')
    expect(panel).toContain('oldest 500 records')
  })

  test('isolates endpoint failures and ignores stale in-flight responses', () => {
    expect(panel).toContain('Promise.allSettled')
    expect(panel).toContain('requestSequence.current')
    expect(panel).toContain('Queue health unavailable')
    expect(panel).toContain('deadLetterError')
  })

  test('does not render sealed error contents or execution trigger payloads', () => {
    expect(panel).not.toContain('item.error')
    expect(panel).not.toContain('trigger_data')
    expect(panel).not.toContain('triggerData')
    expect(deadLettersRoute).toContain('redactSensitive')
    expect(deadLettersRoute).not.toContain('trigger_data')
  })

  test('dead-letter rows navigate to the existing execution detail and replay workflow', () => {
    expect(panel).toContain("navigate('execution-detail', { id: item.id })")
    expect(panel).toContain('Open an execution to inspect its trace')
  })
})
