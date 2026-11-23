import { afterEach, describe, expect, it } from 'bun:test'
import { setPublicHostFetchForTest } from '@/services/connectors/http-client'
import webhookSender from '@/services/connectors/webhook-sender'
import httpPoller from '@/services/connectors/http-poller'
import apiProxy from '@/services/connectors/api-proxy'
import type { ConnectorContext } from '@/services/connectors/types'

const calls: Array<{ url: string; method: string }> = []
const response = () => new Response(JSON.stringify({ ok: true }), {
  status: 200,
  headers: { 'content-type': 'application/json' },
})

afterEach(() => {
  calls.length = 0
  setPublicHostFetchForTest(null)
})

function installPublicFetch() {
  setPublicHostFetchForTest(async (url, init) => {
    calls.push({ url, method: init.method || 'GET' })
    return response()
  })
}

const noAuthContext: ConnectorContext = { auth: { type: 'none' }, env: {} }
const apiContext: ConnectorContext = { auth: { type: 'api_key', apiKey: 'test-key' }, env: {} }

describe('generic HTTP connectors', () => {
  it('refuses private, loopback, metadata, and plaintext targets before sending requests', async () => {
    installPublicFetch()
    const unsafe = [
      'http://api.example.com/hook',
      'https://127.0.0.1/admin',
      'https://10.0.0.4/admin',
      'https://169.254.169.254/latest/meta-data',
      'https://localhost/admin',
      'https://service.internal/admin',
    ]

    for (const url of unsafe) {
      expect((await webhookSender.operations.send.execute(noAuthContext, { url, body: { event: 'test' } })).error).toBeTruthy()
      expect((await httpPoller.operations.poll.execute(noAuthContext, { url })).error).toBeTruthy()
      expect((await apiProxy.operations.get.execute(apiContext, { url })).error).toBeTruthy()
      expect((await apiProxy.operations.post.execute(apiContext, { url, body: { event: 'test' } })).error).toBeTruthy()
    }

    expect(calls).toEqual([])
  })

  it('sends valid public HTTPS requests through the DNS-pinned transport', async () => {
    installPublicFetch()
    await webhookSender.operations.send.execute(noAuthContext, { url: 'https://hooks.example.com/events', body: { event: 'created' } })
    await httpPoller.operations.poll.execute(noAuthContext, { url: 'https://status.example.com/health' })
    await apiProxy.operations.get.execute(apiContext, { url: 'https://api.example.com/v1/items' })
    await apiProxy.operations.post.execute(apiContext, { url: 'https://api.example.com/v1/items', body: { name: 'sample' } })

    expect(calls).toEqual([
      { url: 'https://hooks.example.com/events', method: 'POST' },
      { url: 'https://status.example.com/health', method: 'GET' },
      { url: 'https://api.example.com/v1/items', method: 'GET' },
      { url: 'https://api.example.com/v1/items', method: 'POST' },
    ])
  })
})
