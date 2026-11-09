import assert from 'node:assert/strict'
import test from 'node:test'
import { createServer } from 'node:http'
import { spawn } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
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

test('delivers failure and recovery alerts to a real controlled local webhook receiver', async () => {
  let healthStatus = 'healthy'
  const receivedAlerts = []
  const server = createServer(async (req, res) => {
    if (req.url === '/health') {
      res.writeHead(healthStatus === 'healthy' ? 200 : 503, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ status: healthStatus, checks: { database: { status: healthStatus === 'healthy' ? 'ok' : 'down' } } }))
      return
    }
    if (req.url === '/alerts' && req.method === 'POST') {
      let raw = ''
      for await (const chunk of req) raw += chunk
      receivedAlerts.push(JSON.parse(raw))
      res.writeHead(202)
      res.end()
      return
    }
    res.writeHead(404)
    res.end()
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('Local monitoring receiver did not bind')
  const origin = `http://127.0.0.1:${address.port}`
  const state = { status: 'unknown', lastAlertAt: 0, consecutiveFailures: 0 }
  const options = {
    healthUrl: `${origin}/health`,
    alertUrl: `${origin}/alerts`,
    allowInsecureLoopback: true,
    state,
    logger: { log: () => {}, error: () => {} },
  }
  try {
    assert.deepEqual(await runHealthMonitor(options), { status: 'healthy' })
    healthStatus = 'degraded'
    assert.deepEqual(await runHealthMonitor(options), { status: 'unhealthy', alertDelivered: true })
    assert.equal((await runHealthMonitor(options)).alertSuppressed, true)
    healthStatus = 'healthy'
    assert.deepEqual(await runHealthMonitor(options), { status: 'healthy', recoveryDelivered: true })
    assert.equal(receivedAlerts.length, 2)
    assert.equal(receivedAlerts[0].status, 'degraded')
    assert.equal(receivedAlerts[1].status, 'healthy')
  } finally {
    await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()))
  }
})

test('persists alert suppression and recovery state across separate monitor processes', async () => {
  let healthStatus = 'healthy'
  const receivedAlerts = []
  const server = createServer(async (req, res) => {
    if (req.url === '/health') {
      res.writeHead(healthStatus === 'healthy' ? 200 : 503, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ status: healthStatus }))
      return
    }
    if (req.url === '/alerts' && req.method === 'POST') {
      let raw = ''
      for await (const chunk of req) raw += chunk
      receivedAlerts.push(JSON.parse(raw))
      res.writeHead(202)
      res.end()
      return
    }
    res.writeHead(404)
    res.end()
  })
  const directory = await mkdtemp(path.join(os.tmpdir(), 'flowpilot-monitor-'))
  const stateFile = path.join(directory, 'state.json')
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('Monitor process receiver did not bind')
  const origin = `http://127.0.0.1:${address.port}`
  const runMonitor = () => new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [path.join(process.cwd(), 'scripts/monitor-health.mjs')], {
      env: {
        ...process.env,
        APP_HEALTH_URL: `${origin}/health`,
        ALERT_WEBHOOK_URL: `${origin}/alerts`,
        MONITOR_STATE_FILE: stateFile,
        MONITOR_ALLOW_INSECURE_LOOPBACK: '1',
        MONITOR_ALERT_COOLDOWN_MS: '900000',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    let output = ''
    child.stdout.on('data', chunk => { output += chunk })
    child.stderr.on('data', chunk => { output += chunk })
    child.once('error', reject)
    child.once('close', code => resolve({ code, output }))
  })
  try {
    assert.equal((await runMonitor()).code, 0)
    healthStatus = 'unhealthy'
    assert.equal((await runMonitor()).code, 1)
    assert.equal((await runMonitor()).code, 1)
    assert.equal(receivedAlerts.length, 1)
    healthStatus = 'healthy'
    assert.equal((await runMonitor()).code, 0)
    assert.equal(receivedAlerts.length, 2)
    assert.equal(receivedAlerts[0].status, 'unhealthy')
    assert.equal(receivedAlerts[1].status, 'healthy')
  } finally {
    await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()))
    await rm(directory, { recursive: true, force: true })
  }
})

test('rejects non-HTTPS endpoints and query-bearing health URLs', async () => {
  const fetchImpl = async () => assert.fail('invalid URLs must be rejected before fetch')
  await assert.rejects(runHealthMonitor({ healthUrl: 'http://flowpilot.example/health', alertUrl, fetchImpl }), /HTTPS/)
  await assert.rejects(runHealthMonitor({ healthUrl: healthUrl + '?token=secret', alertUrl, fetchImpl }), /query string/)
  await assert.rejects(runHealthMonitor({ healthUrl, alertUrl: 'http://alerts.example/hook', fetchImpl }), /HTTPS/)
})


