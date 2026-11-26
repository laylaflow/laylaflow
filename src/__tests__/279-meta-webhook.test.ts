import { describe, expect, it } from 'bun:test'
import crypto from 'node:crypto'
import { readFileSync } from 'node:fs'
import { verifyMetaWebhookSignature, verifyMetaVerifyToken } from '@/services/webhook-signatures'
import { resolveWebhookEventType, resolveMetaDeliveryKey } from '@/services/webhook-event-type'

const waBody = { object: 'whatsapp_business_account', entry: [{ id: '1', changes: [{ field: 'messages', value: { messages: [{ id: 'wamid.ABC', from: '1555', type: 'text', text: { body: 'hi' } }] } }] }] }

describe('Meta (WhatsApp/Instagram/Messenger) webhooks', () => {
  it('verifies X-Hub-Signature-256 with the app secret and rejects tampering', () => {
    const body = JSON.stringify(waBody)
    const sig = 'sha256=' + crypto.createHmac('sha256', 'appsecret').update(body).digest('hex')
    expect(verifyMetaWebhookSignature('appsecret', body, sig)).toBe(true)
    expect(verifyMetaWebhookSignature('appsecret', body + ' ', sig)).toBe(false)
    expect(verifyMetaWebhookSignature('other', body, sig)).toBe(false)
    expect(verifyMetaWebhookSignature('appsecret', body, null)).toBe(false)
  })

  it('checks the GET verify token in constant time and rejects empty/mismatched tokens', () => {
    expect(verifyMetaVerifyToken('s3cret', 's3cret')).toBe(true)
    expect(verifyMetaVerifyToken('s3cret', 'nope')).toBe(false)
    expect(verifyMetaVerifyToken('s3cret', null)).toBe(false)
    expect(verifyMetaVerifyToken('', '')).toBe(false)
  })

  it('resolves event type and a stable delivery key from the signed body', () => {
    expect(resolveWebhookEventType('meta', waBody, new Headers())).toBe('messages')
    expect(resolveMetaDeliveryKey(waBody)).toBe('meta:wamid.ABC')
    const dm = { object: 'instagram', entry: [{ id: '1', messaging: [{ message: { mid: 'm_1', text: 'yo' } }] }] }
    expect(resolveWebhookEventType('meta', dm, new Headers())).toBe('messaging')
    expect(resolveMetaDeliveryKey(dm)).toBe('meta:m_1')
    const comment = { object: 'instagram', entry: [{ id: '1', changes: [{ field: 'comments', value: { id: 'c1', text: 'hello' } }] }] }
    expect(resolveWebhookEventType('meta', comment, new Headers())).toBe('comments')
    expect(resolveMetaDeliveryKey(comment)).toBe('meta:c1')
    expect(resolveMetaDeliveryKey({})).toBeNull()
  })

  it('test-event route signs meta deliveries with x-hub-signature-256', () => {
    const route = readFileSync('src/app/api/v1/webhooks/[id]/test-event/route.ts', 'utf8')
    expect(route).toContain("provider === 'meta'")
    expect(route).toContain("headers.set('x-hub-signature-256', `sha256=${hmac(secret, body)}`)")
  })

  it('create schema lists meta and requires a signing secret for it', () => {
    const v = readFileSync('src/lib/validations.ts', 'utf8')
    expect(v).toContain("'paypal', 'meta'])")
    expect(v).toContain("value.provider !== 'paypal' && !value.signingSecret")
  })

  it('wires the GET handshake, ingress branch and DB constraint', () => {
    const route = readFileSync('src/app/api/webhooks/route.ts', 'utf8')
    expect(route).toContain("signatureType === 'meta'")
    expect(route).toContain("'hub.challenge'")
    const handler = readFileSync('src/services/webhook-handler.ts', 'utf8')
    expect(handler).toContain("signatureType === 'meta'")
    const migration = readFileSync('supabase/migrations/0164_webhook_signature_types.sql', 'utf8')
    for (const t of ['meta', 'telegram', 'paypal']) expect(migration).toContain(`'${t}'`)
  })
})
