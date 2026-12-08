import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import fs from 'node:fs'
import { renderPrometheusMetrics, resetMetrics } from '@/lib/metrics'
import {
  __queueLength, __resetForTests, __setFetchForTests, buildOtlpPayload, cleanAttributes, flushSpans,
  MAX_QUEUE, otlpHeaders, otlpTracesUrl, withSpan,
} from '@/lib/otlp-exporter'
import { currentTrace, runWithTrace } from '@/lib/request-trace'

type Sent = { url: string; headers: Record<string, string>; body: any }
let sent: Sent[] = []

beforeEach(() => {
  resetMetrics(); __resetForTests(); sent = []
  process.env.OTEL_EXPORTER_OTLP_ENDPOINT = 'https://collector.example.com/'
  __setFetchForTests(async (url, init) => { sent.push({ url, headers: init.headers, body: JSON.parse(init.body) }); return { ok: true } })
})
afterEach(() => {
  delete process.env.OTEL_EXPORTER_OTLP_ENDPOINT
  delete process.env.OTEL_EXPORTER_OTLP_TRACES_ENDPOINT
  delete process.env.OTEL_EXPORTER_OTLP_HEADERS
  __setFetchForTests(null); __resetForTests()
})

describe('configuration', () => {
  test('off without an endpoint, and only http(s) is accepted', () => {
    expect(otlpTracesUrl({})).toBeNull()
    expect(otlpTracesUrl({ OTEL_EXPORTER_OTLP_ENDPOINT: 'file:///etc/passwd' })).toBeNull()
    expect(otlpTracesUrl({ OTEL_EXPORTER_OTLP_ENDPOINT: 'https://c.example.com/' })).toBe('https://c.example.com/v1/traces')
    expect(otlpTracesUrl({ OTEL_EXPORTER_OTLP_TRACES_ENDPOINT: 'https://c.example.com/t' })).toBe('https://c.example.com/t')
  })
  test('headers parse and reject injection', () => {
    const h = otlpHeaders({ OTEL_EXPORTER_OTLP_HEADERS: 'Authorization=Bearer abc, x-team=1,bad name=2,=x' })
    expect(h.Authorization).toBe('Bearer abc')
    expect(h['x-team']).toBe('1')
    expect(Object.keys(h)).not.toContain('bad name')
  })
})

describe('attributes', () => {
  test('only allow-listed names with short values are kept', () => {
    const a = cleanAttributes({ 'laylaflow.node.type': 'slack_message', password: 'x', 'laylaflow.node.id': 'n'.repeat(500), 'laylaflow.attempt': 2, output: { secret: 1 } })
    expect(Object.keys(a).sort()).toEqual(['laylaflow.attempt', 'laylaflow.node.id', 'laylaflow.node.type'])
    expect((a['laylaflow.node.id'] as string).length).toBe(200)
  })
})

describe('withSpan', () => {
  test('no endpoint: runs the work and queues nothing', async () => {
    delete process.env.OTEL_EXPORTER_OTLP_ENDPOINT
    expect(await withSpan('x', {}, async () => 7)).toBe(7)
    expect(__queueLength()).toBe(0)
  })
  test('records a span, continues the current trace, and nests children', async () => {
    const parent = { traceId: 'a'.repeat(32), spanId: 'b'.repeat(16), sampled: true }
    await runWithTrace(parent, () => withSpan('outer', { 'laylaflow.node.type': 'http_request' }, async () => {
      expect(currentTrace()?.parentSpanId).toBe(parent.spanId)
      await withSpan('inner', {}, async () => 1)
    }))
    await flushSpans()
    const spans = sent[0].body.resourceSpans[0].scopeSpans[0].spans
    expect(spans.map((s: any) => s.name)).toEqual(['inner', 'outer'])
    expect(spans[1].traceId).toBe(parent.traceId)
    expect(spans[1].parentSpanId).toBe(parent.spanId)
    expect(spans[0].parentSpanId).toBe(spans[1].spanId)
    expect(sent[0].url).toBe('https://collector.example.com/v1/traces')
  })
  test('starts a new trace in a worker (no current trace)', async () => {
    await withSpan('job', {}, async () => 1)
    await flushSpans()
    const s = sent[0].body.resourceSpans[0].scopeSpans[0].spans[0]
    expect(s.traceId).toMatch(/^[0-9a-f]{32}$/)
    expect(s.parentSpanId).toBeUndefined()
  })
  test('a thrown error is recorded by code only and rethrown', async () => {
    await expect(withSpan('boom', {}, async () => { throw new TypeError('secret token abc') })).rejects.toThrow('secret token abc')
    await flushSpans()
    const s = sent[0].body.resourceSpans[0].scopeSpans[0].spans[0]
    expect(s.status.code).toBe(2)
    expect(JSON.stringify(s)).not.toContain('secret token')
    expect(JSON.stringify(s)).toContain('TypeError')
  })
  test('a returned failure marks the span failed', async () => {
    await withSpan('step', {}, async () => ({ error: { code: 'TIMEOUT' } }), (r) => ({ ok: false, errorCode: r.error.code }))
    await flushSpans()
    expect(sent[0].body.resourceSpans[0].scopeSpans[0].spans[0].status.code).toBe(2)
  })
})

describe('delivery', () => {
  test('a collector that is down never fails the work and is counted', async () => {
    __setFetchForTests(async () => { throw new Error('down') })
    expect(await withSpan('x', {}, async () => 'fine')).toBe('fine')
    await flushSpans()
    expect(renderPrometheusMetrics()).toContain('laylaflow_otlp_spans_total{result="dropped"} 1')
  })
  test('a non-2xx reply counts as dropped; success counts as sent', async () => {
    __setFetchForTests(async () => ({ ok: false }))
    await withSpan('a', {}, async () => 1); await flushSpans()
    __setFetchForTests(async () => ({ ok: true }))
    await withSpan('b', {}, async () => 1); await flushSpans()
    const out = renderPrometheusMetrics()
    expect(out).toContain('result="dropped"} 1')
    expect(out).toContain('result="sent"} 1')
  })
  test('the queue is bounded', async () => {
    __setFetchForTests(() => new Promise(() => {}))
    for (let i = 0; i < MAX_QUEUE + 10; i++) await withSpan('s', {}, async () => 0)
    expect(__queueLength()).toBeLessThanOrEqual(MAX_QUEUE)
  })
  test('payload shape follows OTLP JSON', () => {
    const p = buildOtlpPayload([{ traceId: 't', spanId: 's', name: 'n', startUnixNano: '1', endUnixNano: '2', attributes: { 'laylaflow.attempt': 2, 'laylaflow.node.type': 'x' }, ok: true }], 'svc')
    expect(p.resourceSpans[0].resource.attributes[0].value.stringValue).toBe('svc')
    expect(p.resourceSpans[0].scopeSpans[0].spans[0].attributes[0].value).toEqual({ intValue: '2' })
  })
})

describe('wiring', () => {
  test('step runner and office engine are traced, and docs describe the setting', () => {
    expect(fs.readFileSync('src/services/execution-node-runner.ts', 'utf8')).toContain('withSpan(')
    expect(fs.readFileSync('src/services/virtual-office/office-node-engine.ts', 'utf8')).toContain('withSpan(')
    expect(fs.readFileSync('docs/OBSERVABILITY.md', 'utf8')).toContain('OTEL_EXPORTER_OTLP_ENDPOINT')
  })
})
