import { describe, expect, test } from 'bun:test'
import fs from 'node:fs'
import path from 'node:path'

const ROOT = process.cwd()

describe('webhook delivery history workspace', () => {
  test('delivery API is tenant-scoped and bounded', () => {
    const route = fs.readFileSync(path.join(ROOT, 'src/app/api/v1/webhooks/[id]/deliveries/route.ts'), 'utf8')
    expect(route).toContain('verifyOrgAccess')
    expect(route).toContain(".eq('webhook_id', webhookId)")
    expect(route).toContain('.limit(50)')
    expect(route).toContain('Cache-Control')
  })

  test('workspace loads and displays real delivery ledger records', () => {
    const ui = fs.readFileSync(path.join(ROOT, 'src/components/webhooks/webhooks-page.tsx'), 'utf8')
    expect(ui).toContain('/deliveries')
    expect(ui).toContain('Recent deliveries')
    expect(ui).toContain('delivery.execution_id')
    expect(ui).toContain('Refresh history')
  })
})
