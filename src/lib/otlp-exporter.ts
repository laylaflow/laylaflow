/**
 * Span export over OTLP/HTTP JSON, with no packages.
 *
 * Off unless OTEL_EXPORTER_OTLP_ENDPOINT (or OTEL_EXPORTER_OTLP_TRACES_ENDPOINT) is set, so nothing
 * changes for a deployment that does not use it. When on, `withSpan` times a unit of work, records it
 * as a span under the current trace (continuing the request trace, or starting one in the worker) and
 * queues it. Spans are sent in batches in the background.
 *
 * Safety rules:
 * - Exporting never changes the outcome of the work and never throws. A collector that is down costs
 *   a dropped batch, counted in `laylaflow_otlp_spans_total{result="dropped"}`, never a failed run.
 * - The queue is bounded. When full, the oldest spans are dropped.
 * - Only allow-listed attribute names are sent, with short values. Step inputs, outputs, credentials
 *   and error messages are never attributes; an error is recorded as its code only.
 */
import { currentTrace, newSpanId, newTraceId, runWithTrace, type TraceContext } from '@/lib/request-trace'
import { incrementCounter } from '@/lib/metrics'

export type SpanAttributeValue = string | number | boolean
export type SpanAttributes = Record<string, SpanAttributeValue>

export interface FinishedSpan {
  traceId: string
  spanId: string
  parentSpanId?: string
  name: string
  startUnixNano: string
  endUnixNano: string
  attributes: SpanAttributes
  ok: boolean
}

export const MAX_QUEUE = 2048
export const MAX_BATCH = 256
export const FLUSH_INTERVAL_MS = 5000
const EXPORT_TIMEOUT_MS = 5000
const MAX_VALUE_LENGTH = 200
const ALLOWED_ATTRIBUTES = new Set([
  'laylaflow.node.type', 'laylaflow.node.id', 'laylaflow.execution.id', 'laylaflow.integration',
  'laylaflow.agent.id', 'laylaflow.attempt', 'laylaflow.error.code', 'laylaflow.org.id',
])

type FetchLike = (url: string, init: { method: string; headers: Record<string, string>; body: string; signal: AbortSignal }) => Promise<{ ok: boolean }>

let queue: FinishedSpan[] = []
let timer: ReturnType<typeof setInterval> | undefined
let fetchImpl: FetchLike = (url, init) => fetch(url, init)

export function otlpTracesUrl(env: Record<string, string | undefined> = process.env): string | null {
  const direct = env.OTEL_EXPORTER_OTLP_TRACES_ENDPOINT?.trim()
  const base = env.OTEL_EXPORTER_OTLP_ENDPOINT?.trim()
  const raw = direct || (base ? `${base.replace(/\/+$/, '')}/v1/traces` : '')
  if (!raw) return null
  try {
    const url = new URL(raw)
    return url.protocol === 'https:' || url.protocol === 'http:' ? url.toString() : null
  } catch {
    return null
  }
}

export function otlpHeaders(env: Record<string, string | undefined> = process.env): Record<string, string> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' }
  for (const pair of (env.OTEL_EXPORTER_OTLP_HEADERS ?? '').split(',')) {
    const i = pair.indexOf('=')
    if (i < 1) continue
    const name = pair.slice(0, i).trim()
    const value = pair.slice(i + 1).trim()
    if (/^[A-Za-z0-9-]{1,64}$/.test(name) && value && !/[\r\n]/.test(value)) headers[name] = value
  }
  return headers
}

export function cleanAttributes(input: Record<string, unknown> | undefined): SpanAttributes {
  const out: SpanAttributes = {}
  for (const [key, value] of Object.entries(input ?? {})) {
    if (!ALLOWED_ATTRIBUTES.has(key)) continue
    if (typeof value === 'string') out[key] = value.slice(0, MAX_VALUE_LENGTH)
    else if (typeof value === 'number' && Number.isFinite(value)) out[key] = value
    else if (typeof value === 'boolean') out[key] = value
  }
  return out
}

const toNano = (ms: number): string => (BigInt(Math.round(ms * 1000)) * 1000n).toString()

