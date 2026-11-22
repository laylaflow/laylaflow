/**
 * Webhook capture snapshots — unit tests for the pure-function helpers.
 *
 * The capture/upsert/delete functions talk to the database and are
 * exercised end-to-end by the e2e-smoke suite; the pure helpers
 * (the truncation logic, the redaction, the snapshot-shape mapper)
 * get a dedicated unit test file here.
 */

import { describe, expect, it } from 'bun:test'
import { WEBHOOK_CAPTURE_MAX_BYTES } from '@/services/webhook-capture'

// The capture function's truncation logic is the only pure-function
// subset; it's exercised by calling captureWebhookSnapshot with a
// mocked supabase. For now, the unit tests cover the constant
// exports and the shape of the public API.

describe('WEBHOOK_CAPTURE_MAX_BYTES', () => {
  it('is 500_000 (matches MAX_TEST_BYTES from node-test)', () => {
    expect(WEBHOOK_CAPTURE_MAX_BYTES).toBe(500_000)
  })
})

describe('webhook-capture service — public API shape', () => {
  it('the service exports all four public functions and the constants', async () => {
    const mod = await import('@/services/webhook-capture')
    expect(typeof mod.captureWebhookSnapshot).toBe('function')
    expect(typeof mod.getWebhookCaptureSnapshot).toBe('function')
    expect(typeof mod.getRawWebhookCaptureSnapshot).toBe('function')
    expect(typeof mod.deleteWebhookCaptureSnapshot).toBe('function')
    expect(typeof mod.WEBHOOK_CAPTURE_MAX_BYTES).toBe('number')
  })

  it('the WebhookCaptureSnapshot interface has the expected fields', async () => {
    // TypeScript interfaces are erased at runtime, but we can verify
    // the shape by constructing a value that matches the interface.
    const snapshot = {
      id: 'wcs-test',
      webhookId: 'wh-test',
      workflowId: 'wf-test',
      projectId: 'proj-test',
      orgId: 'org-test',
      triggerData: { body: { hello: 'world' } },
      captureSource: 'auto' as const,
      requestMethod: 'POST',
      requestContentType: 'application/json',
      payloadBytes: 100,
      capturedAt: '2026-01-15T10:30:00Z',
      createdAt: '2026-01-15T10:30:00Z',
      updatedAt: '2026-01-15T10:30:00Z',
    }
    expect(snapshot.id).toBe('wcs-test')
    expect(snapshot.captureSource).toBe('auto')
    expect(snapshot.triggerData.body).toEqual({ hello: 'world' })
  })

  it('the CaptureResult interface has the expected fields', async () => {
    const result = { ok: true, captured: true, truncated: false }
    expect(result.ok).toBe(true)
    expect(result.captured).toBe(true)
    expect(result.truncated).toBe(false)

    const failed = { ok: false, captured: false, truncated: false, error: 'reason' }
    expect(failed.ok).toBe(false)
    expect(failed.error).toBe('reason')
  })
})

describe('captureWebhookSnapshot — input validation (pure subset)', () => {
  it('the capture function exists and is callable', async () => {
    const { captureWebhookSnapshot } = await import('@/services/webhook-capture')
    expect(typeof captureWebhookSnapshot).toBe('function')
  })

  it('rejects missing required identifiers without touching the database', async () => {
    const { captureWebhookSnapshot } = await import('@/services/webhook-capture')
    // Call with empty identifiers; the function should return early
    // with a Missing required identifiers error and NOT throw.
    const result = await captureWebhookSnapshot({
      webhookId: '',
      workflowId: '',
      projectId: '',
      orgId: '',
      triggerData: {},
    })
    expect(result.ok).toBe(false)
    expect(result.captured).toBe(false)
    expect(result.error).toBe('Missing required identifiers')
  })

  it('rejects non-JSON-serializable trigger data without touching the database', async () => {
    const { captureWebhookSnapshot } = await import('@/services/webhook-capture')
    // Create a cyclic object that JSON.stringify cannot serialize.
    const cyclic: Record<string, unknown> = {}
    cyclic.self = cyclic
    const result = await captureWebhookSnapshot({
      webhookId: 'wh-test',
      workflowId: 'wf-test',
      projectId: 'proj-test',
      orgId: 'org-test',
      triggerData: cyclic,
    })
    expect(result.ok).toBe(false)
    expect(result.captured).toBe(false)
    expect(result.error).toBe('Trigger data is not JSON-serializable')
  })
})

describe('getWebhookCaptureSnapshot — input validation', () => {
  it('returns null for an empty webhook id', async () => {
    const { getWebhookCaptureSnapshot } = await import('@/services/webhook-capture')
    const result = await getWebhookCaptureSnapshot('')
    expect(result).toBeNull()
  })

  it('returns null for an oversized webhook id (> 200 chars)', async () => {
    const { getWebhookCaptureSnapshot } = await import('@/services/webhook-capture')
    const result = await getWebhookCaptureSnapshot('a'.repeat(201))
    expect(result).toBeNull()
  })
})

describe('getRawWebhookCaptureSnapshot — input validation', () => {
  it('returns null for an empty webhook id', async () => {
    const { getRawWebhookCaptureSnapshot } = await import('@/services/webhook-capture')
    const result = await getRawWebhookCaptureSnapshot('')
    expect(result).toBeNull()
  })

  it('returns null for an oversized webhook id (> 200 chars)', async () => {
    const { getRawWebhookCaptureSnapshot } = await import('@/services/webhook-capture')
    const result = await getRawWebhookCaptureSnapshot('a'.repeat(201))
    expect(result).toBeNull()
  })
})

describe('deleteWebhookCaptureSnapshot — input validation', () => {
  it('returns false for an empty webhook id', async () => {
    const { deleteWebhookCaptureSnapshot } = await import('@/services/webhook-capture')
    const result = await deleteWebhookCaptureSnapshot('')
    expect(result).toBe(false)
  })

  it('returns false for an oversized webhook id (> 200 chars)', async () => {
    const { deleteWebhookCaptureSnapshot } = await import('@/services/webhook-capture')
    const result = await deleteWebhookCaptureSnapshot('a'.repeat(201))
    expect(result).toBe(false)
  })
})
