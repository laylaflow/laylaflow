import { beforeEach, describe, expect, mock, test } from 'bun:test'
import fs from 'node:fs'
import { renderPrometheusMetrics, resetMetrics } from '@/lib/metrics'

// The mapping under test is pure; keep the database client out so this runs anywhere.
mock.module('@/lib/db', () => ({ supabaseAdmin: { rpc: () => Promise.resolve({ data: null, error: null }) }, TABLES: {} }))
const { applyOperationalMetrics } = await import('@/services/operational-metrics')

const sql = fs.readFileSync('supabase/migrations/0241_operational_metrics_ai_steps_integrations.sql', 'utf8')
const baseSql = fs.readFileSync('supabase/migrations/0236_operational_metrics.sql', 'utf8')
const docs = fs.readFileSync('docs/OBSERVABILITY.md', 'utf8')

beforeEach(() => resetMetrics())

describe('AI, step, integration and credential gauges', () => {
  test('numbers from the database become labelled gauges', () => {
    applyOperationalMetrics({
      ai_tokens_1h: 1200, ai_cost_microusd_1h: 3400, ai_completed_1h: 9, ai_failed_1h: 1, ai_outcome_unknown: 2,
      steps_success_1h: 40, steps_error_1h: 5, step_retries_1h: 7, step_avg_duration_ms_1h: 320,
      credentials_invalid: 1, credentials_refresh_failing: 3,
      integration_steps_1h: [{ integration: 'slack', error: 4, total: 10 }, { integration: 'gmail', error: 0, total: 6 }],
    })
    const out = renderPrometheusMetrics()
    expect(out).toContain('laylaflow_ai_tokens_last_hour 1200')
    expect(out).toContain('laylaflow_ai_requests_last_hour{outcome="failed"} 1')
    expect(out).toContain('laylaflow_steps_last_hour{outcome="error"} 5')
    expect(out).toContain('laylaflow_credentials_current{state="refresh_failing"} 3')
    expect(out).toContain('laylaflow_integration_steps_last_hour{integration="slack",outcome="error"} 4')
    expect(out).toContain('laylaflow_integration_steps_last_hour{integration="slack",outcome="ok"} 6')
  })

  test('an integration that drops out of the list does not keep its old numbers', () => {
    applyOperationalMetrics({ integration_steps_1h: [{ integration: 'slack', error: 4, total: 10 }] })
    applyOperationalMetrics({ integration_steps_1h: [{ integration: 'gmail', error: 1, total: 2 }] })
    const out = renderPrometheusMetrics()
    expect(out).not.toContain('integration="slack"')
    expect(out).toContain('integration="gmail"')
  })

  test('malformed or hostile values are skipped, never guessed', () => {
    applyOperationalMetrics({
      ai_tokens_1h: -5, ai_failed_1h: 'abc', step_retries_1h: null,
      integration_steps_1h: [{ integration: 'bad"label{', error: 1, total: 2 }, { integration: 'ok', error: 'x', total: 2 }, null, 'text'],
    })
    const out = renderPrometheusMetrics()
    expect(out).not.toContain('laylaflow_ai_tokens_last_hour')
    expect(out).not.toContain('laylaflow_step_retries_last_hour')
    expect(out).not.toContain('laylaflow_integration_steps_last_hour')
  })

  test('at most 20 integrations are exported', () => {
    const many = Array.from({ length: 30 }, (_, i) => ({ integration: `app${i}`, error: 1, total: 2 }))
    applyOperationalMetrics({ integration_steps_1h: many })
    const lines = renderPrometheusMetrics().split('\n').filter(l => l.startsWith('laylaflow_integration_steps_last_hour{') && l.includes('outcome="error"'))
    expect(lines.length).toBe(20)
  })
})

describe('migration 0241 and alert rules', () => {
  test('keeps every key of the original function and only adds', () => {
    const keys = [...baseSql.matchAll(/^\s{4}'([a-z0-9_]+)',/gm)].map(m => m[1])
    expect(keys.length).toBeGreaterThan(10)
    for (const key of keys) expect(sql).toContain(`'${key}'`)
    for (const key of ['ai_tokens_1h', 'ai_cost_microusd_1h', 'steps_error_1h', 'integration_steps_1h', 'credentials_refresh_failing']) expect(sql).toContain(`'${key}'`)
  })
  test('stays server-only, read-only and documents a rollback', () => {
    expect(sql).toContain("coalesce(auth.role(), '') <> 'service_role'")
    expect(sql).toContain('revoke all on function public.operational_metrics() from public, anon, authenticated;')
    expect(sql).toContain('grant execute on function public.operational_metrics() to service_role;')
    expect(sql).toContain('stable')
    expect(sql).toContain('Rollback')
    expect(sql).not.toMatch(/\b(insert|update|delete|truncate)\b\s+(into|from)?\s*public\./i)
  })
  test('the new windows are indexed', () => {
    expect(sql).toContain('idx_node_executions_started_at')
    expect(sql).toContain('idx_ai_budget_reservations_created_at')
  })
  test('every new metric and each requested alert is documented', () => {
    for (const metric of ['laylaflow_ai_tokens_last_hour', 'laylaflow_integration_steps_last_hour', 'laylaflow_credentials_current', 'laylaflow_step_avg_duration_ms_last_hour'])
      expect(docs).toContain(metric)
    for (const rule of ['LaylaFlowIntegrationOutage', 'LaylaFlowCredentialRefreshFailing', 'LaylaFlowAiConsumptionSpike', 'LaylaFlowAiFailureRate', 'LaylaFlowWorkerUnavailable', 'LaylaFlowWebDown'])
      expect(docs).toContain(`alert: ${rule}`)
  })
})
