// Observability: labelled metrics, W3C trace context, operational gauges from the database,
// HTTP request metrics (src/lib/metrics.ts, request-trace.ts, services/operational-metrics.ts, migration 0236).
import { describe, expect, test, beforeEach, afterEach } from 'bun:test'
import fs from 'node:fs'
import path from 'node:path'

import { MAX_SERIES_PER_METRIC, incrementCounter, observeHistogram, renderPrometheusMetrics, resetMetrics, setGauge } from '@/lib/metrics'
import {
  currentTraceId,
  formatTraceparent,
  newSpanId,
  newTraceId,
  parseTraceparent,
  runWithTrace,
  traceContextFromHeaders,
} from '@/lib/request-trace'
import {
  OPERATIONAL_METRICS_TTL_MS,
  __resetOperationalMetricsForTests,
  applyOperationalMetrics,
  refreshOperationalMetrics,
} from '@/services/operational-metrics'
import { supabaseAdmin } from '@/lib/db'

const root = process.cwd()
const read = (file: string) => fs.readFileSync(path.join(root, file), 'utf8')

beforeEach(() => { resetMetrics(); __resetOperationalMetricsForTests() })

describe('labelled metrics', () => {
  test('unlabelled series render exactly as before', () => {
    incrementCounter('plain_total', 2)
    observeHistogram('plain_ms', 75)
    const out = renderPrometheusMetrics()
    expect(out).toContain('plain_total 2')
    expect(out).toContain('plain_ms_bucket{le="100"} 1')
    expect(out).toContain('plain_ms_count 1')
  })

  test('labels are sorted, escaped and kept per series', () => {
    incrementCounter('req_total', 1, { method: 'GET', status_class: '2xx' })
    incrementCounter('req_total', 1, { status_class: '2xx', method: 'GET' })
    incrementCounter('req_total', 1, { method: 'POST', status_class: '5xx' })
    incrementCounter('quote_total', 1, { v: 'a"b\\c\nd' })
    const out = renderPrometheusMetrics()
    expect(out).toContain('req_total{method="GET",status_class="2xx"} 2')
    expect(out).toContain('req_total{method="POST",status_class="5xx"} 1')
    expect(out).toContain('quote_total{v="a\\"b\\\\c\\nd"} 1')
    expect(out.match(/# TYPE req_total counter/g)?.length).toBe(1)
  })

  test('labelled histograms put the labels before le', () => {
    observeHistogram('dur_ms', 40, { method: 'GET' })
    const out = renderPrometheusMetrics()
    expect(out).toContain('dur_ms_bucket{method="GET",le="50"} 1')
    expect(out).toContain('dur_ms_sum{method="GET"} 40')
    expect(out).toContain('dur_ms_count{method="GET"} 1')
  })

  test('gauges are set, not accumulated', () => {
    setGauge('depth', 5)
    setGauge('depth', 3)
    setGauge('depth_by', 7, { state: 'pending' })
    const out = renderPrometheusMetrics()
    expect(out).toContain('# TYPE depth gauge')
    expect(out).toContain('depth 3')
    expect(out).toContain('depth_by{state="pending"} 7')
  })

  test('invalid names, reserved or invalid labels and non-finite values are ignored', () => {
    incrementCounter('bad name', 1)
    incrementCounter('ok_total', 1, { 'bad-label': 'x' })
    incrementCounter('ok_total', 1, { le: 'x' })
    incrementCounter('ok_total', Number.NaN)
    setGauge('g', Number.POSITIVE_INFINITY)
    const out = renderPrometheusMetrics()
    expect(out).not.toContain('bad name')
    expect(out).not.toContain('ok_total')
    expect(out).not.toContain('# TYPE g gauge')
  })

  test('cardinality is capped and drops are counted', () => {
    for (let i = 0; i < MAX_SERIES_PER_METRIC + 25; i += 1) incrementCounter('wide_total', 1, { id: String(i) })
    const out = renderPrometheusMetrics()
    expect(out.split('\n').filter(line => line.startsWith('wide_total{')).length).toBe(MAX_SERIES_PER_METRIC)
    expect(out).toContain('laylaflow_metrics_dropped_series_total 25')
    // An existing series still updates after the cap is reached.
    incrementCounter('wide_total', 4, { id: '0' })
    expect(renderPrometheusMetrics()).toContain('wide_total{id="0"} 5')
  })
})

describe('request trace', () => {
  const traceId = 'a'.repeat(32)
  const spanId = 'b'.repeat(16)

  test('parses a valid traceparent and continues the trace with a new span', () => {
    expect(parseTraceparent(`00-${traceId}-${spanId}-01`)).toEqual({ traceId, parentSpanId: spanId, sampled: true })
    expect(parseTraceparent(`00-${traceId}-${spanId}-00`)?.sampled).toBe(false)
    const ctx = traceContextFromHeaders({ get: (name: string) => (name === 'traceparent' ? `00-${traceId}-${spanId}-01` : null) })
    expect(ctx.traceId).toBe(traceId)
    expect(ctx.parentSpanId).toBe(spanId)
    expect(ctx.spanId).not.toBe(spanId)
    expect(ctx.spanId).toMatch(/^[0-9a-f]{16}$/)
  })

  test('rejects malformed, all-zero, wrong-version and injected headers', () => {
    for (const bad of [null, '', 'garbage', `01-${traceId}-${spanId}-01`, `00-${'0'.repeat(32)}-${spanId}-01`, `00-${traceId}-${'0'.repeat(16)}-01`, `00-${traceId.toUpperCase()}-${spanId}-01`, `00-${traceId}-${spanId}-01\nforged log line`, `00-${traceId.slice(1)}-${spanId}-01`]) {
      expect(parseTraceparent(bad)).toBeNull()
    }
    const ctx = traceContextFromHeaders({ get: () => 'garbage' })
    expect(ctx.traceId).toMatch(/^[0-9a-f]{32}$/)
    expect(ctx.parentSpanId).toBeUndefined()
  })

  test('formats a traceparent that parses back', () => {
    const ctx = { traceId: newTraceId(), spanId: newSpanId(), sampled: true }
    expect(parseTraceparent(formatTraceparent(ctx))?.traceId).toBe(ctx.traceId)
  })

  test('the trace id is visible inside the run, across awaits, and not outside', async () => {
    expect(currentTraceId()).toBeUndefined()
    const ctx = { traceId: newTraceId(), spanId: newSpanId(), sampled: true }
    const seen = await runWithTrace(ctx, async () => {
      await new Promise(resolve => setTimeout(resolve, 1))
      return currentTraceId()
    })
    expect(seen).toBe(ctx.traceId)
    expect(currentTraceId()).toBeUndefined()
  })
})

describe('operational metrics', () => {
  const realRpc = supabaseAdmin.rpc.bind(supabaseAdmin)
  afterEach(() => { ;(supabaseAdmin as unknown as { rpc: unknown }).rpc = realRpc })
  const stub = (impl: () => unknown) => { ;(supabaseAdmin as unknown as { rpc: unknown }).rpc = async (name?: string) => (name === 'workflow_trigger_delivery_metrics' || name === 'agent_reliability_metrics' || name === 'backup_run_metrics') ? { data: null, error: null } : impl() }

  const row = {
    executions_pending: 4, oldest_pending_seconds: 90, executions_running: 2, executions_waiting: 1, executions_dead_lettered: 3,
    executions_failed_1h: 5, executions_completed_1h: 20, executions_timed_out_1h: 1, auto_replays_24h: 2,
    approvals_pending: 6, approvals_overdue: 1, offices_paused: 2, offices_paused_by_breaker: 1, stale_running_executions: 0,
  }

  test('applyOperationalMetrics maps every field to a labelled gauge', () => {
    applyOperationalMetrics(row)
    const out = renderPrometheusMetrics()
    expect(out).toContain('laylaflow_executions_current{state="pending"} 4')
    expect(out).toContain('laylaflow_executions_current{state="dead_lettered"} 3')
    expect(out).toContain('laylaflow_executions_current{state="stale_running"} 0')
    expect(out).toContain('laylaflow_executions_last_hour{outcome="failed"} 5')
    expect(out).toContain('laylaflow_oldest_pending_execution_seconds 90')
    expect(out).toContain('laylaflow_dead_letter_auto_replays_24h 2')
    expect(out).toContain('laylaflow_approvals_current{state="overdue"} 1')
    expect(out).toContain('laylaflow_offices_paused{cause="circuit_breaker"} 1')
  })

  test('missing, negative and non-numeric fields are skipped, numeric strings accepted', () => {
    applyOperationalMetrics({ executions_pending: -1, executions_running: 'x', executions_waiting: '7' })
    const out = renderPrometheusMetrics()
    expect(out).not.toContain('state="pending"')
    expect(out).not.toContain('state="running"')
    expect(out).toContain('laylaflow_executions_current{state="waiting"} 7')
  })

  test('a successful refresh sets up=1 and is cached for the TTL', async () => {
    let calls = 0
    stub(() => { calls += 1; return { data: row, error: null } })
    expect(await refreshOperationalMetrics(1_000)).toBe(true)
    expect(await refreshOperationalMetrics(1_000 + OPERATIONAL_METRICS_TTL_MS - 1)).toBe(true)
    expect(calls).toBe(1)
    expect(renderPrometheusMetrics()).toContain('laylaflow_operational_metrics_up 1')
    expect(await refreshOperationalMetrics(1_000 + OPERATIONAL_METRICS_TTL_MS + 1)).toBe(true)
    expect(calls).toBe(2)
  })

  test('a failed refresh sets up=0, never throws, and keeps the last numbers', async () => {
    stub(() => ({ data: row, error: null }))
    await refreshOperationalMetrics(1_000)
    stub(() => ({ data: null, error: { message: 'db down' } }))
    expect(await refreshOperationalMetrics(1_000 + OPERATIONAL_METRICS_TTL_MS + 1)).toBe(false)
    let out = renderPrometheusMetrics()
    expect(out).toContain('laylaflow_operational_metrics_up 0')
    expect(out).toContain('laylaflow_executions_current{state="pending"} 4')
    stub(() => { throw new Error('network') })
    expect(await refreshOperationalMetrics(1_000 + 3 * OPERATIONAL_METRICS_TTL_MS)).toBe(false)
    out = renderPrometheusMetrics()
    expect(out).toContain('laylaflow_operational_metrics_up 0')
  })

  test('a malformed payload counts as a failure', async () => {
    stub(() => ({ data: [1, 2, 3], error: null }))
    expect(await refreshOperationalMetrics(5_000)).toBe(false)
  })

  test('concurrent refreshes share one database call', async () => {
    let calls = 0
    stub(() => { calls += 1; return { data: row, error: null } })
    const results = await Promise.all([refreshOperationalMetrics(9_000), refreshOperationalMetrics(9_000), refreshOperationalMetrics(9_000)])
    expect(results).toEqual([true, true, true])
    expect(calls).toBe(1)
  })
})

describe('migration 0236 and wiring', () => {
  const migration = read('supabase/migrations/0236_operational_metrics.sql')
  test('the function is read-only, service-role only and returns every field the service reads', () => {
    expect(migration).toContain('language plpgsql\nstable\nsecurity definer')
    expect(migration).toContain("auth.role(), '') <> 'service_role'")
    expect(migration).toContain('revoke all on function public.operational_metrics() from public, anon, authenticated')
    expect(migration).toContain('grant execute on function public.operational_metrics() to service_role')
    for (const field of ['executions_pending', 'oldest_pending_seconds', 'executions_running', 'executions_waiting', 'executions_dead_lettered', 'executions_failed_1h', 'executions_completed_1h', 'executions_timed_out_1h', 'auto_replays_24h', 'approvals_pending', 'approvals_overdue', 'offices_paused', 'offices_paused_by_breaker', 'stale_running_executions']) {
      expect(migration).toContain(`'${field}'`)
    }
    expect(migration).not.toMatch(/\b(insert|update|delete)\s/i)
  })
  test('the scrape route refreshes the gauges and counts a scrape once', () => {
    const route = read('src/app/api/v1/metrics/route.ts')
    expect(route).toContain('await refreshOperationalMetrics()')
    expect(route.match(/incrementCounter\('laylaflow_metrics_scrapes_total'\)/g)?.length).toBe(1)
  })
  test('the API handler traces, counts and times every request and returns the trace id', () => {
    const handler = read('src/lib/api-handler.ts')
    expect(handler).toContain('runWithTrace(trace, () => handleRequestInner(req, method, routeCtx))')
    expect(handler).toContain("incrementCounter('laylaflow_http_requests_total', 1, labels)")
    expect(handler).toContain("observeHistogram('laylaflow_http_request_duration_ms'")
    expect(handler).toContain("response.headers.set('x-request-id', trace.traceId)")
    expect(handler).toContain("response.headers.set('traceparent', formatTraceparent(trace))")
  })
  test('the logger adds the trace id to every line', () => {
    expect(read('src/lib/logger.ts')).toContain('mixin()')
  })
})

describe('operational metrics timeout', () => {
  test('a database call that never answers fails the refresh instead of hanging the scrape', async () => {
    const realRpc = supabaseAdmin.rpc.bind(supabaseAdmin)
    ;(supabaseAdmin as unknown as { rpc: unknown }).rpc = () => new Promise(() => {})
    try {
      const started = Date.now()
      expect(await refreshOperationalMetrics(50_000)).toBe(false)
      expect(Date.now() - started).toBeLessThan(4_500)
      expect(renderPrometheusMetrics()).toContain('laylaflow_operational_metrics_up 0')
    } finally {
      ;(supabaseAdmin as unknown as { rpc: unknown }).rpc = realRpc
    }
  }, 8_000)
})
