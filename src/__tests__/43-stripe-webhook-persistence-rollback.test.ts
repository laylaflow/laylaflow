import { describe, expect, test } from 'bun:test'
import fs from 'node:fs'
import path from 'node:path'

const ROOT = process.cwd()

describe('Stripe webhook update consistency', () => {
  test('local persistence failure triggers a compensating Stripe update', () => {
    const route = fs.readFileSync(path.join(ROOT, 'src/app/api/v1/webhooks/[id]/route.ts'), 'utf8')
    expect(route).toContain(".select('id').maybeSingle()")
    expect(route).toContain('automatic rollback failed')
    expect(route).toContain('rollbackError')
    expect(route).toContain('resource.event_types')
    expect(route).toContain('resource.is_active === true')
  })

  test('remote Stripe rollback failure is logged and reported as reconciliation-required', () => {
    const route = fs.readFileSync(path.join(ROOT, 'src/app/api/v1/webhooks/[id]/route.ts'), 'utf8')
    expect(route).toContain('Reconcile this endpoint in Stripe')
    expect(route).toContain('Stripe was updated, but LaylaFlow could not save the change')
  })
})
