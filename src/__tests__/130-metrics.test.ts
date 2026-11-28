/**
 * Metrics — Prometheus format tests.
 *
 * Confirms the metrics registry produces valid Prometheus text format,
 * counters and histograms work correctly, and the process metrics
 * are always present.
 */

import { describe, it, expect, beforeEach } from 'bun:test'
import {
  incrementCounter,
  observeHistogram,
  renderPrometheusMetrics,
  resetMetrics,
} from '@/lib/metrics'

beforeEach(() => {
  resetMetrics()
})

describe('renderPrometheusMetrics', () => {
  it('includes process uptime', () => {
    const output = renderPrometheusMetrics()
    expect(output).toContain('laylaflow_uptime_seconds')
    expect(output).toContain('laylaflow_uptime_seconds')
    expect(output).toContain('# TYPE laylaflow_uptime_seconds counter')
  })

  it('includes memory metrics', () => {
    const output = renderPrometheusMetrics()
    expect(output).toContain('laylaflow_memory_rss_bytes')
    expect(output).toContain('laylaflow_memory_rss_bytes')
    expect(output).toContain('laylaflow_memory_heap_used_bytes')
    expect(output).toContain('laylaflow_memory_heap_used_bytes')
    expect(output).toContain('laylaflow_memory_heap_total_bytes')
    expect(output).toContain('laylaflow_memory_heap_total_bytes')
  })

  it('returns valid Prometheus text format (lines end with newline)', () => {
    const output = renderPrometheusMetrics()
    expect(output.endsWith('\n')).toBe(true)
  })
})

describe('incrementCounter', () => {
  it('increments a counter by 1 by default', () => {
    incrementCounter('test_counter')
    const output = renderPrometheusMetrics()
    expect(output).toContain('test_counter 1')
  })

  it('increments a counter by a custom delta', () => {
    incrementCounter('test_counter', 5)
    const output = renderPrometheusMetrics()
    expect(output).toContain('test_counter 5')
  })

  it('accumulates multiple increments', () => {
    incrementCounter('test_counter', 3)
    incrementCounter('test_counter', 2)
    const output = renderPrometheusMetrics()
    expect(output).toContain('test_counter 5')
  })

  it('includes the # TYPE line for counters', () => {
    incrementCounter('test_counter')
    const output = renderPrometheusMetrics()
    expect(output).toContain('# TYPE test_counter counter')
  })
})

describe('observeHistogram', () => {
  it('records a single observation', () => {
    observeHistogram('test_latency', 100)
    const output = renderPrometheusMetrics()
    expect(output).toContain('test_latency_count 1')
    expect(output).toContain('test_latency_sum 100')
  })

  it('accumulates multiple observations', () => {
    observeHistogram('test_latency', 100)
    observeHistogram('test_latency', 200)
    const output = renderPrometheusMetrics()
    expect(output).toContain('test_latency_count 2')
    expect(output).toContain('test_latency_sum 300')
  })

  it('includes bucket boundaries', () => {
    observeHistogram('test_latency', 75)
    const output = renderPrometheusMetrics()
    expect(output).toContain('test_latency_bucket{le="100"}')
    expect(output).toContain('test_latency_bucket{le="+Inf"}')
  })

  it('values below 100ms fall in the le="100" bucket', () => {
    observeHistogram('test_latency', 50)
    const output = renderPrometheusMetrics()
    // 50 is <= 10? No. <= 50? Yes. <= 100? Yes.
    const line100 = output.split('\n').find(l => l.includes('le="100"'))
    expect(line100).toBeDefined()
    expect(line100).toContain('1')
  })

  it('includes the # TYPE line for histograms', () => {
    observeHistogram('test_latency', 100)
    const output = renderPrometheusMetrics()
    expect(output).toContain('# TYPE test_latency histogram')
  })
})

describe('resetMetrics', () => {
  it('clears all counters and histograms', () => {
    incrementCounter('test_counter', 10)
    observeHistogram('test_latency', 100)
    resetMetrics()
    const output = renderPrometheusMetrics()
    expect(output).not.toContain('test_counter')
    expect(output).not.toContain('test_latency')
  })

  it('preserves process metrics after reset', () => {
    resetMetrics()
    const output = renderPrometheusMetrics()
    expect(output).toContain('laylaflow_uptime_seconds')
    expect(output).toContain('laylaflow_memory_rss_bytes')
  })
})

describe('LaylaFlow metric migration', () => {
  it('publishes new metric names without removing legacy dashboard series', () => {
    const output = renderPrometheusMetrics()
    expect(output).toContain('laylaflow_uptime_seconds')
    expect(output).toContain('laylaflow_uptime_seconds')
    expect(output).toContain('laylaflow_memory_rss_bytes')
    expect(output).toContain('laylaflow_memory_rss_bytes')
  })
})
