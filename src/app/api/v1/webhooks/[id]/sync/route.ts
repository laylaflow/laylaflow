import { createHandlers, ok, badRequest, notFound, serverError, verifyOrgAccess, requireOrgRole } from '@/lib/api-handler'
import { safeSingle } from '@/lib/safe-single'
import { supabaseAdmin, TABLES } from '@/lib/db'
import { decryptCredentialAsync } from '@/services/credential-vault'
import { getStripeWebhookEndpoint } from '@/services/stripe-webhook-endpoints'
import logger from '@/lib/logger'

function sameEvents(local: unknown, remote: string[]): boolean {
  const normalize = (values: string[]) => [...new Set(values)].sort()
  const localEvents = Array.isArray(local) ? local.filter((value): value is string => typeof value === 'string') : []
  const remoteEvents = remote.includes('*') ? [] : remote
  return JSON.stringify(normalize(localEvents)) === JSON.stringify(normalize(remoteEvents))
}

const handlers = createHandlers({
  async POST(_req, ctx, params) {
    const denial = requireOrgRole(ctx, ['owner', 'admin'])
    if (denial) return denial
    const webhook = await verifyOrgAccess(TABLES.webhooks, params.id, ctx.orgId)
    if (!webhook) return notFound('Webhook not found')
    const provider = String(webhook.signature_type || webhook.integration_id || '')
    if (provider !== 'stripe') return badRequest('Only Stripe-managed webhook endpoints can be synchronized')
    const endpointId = String(webhook.stripe_endpoint_id || '')
    const credentialId = String(webhook.stripe_credential_id || '')
    if (!endpointId || !credentialId) return serverError('Stripe endpoint management metadata is missing')

    const { data: credential, error: credentialError } = await safeSingle<Record<string, unknown>>(
      supabaseAdmin.from(TABLES.credentials).select('encrypted_data')
        .eq('id', credentialId).eq('project_id', String(webhook.project_id)),
    )
    if (credentialError || typeof credential?.encrypted_data !== 'string') {
      return serverError('Stripe API credential is unavailable; reconnect it before checking endpoint state')
    }

    try {
      const credentialData = await decryptCredentialAsync(String(credential.encrypted_data))
      const apiKey = typeof credentialData.apiKey === 'string'
        ? credentialData.apiKey
        : typeof credentialData.api_key === 'string' ? credentialData.api_key : ''
      if (!/^(sk|rk)_(test|live)_[A-Za-z0-9]+$/.test(apiKey)) {
        return serverError('Stored Stripe API credential is invalid')
      }

      const remote = await getStripeWebhookEndpoint(apiKey, endpointId)
      if (!remote) {
        return ok({
          remoteMissing: true,
          drift: true,
          local: { isActive: webhook.is_active === true, eventTypes: Array.isArray(webhook.event_types) ? webhook.event_types : [] },
          remote: null,
          differences: ['endpoint_missing_in_stripe'],
          message: 'This endpoint no longer exists in Stripe. The FlowPilot record was preserved.',
        })
      }

      const appUrl = process.env.NEXT_PUBLIC_APP_URL
      if (!appUrl) return serverError('NEXT_PUBLIC_APP_URL is not configured')
      const expectedUrl = new URL(`/api/webhooks/${encodeURIComponent(String(webhook.path))}`, appUrl).toString()
      const localEvents = Array.isArray(webhook.event_types) ? webhook.event_types : []
      const differences: string[] = []
      if (remote.status !== (webhook.is_active === true ? 'enabled' : 'disabled')) differences.push('status')
      if (!sameEvents(localEvents, remote.enabled_events)) differences.push('event_types')
      if (remote.url !== expectedUrl) differences.push('destination_url')

      return ok({
        remoteMissing: false,
        drift: differences.length > 0,
        local: { isActive: webhook.is_active === true, eventTypes: localEvents, destinationUrl: expectedUrl },
        remote: { id: remote.id, status: remote.status, eventTypes: remote.enabled_events, destinationUrl: remote.url },
        differences,
        checkedAt: new Date().toISOString(),
      })
    } catch (error) {
      logger.error({ error, webhookId: params.id }, 'Stripe endpoint reconciliation check failed')
      return serverError('Unable to retrieve the live Stripe endpoint. No settings were changed.')
    }
  },
})

export const { POST } = handlers
