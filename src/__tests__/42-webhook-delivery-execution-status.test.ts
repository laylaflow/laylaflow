import { describe, expect, test } from 'bun:test'
import fs from 'node:fs'
import path from 'node:path'

const ROOT = process.cwd()

describe('webhook delivery history execution status', () => {
  test('delivery history includes the actual linked execution state', () => {
    const route = fs.readFileSync(path.join(ROOT, 'src/app/api/v1/webhooks/[id]/deliveries/route.ts'), 'utf8')
    expect(route).toContain('execution_status')
    expect(route).toContain('TABLES.executions')
  })
})
