/**
 * Operational gauges for the Prometheus scrape (queue depth, dead letters, stuck runs, overdue
 * approvals, paused offices).
 *
 * The numbers come from one read-only database call (`operational_metrics`, migration 0236), not
 * from in-process counters, so every web replica and the worker report the same truth. The result
 * is cached for a few seconds so a scrape storm cannot hammer the database. A failed refresh never
 * fails the scrape: `laylaflow_operational_metrics_up` drops to 0 (alert on it) and the last
 * successful numbers stay until the next success.
 */
import { supabaseAdmin } from '@/lib/db'
import logger from '@/lib/logger'
import { clearGauge, setGauge } from '@/lib/metrics'

export const OPERATIONAL_METRICS_TTL_MS = 15_000
/** A slow database must never stall a scrape (Prometheus times out at 10s by default). */
export const OPERATIONAL_METRICS_TIMEOUT_MS = 3_000

let lastRefreshAt = 0
let lastOk = false
let inFlight: Promise<boolean> | null = null

function num(value: unknown): number | null {
  const n = typeof value === 'string' ? Number(value) : value
  return typeof n === 'number' && Number.isFinite(n) && n >= 0 ? n : null
}

/** Copy one RPC result into the gauges. Unknown or malformed fields are skipped, never guessed. */
export function applyOperationalMetrics(row: Record<string, unknown>): void {
  const executions: Array<[string, string]> = [
    ['pending', 'executions_pending'],
    ['running', 'executions_running'],
    ['waiting', 'executions_waiting'],
    ['dead_lettered', 'executions_dead_lettered'],
    ['stale_running', 'stale_running_executions'],
  ]
  for (const [state, field] of executions) {
    const value = num(row[field])
    if (value !== null) setGauge('laylaflow_executions_current', value, { state })
  }
  const lastHour: Array<[string, string]> = [
    ['failed', 'executions_failed_1h'],
    ['completed', 'executions_completed_1h'],
    ['timeout', 'executions_timed_out_1h'],
  ]
  for (const [outcome, field] of lastHour) {
    const value = num(row[field])
    if (value !== null) setGauge('laylaflow_executions_last_hour', value, { outcome })
  }
  const oldest = num(row.oldest_pending_seconds)
  if (oldest !== null) setGauge('laylaflow_oldest_pending_execution_seconds', oldest)
  const replays = num(row.auto_replays_24h)
  if (replays !== null) setGauge('laylaflow_dead_letter_auto_replays_24h', replays)
  const approvalFields: Array<[string, string]> = [['pending', 'approvals_pending'], ['overdue', 'approvals_overdue']]
  for (const [state, field] of approvalFields) {
    const value = num(row[field])
    if (value !== null) setGauge('laylaflow_approvals_current', value, { state })
  }
  const paused = num(row.offices_paused)
  if (paused !== null) setGauge('laylaflow_offices_paused', paused, { cause: 'any' })
  const breaker = num(row.offices_paused_by_breaker)
  if (breaker !== null) setGauge('laylaflow_offices_paused', breaker, { cause: 'circuit_breaker' })
  applyUsageAndStepMetrics(row)
}

const MAX_INTEGRATION_SERIES = 20