export function buildOtlpPayload(spans: FinishedSpan[], serviceName: string) {
  return {
    resourceSpans: [{
      resource: { attributes: [{ key: 'service.name', value: { stringValue: serviceName } }] },
      scopeSpans: [{
        scope: { name: 'laylaflow' },
        spans: spans.map((s) => ({
          traceId: s.traceId,
          spanId: s.spanId,
          ...(s.parentSpanId ? { parentSpanId: s.parentSpanId } : {}),
          name: s.name,
          kind: 1,
          startTimeUnixNano: s.startUnixNano,
          endTimeUnixNano: s.endUnixNano,
          attributes: Object.entries(s.attributes).map(([key, v]) => ({
            key,
            value: typeof v === 'string' ? { stringValue: v } : typeof v === 'boolean' ? { boolValue: v } : Number.isInteger(v) ? { intValue: String(v) } : { doubleValue: v },
          })),
          status: { code: s.ok ? 1 : 2 },
        })),
      }],
    }],
  }
}

export function enqueueSpan(span: FinishedSpan): void {
  if (!otlpTracesUrl()) return
  if (queue.length >= MAX_QUEUE) {
    queue.shift()
    incrementCounter('laylaflow_otlp_spans_total', 1, { result: 'dropped' })
  }
  queue.push(span)
  if (!timer) {
    timer = setInterval(() => { void flushSpans() }, FLUSH_INTERVAL_MS)
    timer.unref?.()
  }
  if (queue.length >= MAX_BATCH) void flushSpans()
}

/** Send up to one batch. Never throws. */
export async function flushSpans(): Promise<void> {
  const url = otlpTracesUrl()
  if (!url || queue.length === 0) return
  const batch = queue.splice(0, MAX_BATCH)
  const controller = new AbortController()
  const abortTimer = setTimeout(() => controller.abort(), EXPORT_TIMEOUT_MS)
  try {
    const body = JSON.stringify(buildOtlpPayload(batch, process.env.OTEL_SERVICE_NAME?.trim() || 'laylaflow'))
    const res = await fetchImpl(url, { method: 'POST', headers: otlpHeaders(), body, signal: controller.signal })
    incrementCounter('laylaflow_otlp_spans_total', batch.length, { result: res.ok ? 'sent' : 'dropped' })
  } catch {
    incrementCounter('laylaflow_otlp_spans_total', batch.length, { result: 'dropped' })
  } finally {
    clearTimeout(abortTimer)
  }
}

/**
 * Run `fn` inside a span. The span is a child of the current trace when there is one (an API request),
 * or starts a new trace (a worker). Code run inside `fn` sees the span as its parent, so nested
 * spans and log lines line up. `outcome` may mark a returned value as a failure without throwing.
 */
export async function withSpan<T>(
  name: string,
  attributes: Record<string, unknown>,
  fn: () => Promise<T>,
  outcome?: (result: T) => { ok: boolean; errorCode?: string },
): Promise<T> {
  if (!otlpTracesUrl()) return fn()
  const parent = currentTrace()
  const ctx: TraceContext = {
    traceId: parent?.traceId ?? newTraceId(),
    spanId: newSpanId(),
    parentSpanId: parent?.spanId,
    sampled: parent?.sampled ?? true,
  }
  const start = Date.now()
  let ok = true
  let errorCode: string | undefined
  try {
    const result = await runWithTrace(ctx, fn)
    if (outcome) {
      try { const o = outcome(result); ok = o.ok; errorCode = o.errorCode } catch { /* never affect the work */ }
    }
    return result
  } catch (err) {
    ok = false
    errorCode = err instanceof Error ? err.name : 'error'
    throw err
  } finally {
    try {
      if (ctx.sampled) {
        enqueueSpan({
          traceId: ctx.traceId,
          spanId: ctx.spanId,
          parentSpanId: ctx.parentSpanId,
          name,
          startUnixNano: toNano(start),
          endUnixNano: toNano(Date.now()),
          attributes: cleanAttributes({ ...attributes, ...(errorCode ? { 'laylaflow.error.code': errorCode } : {}) }),
          ok,
        })
      }
    } catch { /* exporting must never affect the work */ }
  }
}

/** Test hooks. */
export function __setFetchForTests(fn: FetchLike | null): void {
  fetchImpl = fn ?? ((url, init) => fetch(url, init))
}
export function __resetForTests(): void {
  queue = []
  if (timer) { clearInterval(timer); timer = undefined }
}
export function __queueLength(): number { return queue.length }
