function parseHttpsUrl(value, name, { allowQuery = true, allowInsecureLoopback = false } = {}) {
  let parsed
  try {
    parsed = new URL(value)
  } catch {
    throw new Error(`${name} must be a valid HTTPS URL`)
  }
  const loopbackHost = ['127.0.0.1', '::1', 'localhost'].includes(parsed.hostname)
  const secure = parsed.protocol === 'https:'
  const explicitLocal = allowInsecureLoopback && parsed.protocol === 'http:' && loopbackHost
  if ((!secure && !explicitLocal) || parsed.username || parsed.password) {
    throw new Error(`${name} must be HTTPS (or explicit HTTP loopback for local tests) and must not contain embedded credentials`)
  }
  if (!allowQuery && (parsed.search || parsed.hash)) {
    throw new Error(`${name} must not contain a query string or fragment`)
  }
  return parsed
}

function sanitizeDiagnosticText(value) {
  if (typeof value !== 'string') return undefined
  return value
    .replace(/Bearer\\s+[^\\s,;]+/gi, 'Bearer [REDACTED]')
    .replace(/((?:api[_-]?key|access[_-]?token|refresh[_-]?token|password|secret|client_secret|authorization)\\s*[:=]\\s*)[^\\s,;]+/gi, '$1[REDACTED]')
    // Redact credentials embedded in database/API URLs before alert delivery.
    .replace(/([a-z][a-z0-9+.-]*:\\/\\/)[^/\\s:@]+:[^@\\s/]+@/gi, '$1[REDACTED]@')
    // Query-string credentials often appear in webhook, OAuth and signed URLs.
    .replace(/([?&](?:api[_-]?key|access[_-]?token|refresh[_-]?token|token|secret|password|signature|sig|client_secret)=)[^&#\\s]+/gi, '$1[REDACTED]')
    .replace(/\\beyJ[A-Za-z0-9_-]{10,}\\.[A-Za-z0-9_-]{10,}\\.[A-Za-z0-9_-]{10,}\\b/g, '[REDACTED]')
    .replace(/\\b(?:sk|sk-ant)-[A-Za-z0-9_-]{8,}\\b/gi, '[REDACTED]')
    .replace(/\\bAKIA[0-9A-Z]{16}\\b/g, '[REDACTED]')
    .slice(0, 300)
}

function sanitizeChecks(checks) {
  if (!checks || typeof checks !== 'object' || Array.isArray(checks)) return {}
  return Object.fromEntries(Object.entries(checks).slice(0, 30).map(([name, check]) => {
    const safeName = String(name).replace(/[^a-zA-Z0-9_.-]/g, '_').slice(0, 80)
    const status = typeof check?.status === 'string' ? check.status.slice(0, 32) : 'unknown'
    const error = sanitizeDiagnosticText(check?.error)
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

async function sendAlert(alertUrl, alert, fetchImpl, timeoutMs) {
  const response = await fetchImpl(alertUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(alert),
    redirect: 'error',
    signal: AbortSignal.timeout(timeoutMs),
  })
  if (!response.ok) {
    throw new Error(`Alert webhook returned HTTP ${response.status}; notification was not delivered`)
  }
}

export async function runHealthMonitor({
  healthUrl,
  alertUrl,
  timeoutMs = 10_000,
  alertCooldownMs = 15 * 60_000,
  allowInsecureLoopback = false,
  state = { status: 'unknown', lastAlertAt: 0, consecutiveFailures: 0 },
  fetchImpl = fetch,
  logger = console,
}) {
  if (typeof healthUrl !== 'string' || typeof alertUrl !== 'string') {
    throw new Error('APP_HEALTH_URL and ALERT_WEBHOOK_URL are required')
  }
  parseHttpsUrl(healthUrl, 'APP_HEALTH_URL', { allowQuery: false, allowInsecureLoopback })
  parseHttpsUrl(alertUrl, 'ALERT_WEBHOOK_URL', { allowInsecureLoopback })
  if (!Number.isInteger(timeoutMs) || timeoutMs < 1_000 || timeoutMs > 60_000) {
    throw new Error('MONITOR_TIMEOUT_MS must be an integer between 1000 and 60000')
  }
  if (!Number.isInteger(alertCooldownMs) || alertCooldownMs < 0 || alertCooldownMs > 86_400_000) {
    throw new Error('MONITOR_ALERT_COOLDOWN_MS must be an integer between 0 and 86400000')
  }
  if (!state || typeof state !== 'object') throw new Error('Monitor state must be a mutable object')

  const startedAt = Date.now()
  let failure = null
  let checks = {}
  try {
    const response = await fetchImpl(healthUrl, {
      headers: { Accept: 'application/json' },
      cache: 'no-store',
      redirect: 'error',
      signal: AbortSignal.timeout(timeoutMs),
    })
    const payload = await response.json().catch(() => null)
    checks = sanitizeChecks(payload?.checks)
    if (!response.ok || payload?.status !== 'healthy') {
      const reportedStatus = typeof payload?.status === 'string' ? payload.status.slice(0, 32) : null
      // A non-2xx response whose body claims "healthy" is contradictory: report the HTTP status.
      const failureStatus = reportedStatus && reportedStatus !== 'healthy' ? reportedStatus : `HTTP ${response.status}`
      failure = {
        status: failureStatus,
        message: `FlowPilot health check returned ${failureStatus}`,
        details: checks,
      }
    }
  } catch {
    failure = {
      status: 'unreachable',
      message: 'FlowPilot health endpoint request failed or timed out',
      details: {},
    }
  }

  if (!failure) {
    const wasUnhealthy = state.status === 'unhealthy'
    if (wasUnhealthy) {
      const recovery = {
        title: 'FlowPilot health check recovered',
        text: 'FlowPilot health checks have returned to healthy.',
        status: 'healthy',
        checkedAt: new Date().toISOString(),
        healthUrl: safeHealthUrl(healthUrl),
        details: checks,
      }
      await sendAlert(alertUrl, recovery, fetchImpl, timeoutMs)
      state.status = 'healthy'
      state.consecutiveFailures = 0
      state.lastAlertAt = 0
      logger.log(JSON.stringify({ status: 'healthy', recovered: true, latencyMs: Date.now() - startedAt, checkedAt: recovery.checkedAt }))
      return { status: 'healthy', recoveryDelivered: true }
    }
    state.status = 'healthy'
    state.consecutiveFailures = 0
    state.lastAlertAt = 0
    logger.log(JSON.stringify({
      status: 'healthy',
      latencyMs: Date.now() - startedAt,
      checks,
      checkedAt: new Date().toISOString(),
    }))
    return { status: 'healthy' }
  }

  state.consecutiveFailures = Math.max(0, Number(state.consecutiveFailures) || 0) + 1
  const now = Date.now()
  const isTransition = state.status !== 'unhealthy'
  const cooldownElapsed = !Number.isFinite(state.lastAlertAt) || now - state.lastAlertAt >= alertCooldownMs
  if (!isTransition && !cooldownElapsed) {
    return { status: 'unhealthy', alertSuppressed: true, consecutiveFailures: state.consecutiveFailures }
  }

  const alert = {
    title: 'FlowPilot production health check failed',
    text: failure.message,
    status: failure.status,
    checkedAt: new Date().toISOString(),
    healthUrl: safeHealthUrl(healthUrl),
    details: failure.details,
  }
  await sendAlert(alertUrl, alert, fetchImpl, timeoutMs)
  state.status = 'unhealthy'
  state.lastAlertAt = now
  logger.error(JSON.stringify(alert))
  return { status: 'unhealthy', alertDelivered: true }
}
