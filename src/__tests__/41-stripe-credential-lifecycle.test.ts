import { describe, expect, test } from 'bun:test'
import fs from 'node:fs'
import path from 'node:path'

const ROOT = process.cwd()

describe('Stripe credential lifecycle safety', () => {
  test('credential deletion is blocked while remote Stripe endpoints depend on it', () => {
    const route = fs.readFileSync(path.join(ROOT, 'src/app/api/v1/credentials/[id]/route.ts'), 'utf8')
    expect(route).toContain("eq('stripe_credential_id', id)")
    expect(route).toContain('Delete those endpoints before removing the credential')
  })
})
