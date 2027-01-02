import { describe, expect, it } from 'bun:test'
import { readFileSync } from 'node:fs'
import { renderPrometheusMetrics } from '@/lib/metrics'
import { applyAgentReliabilityMetrics } from '@/services/operational-metrics'

describe('agent reliability gauges', () => {
  it('reports orchestration, proposal and reservation health and ignores malformed fields', () => {
    applyAgentReliabilityMetrics({
      nodes_queued: 4, nodes_running: 2, nodes_waiting_for_review: 1, nodes_waiting_for_credentials: '3',
      nodes_provider_outcome_unknown_24h: 5, nodes_failed_24h: 6, oldest_queued_seconds: 90, expired_leases: 7,
      runs_stale: 8, proposals_pending: 9, proposals_overdue: 10, budget_reservations_stuck: 11, extra: 'x',
    })
    applyAgentReliabilityMetrics({ nodes_queued: -1, expired_leases: 'many' })
    const text = renderPrometheusMetrics()
    expect(text).toContain('laylaflow_agent_runs_current{state="queued"} 4')
    expect(text).toContain('laylaflow_agent_runs_current{state="waiting_for_credentials"} 3')
    expect(text).toContain('laylaflow_agent_runs_last_24h{outcome="provider_outcome_unknown"} 5')
    expect(text).toContain('laylaflow_oldest_queued_agent_run_seconds 90')
    expect(text).toContain('laylaflow_agent_expired_leases 7')
    expect(text).toContain('laylaflow_agent_proposals_overdue 10')
    expect(text).toContain('laylaflow_ai_budget_reservations_stuck 11')
  })

  it('the migration is read-only, pins search_path and is limited to service_role', () => {
    const sql = readFileSync('supabase/migrations/20261231100000_agent_reliability_metrics.sql', 'utf8').toLowerCase()
    expect(sql).not.toMatch(/\b(insert|update|delete|truncate|alter)\b/)
    expect(sql).toContain('set search_path = public')
    expect(sql).toContain('security definer')
    expect(sql).toContain('grant execute on function public.agent_reliability_metrics() to service_role')
  })
})
