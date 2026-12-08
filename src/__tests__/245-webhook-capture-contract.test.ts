/**
 * Webhook capture snapshots — Gap #2 item 1: "Pinning & Live Data Preview".
 *
 * "Ensure users can 'pin' webhook or node outputs so they don't have to
 * re-trigger external APIs every time they tweak a downstream step."
 *
 * Source-level contract tests for the new migration, the capture
 * service, the webhook-handler integration, the test-node route
 * auto-fill, and the new capture API route.
 */

import { describe, expect, it } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const ROOT = process.cwd()

function readSource(rel: string): string {
  return readFileSync(join(ROOT, rel), 'utf8')
}

describe('migration 0154_webhook_capture_snapshots.sql', () => {
  const sql = () => readSource('supabase/migrations/0154_webhook_capture_snapshots.sql')

  it('creates the webhook_capture_snapshots table with the tenant boundary', () => {
    const src = sql()
    expect(src).toContain('create table if not exists webhook_capture_snapshots')
    expect(src).toContain('webhook_id text not null references webhooks(id) on delete cascade')
    expect(src).toContain('workflow_id text not null references workflows(id) on delete cascade')
    expect(src).toContain('project_id text not null references projects(id) on delete cascade')
    expect(src).toContain('org_id text not null references organizations(id) on delete cascade')
  })

  it('stores the captured payload as jsonb (sealed at rest by the application layer)', () => {
    expect(sql()).toContain('trigger_data jsonb not null default')
  })

  it('records the capture source, request method, content type, and payload bytes', () => {
    const src = sql()
    expect(src).toContain("capture_source text not null default 'auto' check (capture_source in ('auto', 'manual'))")
    expect(src).toContain('request_method text not null default')
    expect(src).toContain('request_content_type text not null default')
    expect(src).toContain('payload_bytes integer not null default 0 check (payload_bytes >= 0 and payload_bytes <= 500000)')
  })

  it('enforces one snapshot per webhook via a unique index', () => {
    expect(sql()).toContain('create unique index if not exists idx_webhook_capture_snapshots_webhook')
  })

  it('enables RLS with the is_org_member tenant boundary', () => {
    const src = sql()
    expect(src).toContain('alter table webhook_capture_snapshots enable row level security')
    expect(src).toContain('is_org_member(org_id)')
  })

  it('revokes the public/anon/authenticated roles so only the service role can read/write', () => {
    expect(sql()).toContain('revoke all on public.webhook_capture_snapshots from public, anon, authenticated')
  })

  it('sets the updated_at trigger on the new table', () => {
    const src = sql()
    expect(src).toContain('webhook_capture_snapshots_set_updated_at')
    expect(src).toContain('before update on webhook_capture_snapshots')
    expect(src).toContain('execute function public.set_updated_at()')
  })
})

describe('webhook-capture service — source contract', () => {
  const source = () => readSource('src/services/webhook-capture.ts')

  it('exports the four public functions and the result interfaces', () => {
    const src = source()
    expect(src).toContain('export async function captureWebhookSnapshot')
    expect(src).toContain('export async function getWebhookCaptureSnapshot')
    expect(src).toContain('export async function getRawWebhookCaptureSnapshot')
    expect(src).toContain('export async function deleteWebhookCaptureSnapshot')
    expect(src).toContain('export interface WebhookCaptureSnapshot')
    expect(src).toContain('export interface CaptureResult')
    expect(src).toContain('export const WEBHOOK_CAPTURE_MAX_BYTES')
  })

  it('bounds the captured payload at 500 KB (matches MAX_TEST_BYTES)', () => {
    expect(source()).toContain('MAX_CAPTURE_BYTES = 500_000')
  })

  it('seals the trigger_data at rest via encodeSensitiveField', () => {
    expect(source()).toContain("encodeSensitiveField('webhook_capture_snapshots', 'trigger_data', triggerData)")
  })

  it('unseals the trigger_data via decodeSensitiveField on read', () => {
    expect(source()).toContain("decodeSensitiveField('webhook_capture_snapshots', 'trigger_data', row.trigger_data)")
  })

  it('upserts on webhook_id so the most recent payload replaces the prior', () => {
    expect(source()).toContain("onConflict: 'webhook_id'")
  })

  it('getWebhookCaptureSnapshot redacts the trigger_data before returning to the client', () => {
    expect(source()).toContain('redactSensitive(triggerData as Record<string, unknown>)')
  })

  it('distinguishes storage failures from a genuinely missing snapshot', () => {
    const src = source()
    expect(src).toContain("throw new WebhookCaptureStoreError('read')")
    expect(src).toContain("throw new WebhookCaptureStoreError('delete')")
    expect(src).toContain("if (!data) return null")
  })

  it('getRawWebhookCaptureSnapshot returns the raw un-redacted payload for the test-node route', () => {
    const src = source()
    expect(src).toContain('export async function getRawWebhookCaptureSnapshot')
    // The raw function does NOT call redactSensitive
    const rawStart = src.indexOf('export async function getRawWebhookCaptureSnapshot')
    const rawEnd = src.indexOf('export async function deleteWebhookCaptureSnapshot', rawStart)
    const rawBlock = src.slice(rawStart, rawEnd)
    expect(rawBlock).not.toContain('redactSensitive')
  })

  it('captureWebhookSnapshot never throws — failures are logged and swallowed', () => {
    const src = source()
    // The capture function returns a CaptureResult with ok=false on
    // any failure; it does not throw. The exact error string varies
    // (truncation-related errors preserve the `truncated` flag value),
    // but every failure path returns ok=false rather than throwing.
    expect(src).toContain('return { ok: false, captured: false, truncated: false, error: \'Missing required identifiers\' }')
    expect(src).toContain('return { ok: false, captured: false, truncated: false, error: \'Trigger data is not JSON-serializable\' }')
    expect(src).toContain('return { ok: false, captured: false, truncated, error: \'Failed to upsert webhook capture snapshot\' }')
    expect(src).toContain('return { ok: false, captured: false, truncated, error: \'Webhook capture snapshot upsert failed\' }')
  })

  it('truncates oversized payloads and flags them with __truncated', () => {
    const src = source()
    expect(src).toContain('__truncated: true')
    expect(src).toContain('__originalBytes: bytes')
  })

  it('rejects missing required identifiers (webhookId, workflowId, projectId, orgId)', () => {
    expect(source()).toContain('Missing required identifiers')
  })
})

