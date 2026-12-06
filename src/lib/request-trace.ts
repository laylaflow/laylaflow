/**
 * Request tracing: W3C Trace Context (`traceparent`) in, the same trace id in every log line
 * written while the request runs, and the id handed back to the caller.
 *
 * An incoming valid `traceparent` is continued (same trace id, a fresh span id, the caller's span
 * as parent), so a trace that started in a gateway or another service stays one trace. Without one,
 * a new trace starts. The trace id is stored in AsyncLocalStorage and added to every pino log line
 * by the logger's mixin, so one `traceId` search returns the whole request. The response carries
 * `traceparent` and `x-request-id` (the trace id) so a user report can quote it.
 *
 * Only well-formed headers are trusted: the version must be 00, ids must be lowercase hex of the
 * right length and not all zeros. Anything else is ignored and a new trace starts, so a hostile
 * header can never inject odd text into logs.
 */
import { AsyncLocalStorage } from 'node:async_hooks'
import { randomBytes } from 'node:crypto'

export interface TraceContext {
  traceId: string
  spanId: string
  parentSpanId?: string
  sampled: boolean
}

const TRACEPARENT = /^00-([0-9a-f]{32})-([0-9a-f]{16})-([0-9a-f]{2})$/
const storage = new AsyncLocalStorage<TraceContext>()

const isZero = (hex: string): boolean => /^0+$/.test(hex)

export function newTraceId(): string {
  let id = randomBytes(16).toString('hex')
  while (isZero(id)) id = randomBytes(16).toString('hex')
  return id
}

export function newSpanId(): string {
  let id = randomBytes(8).toString('hex')
  while (isZero(id)) id = randomBytes(8).toString('hex')
  return id
}

/** Parse a `traceparent` header. Returns null when it is missing or malformed. */
export function parseTraceparent(header: string | null | undefined): { traceId: string; parentSpanId: string; sampled: boolean } | null {
  if (typeof header !== 'string') return null
  const match = TRACEPARENT.exec(header.trim())
  if (!match) return null
  const [, traceId, parentSpanId, flags] = match
  if (isZero(traceId) || isZero(parentSpanId)) return null
  return { traceId, parentSpanId, sampled: (parseInt(flags, 16) & 1) === 1 }
}

export function formatTraceparent(context: TraceContext): string {
  return `00-${context.traceId}-${context.spanId}-${context.sampled ? '01' : '00'}`
}

/** Build the context for a request: continue the caller's trace when its header is valid. */
export function traceContextFromHeaders(headers: { get(name: string): string | null }): TraceContext {
  const incoming = parseTraceparent(headers.get('traceparent'))
  if (incoming) {
    return { traceId: incoming.traceId, parentSpanId: incoming.parentSpanId, spanId: newSpanId(), sampled: incoming.sampled }
  }
  return { traceId: newTraceId(), spanId: newSpanId(), sampled: true }
}

export function runWithTrace<T>(context: TraceContext, fn: () => T): T {
  return storage.run(context, fn)
}

export function currentTrace(): TraceContext | undefined {
  return storage.getStore()
}

export function currentTraceId(): string | undefined {
  return storage.getStore()?.traceId
}
