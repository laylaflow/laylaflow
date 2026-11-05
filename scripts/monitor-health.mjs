const healthUrl = process.env.APP_HEALTH_URL
const alertUrl = process.env.ALERT_WEBHOOK_URL
const timeoutMs = Number.parseInt(process.env.MONITOR_TIMEOUT_MS || '10000', 10)

if (!healthUrl || !alertUrl) {
  throw new Error('APP_HEALTH_URL and ALERT_WEBHOOK_URL are required to run production monitoring')
}

function safeUrl(value) {
  try {
    const parsed = new URL(value)
    return `${parsed.origin}${parsed.pathname}`
  } catch {
    return '[invalid health URL]'
  }
}

async function sendAlert(payload) {
  const response = await fetch(alertUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      title: 'FlowPilot production health check failed',
      text: payload.message,
      status: payload.status,
      checkedAt: payload.checkedAt,
      healthUrl: payload.healthUrl,
      details: payload.details,
    }),
    signal: AbortSignal.timeout(timeoutMs),
  })
  if (!response.ok) throw new Error(`Alert webhook returned HTTP ${response.status}`)
}

let failure = null
const startedAt = Date.now()
try {
  const response = await fetch(healthUrl, {
    headers: { Accept: 'application/json' },
    cache: 'no-store',
    signal: AbortSignal.timeout(timeoutMs),
  })
  const payload = await response.json().catch(() => null)
  const checks = payload?.checks && typeof payload.checks === 'object'
    ? Object.fromEntries(Object.entries(payload.checks).map(([name, check]) => [
        name,
        { status: check?.status || 'unknown', error: check?.error || undefined, latencyMs: check?.latencyMs },
      ]))
    : {}
  if (!response.ok || payload?.status !== 'healthy') {
    failure = {
      status: payload?.status || `HTTP ${response.status}`,
      message: `FlowPilot health check returned ${payload?.status || response.status}`,
      details: checks,
    }
  } else {
    console.log(JSON.stringify({
      status: 'healthy',
      latencyMs: Date.now() - startedAt,
      checks,
      checkedAt: new Date().toISOString(),
    }))
  }
} catch (error) {
  failure = {
    status: 'unreachable',
    message: error instanceof Error ? error.message : 'Health endpoint request failed',
    details: {},
  }
}

if (failure) {
  const payload = {
    ...failure,
    checkedAt: new Date().toISOString(),
    healthUrl: safeUrl(healthUrl),
  }
  await sendAlert(payload)
  console.error(JSON.stringify(payload))
  process.exitCode = 1
}