/** AI consumption, step health, per-integration errors and credential health (migration 0241). Missing fields are skipped. */
function applyUsageAndStepMetrics(row: Record<string, unknown>): void {
  const simple: Array<[string, string]> = [
    ['laylaflow_ai_tokens_last_hour', 'ai_tokens_1h'],
    ['laylaflow_ai_cost_microusd_last_hour', 'ai_cost_microusd_1h'],
    ['laylaflow_ai_outcome_unknown', 'ai_outcome_unknown'],
    ['laylaflow_step_retries_last_hour', 'step_retries_1h'],
    ['laylaflow_step_avg_duration_ms_last_hour', 'step_avg_duration_ms_1h'],
  ]
  for (const [metric, field] of simple) {
    const value = num(row[field])
    if (value !== null) setGauge(metric, value)
  }
  const labelled: Array<[string, string, string, string]> = [
    ['laylaflow_ai_requests_last_hour', 'outcome', 'completed', 'ai_completed_1h'],
    ['laylaflow_ai_requests_last_hour', 'outcome', 'failed', 'ai_failed_1h'],
    ['laylaflow_steps_last_hour', 'outcome', 'success', 'steps_success_1h'],
    ['laylaflow_steps_last_hour', 'outcome', 'error', 'steps_error_1h'],
    ['laylaflow_credentials_current', 'state', 'invalid', 'credentials_invalid'],
    ['laylaflow_credentials_current', 'state', 'refresh_failing', 'credentials_refresh_failing'],
  ]
  for (const [metric, label, value, field] of labelled) {
    const n = num(row[field])
    if (n !== null) setGauge(metric, n, { [label]: value })
  }
  const perIntegration = row.integration_steps_1h
  if (Array.isArray(perIntegration)) {
    clearGauge('laylaflow_integration_steps_last_hour')
    for (const entry of perIntegration.slice(0, MAX_INTEGRATION_SERIES)) {
      if (!entry || typeof entry !== 'object') continue
      const item = entry as Record<string, unknown>
      const integration = typeof item.integration === 'string' && /^[a-z0-9_-]{1,64}$/i.test(item.integration) ? item.integration : null
      const errors = num(item.error)
      const total = num(item.total)
      if (!integration || errors === null || total === null) continue
      setGauge('laylaflow_integration_steps_last_hour', errors, { integration, outcome: 'error' })
      setGauge('laylaflow_integration_steps_last_hour', Math.max(0, total - errors), { integration, outcome: 'ok' })
    }
  }
}

/** Durable WhatsApp / error-trigger deliveries by state (migration 20261223100000). Missing fields are skipped. */
export function applyTriggerDeliveryMetrics(row: Record<string, unknown>): void {
  for (const state of ['pending', 'delivering', 'retrying', 'dead']) {
    const value = num(row[state])
    if (value !== null) setGauge('laylaflow_workflow_trigger_deliveries_current', value, { state })
  }
  const delivered = num(row.delivered_1h)
  if (delivered !== null) setGauge('laylaflow_workflow_trigger_deliveries_last_hour', delivered, { outcome: 'delivered' })
  const oldest = num(row.oldest_due_seconds)
  if (oldest !== null) setGauge('laylaflow_oldest_due_workflow_trigger_delivery_seconds', oldest)
  const undiscovered = num(row.events_undiscovered)
  if (undiscovered !== null) setGauge('laylaflow_workflow_trigger_events_undiscovered', undiscovered)
}

/** AI-agent orchestration, proposal and budget-reservation health (migration 20261231100000). Missing fields are skipped. */
export function applyAgentReliabilityMetrics(row: Record<string, unknown>): void {
  const states: Array<[string, string]> = [['nodes_queued', 'queued'], ['nodes_running', 'running'], ['nodes_waiting_for_review', 'waiting_for_review'], ['nodes_waiting_for_credentials', 'waiting_for_credentials']]
  for (const [field, state] of states) {
    const value = num(row[field])
    if (value !== null) setGauge('laylaflow_agent_runs_current', value, { state })
  }
  const last24h: Array<[string, string]> = [['nodes_provider_outcome_unknown_24h', 'provider_outcome_unknown'], ['nodes_failed_24h', 'failed']]
  for (const [field, outcome] of last24h) {
    const value = num(row[field])
    if (value !== null) setGauge('laylaflow_agent_runs_last_24h', value, { outcome })
  }
  const simple: Array<[string, string]> = [
    ['oldest_queued_seconds', 'laylaflow_oldest_queued_agent_run_seconds'],
    ['expired_leases', 'laylaflow_agent_expired_leases'],
    ['runs_stale', 'laylaflow_agent_runs_stale'],
    ['proposals_overdue', 'laylaflow_agent_proposals_overdue'],
    ['budget_reservations_stuck', 'laylaflow_ai_budget_reservations_stuck'],
  ]
  for (const [field, metric] of simple) {
    const value = num(row[field])
    if (value !== null) setGauge(metric, value)
  }
  const pending = num(row.proposals_pending)
  if (pending !== null) setGauge('laylaflow_agent_proposals_pending', pending)
}