test('suppresses repeated unhealthy alerts and sends a recovery notification on transition', async () => {
  const calls = []
  const state = { status: 'healthy', lastAlertAt: 0, consecutiveFailures: 0 }
  const fetchImpl = async (url, options) => {
    calls.push({ url, options })
    if (url === healthUrl) return response(503, { status: 'unhealthy', checks: { queue: { status: 'down' } } })
    return response(202, {})
  }
  const first = await runHealthMonitor({ healthUrl, alertUrl, state, fetchImpl, logger: { log: () => {}, error: () => {} } })
  const second = await runHealthMonitor({ healthUrl, alertUrl, state, fetchImpl, logger: { log: () => {}, error: () => {} } })
  assert.deepEqual(first, { status: 'unhealthy', alertDelivered: true })
  assert.deepEqual(second, { status: 'unhealthy', alertSuppressed: true, consecutiveFailures: 2 })
  assert.equal(calls.filter(call => call.url === alertUrl).length, 1)

  const recovered = await runHealthMonitor({
    healthUrl, alertUrl, state,
    fetchImpl: async (url, options) => {
      calls.push({ url, options })
      return url === healthUrl ? response(200, { status: 'healthy' }) : response(202, {})
    },
    logger: { log: () => {}, error: () => {} },
  })
  assert.deepEqual(recovered, { status: 'healthy', recoveryDelivered: true })
  const recovery = JSON.parse(calls.filter(call => call.url === alertUrl)[1].options.body)
  assert.equal(recovery.status, 'healthy')
  assert.match(recovery.title, /recovered/)
  assert.equal(state.status, 'healthy')
  assert.equal(state.consecutiveFailures, 0)
})

test('redacts credentials embedded in health diagnostic strings', async () => {
  let alertBody
  await runHealthMonitor({
    healthUrl, alertUrl,
    fetchImpl: async (url, options) => {
      if (url === healthUrl) return response(200, {
        status: 'degraded',
        checks: {
          provider: {
            status: 'down',
            error: 'Authorization: Bearer abc.def.ghi api_key=sk-123456789abcdef password=hunter2',
          },
        },
      })
      alertBody = JSON.parse(options.body)
      return response(202, {})
    },
    logger: { log: () => {}, error: () => {} },
  })
  const payload = JSON.stringify(alertBody)
  assert.equal(payload.includes('abc.def.ghi'), false)
  assert.equal(payload.includes('sk-123456789abcdef'), false)
  assert.equal(payload.includes('hunter2'), false)
  assert.match(alertBody.details.provider.error, /REDACTED/)
})

test('redacts database URL credentials, signed query parameters, JWTs and cloud access keys', async () => {
  let alertBody
  await runHealthMonitor({
    healthUrl, alertUrl,
    fetchImpl: async (url, options) => {
      if (url === healthUrl) return response(200, {
        status: 'degraded',
        checks: {
          database: {
            status: 'down',
            error: 'postgres://flowpilot:db-password@db.internal:5432/app?ssl=true',
          },
          webhook: {
            status: 'down',
            error: 'https://hooks.example/path?token=hook-secret&signature=signed-value',
          },
          auth: {
            status: 'down',
            error: 'jwt=eyJabcdefghijk.abcdefghijk.abcdefghijk AKIA1234567890ABCDEF',
          },
        },
      })
      alertBody = JSON.parse(options.body)
      return response(202, {})
    },
    logger: { log: () => {}, error: () => {} },
  })
  const payload = JSON.stringify(alertBody)
  for (const secret of ['db-password', 'flowpilot:', 'hook-secret', 'signed-value', 'eyJabcdefghijk', 'AKIA1234567890ABCDEF']) {
    assert.equal(payload.includes(secret), false, `alert leaked ${secret}`)
  }
  assert.match(alertBody.details.database.error, /REDACTED/)
  assert.match(alertBody.details.webhook.error, /REDACTED/)
  assert.match(alertBody.details.auth.error, /REDACTED/)
})

test('rejects unsafe timeout values', async () => {
  await assert.rejects(runHealthMonitor({ healthUrl, alertUrl, timeoutMs: 0 }), /between 1000 and 60000/)
  await assert.rejects(runHealthMonitor({ healthUrl, alertUrl, timeoutMs: 1000.5 }), /between 1000 and 60000/)
})
