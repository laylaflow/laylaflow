import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import path from 'node:path'
import { runHealthMonitor } from './lib/health-monitor.mjs'

const newStateFile = path.resolve(process.env.MONITOR_STATE_FILE || '.laylaflow-monitor-state.json')
const legacyStateFile = path.resolve('.flowpilot-monitor-state.json')
// Continue using an existing legacy state file until it has naturally been
// replaced; this preserves alert cooldown and failure counters across upgrade.
const stateFile = process.env.MONITOR_STATE_FILE
  ? newStateFile
  : (!existsSync(newStateFile) && existsSync(legacyStateFile) ? legacyStateFile : newStateFile)
const state = { status: 'unknown', lastAlertAt: 0, consecutiveFailures: 0 }

try {
  const saved = JSON.parse(await readFile(stateFile, 'utf8'))
  if (saved && typeof saved === 'object' && ['unknown', 'healthy', 'unhealthy'].includes(saved.status)) {
    state.status = saved.status
    state.lastAlertAt = Number.isFinite(saved.lastAlertAt) ? saved.lastAlertAt : 0
    state.consecutiveFailures = Number.isSafeInteger(saved.consecutiveFailures) && saved.consecutiveFailures >= 0 ? saved.consecutiveFailures : 0
  }
} catch (error) {
  if (error?.code !== 'ENOENT') {
    console.error('Monitor state could not be read; starting with a clean state')
    process.exitCode = 1
  }
}

try {
  const result = await runHealthMonitor({
    healthUrl: process.env.APP_HEALTH_URL,
    alertUrl: process.env.ALERT_WEBHOOK_URL,
    timeoutMs: Number.parseInt(process.env.MONITOR_TIMEOUT_MS || '10000', 10),
    alertCooldownMs: Number.parseInt(process.env.MONITOR_ALERT_COOLDOWN_MS || '900000', 10),
    allowInsecureLoopback: process.env.MONITOR_ALLOW_INSECURE_LOOPBACK === '1',
    state,
  })
  await mkdir(path.dirname(stateFile), { recursive: true })
  const temporaryFile = `${stateFile}.${process.pid}.tmp`
  await writeFile(temporaryFile, JSON.stringify(state), { mode: 0o600 })
  await rename(temporaryFile, stateFile)
  if (result.status !== 'healthy') process.exitCode = 1
} catch (error) {
  console.error(error instanceof Error ? error.message : 'Production health monitoring failed')
  process.exitCode = 1
}
