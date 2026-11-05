function parseHttpsUrl(value, name, { allowQuery = true } = {}) {
  let parsed
  try {
    parsed = new URL(value)
  } catch {
    throw new Error(`${name} must be a valid HTTPS URL`)
  }
  if (parsed.protocol !== 'https:' || parsed.username || parsed.password) {
    throw new Error(`${name} must be HTTPS and must not contain embedded credentials`)
  }
  if (!allowQuery && (parsed.search || parsed.hash)) {
    throw new Error(`${name} must not contain a query string or fragment`)
  }
  return parsed
}

function sanitizeChecks(checks) {
  if (!checks || typeof checks !== 'object' || Array.isArray(checks)) return {}
  return Object.fromEntries(Object.entries(checks).slice(0, 30).map(([name, check]) => {
    const safeName = String(name).slice(0, 80)
    const status = typeof check?.status === 'string' ? check.status.slice(0, 32) : 'unknown'
    const error = typeof check?.error === 'string' ? check.error.slice(0, 300) : undefined
    const latencyMs = Number.isFinite(check?.latencyMs) && check.latencyMs >= 0
      ? check.latencyMs
      : undefined
    return [safeName, { status, ...(error ? { error } : {}), ...(latencyMs !== undefined ? { latencyMs } : {}) }]
  }))
}

function safeHealthUrl(value) {
  const parsed = new URL(value)
  return `${parsed.origin}${parsed.pathname}`
}

export async function runHealthMonitor({
  healthUrl,
  alertUrl,
  timeoutMs = 10_000,
  fetchImpl = fetch,
  logger = console,
}) {
  if (typeof healthUrl !== 'string' || typeof alertUrl !== 'string') {
    throw new Error('APP_HEALTH_URL and ALERT_WEBHOOK_URL are required')
  }
  parseHttpsUrl(healthUrl, 'APP_HEALTH_URL', { allowQuery: false })
  parseHttpsUrl(alertUrl, 'ALERT_WEBHOOK_URL')
  if (!Number.isInteger(timeoutMs) || timeoutMs < 1_000 || timeoutMs > 60_000) {
    throw new Error('MONITOR_TIMEOUT_MS must be an integer between 1000 and 60000')
  }

  const startedAt = Date.now()
  let failure = null
  try {
    const response = await fetchImpl(healthUrl, {
      headers: { Accept: 'application/json' },
      cache: 'no-store',
      redirect: 'error',
      signal: AbortSignal.timeout(timeoutMs),
    })
    const payload = await response.json().catch(() => null)
    const checks = sanitizeChecks(payload?.checks)
    if (!response.ok || payload?.status !== 'healthy') {
      const reportedStatus = typeof payload?.status === 'string' ? payload.status.slice(0, 32) : null
      const failureStatus = !response.ok ? `HTTP ${response.status}` : reportedStatus || `HTTP ${response.status}`
      failure = {
        status: failureStatus,
        message: `FlowPilot health check returned ${failureStatus}`,
        details: checks,
      }
    } else {
      logger.log(JSON.stringify({
        status: 'healthy',
        latencyMs: Date.now() - startedAt,
        checks,
        checkedAt: new Date().toISOString(),
      }))
      return { status: 'healthy' }
    }
  } catch {
    failure = {
      status: 'unreachable',
      message: 'FlowPilot health endpoint request failed or timed out',
      details: {},
    }
  }

  const alert = {
    title: 'FlowPilot production health check failed',
    text: failure.message,
    status: failure.status,
    checkedAt: new Date().toISOString(),
    healthUrl: safeHealthUrl(healthUrl),
    details: failure.details,
  }
  const alertResponse = await fetchImpl(alertUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(alert),
    redirect: 'error',
    signal: AbortSignal.timeout(timeoutMs),
  })
  if (!alertResponse.ok) {
    throw new Error(`Alert webhook returned HTTP ${alertResponse.status}; health failure notification was not delivered`)
  }

  logger.error(JSON.stringify(alert))
  return { status: 'unhealthy', alertDelivered: true }
}
