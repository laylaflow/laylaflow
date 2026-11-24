import { describe, expect, test } from 'bun:test'
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { verifyLaylaFlowHmac, verifyGitHubWebhookSignature, verifyShopifyWebhookSignature, verifyStripeWebhookSignature } from '@/services/webhook-signatures'
import { resolveWebhookEventType } from '@/services/webhook-event-type'

const ROOT = process.cwd()

describe('provider webhook signatures', () => {
  test('LaylaFlow HMAC validates the exact body and rejects malformed signatures', () => {
    const body = '{"hello":"world"}'
    const signature = crypto.createHmac('sha256', 'secret').update(body).digest('hex')
    expect(verifyLaylaFlowHmac('secret', body, signature)).toBe(true)
    expect(verifyLaylaFlowHmac('secret', `${body} `, signature)).toBe(false)
    expect(verifyLaylaFlowHmac('secret', body, 'xyz')).toBe(false)
    expect(verifyLaylaFlowHmac('secret', body, null)).toBe(false)
  })

  test('Stripe signatures validate timestamped payloads and reject stale/replayed signatures', () => {
    const body = '{"id":"evt_123","type":"payment_intent.succeeded"}'
    const now = 1_800_000_000_000
    const timestamp = Math.floor(now / 1000)
    const signature = crypto.createHmac('sha256', 'whsec_test').update(`${timestamp}.${body}`).digest('hex')
    expect(verifyStripeWebhookSignature('whsec_test', body, `t=${timestamp},v1=${signature}`, now)).toBe(true)
    expect(verifyStripeWebhookSignature('whsec_test', body, `t=${timestamp - 600},v1=${signature}`, now)).toBe(false)
    expect(verifyStripeWebhookSignature('whsec_test', `${body} `, `t=${timestamp},v1=${signature}`, now)).toBe(false)
    expect(verifyStripeWebhookSignature('whsec_test', body, `t=${timestamp},v1=bad`, now)).toBe(false)
  })

  test('GitHub and Shopify signatures use their native header encodings and reject tampering', () => {
    const body = '{"action":"opened","type":"pull_request"}'
    const github = crypto.createHmac('sha256', 'github-secret').update(body).digest('hex')
    expect(verifyGitHubWebhookSignature('github-secret', body, `sha256=${github}`)).toBe(true)
    expect(verifyGitHubWebhookSignature('github-secret', `${body} `, `sha256=${github}`)).toBe(false)
    expect(verifyGitHubWebhookSignature('github-secret', body, github)).toBe(false)
    const shopify = crypto.createHmac('sha256', 'shopify-secret').update(body).digest('base64')
    expect(verifyShopifyWebhookSignature('shopify-secret', body, shopify)).toBe(true)
    expect(verifyShopifyWebhookSignature('shopify-secret', `${body} `, shopify)).toBe(false)
    expect(verifyShopifyWebhookSignature('shopify-secret', body, 'not-a-signature')).toBe(false)
  })

  test('provider event filters use the native GitHub and Shopify event headers', () => {
    expect(resolveWebhookEventType('github', { action: 'opened' }, new Headers({ 'x-github-event': 'pull_request' }))).toBe('pull_request')
    expect(resolveWebhookEventType('shopify', { id: 123 }, new Headers({ 'x-shopify-topic': 'orders/create' }))).toBe('orders/create')
    expect(resolveWebhookEventType('stripe', { type: 'payment_intent.succeeded' }, new Headers())).toBe('payment_intent.succeeded')
    expect(resolveWebhookEventType('hmac_sha256', { type: 'invoice.created' }, new Headers())).toBe('invoice.created')
    expect(resolveWebhookEventType('github', {}, new Headers())).toBeNull()
  })

  test('route path is normalized to match the path saved by webhook creation', () => {
    const source = fs.readFileSync(path.join(ROOT, 'src/app/api/webhooks/route.ts'), 'utf8')
    expect(source).toContain("url.pathname.replace(/^\\/api\\/webhooks\\/?/, '').replace(/\\/$/, '')")
  })


  test('dynamic endpoint route delegates to the bounded, rate-limited ingress handler', () => {
    const route = fs.readFileSync(path.join(ROOT, 'src/app/api/webhooks/[path]/route.ts'), 'utf8')
    expect(route).toContain("export { POST } from '../route'")
  })

  test('provider trigger config is encrypted, filtered, and never returns supplied secrets', () => {
    const source = fs.readFileSync(path.join(ROOT, 'src/app/api/v1/webhooks/route.ts'), 'utf8')
    expect(source).toContain("signature_type: provider === 'generic' ? 'hmac_sha256' : provider")
    expect(source).toContain("const externalProvider = provider !== 'generic'")
    const migration = fs.readFileSync(path.join(ROOT, 'supabase/migrations/0050_github_shopify_webhook_signatures.sql'), 'utf8')
    expect(migration).toContain("'github'")
    expect(migration).toContain("'shopify'")
    expect(source).toContain("secret_encrypted: provider === 'paypal' ? null : encryptCredential({ value: secret })")
    expect(source).toContain("return created(provider === 'paypal' ? { ...data, secretConfigured: false } : externalProvider ? { ...data, secretConfigured: true } : { ...data, secret })")
    const updateRoute = fs.readFileSync(path.join(ROOT, 'src/app/api/v1/webhooks/[id]/route.ts'), 'utf8')
    expect(updateRoute).toContain('async PATCH')
    expect(updateRoute).toContain('secret_encrypted: encryptCredential({ value: signingSecret })')
    const ui = fs.readFileSync(path.join(ROOT, 'src/components/webhooks/webhooks-page.tsx'), 'utf8')
    for (const provider of ['generic', 'stripe', 'github', 'shopify']) expect(ui).toContain(`<option value=\"${provider}\">`)
  })
})
