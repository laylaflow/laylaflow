import { createHandlers, ok, badRequest, notFound, serverError, serviceUnavailable, requireOrgRole, verifyOrgAccess } from '@/lib/api-handler'
import { TABLES } from '@/lib/db'
import { getWebhookCaptureSnapshot, deleteWebhookCaptureSnapshot, WebhookCaptureStoreError } from '@/services/webhook-capture'
import { requestLogger } from '@/lib/logger'

/**
 * GET    /api/v1/webhooks/{id}/capture — return the most recent captured
 *         webhook payload as a pinned sample for the test-node panel.
 * DELETE /api/v1/webhooks/{id}/capture — clear the captured snapshot.
 *
 * The capture is server-side: the webhook handler captures every
 * webhook delivery into webhook_capture_snapshots (upsert — one
 * snapshot per webhook). The test-node panel reads the captured
 * snapshot to test downstream nodes without re-triggering the webhook.
 *
 * The returned trigger_data is REDACTED via redactSensitive — the raw
 * payload may contain provider secrets (Stripe signatures, GitHub
 * delivery headers) that the UI should not display. The test-node
 * route uses the raw (un-redacted) payload via
 * getRawWebhookCaptureSnapshot when running a test execution.
 *
 * Member-and-above for GET; owner/admin for DELETE.
 */
const handlers = createHandlers({
  async GET(_req, ctx, params) {
    const id = params.id
    const resource = await verifyOrgAccess(TABLES.webhooks, id, ctx.orgId)
    if (!resource) return notFound('Webhook not found')

    try {
      const snapshot = await getWebhookCaptureSnapshot(id)
      if (!snapshot) return notFound('No captured webhook payload yet. Trigger the webhook once and the most recent payload will be available here.')
      return ok(snapshot)
    } catch (error) {
      if (error instanceof WebhookCaptureStoreError) return serviceUnavailable('Webhook capture storage temporarily unavailable')
      throw error
    }
  },

  async DELETE(_req, ctx, params) {
    const denial = requireOrgRole(ctx, ['owner', 'admin']); if (denial) return denial
    const log = requestLogger(_req, ctx)
    const id = params.id
    const resource = await verifyOrgAccess(TABLES.webhooks, id, ctx.orgId)
    if (!resource) return notFound('Webhook not found')

    try {
      const deleted = await deleteWebhookCaptureSnapshot(id)
      if (!deleted) return notFound('No captured webhook payload to delete')
      log.info({ webhookId: id }, 'Webhook capture snapshot deleted')
      return ok({ deleted: true })
    } catch (error) {
      if (error instanceof WebhookCaptureStoreError) return serviceUnavailable('Webhook capture storage temporarily unavailable')
      throw error
    }
  },
})

export const { GET, DELETE } = handlers
