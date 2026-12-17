import { afterEach, beforeEach, describe, expect, it } from 'bun:test'
import crypto from 'node:crypto'
import { supabaseAdmin, TABLES } from '@/lib/db'
import { handleIncomingWebhook } from '@/services/webhook-handler'
import { verifyLaylaFlowTimestampedHmac } from '@/services/webhook-signatures'
import { createFakeSupabaseFrom, type FakeRow } from './supabase-mock'

const secret = 'b'.repeat(64)
const body = JSON.stringify({ event: 'order.created', total: 42 })
const nowSec = () => Math.floor(Date.now() / 1000)
const sign = (ts: number | string, payload = body) =>
  crypto.createHmac('sha256', secret).update(`${ts}.${payload}`).digest('hex')

describe('verifyLaylaFlowTimestampedHmac', () => {
  const now = Date.UTC(2026, 10, 4, 12, 0, 0)
  const ts = Math.floor(now / 1000)

  it('accepts a fresh, correctly signed request', () => {
    expect(verifyLaylaFlowTimestampedHmac(secret, body, sign(ts), String(ts), now)).toBe(true)
  })
  it('rejects stale and far-future timestamps', () => {
    const old = ts - 6 * 60
    const future = ts + 6 * 60
    expect(verifyLaylaFlowTimestampedHmac(secret, body, sign(old), String(old), now)).toBe(false)
    expect(verifyLaylaFlowTimestampedHmac(secret, body, sign(future), String(future), now)).toBe(false)
  })
  it('rejects a captured signature paired with a refreshed timestamp', () => {
    const old = ts - 3600
    expect(verifyLaylaFlowTimestampedHmac(secret, body, sign(old), String(ts), now)).toBe(false)
  })
  it('rejects a body-only legacy signature and malformed timestamps', () => {
    const legacy = crypto.createHmac('sha256', secret).update(body).digest('hex')
    expect(verifyLaylaFlowTimestampedHmac(secret, body, legacy, String(ts), now)).toBe(false)
    for (const bad of [null, '', 'abc', '-5', '0', '1e9', '9'.repeat(20)]) {
      expect(verifyLaylaFlowTimestampedHmac(secret, body, sign(ts), bad, now)).toBe(false)
    }
  })
})

describe('verifyLaylaFlowTimestampedHmac tolerance boundary', () => {
  const now = Date.UTC(2026, 10, 4, 12, 0, 0)
  const ts = Math.floor(now / 1000)

  it('accepts a timestamp exactly 5 minutes old or ahead, and rejects one second beyond', () => {
    for (const skew of [-300, 300]) {
      const t = ts + skew
      expect(verifyLaylaFlowTimestampedHmac(secret, body, sign(t), String(t), now)).toBe(true)
    }
    for (const skew of [-301, 301]) {
      const t = ts + skew
      expect(verifyLaylaFlowTimestampedHmac(secret, body, sign(t), String(t), now)).toBe(false)
    }
  })
})

