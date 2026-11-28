import { describe, expect, test } from 'bun:test'
import fs from 'node:fs'
import path from 'node:path'
import { maskSensitive } from '@/lib/logger'

const ROOT = process.cwd()

describe('secret boundaries', () => {
  test('logger masks sensitive fields but preserves ordinary context', () => {
    const result = maskSensitive({ userId: 'u1', message: 'hello', apiKey: 'secret-value' }) as Record<string, unknown>
    expect(result.userId).toBe('u1')
    expect(result.message).toBe('hello')
    expect(result.apiKey).toBe('[REDACTED]')
  })

  test('webhook secret is never selected through wildcard output', () => {
    const source = fs.readFileSync(path.join(ROOT, 'src/app/api/v1/webhooks/route.ts'), 'utf8')
    // Whatever columns the list selects, it must name them: no wildcard, and never a secret column.
    // Only the list response that is returned to the client; internal recovery lookups may read the stored secret.
    const selects = [...source.matchAll(/\.select\('([^']*projects!inner[^']*)'/g)].map(match => match[1])
    expect(selects.length).toBeGreaterThan(0)
    for (const columns of selects) {
      expect(columns).not.toContain('*')
      expect(columns).not.toMatch(/\bsecret(_encrypted)?\b/)
    }
    expect(source).toContain("select('id, project_id, workflow_id, path, integration_id, signature_type, event_types, is_active, last_triggered_at, trigger_count,")
    expect(source).toContain('{ ...data, secret }')
  })
})
