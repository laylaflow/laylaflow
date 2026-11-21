import { describe, expect, test } from 'bun:test'
import fs from 'node:fs'
import path from 'node:path'

const ROOT = process.cwd()
const read = (relative: string) => fs.readFileSync(path.join(ROOT, relative), 'utf8')

describe('webhook delivery identity ledger', () => {
  test('schema stores a one-way authenticated identity fingerprint and marks transport IDs untrusted', () => {
    const migration = read('supabase/migrations/0138_webhook_delivery_identity_ledger.sql')
    expect(migration).toContain('delivery_identity_hash text')
    expect(migration).toContain('provider_delivery_id text')
    expect(migration).toContain("provider_delivery_id_trust in ('untrusted')")
    expect(migration).toContain('enable row level security')
    expect(migration).toContain('revoke all on public.webhook_deliveries from public, anon, authenticated')
    expect(migration).toContain("~ '^[a-f0-9]{64}$'")
  })

  test('handler fingerprints only the authenticated idempotency key and records provider headers as diagnostics', () => {
    const handler = read('src/services/webhook-handler.ts')
    expect(handler).toContain("crypto.createHash('sha256').update(idempotencyKey).digest('hex')")
    expect(handler).toContain("headers.get('x-github-delivery')")
    expect(handler).toContain("headers.get('x-shopify-webhook-id')")
    expect(handler).toContain("provider_delivery_id_trust: 'untrusted'")
    expect(handler).toContain('providerDeliveryId.length <= 200')
    expect(handler).toContain(".eq('execution_id', executionId)")
    expect(handler).toContain(".eq('idempotency_key', idempotencyKey)")
    expect(handler).toContain('Ledger enrichment is diagnostic only')
    expect(handler).not.toContain("const idempotencyKey = headers.get('x-github-delivery')")
    expect(handler).not.toContain("const idempotencyKey = headers.get('x-shopify-webhook-id')")
  })

  test('delivery history is project-scoped and exposes trust-labelled identity fields', () => {
    const route = read('src/app/api/v1/webhooks/[id]/deliveries/route.ts')
    expect(route).toContain('delivery_identity_hash, provider_delivery_id, provider_delivery_id_trust')
    expect(route).toContain(".eq('project_id', String(webhook.project_id))")
    expect(route).toContain(".eq('webhook_id', webhookId)")
    const ui = read('src/components/webhooks/webhooks-page.tsx')
    expect(ui).toContain('Authenticated identity SHA-256')
    expect(ui).toContain('Provider delivery header (unverified)')
    expect(ui).toContain('delivery.provider_delivery_id_trust')
  })
})
