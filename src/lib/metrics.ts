/**
 * Prometheus metrics — process-level + application metrics.
 *
 * A lightweight in-memory registry any route or service can update
 * (`incrementCounter`, `setGauge`, `observeHistogram`). The /api/v1/metrics
 * endpoint renders it in Prometheus text format.
 *
 * No external dependencies. The registry is per process: with several
 * processes (web replicas, the worker) each exposes its own numbers and
 * Prometheus aggregates them. Numbers that must agree across processes (queue
 * depth, dead letters, paused offices) come from the database instead, see
 * services/operational-metrics.ts.
 *
 * Labels are optional. Unlabelled calls render exactly as before, so existing
 * dashboards keep working. Each metric name keeps at most MAX_SERIES_PER_METRIC
 * distinct label sets; a new one past that is dropped and counted in
 * `laylaflow_metrics_dropped_series_total`, so a bad label (an id, an email)
 * can never grow memory without bound.
 */

export type MetricLabels = Record<string, string | number | boolean>

export const MAX_SERIES_PER_METRIC = 200

/** name → label key → value. The label key is '' for an unlabelled series. */
const counters = new Map<string, Map<string, number>>()
const gauges = new Map<string, Map<string, number>>()
interface Histogram { sum: number; count: number; buckets: Record<string, number> }
const histograms = new Map<string, Map<string, Histogram>>()

/** Process start time for uptime calculation. */
const startTime = Date.now()

const METRIC_NAME = /^[a-zA-Z_:][a-zA-Z0-9_:]*$/
const LABEL_NAME = /^[a-zA-Z_][a-zA-Z0-9_]*$/

function escapeLabelValue(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, '\\n')
}

/** Canonical label string: names sorted, values escaped. Returns null when a label name is invalid. */
function labelKey(labels?: MetricLabels): string | null {
  if (!labels) return ''
  const names = Object.keys(labels).sort()
  if (names.length === 0) return ''
  const parts: string[] = []
  for (const name of names) {
    if (!LABEL_NAME.test(name) || name === 'le') return null
    parts.push(`${name}="${escapeLabelValue(String(labels[name]))}"`)
  }
  return parts.join(',')
}

function seriesFor<T>(store: Map<string, Map<string, T>>, name: string, key: string): Map<string, T> | null {
  if (!METRIC_NAME.test(name)) return null
  let series = store.get(name)
  if (!series) {
    series = new Map()
    store.set(name, series)
  }
  if (!series.has(key) && series.size >= MAX_SERIES_PER_METRIC) {
    // Count the drop without recursing into the same guard.
    const dropped = counters.get('laylaflow_metrics_dropped_series_total') ?? new Map<string, number>()
    dropped.set('', (dropped.get('') ?? 0) + 1)
    counters.set('laylaflow_metrics_dropped_series_total', dropped)
    return null
  }
  return series
}

/** Increment a counter by 1 (or a custom delta). */
export function incrementCounter(name: string, delta: number = 1, labels?: MetricLabels): void {
  const key = labelKey(labels)
  if (key === null || !Number.isFinite(delta)) return
  const series = seriesFor(counters, name, key)
  if (!series) return
  series.set(key, (series.get(key) ?? 0) + delta)
}

/** Set a gauge to a value (queue depth, paused offices, ...). */
export function setGauge(name: string, value: number, labels?: MetricLabels): void {
  const key = labelKey(labels)
  if (key === null || !Number.isFinite(value)) return
  const series = seriesFor(gauges, name, key)
  if (!series) return
  series.set(key, value)
}

/** Drop every series of one gauge, so a refresh that no longer lists a label set does not leave its old value behind. */
export function clearGauge(name: string): void {
  gauges.delete(name)
}

/**
 * Observe a value in a histogram (latency tracking).
 * Buckets are in milliseconds: 10, 50, 100, 250, 500, 1000, 2500, 5000, +Inf.
 */
const DEFAULT_BUCKETS = [10, 50, 100, 250, 500, 1000, 2500, 5000]

export function observeHistogram(name: string, valueMs: number, labels?: MetricLabels): void {
  const key = labelKey(labels)
  if (key === null || !Number.isFinite(valueMs)) return
  const series = seriesFor(histograms, name, key)
  if (!series) return
  let hist = series.get(key)
  if (!hist) {
    hist = { sum: 0, count: 0, buckets: {} }
    for (const b of DEFAULT_BUCKETS) hist.buckets[String(b)] = 0
    hist.buckets['+Inf'] = 0
    series.set(key, hist)
  }
  hist.sum += valueMs
  hist.count += 1
  for (const b of DEFAULT_BUCKETS) {
    if (valueMs <= b) hist.buckets[String(b)] += 1
  }
  hist.buckets['+Inf'] += 1
}

const withLabels = (name: string, key: string): string => (key ? `${name}{${key}}` : name)

/** Render the registry in Prometheus text format. Used by the /api/v1/metrics endpoint. */
export function renderPrometheusMetrics(): string {
  const lines: string[] = []

  // Process metrics (always present).
  const uptimeS = (Date.now() - startTime) / 1000
  const memUsage = process.memoryUsage()

  lines.push('# HELP laylaflow_uptime_seconds Process uptime in seconds.')
  lines.push('# TYPE laylaflow_uptime_seconds counter')
  lines.push(`laylaflow_uptime_seconds ${uptimeS}`)

  lines.push('# HELP laylaflow_memory_rss_bytes Resident set size in bytes.')
  lines.push('# TYPE laylaflow_memory_rss_bytes gauge')
  lines.push(`laylaflow_memory_rss_bytes ${memUsage.rss}`)

  lines.push('# HELP laylaflow_memory_heap_used_bytes Heap used in bytes.')
  lines.push('# TYPE laylaflow_memory_heap_used_bytes gauge')
  lines.push(`laylaflow_memory_heap_used_bytes ${memUsage.heapUsed}`)

  lines.push('# HELP laylaflow_memory_heap_total_bytes Heap total in bytes.')
  lines.push('# TYPE laylaflow_memory_heap_total_bytes gauge')
  lines.push(`laylaflow_memory_heap_total_bytes ${memUsage.heapTotal}`)

  // Application counters.
  for (const [name, series] of counters) {
    lines.push(`# TYPE ${name} counter`)
    for (const [key, value] of series) lines.push(`${withLabels(name, key)} ${value}`)
  }

  // Application gauges.
  for (const [name, series] of gauges) {
    lines.push(`# TYPE ${name} gauge`)
    for (const [key, value] of series) lines.push(`${withLabels(name, key)} ${value}`)
  }

  // Application histograms.
  for (const [name, series] of histograms) {
    lines.push(`# TYPE ${name} histogram`)
    for (const [key, hist] of series) {
      const prefix = key ? `${key},` : ''
      for (const [bucket, count] of Object.entries(hist.buckets)) {
        lines.push(`${name}_bucket{${prefix}le="${bucket}"} ${count}`)
      }
      lines.push(`${withLabels(`${name}_sum`, key)} ${hist.sum}`)
      lines.push(`${withLabels(`${name}_count`, key)} ${hist.count}`)
    }
  }

  return lines.join('\n') + '\n'
}

/** Reset all metrics — useful for testing. */
export function resetMetrics(): void {
  counters.clear()
  gauges.clear()
  histograms.clear()
}
