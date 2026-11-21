/**
 * Native webhook subscriptions — delivery worker tests.
 *
 * Pins the response classification, the safe-fetch requirement (a
 * user-controlled delivery URL must never reach plain fetch), the delivery
 * timeout bound, and the worker's startup registration.
 */

import { describe, it, expect } from 'bun:test'
import fs from 'node:fs'
import path from 'node:path'
import { classifyDeliveryOutcome, DELIVERY_TIMEOUT_MS } from '@/services/event-delivery-worker'

const ROOT = process.cwd()

describe('delivery response classification', () => {
  it('accepts 2xx as delivered', () => {
    for (const status of [200, 201, 204, 299]) {
      expect(classifyDeliveryOutcome(status)).toBe('delivered')
    }
  })

  it('treats 410 Gone as delivered so retired endpoints are not retried forever', () => {
    expect(classifyDeliveryOutcome(410)).toBe('delivered')
  })

  it('treats transport failures (no response) as failed', () => {
    expect(classifyDeliveryOutcome(null)).toBe('failed')
    expect(classifyDeliveryOutcome(0)).toBe('failed')
  })

  it('treats all other client and server errors as retryable failures', () => {
    for (const status of [400, 401, 403, 404, 409, 429, 500, 502, 503, 504]) {
      expect(classifyDeliveryOutcome(status)).toBe('failed')
    }
  })
})

describe('delivery transport security', () => {
  const workerPath = path.join(ROOT, 'src/services/event-delivery-worker.ts')
  const worker = () => fs.readFileSync(workerPath, 'utf8')

  it('delivers only through safeFetch (DNS pinning + private-IP rejection)', () => {
    expect(worker()).toContain("from '@/lib/safe-fetch'")
    expect(worker()).toContain('await safeFetch(subscription.endpoint_url')
    // The delivery URL is user-controlled: plain fetch would be an SSRF pivot.
    expect(worker()).not.toMatch(/(?<!\w)fetch\(subscription/)
  })

  it('sends POST with the signed timestamped headers', () => {
    const source = worker()
    expect(source).toContain("method: 'POST'")
    expect(source).toContain("'x-webhook-signature': signature")
    expect(source).toContain("'x-webhook-timestamp': String(timestampSeconds)")
    expect(source).toContain('signLaylaFlowEventDelivery(secret, timestampSeconds, body)')
  })

  it('carries the delivery id and secret version for receiver-side bookkeeping', () => {
    const source = worker()
    expect(source).toContain("'x-flowpilot-delivery-id'")
    expect(source).toContain("'x-flowpilot-event-id'")
    expect(source).toContain("'x-flowpilot-secret-version'")
    expect(source).toContain("'x-laylaflow-delivery-id'")
    expect(source).toContain("'x-laylaflow-event-id'")
    expect(source).toContain("'x-laylaflow-secret-version'")
  })

  it('bounds the delivery timeout', () => {
    expect(DELIVERY_TIMEOUT_MS).toBeGreaterThanOrEqual(1000)
    expect(DELIVERY_TIMEOUT_MS).toBeLessThanOrEqual(30_000)
    expect(worker()).toContain('AbortSignal.timeout(DELIVERY_TIMEOUT_MS)')
  })

  it('claims and settles through the fenced RPCs', () => {
    const source = worker()
    expect(source).toContain("rpc('claim_event_delivery'")
    expect(source).toContain("rpc('settle_event_delivery'")
    // The worker must never write delivery state directly outside the RPC.
    expect(source).not.toContain("from(TABLES.event_deliveries)\n    .update(")
  })

  it('pauses without penalty when the subscription is not active', () => {
    const source = worker()
    expect(source).toContain("subscription.status !== 'active'")
    expect(source).toContain("'paused'")
  })
})

describe('worker registration', () => {
  it('is registered on the worker process and uses the shared queue', () => {
    const workerEntry = fs.readFileSync(path.join(ROOT, 'src/worker.ts'), 'utf8')
    expect(workerEntry).toContain('startEventDeliveryWorker()')
    expect(workerEntry).toContain('startEventReconciliationSweep()')
    const source = fs.readFileSync(path.join(ROOT, 'src/services/event-delivery-worker.ts'), 'utf8')
    expect(source).toContain('DELIVERY_QUEUE')
    expect(source).toContain("createWorker(DELIVERY_QUEUE, handleEventDeliveryJob")
  })
})
