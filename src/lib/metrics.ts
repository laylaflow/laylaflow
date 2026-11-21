/**
 * Prometheus metrics — process-level + application metrics.
 *
 * Strictly additive: a new file. No existing code is modified.
 *
 * Exposes a lightweight metrics registry that any API route can
 * increment (via `incrementCounter`, `observeHistogram`). The
 * /api/v1/metrics endpoint scrapes the registry in Prometheus text
 * format.
 *
 * No external dependencies — the registry is in-memory and
 * thread-safe (single-threaded Node.js). For multi-process setups
 * (PM2, Kubernetes), each process exposes its own /metrics endpoint
 * and Prometheus aggregates them via scrape config.
 */

/** In-memory counter store: metric name → value. */
const counters = new Map<string, number>()

/** In-memory histogram store: metric name → { sum, count, buckets }. */
const histograms = new Map<string, { sum: number; count: number; buckets: Record<string, number> }>()

/** Process start time for uptime calculation. */
const startTime = Date.now()

/**
 * Increment a counter by 1 (or a custom delta). Thread-safe via
 * single-threaded JS.
 */
export function incrementCounter(name: string, delta: number = 1): void {
  counters.set(name, (counters.get(name) ?? 0) + delta)
}

/**
 * Observe a value in a histogram (for latency tracking).
 * Buckets are in milliseconds: 10, 50, 100, 250, 500, 1000, 2500, 5000, +Inf.
 */
const DEFAULT_BUCKETS = [10, 50, 100, 250, 500, 1000, 2500, 5000]

export function observeHistogram(name: string, valueMs: number): void {
  let hist = histograms.get(name)
  if (!hist) {
    hist = { sum: 0, count: 0, buckets: {} }
    for (const b of DEFAULT_BUCKETS) {
      hist.buckets[String(b)] = 0
    }
    hist.buckets['+Inf'] = 0
    histograms.set(name, hist)
  }
  hist.sum += valueMs
  hist.count += 1
  for (const b of DEFAULT_BUCKETS) {
    if (valueMs <= b) {
      hist.buckets[String(b)] += 1
    }
  }
  hist.buckets['+Inf'] += 1
}

/**
 * Render the metrics registry in Prometheus text format. Used by
 * the /api/v1/metrics endpoint.
 */
export function renderPrometheusMetrics(): string {
  const lines: string[] = []

  // Process metrics (always present).
  const uptimeS = (Date.now() - startTime) / 1000
  const memUsage = process.memoryUsage()

  // Publish the LaylaFlow namespace and retain the legacy series during the
  // transition so existing dashboards and alerts do not break.
  lines.push('# HELP laylaflow_uptime_seconds Process uptime in seconds.')
  lines.push('# TYPE laylaflow_uptime_seconds counter')
  lines.push(`laylaflow_uptime_seconds ${uptimeS}`)
  lines.push('# HELP flowpilot_uptime_seconds Deprecated legacy process uptime metric.')
  lines.push('# TYPE flowpilot_uptime_seconds counter')
  lines.push(`flowpilot_uptime_seconds ${uptimeS}`)

  lines.push('# HELP laylaflow_memory_rss_bytes Resident set size in bytes.')
  lines.push('# TYPE laylaflow_memory_rss_bytes gauge')
  lines.push(`laylaflow_memory_rss_bytes ${memUsage.rss}`)
  lines.push('# HELP flowpilot_memory_rss_bytes Deprecated legacy metric.')
  lines.push('# TYPE flowpilot_memory_rss_bytes gauge')
  lines.push(`flowpilot_memory_rss_bytes ${memUsage.rss}`)

  lines.push('# HELP laylaflow_memory_heap_used_bytes Heap used in bytes.')
  lines.push('# TYPE laylaflow_memory_heap_used_bytes gauge')
  lines.push(`laylaflow_memory_heap_used_bytes ${memUsage.heapUsed}`)
  lines.push('# HELP flowpilot_memory_heap_used_bytes Deprecated legacy metric.')
  lines.push('# TYPE flowpilot_memory_heap_used_bytes gauge')
  lines.push(`flowpilot_memory_heap_used_bytes ${memUsage.heapUsed}`)

  lines.push('# HELP laylaflow_memory_heap_total_bytes Heap total in bytes.')
  lines.push('# TYPE laylaflow_memory_heap_total_bytes gauge')
  lines.push(`laylaflow_memory_heap_total_bytes ${memUsage.heapTotal}`)
  lines.push('# HELP flowpilot_memory_heap_total_bytes Deprecated legacy metric.')
  lines.push('# TYPE flowpilot_memory_heap_total_bytes gauge')
  lines.push(`flowpilot_memory_heap_total_bytes ${memUsage.heapTotal}`)

  // Application counters.
  for (const [name, value] of counters) {
    lines.push(`# TYPE ${name} counter`)
    lines.push(`${name} ${value}`)
  }

  // Application histograms.
  for (const [name, hist] of histograms) {
    lines.push(`# TYPE ${name} histogram`)
    for (const [bucket, count] of Object.entries(hist.buckets)) {
      lines.push(`${name}_bucket{le="${bucket}"} ${count}`)
    }
    lines.push(`${name}_sum ${hist.sum}`)
    lines.push(`${name}_count ${hist.count}`)
  }

  return lines.join('\n') + '\n'
}

/** Reset all metrics — useful for testing. */
export function resetMetrics(): void {
  counters.clear()
  histograms.clear()
}