/** Workflow-export backup freshness (migration 20261231120000). A gauge is left out, never zeroed, when there has been no run or no success yet. */
export function applyBackupRunMetrics(row: Record<string, unknown>): void {
  const lastRun = num(row.last_run_age_seconds)
  if (lastRun !== null) setGauge('laylaflow_backup_last_run_age_seconds', lastRun)
  const lastSuccess = num(row.last_success_age_seconds)
  if (lastSuccess !== null) setGauge('laylaflow_backup_last_success_age_seconds', lastSuccess)
  const failed = num(row.last_run_failed_orgs)
  if (failed !== null) setGauge('laylaflow_backup_last_run_failed_orgs', failed)
  if (typeof row.last_run_encrypted === 'boolean') setGauge('laylaflow_backup_last_run_encrypted', row.last_run_encrypted ? 1 : 0)
  const runs = num(row.runs_7d)
  if (runs !== null) setGauge('laylaflow_backup_runs_last_7d', runs)
}

/** Refresh the gauges when the cache is stale. Never throws. Resolves to whether the numbers are fresh. */
export async function refreshOperationalMetrics(now: number = Date.now()): Promise<boolean> {
  if (lastOk && now - lastRefreshAt < OPERATIONAL_METRICS_TTL_MS) return true
  if (inFlight) return inFlight
  inFlight = (async () => {
    try {
      let timer: ReturnType<typeof setTimeout> | undefined
      const timeout = new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('operational_metrics timed out')), OPERATIONAL_METRICS_TIMEOUT_MS)
      })
      const { data, error } = await Promise.race([
        Promise.resolve(supabaseAdmin.rpc('operational_metrics')),
        timeout,
      ]).finally(() => { if (timer) clearTimeout(timer) })
      if (error || !data || typeof data !== 'object' || Array.isArray(data)) {
        if (error) logger.error({ error }, 'Operational metrics refresh failed')
        lastOk = false
        setGauge('laylaflow_operational_metrics_up', 0)
        return false
      }
      applyOperationalMetrics(data as Record<string, unknown>)
      // A separate call so a database that has not run the newest migration still reports everything else.
      try {
        const deliveries = await supabaseAdmin.rpc('workflow_trigger_delivery_metrics')
        if (!deliveries.error && deliveries.data && typeof deliveries.data === 'object' && !Array.isArray(deliveries.data)) {
          applyTriggerDeliveryMetrics(deliveries.data as Record<string, unknown>)
        } else if (deliveries.error) {
          logger.warn({ error: deliveries.error }, 'Workflow trigger delivery metrics unavailable')
        }
      } catch (error) {
        logger.warn({ error: error instanceof Error ? error.message : String(error) }, 'Workflow trigger delivery metrics threw')
      }
      try {
        const agents = await supabaseAdmin.rpc('agent_reliability_metrics')
        if (!agents.error && agents.data && typeof agents.data === 'object' && !Array.isArray(agents.data)) {
          applyAgentReliabilityMetrics(agents.data as Record<string, unknown>)
        } else if (agents.error) {
          logger.warn({ error: agents.error }, 'Agent reliability metrics unavailable')
        }
      } catch (error) {
        logger.warn({ error: error instanceof Error ? error.message : String(error) }, 'Agent reliability metrics threw')
      }
      try {
        const backups = await supabaseAdmin.rpc('backup_run_metrics')
        if (!backups.error && backups.data && typeof backups.data === 'object' && !Array.isArray(backups.data)) applyBackupRunMetrics(backups.data as Record<string, unknown>)
        else if (backups.error) logger.warn({ error: backups.error }, 'Backup run metrics unavailable')
      } catch (error) {
        logger.warn({ error: error instanceof Error ? error.message : String(error) }, 'Backup run metrics threw')
      }
      lastRefreshAt = now
      lastOk = true
      setGauge('laylaflow_operational_metrics_up', 1)
      return true
    } catch (error) {
      logger.error({ error: error instanceof Error ? error.message : String(error) }, 'Operational metrics refresh threw')
      lastOk = false
      setGauge('laylaflow_operational_metrics_up', 0)
      return false
    } finally {
      inFlight = null
    }
  })()
  return inFlight
}

export function __resetOperationalMetricsForTests(): void {
  lastRefreshAt = 0
  lastOk = false
  inFlight = null
}