describe('handleIncomingWebhook replay protection', () => {
  const rows: Record<string, FakeRow[]> = {}
  const reserved = new Map<string, string>()
  let reserveKeys: string[] = []
  let attaches = 0
  let failFinish = false
  let failAttach = false
  let failExecutionStop = false
  let finishAttempts = 0
  let reconciliationAttempts = 0
  let releases = 0
  const realFrom = (supabaseAdmin as any).from
  const realRpc = (supabaseAdmin as any).rpc

  beforeEach(() => {
    delete process.env.WEBHOOK_REQUIRE_TIMESTAMP
    for (const k of Object.keys(rows)) delete rows[k]
    rows[TABLES.webhooks] = [{ id: 'wh-r', path: 'replay-hook', is_active: true, secret, workflow_id: 'wf-r', project_id: 'proj-r' }]
    rows[TABLES.workflows] = [{
      id: 'wf-r', project_id: 'proj-r', is_active: true, is_valid: true, version: 1,
      definition: { nodes: [{ id: 't1', type: 'webhook_trigger', position: { x: 0, y: 0 }, data: { path: 'replay-hook' } }], edges: [], variables: [] },
    }]
    rows[TABLES.projects] = [{ id: 'proj-r', org_id: 'org-r' }]
    rows[TABLES.organizations] = [{ id: 'org-r', plan: 'free', subscription_status: null, current_period_end: null, plan_code: null }]
    rows[TABLES.executions] = []
    reserved.clear(); reserveKeys = []; attaches = 0
    failFinish = false; failAttach = false; failExecutionStop = false; finishAttempts = 0; reconciliationAttempts = 0; releases = 0
    const fakeFrom = createFakeSupabaseFrom(rows)
    ;(supabaseAdmin as any).from = (table: string) => {
      const query: any = fakeFrom(table)
      if (table === TABLES.executions) {
        const update = query.update.bind(query)
        query.update = (patch: Record<string, unknown>) => {
          update(patch)
          if (patch.status === 'failed' && failExecutionStop) {
            query.maybeSingle = async () => ({ data: null, error: { message: 'execution state update unavailable' } })
          }
          return query
        }
      }
      return query
    }
    ;(supabaseAdmin as any).rpc = async (name: string, args: Record<string, string>) => {
      if (name === 'reserve_webhook_delivery') {
        reserveKeys.push(args.p_idempotency_key)
        const existing = reserved.get(args.p_idempotency_key)
        if (existing) return { data: { reserved: false, execution_id: existing }, error: null }
        reserved.set(args.p_idempotency_key, args.p_execution_id)
        return { data: { reserved: true, execution_id: args.p_execution_id }, error: null }
      }
      if (name === 'attach_webhook_delivery') { attaches++; return { data: !failAttach, error: null } }
      if (name === 'finish_webhook_delivery') {
        finishAttempts++
        return failFinish
          ? { data: false, error: { message: 'temporary database failure' } }
          : { data: true, error: null }
      }
      if (name === 'reconcile_webhook_deliveries') { reconciliationAttempts++; return { data: 0, error: null } }
      if (name === 'release_webhook_delivery') { releases++; return { data: true, error: null } }
      return { data: true, error: null }
    }
  })
  afterEach(() => {
    delete process.env.WEBHOOK_REQUIRE_TIMESTAMP
    ;(supabaseAdmin as any).from = realFrom
    ;(supabaseAdmin as any).rpc = realRpc
  })

  const headers = (ts: number | string, sig: string, extra: Record<string, string> = {}) =>
    new Headers({ 'x-webhook-timestamp': String(ts), 'x-webhook-signature': sig, ...extra })

  it('accepts a fresh timestamped request', async () => {
    const ts = nowSec()
    const result = await handleIncomingWebhook('replay-hook', body, headers(ts, sign(ts)))
    expect(result.statusCode).toBe(200)
  })

  it('preserves the reservation when attachment fails and the execution cannot be marked failed', async () => {
    failAttach = true
    failExecutionStop = true
    const ts = nowSec()
    const result = await handleIncomingWebhook('replay-hook', body, headers(ts, sign(ts)))

    expect(result.statusCode).toBe(202)
    expect(result.message).toContain('execution recovery is pending')
    expect(result.executionId).toBeDefined()
    expect(reserved.get(`sig:${sign(ts)}`)).toBe(result.executionId)
    expect(attaches).toBe(1)
    expect(releases).toBe(0)
    expect(rows[TABLES.executions]).toHaveLength(1)
    expect(rows[TABLES.executions][0].status).toBe('pending')
  })

  it('acknowledges a durable delivery when ledger finalization needs recovery', async () => {
    failFinish = true
    const ts = nowSec()
    const result = await handleIncomingWebhook('replay-hook', body, headers(ts, sign(ts)))

    expect(result.statusCode).toBe(202)
    expect(result.message).toContain('finalization is pending recovery')
    expect(result.executionId).toBeDefined()
    expect(reserved.get(`sig:${sign(ts)}`)).toBe(result.executionId)
    expect(attaches).toBe(1)
    expect(finishAttempts).toBe(1)
    expect(reconciliationAttempts).toBe(1)
    expect(releases).toBe(0)
  })

  it('rejects an expired timestamped request with 401', async () => {
    const ts = nowSec() - 3600
    const result = await handleIncomingWebhook('replay-hook', body, headers(ts, sign(ts)))
    expect(result.statusCode).toBe(401)
    expect(attaches).toBe(0)
  })

  it('does not run a replay twice, even when an unsigned delivery header is changed', async () => {
    const ts = nowSec()
    const sig = sign(ts)
    const first = await handleIncomingWebhook('replay-hook', body, headers(ts, sig, { 'x-webhook-id': 'one' }))
    const replay = await handleIncomingWebhook('replay-hook', body, headers(ts, sig, { 'x-webhook-id': 'two', 'idempotency-key': 'three' }))
    expect(first.statusCode).toBe(200)
    expect(replay.statusCode).toBe(202)
    expect(replay.executionId).toBe(first.executionId)
    expect(attaches).toBe(1)
    expect(new Set(reserveKeys).size).toBe(1)
    expect(reserveKeys[0]).toBe(`sig:${sig}`)
  })

  it('uses Telegram update_id as the stable authenticated delivery identity', async () => {
    rows[TABLES.webhooks][0].signature_type = 'telegram'
    const update = JSON.stringify({ update_id: 987654321, message: { text: 'hello' } })
    const telegramHeaders = () => new Headers({ 'x-telegram-bot-api-secret-token': secret })
    const first = await handleIncomingWebhook('replay-hook', update, telegramHeaders())
    const replay = await handleIncomingWebhook('replay-hook', update, telegramHeaders())
    expect(first.statusCode).toBe(200)
    expect(replay.statusCode).toBe(202)
    expect(replay.executionId).toBe(first.executionId)
    // Every delivery reserves its identity; the second reservation is what returns the first execution.
    expect(reserveKeys).toEqual(['telegram:987654321', 'telegram:987654321'])
    expect(attaches).toBe(1)
  })

  it('accepts Twilio form callbacks and deduplicates by message SID plus status', async () => {
    rows[TABLES.webhooks][0].signature_type = 'twilio'
    rows[TABLES.webhooks][0].event_types = ['message.received']
    const requestUrl = 'https://hooks.example.test/api/webhooks/replay-hook?tenant=acme'
    const form = new URLSearchParams({
      MessageSid: 'SM00000000000000000000000000000001',
      From: '+15551234567',
      To: '+15557654321',
      Body: 'hello from Twilio',
    })
    const rawBody = form.toString()
    const signed = requestUrl + Array.from(form.entries())
      .sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)
      .map(([key, value]) => key + value)
      .join('')
    const signature = crypto.createHmac('sha1', secret).update(signed).digest('base64')
    const twilioHeaders = () => new Headers({
      'content-type': 'application/x-www-form-urlencoded',
      'x-twilio-signature': signature,
    })

    const first = await handleIncomingWebhook('replay-hook', rawBody, twilioHeaders(), requestUrl)
    const duplicate = await handleIncomingWebhook('replay-hook', rawBody, twilioHeaders(), requestUrl)
    expect(first.statusCode).toBe(200)
    expect(first.executionId).toBeDefined()
    expect(duplicate.statusCode).toBe(202)
    expect(duplicate.executionId).toBe(first.executionId)
    expect(reserveKeys).toEqual([
      'twilio:message:SM00000000000000000000000000000001:received',
      'twilio:message:SM00000000000000000000000000000001:received',
    ])
    expect(attaches).toBe(1)
  })

  it('treats distinct Twilio message status callbacks as separate events', async () => {
    rows[TABLES.webhooks][0].signature_type = 'twilio'
    const requestUrl = 'https://hooks.example.test/api/webhooks/replay-hook'
    const deliver = async (status: string) => {
      const form = new URLSearchParams({
        MessageSid: 'SM00000000000000000000000000000002',
        MessageStatus: status,
        Body: 'status callback',
      })
      const rawBody = form.toString()
      const signed = requestUrl + Array.from(form.entries())
        .sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)
        .map(([key, value]) => key + value)
        .join('')
      const signature = crypto.createHmac('sha1', secret).update(signed).digest('base64')
      return handleIncomingWebhook('replay-hook', rawBody, new Headers({
        'content-type': 'application/x-www-form-urlencoded',
        'x-twilio-signature': signature,
      }), requestUrl)
    }

    const queued = await deliver('queued')
    const sent = await deliver('sent')
    expect(queued.statusCode).toBe(200)
    expect(sent.statusCode).toBe(200)
    expect(queued.executionId).not.toBe(sent.executionId)
    expect(reserveKeys).toEqual([
      'twilio:message:SM00000000000000000000000000000002:queued',
      'twilio:message:SM00000000000000000000000000000002:sent',
    ])
  })

  it('deduplicates signed Twilio JSON callbacks without a native resource SID', async () => {
    rows[TABLES.webhooks][0].signature_type = 'twilio'
    rows[TABLES.webhooks][0].event_types = []
    const rawBody = JSON.stringify({ test: true, custom_callback: 'opaque' })
    const bodyHash = crypto.createHash('sha256').update(rawBody).digest('hex')
    const requestUrl = 'https://hooks.example.test/api/webhooks/replay-hook?bodySHA256=' + bodyHash
    const signature = crypto.createHmac('sha1', secret).update(requestUrl).digest('base64')
    const twilioHeaders = () => new Headers({
      'content-type': 'application/json',
      'x-twilio-signature': signature,
    })

    const first = await handleIncomingWebhook('replay-hook', rawBody, twilioHeaders(), requestUrl)
    const duplicate = await handleIncomingWebhook('replay-hook', rawBody, twilioHeaders(), requestUrl)
    expect(first.statusCode).toBe(200)
    expect(duplicate.statusCode).toBe(202)
    expect(duplicate.executionId).toBe(first.executionId)
    expect(reserveKeys).toEqual(['sig:' + signature, 'sig:' + signature])
    expect(attaches).toBe(1)
  })

  it('accepts native Typeform form_response deliveries and deduplicates by signed event_id', async () => {
    rows[TABLES.webhooks][0].signature_type = 'typeform'
    rows[TABLES.webhooks][0].event_types = ['form_response']
    const rawBody = JSON.stringify({
      event_id: 'typeform-response-123',
      event_type: 'form_response',
      form_response: {
        form_id: 'form-123',
        token: 'response-token-123',
        submitted_at: '2026-11-23T10:00:00Z',
        answers: [],
      },
    })
    const signature = 'sha256=' + crypto.createHmac('sha256', secret).update(rawBody).digest('base64')
    const typeformHeaders = () => new Headers({
      'content-type': 'application/json',
      'typeform-signature': signature,
    })
    const first = await handleIncomingWebhook('replay-hook', rawBody, typeformHeaders())
    const duplicate = await handleIncomingWebhook('replay-hook', rawBody, typeformHeaders())
    expect(first.statusCode).toBe(200)
    expect(duplicate.statusCode).toBe(202)
    expect(duplicate.executionId).toBe(first.executionId)
    expect(reserveKeys).toEqual(['typeform-response-123', 'typeform-response-123'])
    expect(attaches).toBe(1)
  })

  it('deduplicates Calendly retries by signed invitee URI despite fresh delivery timestamps', async () => {
    rows[TABLES.webhooks][0].signature_type = 'calendly'
    rows[TABLES.webhooks][0].event_types = ['invitee.created']
    const rawBody = JSON.stringify({
      event: 'invitee.created',
      created_at: '2026-11-23T10:00:00.000000Z',
      created_by: 'https://api.calendly.com/users/user-123',
      payload: { uri: 'https://api.calendly.com/scheduled_events/event-123/invitees/invitee-456' },
    })
    const deliver = async (timestamp: number) => {
      const signature = crypto.createHmac('sha256', secret).update(String(timestamp) + '.' + rawBody).digest('hex')
      return handleIncomingWebhook('replay-hook', rawBody, new Headers({
        'calendly-webhook-signature': 't=' + timestamp + ',v1=' + signature,
        'content-type': 'application/json',
      }))
    }
    const first = await deliver(nowSec())
    const retry = await deliver(nowSec() + 1)
    expect(first.statusCode).toBe(200)
    expect(retry.statusCode).toBe(202)
    expect(retry.executionId).toBe(first.executionId)
    expect(reserveKeys).toEqual([
      'calendly:invitee.created:https://api.calendly.com/scheduled_events/event-123/invitees/invitee-456',
      'calendly:invitee.created:https://api.calendly.com/scheduled_events/event-123/invitees/invitee-456',
    ])
    expect(attaches).toBe(1)
  })

  it('accepts native Razorpay events and does not trust the unsigned event-id header for deduplication', async () => {
    rows[TABLES.webhooks][0].signature_type = 'razorpay'
    rows[TABLES.webhooks][0].event_types = ['payment.captured']
    const rawBody = JSON.stringify({
      entity: 'event',
      account_id: 'acc_123',
      event: 'payment.captured',
      contains: ['payment'],
      payload: { payment: { entity: { id: 'pay_123', amount: 100, currency: 'INR' } } },
      created_at: nowSec(),
    })
    const signature = crypto.createHmac('sha256', secret).update(rawBody).digest('hex')
    const deliver = (eventId: string) => handleIncomingWebhook('replay-hook', rawBody, new Headers({
      'x-razorpay-signature': signature,
      'x-razorpay-event-id': eventId,
      'content-type': 'application/json',
    }))
    const first = await deliver('razorpay-event-1')
    const retry = await deliver('razorpay-event-2')
    expect(first.statusCode).toBe(200)
    expect(retry.statusCode).toBe(202)
    expect(retry.executionId).toBe(first.executionId)
    expect(reserveKeys).toEqual(['sig:' + signature, 'sig:' + signature])
    expect(attaches).toBe(1)
  })

  it('accepts BigCommerce Standard Webhooks callbacks and deduplicates by signed message ID', async () => {
    rows[TABLES.webhooks][0].signature_type = 'bigcommerce'
    rows[TABLES.webhooks][0].event_types = ['store/order/created']
    const rawBody = JSON.stringify({
      producer: 'stores/abc123',
      scope: 'store/order/created',
      store_id: '1025646',
      data: { type: 'order', id: 250 },
      hash: 'dd70c0976e06b67aaf671e73f49dcb79230ebf9d',
      created_at: nowSec(),
    })
    const messageId = 'msg_bigcommerce_retry_123'
    const timestamp = String(nowSec())
    const signature = 'v1,' + crypto.createHmac('sha256', secret).update(messageId + '.' + timestamp + '.' + rawBody).digest('base64')
    const bcHeaders = (id = messageId) => new Headers({
      'content-type': 'application/json',
      'webhook-id': id,
      'webhook-timestamp': timestamp,
      'webhook-signature': signature,
    })
    const first = await handleIncomingWebhook('replay-hook', rawBody, bcHeaders())
    const duplicate = await handleIncomingWebhook('replay-hook', rawBody, bcHeaders())
    expect(first.statusCode).toBe(200)
    expect(duplicate.statusCode).toBe(202)
    expect(duplicate.executionId).toBe(first.executionId)
    expect(reserveKeys).toEqual(['bigcommerce:' + messageId, 'bigcommerce:' + messageId])
    expect(attaches).toBe(1)

    const forgedId = await handleIncomingWebhook('replay-hook', rawBody, bcHeaders('msg_forged'))
    expect(forgedId.statusCode).toBe(401)
    expect(attaches).toBe(1)
  })

  it('accepts Mailchimp form callbacks and deduplicates the same contact event', async () => {
    rows[TABLES.webhooks][0].signature_type = 'mailchimp'
    rows[TABLES.webhooks][0].event_types = ['subscribe']
    const timestamp = nowSec()
    const firedAt = '2026-11-23 10:00:00'
    const form = new URLSearchParams({
      type: 'subscribe',
      fired_at: firedAt,
      'data[id]': 'contact-123',
      'data[email]': 'subscriber@example.com',
      'data[merges][FNAME]': 'Ada',
    })
    const rawBody = form.toString()
    const signature = crypto.createHmac('sha256', secret).update(`${timestamp}.${rawBody}`).digest('hex')
    const mailchimpHeaders = () => new Headers({
      'content-type': 'application/x-www-form-urlencoded',
      'x-mailchimp-signature': `t=${timestamp},v1=${signature}`,
    })

    const first = await handleIncomingWebhook('replay-hook', rawBody, mailchimpHeaders())
    const duplicate = await handleIncomingWebhook('replay-hook', rawBody, mailchimpHeaders())
    expect(first.statusCode).toBe(200)
    expect(first.executionId).toBeDefined()
    expect(duplicate.statusCode).toBe(202)
    expect(duplicate.executionId).toBe(first.executionId)
    expect(reserveKeys).toEqual([
      `mailchimp:subscribe:${firedAt}:contact-123`,
      `mailchimp:subscribe:${firedAt}:contact-123`,
    ])
    expect(attaches).toBe(1)
  })

  it('validates Klaviyo batch metadata, filters topics, and deduplicates by event IDs', async () => {
    rows[TABLES.webhooks][0].signature_type = 'klaviyo'
    rows[TABLES.webhooks][0].event_types = ['event:klaviyo.email_delivered']
    const webhookId = 'klaviyo-webhook-123'
    const timestamp = new Date().toUTCString()
    const rawBody = JSON.stringify({
      data: [
        { external_id: 'event-delivered-1', topic: 'event:klaviyo.email_delivered', payload: { data: { type: 'event', id: 'event-delivered-1' } } },
        { external_id: 'event-open-1', topic: 'event:klaviyo.opened_email', payload: { data: { type: 'event', id: 'event-open-1' } } },
      ],
      meta: { klaviyo_webhook_id: webhookId, timestamp, klaviyo_account_id: 'account-1' },
    })
    const signature = crypto.createHmac('sha256', secret).update(rawBody).update(timestamp).digest('hex')
    const klaviyoHeaders = (id = webhookId) => new Headers({
      'content-type': 'application/json',
      'klaviyo-signature': signature,
      'klaviyo-timestamp': timestamp,
      'klaviyo-webhook-id': id,
    })

    const first = await handleIncomingWebhook('replay-hook', rawBody, klaviyoHeaders())
    const duplicate = await handleIncomingWebhook('replay-hook', rawBody, klaviyoHeaders())
    expect(first.statusCode).toBe(200)
    expect(duplicate.statusCode).toBe(202)
    expect(duplicate.executionId).toBe(first.executionId)
    expect(reserveKeys).toHaveLength(2)
    expect(reserveKeys[0]).toMatch(/^klaviyo:klaviyo-webhook-123:/)
    expect(reserveKeys[1]).toBe(reserveKeys[0])
    expect(attaches).toBe(1)
  })

  it('rejects Klaviyo webhook ID header mismatches before execution', async () => {
    rows[TABLES.webhooks][0].signature_type = 'klaviyo'
    const webhookId = 'klaviyo-webhook-456'
    const timestamp = new Date().toUTCString()
    const rawBody = JSON.stringify({
      data: [{ external_id: 'event-1', topic: 'event:klaviyo.email_delivered', payload: { data: { type: 'event', id: 'event-1' } } }],
      meta: { klaviyo_webhook_id: webhookId },
    })
    const signature = crypto.createHmac('sha256', secret).update(rawBody).update(timestamp).digest('hex')
    const result = await handleIncomingWebhook('replay-hook', rawBody, new Headers({
      'klaviyo-signature': signature,
      'klaviyo-timestamp': timestamp,
      'klaviyo-webhook-id': 'forged-webhook-id',
    }))
    expect(result.statusCode).toBe(401)
    expect(attaches).toBe(0)
  })

  it('accepts native Intercom notifications and deduplicates by notification ID', async () => {
    rows[TABLES.webhooks][0].signature_type = 'intercom'
    rows[TABLES.webhooks][0].event_types = ['user.created']
    const rawBody = JSON.stringify({
      type: 'notification_event',
      id: 'notif_123456',
      topic: 'user.created',
      app_id: 'app_123',
      data: { type: 'notification_event_data', item: { type: 'user', id: 'user_123' } },
    })
    const signature = `sha1=${crypto.createHmac('sha1', secret).update(rawBody).digest('hex')}`
    const intercomHeaders = () => new Headers({ 'x-hub-signature': signature, 'content-type': 'application/json' })
    const first = await handleIncomingWebhook('replay-hook', rawBody, intercomHeaders())
    const duplicate = await handleIncomingWebhook('replay-hook', rawBody, intercomHeaders())
    expect(first.statusCode).toBe(200)
    expect(duplicate.statusCode).toBe(202)
    expect(duplicate.executionId).toBe(first.executionId)
    expect(reserveKeys).toEqual(['notif_123456', 'notif_123456'])
    expect(attaches).toBe(1)
  })

  it('accepts native Webflow form submissions and deduplicates by submission ID', async () => {
    rows[TABLES.webhooks][0].signature_type = 'webflow'
    rows[TABLES.webhooks][0].event_types = ['form_submission']
    const timestamp = String(Date.now())
    const rawBody = JSON.stringify({
      triggerType: 'form_submission',
      siteId: 'site-123',
      payload: { id: 'submission-123', formId: 'form-123', data: { email: 'test@example.com' } },
    })
    const signature = crypto.createHmac('sha256', secret).update(`${timestamp}:${rawBody}`).digest('hex')
    const webflowHeaders = () => new Headers({
      'x-webflow-signature': signature,
      'x-webflow-timestamp': timestamp,
      'content-type': 'application/json',
    })
    const first = await handleIncomingWebhook('replay-hook', rawBody, webflowHeaders())
    const duplicate = await handleIncomingWebhook('replay-hook', rawBody, webflowHeaders())
    expect(first.statusCode).toBe(200)
    expect(duplicate.statusCode).toBe(202)
    expect(duplicate.executionId).toBe(first.executionId)
    expect(reserveKeys).toEqual(['submission-123', 'submission-123'])
    expect(attaches).toBe(1)
  })

  it('does not trust the unsigned GitHub delivery header for replay identity', async () => {
    rows[TABLES.webhooks][0].signature_type = 'github'
    rows[TABLES.webhooks][0].event_types = ['push']
    const sig = `sha256=${crypto.createHmac('sha256', secret).update(body).digest('hex')}`
    const first = await handleIncomingWebhook('replay-hook', body, new Headers({
      'x-hub-signature-256': sig, 'x-github-event': 'issues', 'x-github-delivery': 'delivery-one',
    }))
    const replay = await handleIncomingWebhook('replay-hook', body, new Headers({
      'x-hub-signature-256': sig, 'x-github-event': 'issues', 'x-github-delivery': 'delivery-two',
    }))
    expect(first.statusCode).toBe(200)
    expect(replay.statusCode).toBe(202)
    expect(replay.executionId).toBe(first.executionId)
    expect(reserveKeys).toEqual([`sig:${sig}`, `sig:${sig}`])
    expect(attaches).toBe(1)
  })

  it('does not let the unsigned GitHub event header discard a valid signed delivery', async () => {
    rows[TABLES.webhooks][0].signature_type = 'github'
    rows[TABLES.webhooks][0].event_types = ['push']
    const sig = `sha256=${crypto.createHmac('sha256', secret).update(body).digest('hex')}`
    const result = await handleIncomingWebhook('replay-hook', body, new Headers({
      'x-hub-signature-256': sig, 'x-github-event': 'issues', 'x-github-delivery': 'delivery-spoofed',
    }))
    expect(result.statusCode).toBe(200)
    expect(attaches).toBe(1)
  })

  it('does not trust the unsigned Shopify delivery header for replay identity', async () => {
    rows[TABLES.webhooks][0].signature_type = 'shopify'
    rows[TABLES.webhooks][0].event_types = ['orders/create']
    const sig = crypto.createHmac('sha256', secret).update(body).digest('base64')
    const first = await handleIncomingWebhook('replay-hook', body, new Headers({
      'x-shopify-hmac-sha256': sig, 'x-shopify-topic': 'orders/create', 'x-shopify-webhook-id': 'delivery-one',
    }))
    const replay = await handleIncomingWebhook('replay-hook', body, new Headers({
      'x-shopify-hmac-sha256': sig, 'x-shopify-topic': 'orders/create', 'x-shopify-webhook-id': 'delivery-two',
    }))
    expect(first.statusCode).toBe(200)
    expect(replay.statusCode).toBe(202)
    expect(replay.executionId).toBe(first.executionId)
    expect(reserveKeys).toEqual([`sig:${sig}`, `sig:${sig}`])
    expect(attaches).toBe(1)
  })

  it('does not let the unsigned Shopify topic header discard a valid signed delivery', async () => {
    rows[TABLES.webhooks][0].signature_type = 'shopify'
    rows[TABLES.webhooks][0].event_types = ['orders/create']
    const sig = crypto.createHmac('sha256', secret).update(body).digest('base64')
    const result = await handleIncomingWebhook('replay-hook', body, new Headers({
      'x-shopify-hmac-sha256': sig, 'x-shopify-topic': 'products/update', 'x-shopify-webhook-id': 'delivery-spoofed',
    }))
    expect(result.statusCode).toBe(200)
    expect(attaches).toBe(1)
  })

  it('continues enforcing local filters for event types inside authenticated generic payloads', async () => {
    rows[TABLES.webhooks][0].event_types = ['invoice.created']
    const payload = JSON.stringify({ type: 'customer.updated', id: 'evt-123' })
    const ts = nowSec()
    const result = await handleIncomingWebhook('replay-hook', payload, headers(ts, sign(ts, payload)))
    expect(result.statusCode).toBe(202)
    expect(result.message).toContain('event filter')
    expect(attaches).toBe(0)
  })

  it('treats a new event (new timestamp) as a new delivery', async () => {
    const ts = nowSec()
    const a = await handleIncomingWebhook('replay-hook', body, headers(ts, sign(ts)))
    const b = await handleIncomingWebhook('replay-hook', body, headers(ts + 1, sign(ts + 1)))
    expect(a.statusCode).toBe(200)
    expect(b.statusCode).toBe(200)
    expect(attaches).toBe(2)
  })


  it('hashes oversized authenticated event identities instead of rejecting valid provider deliveries', async () => {
    const longEventId = 'provider-event-' + 'x'.repeat(512)
    const payload = JSON.stringify({ id: longEventId, type: 'custom.event' })
    const ts = nowSec()
    const signature = sign(ts, payload)
    const result = await handleIncomingWebhook('replay-hook', payload, headers(ts, signature))
    const bodyHash = crypto.createHash('sha256').update(payload).digest('hex')
    const expectedKey = 'sha256:' + crypto.createHash('sha256').update(`id:${longEventId}:${bodyHash}`).digest('hex')

    expect(result.statusCode).toBe(200)
    expect(result.executionId).toBeDefined()
    expect(reserveKeys).toEqual([expectedKey])
    expect(expectedKey.length).toBeLessThanOrEqual(200)
  })

  it('treats a record id as a delivery id only together with the exact body', async () => {
    const send = async (payload: string) => {
      const ts = nowSec()
      return handleIncomingWebhook('replay-hook', payload, headers(ts, sign(ts, payload)))
    }
    await send(JSON.stringify({ id: 'cust-1', status: 'new' }))
    await send(JSON.stringify({ id: 'cust-1', status: 'paid' }))
    await send(JSON.stringify({ id: 'cust-1', status: 'paid' }))
    expect(reserveKeys).toHaveLength(3)
    expect(reserveKeys[0]).not.toBe(reserveKeys[1])
    expect(reserveKeys[2]).toBe(reserveKeys[1])
  })

  it('rejects legacy body-only signatures by default and accepts them only with explicit opt-out', async () => {
    const legacy = crypto.createHmac('sha256', secret).update(body).digest('hex')
    const h = () => new Headers({ 'x-webhook-signature': legacy })
    // Default: the timestamped contract is required, so a body-only legacy signature is refused.
    const blocked = await handleIncomingWebhook('replay-hook', body, h())
    expect(blocked.statusCode).toBe(401)
    expect(blocked.message).toContain('timestamp')
    // Explicit opt-out for unmigrated senders: legacy signatures are accepted again.
    process.env.WEBHOOK_REQUIRE_TIMESTAMP = 'false'
    const allowed = await handleIncomingWebhook('replay-hook', body, h())
    expect(allowed.statusCode).toBe(200)
  })
})
