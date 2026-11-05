import { runHealthMonitor } from './lib/health-monitor.mjs'

try {
  const result = await runHealthMonitor({
    healthUrl: process.env.APP_HEALTH_URL,
    alertUrl: process.env.ALERT_WEBHOOK_URL,
    timeoutMs: Number.parseInt(process.env.MONITOR_TIMEOUT_MS || '10000', 10),
  })
  if (result.status !== 'healthy') process.exitCode = 1
} catch (error) {
  console.error(error instanceof Error ? error.message : 'Production health monitoring failed')
  process.exitCode = 1
}