describe('webhook-handler integration — captures every webhook delivery', () => {
  const source = () => readSource('src/services/webhook-handler.ts')

  it('imports captureWebhookSnapshot from webhook-capture', () => {
    expect(source()).toContain("import { captureWebhookSnapshot } from './webhook-capture'")
  })

  it('calls captureWebhookSnapshot after the execution is queued and the counter is incremented', () => {
    const src = source()
    // Find the call site, not the import. The import is at the top of
    // the file; the call is inside the handler. Use the call-site
    // signature (await captureWebhookSnapshot) to skip the import.
    const captureIdx = src.indexOf('await captureWebhookSnapshot')
    const enqueueIdx = src.indexOf("await enqueue('executions'")
    const counterIdx = src.indexOf('increment_webhook_trigger')
    expect(captureIdx).toBeGreaterThan(-1)
    expect(enqueueIdx).toBeGreaterThan(-1)
    expect(counterIdx).toBeGreaterThan(-1)
    // The capture happens AFTER enqueue AND after the counter increment.
    expect(captureIdx).toBeGreaterThan(enqueueIdx)
    expect(captureIdx).toBeGreaterThan(counterIdx)
  })

  it('looks up the project org_id for the capture', () => {
    expect(source()).toContain("from(TABLES.projects).select('org_id').eq('id', projectId)")
  })

  it('passes the webhook payload (safeBody) as triggerData', () => {
    expect(source()).toContain('triggerData: safeBody')
  })

  it('marks the capture as auto (vs manual)', () => {
    expect(source()).toContain("captureSource: 'auto'")
  })

  it('the capture is best-effort — failures are logged and swallowed, never break the webhook delivery', () => {
    const src = source()
    expect(src).toContain('Webhook capture snapshot failed (non-blocking)')
    // The capture is inside a try/catch that does not re-throw.
    const captureIdx = src.indexOf('Webhook capture snapshot failed (non-blocking)')
    const tryIdx = src.lastIndexOf('try {', captureIdx)
    const catchIdx = src.indexOf('} catch (captureError)', tryIdx)
    expect(tryIdx).toBeGreaterThan(-1)
    expect(catchIdx).toBeGreaterThan(tryIdx)
    expect(catchIdx).toBeLessThan(captureIdx)
    // The catch block does not re-throw — it only logs.
    const afterCatch = src.slice(catchIdx, captureIdx + 100)
    expect(afterCatch).not.toContain('throw')
  })
})

