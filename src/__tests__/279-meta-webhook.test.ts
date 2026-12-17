import { describe, expect, it } from 'bun:test'
import crypto from 'node:crypto'
import { readFileSync } from 'node:fs'
import { verifyMetaWebhookSignature, verifyMetaVerifyToken, metaEndpointVerifyToken } from '@/services/webhook-signatures'
import { resolveWebhookEventType, resolveMetaDeliveryKey, resolveMetaEventTypes, filterMetaWebhookPayload } from '@/services/webhook-event-type'
import { normalizeMetaSocialEvents } from '@/services/social-event-normalizer'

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

  it('resolves every event type and filters mixed Meta batches by the configured allowlist', () => {
    const batch = {
      object: 'page',
      entry: [
        { id: 'page-1', changes: [
          { field: 'comments', value: { id: 'comment-1', text: 'hello' } },
          { field: 'feed', value: { item: 'comment', verb: 'add', id: 'comment-2', message: 'another' } },
        ], messaging: [{ message: { mid: 'messenger-1', text: 'hello' } }] },
        { id: 'page-2', changes: [{ field: 'messages', value: { messages: [{ id: 'wamid-1', type: 'text', text: { body: 'WhatsApp' } }] } }] },
      ],
    }
    expect(resolveMetaEventTypes(batch)).toEqual(['comments', 'feed', 'messaging', 'messages'])
    expect(resolveWebhookEventType('meta', batch, new Headers())).toBe('comments')

    const commentsOnly = filterMetaWebhookPayload(batch, ['comments', 'feed']) as { entry: Array<Record<string, unknown>> }
    const firstEntry = commentsOnly.entry[0]
    const secondEntry = commentsOnly.entry[1]
    expect((firstEntry.changes as Array<Record<string, unknown>>).map(change => change.field)).toEqual(['comments', 'feed'])
    expect(firstEntry.messaging).toEqual([])
    expect(secondEntry.changes).toEqual([])
    expect(normalizeMetaSocialEvents(commentsOnly).map(event => event.sourceEventType)).toEqual(['comments', 'feed'])
  })

  it('does not deduplicate a WhatsApp delivery status as the original inbound message', () => {
    const message = {
      object: 'whatsapp_business_account',
      entry: [{ changes: [{ field: 'messages', value: { messages: [{ id: 'wamid-shared' }] } }] }],
    }
    const status = {
      object: 'whatsapp_business_account',
      entry: [{ changes: [{ field: 'messages', value: { statuses: [{ id: 'wamid-shared', status: 'delivered' }] } }] }],
    }
    const combined = {
      object: 'whatsapp_business_account',
      entry: [{ changes: [{ field: 'messages', value: { messages: [{ id: 'wamid-shared' }], statuses: [{ id: 'wamid-shared', status: 'delivered' }] } }] }],
    }
    expect(resolveMetaDeliveryKey(message)).toBe('meta:wamid-shared')
    expect(resolveMetaDeliveryKey(status)).toBe('meta:status:wamid-shared')
    expect(resolveMetaDeliveryKey(combined)).toMatch(/^meta:batch:/)
  })

  it('uses a stable composite identity for Meta batches instead of only the first event ID', () => {
    const first = {
      object: 'whatsapp_business_account',
      entry: [{ id: 'business-1', changes: [{ field: 'messages', value: { messages: [{ id: 'm1' }, { id: 'm2' }] } }] }],
    }
    const reordered = {
      object: 'whatsapp_business_account',
      entry: [{ id: 'business-1', changes: [{ field: 'messages', value: { messages: [{ id: 'm2' }, { id: 'm1' }] } }] }],
    }
    const extended = {
      object: 'whatsapp_business_account',
      entry: [{ id: 'business-1', changes: [{ field: 'messages', value: { messages: [{ id: 'm1' }, { id: 'm2' }, { id: 'm3' }] } }] }],
    }
    const key = resolveMetaDeliveryKey(first)
    expect(key).toMatch(/^meta:batch:/)
    expect(resolveMetaDeliveryKey(reordered)).toBe(key)
    expect(resolveMetaDeliveryKey(extended)).not.toBe(key)
  })

  it('test-event route signs meta deliveries with x-hub-signature-256', () => {
    const route = readFileSync('src/app/api/v1/webhooks/[id]/test-event/route.ts', 'utf8')
    expect(route).toContain("provider === 'meta'")
    expect(route).toContain("headers.set('x-hub-signature-256', `sha256=${hmac(secret, body)}`)")
  })

  it('create schema lists meta and requires a signing secret for it', () => {
    const v = readFileSync('src/lib/validations.ts', 'utf8')
    expect(v).toContain("'paypal', 'meta', 'paystack', 'flutterwave'])")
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

describe('per-endpoint Meta verify token', () => {
  it('is derived, differs from the app secret, and is bound to one endpoint', () => {
    const a = metaEndpointVerifyToken('app-secret', 'endpoint-a')
    expect(a).toMatch(/^[0-9a-f]{64}$/)
    expect(a).not.toContain('app-secret')
    expect(a).toBe(metaEndpointVerifyToken('app-secret', 'endpoint-a'))
    expect(a).not.toBe(metaEndpointVerifyToken('app-secret', 'endpoint-b'))
    expect(verifyMetaVerifyToken(a, a)).toBe(true)
    expect(verifyMetaVerifyToken(a, 'app-secret')).toBe(false)
  })
})
