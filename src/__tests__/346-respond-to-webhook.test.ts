import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { buildWebhookReply, readResponseMode, replyHeaders, waitForWebhookReply, type WaitDeps, type WebhookReply } from '@/services/webhook-response'

describe('Respond to Webhook: building the reply', () => {
  test('defaults to 200 JSON and normalises the body', () => {
    const built = buildWebhookReply({ body: '{"ok": true}' })
    expect(built.ok && built.reply).toMatchObject({ status: 200, contentType: 'application/json', body: '{"ok":true}' })
    expect(buildWebhookReply({ body: { a: 1 } })).toMatchObject({ ok: true, reply: { body: '{"a":1}' } })
    expect(buildWebhookReply({})).toMatchObject({ ok: true, reply: { body: '{}' } })
  })
  test('refuses bad status codes and invalid JSON', () => {
    for (const statusCode of [100, 199, 301, 302, 600, 'abc', 200.5]) expect(buildWebhookReply({ statusCode }).ok).toBe(false)
    for (const statusCode of [200, 201, 204, 400, 404, 429, 500, 503]) expect(buildWebhookReply({ statusCode }).ok).toBe(true)
    expect(buildWebhookReply({ body: '{not json' }).ok).toBe(false)
  })
  test('text replies are plain text; 204 has no body', () => {
    expect(buildWebhookReply({ contentType: 'text', body: '<script>x</script>' })).toMatchObject({ ok: true, reply: { contentType: 'text/plain; charset=utf-8', body: '<script>x</script>' } })
    expect(buildWebhookReply({ statusCode: 204, body: 'ignored' })).toMatchObject({ ok: true, reply: { body: '' } })
  })
  test('rejects oversized bodies', () => {
    expect(buildWebhookReply({ contentType: 'text', body: 'x'.repeat(256 * 1024 + 1) }).ok).toBe(false)
  })
  test('drops dangerous headers and keeps safe ones', () => {
    const built = buildWebhookReply({ headers: { 'Set-Cookie': 'a=b', Location: 'https://evil.com', 'Content-Type': 'text/html', 'Access-Control-Allow-Origin': '*', 'X-Request-Id': 'abc', 'Bad Name': 'x', 'X-Evil': 'a\r\nSet-Cookie: x' } })
    expect(built.ok && built.reply.headers).toEqual({ 'x-request-id': 'abc' })
    expect(buildWebhookReply({ headers: '{"X-One":"1"}' })).toMatchObject({ ok: true, reply: { headers: { 'x-one': '1' } } })
  })
  test('every reply carries the headers that stop a browser treating it as a page', () => {
    const reply = (buildWebhookReply({ headers: { 'X-One': '1' } }) as { reply: WebhookReply }).reply
    const headers = replyHeaders(reply)
    expect(headers['content-type']).toBe('application/json')
    expect(headers['x-content-type-options']).toBe('nosniff')
    expect(headers['content-security-policy']).toContain("default-src 'none'")
    expect(headers['x-one']).toBe('1')
  })
})

describe('Respond to Webhook: how the trigger answers', () => {
  const definition = (data: Record<string, unknown>) => ({ nodes: [{ id: 't', type: 'webhook_trigger', data: { path: 'orders', ...data } }] })
  test('is immediate unless the trigger asks to wait', () => {
    expect(readResponseMode(definition({}), 'orders').mode).toBe('immediately')
    expect(readResponseMode({ nodes: [] }, 'orders').mode).toBe('immediately')
    expect(readResponseMode(null, 'orders').mode).toBe('immediately')
  })
  test('waits with a clamped time limit', () => {
    expect(readResponseMode(definition({ responseMode: 'respond_node' }), 'orders')).toEqual({ mode: 'respond_node', timeoutSeconds: 20 })
    expect(readResponseMode(definition({ responseMode: 'respond_node', responseTimeoutSeconds: 500 }), 'orders').timeoutSeconds).toBe(50)
    expect(readResponseMode(definition({ responseMode: 'respond_node', responseTimeoutSeconds: 0 }), 'orders').timeoutSeconds).toBe(1)
    expect(readResponseMode(definition({ responseMode: 'respond_node', responseTimeoutSeconds: 'x' }), 'orders').timeoutSeconds).toBe(20)
  })
})

describe('Respond to Webhook: waiting', () => {
  const reply: WebhookReply = { status: 201, headers: {}, contentType: 'application/json', body: '{"id":1}' }
  function deps(script: { replyAt?: number; statusAt?: Array<[number, string]> }): WaitDeps {
    let clock = 0
    return {
      async readReply() { return script.replyAt !== undefined && clock >= script.replyAt ? reply : null },
      async readStatus() { const hit = [...(script.statusAt || [])].reverse().find(([at]) => clock >= at); return hit ? hit[1] : 'running' },
      async sleep(ms) { clock += ms },
      now: () => clock,
    }
  }
  test('returns the reply as soon as it exists', async () => {
    expect(await waitForWebhookReply('e1', 10_000, deps({ replyAt: 700 }))).toEqual({ kind: 'reply', reply })
  })
  test('returns finished when the run ends without replying', async () => {
    expect(await waitForWebhookReply('e1', 10_000, deps({ statusAt: [[500, 'failed']] }))).toEqual({ kind: 'finished', status: 'failed' })
    expect(await waitForWebhookReply('e1', 10_000, deps({ statusAt: [[500, 'completed']] }))).toEqual({ kind: 'finished', status: 'completed' })
  })
  test('gives up at the time limit', async () => {
    expect(await waitForWebhookReply('e1', 1_000, deps({}))).toEqual({ kind: 'timeout' })
  })
  test('a reply written just before the run finished is not lost', async () => {
    let reads = 0
    const racing: WaitDeps = { async readReply() { reads++; return reads >= 2 ? reply : null }, async readStatus() { return 'completed' }, async sleep() {}, now: () => 0 }
    expect(await waitForWebhookReply('e1', 1_000, racing)).toEqual({ kind: 'reply', reply })
  })
})

describe('Respond to Webhook: wiring', () => {
  test('only the public ingress waits, and the route sends the reply', () => {
    const route = readFileSync('src/app/api/webhooks/route.ts', 'utf8')
    expect(route).toContain('waitForReply: true')
    expect(route).toContain('result.reply')
    const handler = readFileSync('src/services/webhook-handler.ts', 'utf8')
    expect(handler).toContain('options?.waitForReply')
    expect(readFileSync('src/services/node-executor-registry.ts', 'utf8')).toContain('respondToWebhookExecutor')
    expect(readFileSync('supabase/migrations/0208_webhook_responses.sql', 'utf8')).toContain('enable row level security')
  })
})