describe('GET/DELETE /api/v1/webhooks/{id}/capture — route contract', () => {
  const source = () => readSource('src/app/api/v1/webhooks/[id]/capture/route.ts')

  it('uses the shared handler wrapper and exports GET + DELETE', () => {
    const src = source()
    expect(src).toContain('const handlers = createHandlers({')
    expect(src).toContain('export const { GET, DELETE } = handlers')
  })

  it('authorizes through verifyOrgAccess before any work', () => {
    const src = source()
    expect(src).toContain('verifyOrgAccess(TABLES.webhooks, id, ctx.orgId)')
    expect(src).toContain("notFound('Webhook not found')")
  })

  it('returns 503 for snapshot storage failures instead of misreporting a missing capture', () => {
    const src = source()
    expect(src).toContain('error instanceof WebhookCaptureStoreError')
    expect(src).toContain("serviceUnavailable('Webhook capture storage temporarily unavailable')")
  })

  it('GET delegates to getWebhookCaptureSnapshot and returns the snapshot', () => {
    expect(source()).toContain('await getWebhookCaptureSnapshot(id)')
  })

  it('GET returns 404 with a clear message when no snapshot exists', () => {
    expect(source()).toContain('No captured webhook payload yet')
  })

  it('DELETE is gated to owner/admin only', () => {
    expect(source()).toContain("requireOrgRole(ctx, ['owner', 'admin'])")
  })

  it('DELETE delegates to deleteWebhookCaptureSnapshot', () => {
    expect(source()).toContain('await deleteWebhookCaptureSnapshot(id)')
  })

  it('DELETE returns 404 when no snapshot exists to delete', () => {
    expect(source()).toContain('No captured webhook payload to delete')
  })
})

describe('POST /api/v1/workflows/{id}/test-node — webhook capture auto-fill', () => {
  const source = () => readSource('src/services/node-test-runner.ts')

  it('fails closed when the webhook or snapshot lookup is unavailable', () => {
    const src = source()
    expect(src).toContain('error: webhookLookupError')
    expect(src).toContain("message: 'Webhook capture lookup temporarily unavailable'")
    expect(src).toContain('error instanceof WebhookCaptureStoreError')
    expect(src).toContain("message: 'Webhook capture storage temporarily unavailable'")
  })

  it('imports the webhook-capture service and the db helpers', () => {
    const src = source()
    expect(src).toContain("import { supabaseAdmin, TABLES } from '@/lib/db'")
    expect(src).toContain("import { getRawWebhookCaptureSnapshot, WebhookCaptureStoreError } from '@/services/webhook-capture'")
  })

  it('auto-fills triggerData from the captured webhook snapshot when the caller did not supply one', () => {
    const src = source()
    expect(src).toContain('const hasCallerTriggerData = Object.keys(triggerData).length > 0')
    expect(src).toContain('if (!hasCallerTriggerData && input.useCapturedWebhook !== false)')
    expect(src).toContain('await getRawWebhookCaptureSnapshot')
  })

  it('detects whether the workflow has a webhook_trigger node before looking up the capture', () => {
    expect(source()).toContain("n.type === 'webhook_trigger'")
  })

  it('finds the webhook row for the workflow via .eq(\'workflow_id\', ...)', () => {
    expect(source()).toContain(".eq('workflow_id', String(params.id))")
  })

  it('returns triggerSource: webhook-capture in the response when the capture was used', () => {
    expect(source()).toContain("triggerSource: 'webhook-capture'")
  })

  it('returns a note explaining the capture was used', () => {
    expect(source()).toContain('Used the most recent captured webhook payload as trigger data')
  })

  it('only auto-fills when the caller did NOT supply triggerData (caller-supplied data wins)', () => {
    // The auto-fill is gated on `!hasCallerTriggerData` (and the useCapturedWebhook opt-out); the caller's
    // explicit triggerData always wins.
    expect(source()).toContain('const hasCallerTriggerData = Object.keys(triggerData).length > 0')
    expect(source()).toContain('if (!hasCallerTriggerData && input.useCapturedWebhook !== false)')
  })

  it('still calls executeNode with the same arguments (no behavior change to the engine)', () => {
    expect(source()).toContain('await executeNode(resolved, runContext, undefined, NODE_TEST_TIMEOUT_MS)')
  })

  it('still respects the testBlockReason gate before any work', () => {
    const src = source()
    expect(src).toContain('testBlockReason(node)')
    // The block check happens before the auto-fill lookup.
    const blockIdx = src.indexOf('testBlockReason(node)')
    const autoFillIdx = src.indexOf('hasCallerTriggerData')
    expect(blockIdx).toBeLessThan(autoFillIdx)
  })
})

describe('TABLES constant — registers the new table', () => {
  it('registers webhook_capture_snapshots in TABLES', () => {
    expect(readSource('src/lib/db.ts')).toContain("webhook_capture_snapshots: 'webhook_capture_snapshots'")
  })
})

describe('OpenAPI inventory — webhook capture route', () => {
  it('declares the new capture route', () => {
    const spec = JSON.parse(readSource('src/app/api/v1/docs/openapi.generated.json'))
    expect(spec.paths['/api/v1/webhooks/{id}/capture']).toBeDefined()
    expect(spec.paths['/api/v1/webhooks/{id}/capture'].get).toBeDefined()
    expect(spec.paths['/api/v1/webhooks/{id}/capture'].delete).toBeDefined()
  })
})
