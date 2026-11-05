import assert from 'node:assert/strict'
import test from 'node:test'
import { runHealthMonitor } from './lib/health-monitor.mjs'

const healthUrl = 'https://flowpilot.example/api/v1/health'
const alertUrl = 'https://alerts.example/hooks/test?token=secret'

function response(status, payload) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => payload,
  }
}

test('healthy endpoint logs a bounded result and does not alert', async () => {
  const calls = []
  const logs = []
  const result = await runHealthMonitor({
    healthUrl,
    alertUrl,
    fetchImpl: async (...args) => {
      calls.push(args)
      return response(200, { status: 'healthy', checks: { database: { status: 'ok', latencyMs: 12 } } })
    },
    logger: { log: value => logs.push(value), error: () => assert.fail('healthy check must not alert') },
  })
  assert.deepEqual(result, { status: 'healthy' })
  assert.equal(calls.length, 1)
  assert.equal(calls[0][0], healthUrl)
  assert.equal(calls[0][1].redirect, 'error')
  assert.equal(logs.length, 1)
})

test('degraded endpoint sends an alert with sanitized health URL and bounded checks', async () => {
  const calls = []
  const errors = []
  const result = await runHealthMonitor({
    healthUrl,
    alertUrl,
    fetchImpl: async (url, options) => {
      calls.push({ url, options })
      return url === healthUrl
        ? response(200, { status: 'degraded', checks: { database: { status: 'ok' }, queue: { status: 'down', error: 'queue offline', latencyMs: 5 } } })
        : response(202, {})
    },
    logger: { log: () => {}, error: value => errors.push(JSON.parse(value)) },
  })
  assert.deepEqual(result, { status: 'unhealthy', alertDelivered: true })
  assert.equal(calls.length, 2)
  assert.equal(calls[1].url, alertUrl)
  assert.equal(calls[1].options.method, 'POST')
  const alert = JSON.parse(calls[1].options.body)
  assert.equal(alert.status, 'degraded')
  assert.equal(alert.healthUrl, 'https://flowpilot.example/api/v1/health')
  assert.equal(JSON.stringify(alert).includes('secret'), false)
  assert.deepEqual(alert.details.queue, { status: 'down', error: 'queue offline', latencyMs: 5 })
  assert.equal(errors.length, 1)
})

test('unreachable health endpoint sends an alert without leaking fetch error details', async () => {
  let alertBody
  const result = await runHealthMonitor({
    healthUrl,
    alertUrl,
    fetchImpl: async (url, options) => {
      if (url === healthUrl) throw new Error('request failed with credential=do-not-leak')
      alertBody = JSON.parse(options.body)
      return { ok: true, status: 204 }
    },
    logger: { log: () => {}, error: () => {} },
  })
  assert.deepEqual(result, { status: 'unhealthy', alertDelivered: true })
  assert.equal(alertBody.status, 'unreachable')
  assert.equal(JSON.stringify(alertBody).includes('do-not-leak'), false)
})

test('non-success HTTP status is reported even when body claims healthy', async () => {
  let alertBody
  await runHealthMonitor({
    healthUrl,
    alertUrl,
    fetchImpl: async (url, options) => {
      if (url === healthUrl) return response(503, { status: 'healthy' })
      alertBody = JSON.parse(options.body)
      return response(202, {})
    },
    logger: { log: () => {}, error: () => {} },
  })
  assert.equal(alertBody.status, 'HTTP 503')
  assert.match(alertBody.text, /HTTP 503/)
})

test('failed alert delivery fails the monitoring job', async () => {
  await assert.rejects(
    runHealthMonitor({
      healthUrl,
      alertUrl,
      fetchImpl: async url => url === healthUrl
        ? response(503, { status: 'unhealthy' })
        : response(500, {}),
      logger: { log: () => {}, error: () => {} },
    }),
    /notification was not delivered/,
  )
})

test('rejects non-HTTPS endpoints and query-bearing health URLs', async () => {
  const fetchImpl = async () => assert.fail('invalid URLs must be rejected before fetch')
  await assert.rejects(runHealthMonitor({ healthUrl: 'http://flowpilot.example/health', alertUrl, fetchImpl }), /HTTPS/)
  await assert.rejects(runHealthMonitor({ healthUrl: healthUrl + '?token=secret', alertUrl, fetchImpl }), /query string/)
  await assert.rejects(runHealthMonitor({ healthUrl, alertUrl: 'http://alerts.example/hook', fetchImpl }), /HTTPS/)
})

test('rejects unsafe timeout values', async () => {
  await assert.rejects(runHealthMonitor({ healthUrl, alertUrl, timeoutMs: 0 }), /between 1000 and 60000/)
  await assert.rejects(runHealthMonitor({ healthUrl, alertUrl, timeoutMs: 1000.5 }), /between 1000 and 60000/)
})
