import { describe, expect, it } from 'bun:test'
import crypto from 'node:crypto'
import { readFileSync } from 'node:fs'
import {
  answerMetaHandshake, checkMetaSignature, leadNoticeKey, metaWebhookConfig, parseLeadgenNotices,
} from '@/services/meta-leadgen-webhook'
import { subscribePageToLeadgen } from '@/services/meta-oauth'

const notice = (overrides: Record<string, unknown> = {}) => ({
  object: 'page',
  entry: [{ id: '100200', time: 1, changes: [{ field: 'leadgen', value: { leadgen_id: '444555666', form_id: '123456789', page_id: '100200', created_time: 1700000000, ...overrides } }] }],
})
const sign = (secret: string, body: string) => 'sha256=' + crypto.createHmac('sha256', secret).update(body).digest('hex')

describe('Lead Ads webhook', () => {
  it('only works once the app secret and verify token are configured', () => {
    expect(metaWebhookConfig({ META_APP_SECRET: 's', META_WEBHOOK_VERIFY_TOKEN: 't' })).toEqual({ configured: true, appSecret: 's', verifyToken: 't' })
    expect(metaWebhookConfig({ META_APP_SECRET: 's' }).configured).toBe(false)
    expect(metaWebhookConfig({}).configured).toBe(false)
  })

  it('answers the subscription handshake only for the right token and a safe challenge', () => {
    const ask = (q: Record<string, string>) => answerMetaHandshake(new URLSearchParams(q), 'verify-me')
    expect(ask({ 'hub.mode': 'subscribe', 'hub.verify_token': 'verify-me', 'hub.challenge': '1158201444' })).toBe('1158201444')
    expect(ask({ 'hub.mode': 'subscribe', 'hub.verify_token': 'wrong', 'hub.challenge': '1' })).toBeNull()
    expect(ask({ 'hub.mode': 'unsubscribe', 'hub.verify_token': 'verify-me', 'hub.challenge': '1' })).toBeNull()
    expect(ask({ 'hub.mode': 'subscribe', 'hub.verify_token': 'verify-me', 'hub.challenge': '<script>' })).toBeNull()
  })

  it('validates the body signature and rejects missing, wrong or tampered signatures', () => {
    const body = JSON.stringify(notice())
    expect(checkMetaSignature('app-secret', body, sign('app-secret', body))).toEqual({ ok: true })
    expect(checkMetaSignature('app-secret', body, null)).toEqual({ ok: false, reason: 'missing_signature' })
    expect(checkMetaSignature('app-secret', body, sign('other', body))).toEqual({ ok: false, reason: 'bad_signature' })
    expect(checkMetaSignature('app-secret', body + ' ', sign('app-secret', body))).toEqual({ ok: false, reason: 'bad_signature' })
  })

  it('extracts lead notices, ignores other fields and malformed ids, and merges duplicates in one delivery', () => {
    expect(parseLeadgenNotices(notice())).toEqual([{ leadId: '444555666', formId: '123456789', pageId: '100200', createdTime: 1700000000 }])
    expect(parseLeadgenNotices({ ...notice(), object: 'instagram' })).toEqual([])
    expect(parseLeadgenNotices(notice({ form_id: 'abc' }))).toEqual([])
    expect(parseLeadgenNotices(notice({ leadgen_id: '../1' }))).toEqual([])
    expect(parseLeadgenNotices('nope')).toEqual([])
    const twice = { object: 'page', entry: [...notice().entry, ...notice().entry] }
    expect(parseLeadgenNotices(twice)).toHaveLength(1)
    expect(leadNoticeKey(parseLeadgenNotices(notice())[0])).toBe(leadNoticeKey(parseLeadgenNotices(notice())[0]))
  })

  it('subscribes a Page to leadgen with its own token in a header and reports failures plainly', async () => {
    const page = { id: '100200', name: 'Shop', accessToken: 'page-token', instagramAccountId: null, instagramUsername: null }
    let seen = null as { url: string; auth: string | null; body: string } | null
    const ok = await subscribePageToLeadgen(page, async (input, init) => {
      seen = { url: String(input), auth: new Headers(init?.headers).get('authorization'), body: String(init?.body) }
      return new Response(JSON.stringify({ success: true }), { status: 200 })
    })
    expect(ok).toBeNull()
    expect(seen as unknown).toEqual({ url: 'https://graph.facebook.com/v25.0/100200/subscribed_apps', auth: 'Bearer page-token', body: 'subscribed_fields=leadgen' })
    const denied = await subscribePageToLeadgen(page, async () => new Response(JSON.stringify({ error: { message: 'Permissions error' } }), { status: 403 }))
    expect(denied).toBe('Permissions error')
    const down = await subscribePageToLeadgen(page, async () => { throw new Error('network down') })
    expect(down).toBe('network down')
  })

  it('wires the route to verify the signature before parsing and to answer 5xx so Meta retries', () => {
    const route = readFileSync('src/app/api/webhooks/meta-leads/route.ts', 'utf8')
    expect(route.indexOf('checkMetaSignature')).toBeGreaterThan(0)
    expect(route.indexOf('checkMetaSignature')).toBeLessThan(route.indexOf('JSON.parse'))
    expect(route).toContain('{ status: 500 }')
    expect(route).toContain('correlationId')
  })
})
