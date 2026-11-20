import { createHandlers, ok, badRequest, notFound, serverError, verifyOrgAccess, requireOrgRole } from '@/lib/api-handler'
import { safeSingle } from '@/lib/safe-single'
import { supabaseAdmin, TABLES } from '@/lib/db'
import { decryptCredentialAsync } from '@/services/credential-vault'
import { getStripeWebhookEndpoint, updateStripeWebhookEndpoint } from '@/services/stripe-webhook-endpoints'
import logger from '@/lib/logger'
import { AUDIT_ACTIONS, writeDomainAuditEvent } from '@/services/audit-domain-events'

type ReconcileAction = 'check' | 'import' | 'restore'

function sameEvents(local: unknown, remote: string[]): boolean {
  const normalize = (values: string[]) => [...new Set(values)].sort()
  const localEvents = Array.isArray(local) ? local.filter((value): value is string => typeof value === 'string') : []
  const remoteEvents = remote.includes('*') ? [] : remote
  return JSON.stringify(normalize(localEvents)) === JSON.stringify(normalize(remoteEvents))
}

const handlers = createHandlers({
  async POST(req, ctx, params) {
    const denial = requireOrgRole(ctx, ['owner', 'admin'])
    if (denial) return denial
    const webhook = await verifyOrgAccess(TABLES.webhooks, params.id, ctx.orgId)
    if (!webhook) return notFound('Webhook not found')
    const provider = String(webhook.signature_type || webhook.integration_id || '')
    if (provider !== 'stripe') return badRequest('Only Stripe-managed webhook endpoints can be synchronized')

    let body: unknown
    try { body = await req.json() } catch { return badRequest('Invalid JSON body') }
    if (!body || typeof body !== 'object' || Array.isArray(body)) return badRequest('Invalid JSON body')
    const action = ((body as Record<string, unknown>).action ?? 'check') as ReconcileAction
    if (!['check', 'import', 'restore'].includes(action)) return badRequest('action must be check, import, or restore')

    const endpointId = String(webhook.stripe_endpoint_id || '')
    const credentialId = String(webhook.stripe_credential_id || '')
    if (!endpointId || !credentialId) return serverError('Stripe endpoint management metadata is missing')
    const { data: credential, error: credentialError } = await safeSingle<Record<string, unknown>>(
      supabaseAdmin.from(TABLES.credentials).select('encrypted_data')
        .eq('id', credentialId).eq('project_id', String(webhook.project_id)),
    )
    if (credentialError || typeof credential?.encrypted_data !== 'string') {
      return serverError('Stripe API credential is unavailable; reconnect it before reconciling endpoint state')
    }

    try {
      const credentialData = await decryptCredentialAsync(String(credential.encrypted_data))
      const apiKey = typeof credentialData.apiKey === 'string'
        ? credentialData.apiKey
        : typeof credentialData.api_key === 'string' ? credentialData.api_key : ''
      if (!/^(sk|rk)_(test|live)_[A-Za-z0-9]+$/.test(apiKey)) {
        return serverError('Stored Stripe API credential is invalid')
      }

      const appUrl = process.env.NEXT_PUBLIC_APP_URL
      if (!appUrl) return serverError('NEXT_PUBLIC_APP_URL is not configured')
      const expectedUrl = new URL(`/api/webhooks/${encodeURIComponent(String(webhook.path))}`, appUrl).toString()
      const remote = await getStripeWebhookEndpoint(apiKey, endpointId)
      if (!remote) {
        await writeDomainAuditEvent(req, ctx, action === 'import'
          ? AUDIT_ACTIONS.STRIPE_WEBHOOK_RECONCILIATION_IMPORTED
          : action === 'restore'
            ? AUDIT_ACTIONS.STRIPE_WEBHOOK_RECONCILIATION_RESTORED
            : AUDIT_ACTIONS.STRIPE_WEBHOOK_RECONCILIATION_CHECKED,
          'webhook', params.id, { provider: 'stripe', action, remoteMissing: true, differences: ['endpoint_missing_in_stripe'] })
        return ok({
          action,
          remoteMissing: true,
          drift: true,
          local: { isActive: webhook.is_active === true, eventTypes: Array.isArray(webhook.event_types) ? webhook.event_types : [], destinationUrl: expectedUrl },
          remote: null,
          differences: ['endpoint_missing_in_stripe'],
          message: action === 'restore'
            ? 'The endpoint was deleted in Stripe. Recreate the managed endpoint to restore delivery; its signing secret cannot be recovered.'
            : 'This endpoint no longer exists in Stripe. The FlowPilot record was preserved.',
        })
      }

      let localActive = webhook.is_active === true
      let localEvents = Array.isArray(webhook.event_types)
        ? webhook.event_types.filter((value): value is string => typeof value === 'string')
        : []

      if (action === 'import') {
        localActive = remote.status === 'enabled'
        localEvents = remote.enabled_events.includes('*') ? [] : [...new Set(remote.enabled_events)]
        const { data: persisted, error } = await supabaseAdmin.from(TABLES.webhooks)
          .update({ is_active: localActive, event_types: localEvents })
          .eq('id', params.id).eq('project_id', String(webhook.project_id))
          .select('id').maybeSingle()
        if (error || !persisted) {
          logger.error({ error, webhookId: params.id }, 'Failed to import Stripe endpoint settings into FlowPilot')
          return serverError('Stripe was read successfully, but FlowPilot could not save the imported settings')
        }
      } else if (action === 'restore') {
        await updateStripeWebhookEndpoint(apiKey, endpointId, {
          eventTypes: localEvents,
          isActive: localActive,
          url: expectedUrl,
        })
      }

      const checkedRemote = action === 'restore'
        ? await getStripeWebhookEndpoint(apiKey, endpointId)
        : remote
      if (!checkedRemote) {
        await writeDomainAuditEvent(req, ctx, action === 'import'
          ? AUDIT_ACTIONS.STRIPE_WEBHOOK_RECONCILIATION_IMPORTED
          : action === 'restore'
            ? AUDIT_ACTIONS.STRIPE_WEBHOOK_RECONCILIATION_RESTORED
            : AUDIT_ACTIONS.STRIPE_WEBHOOK_RECONCILIATION_CHECKED,
          'webhook', params.id, { provider: 'stripe', action, remoteMissing: true, differences: ['endpoint_missing_in_stripe'] })
        return ok({
          action, remoteMissing: true, drift: true,
          local: { isActive: localActive, eventTypes: localEvents, destinationUrl: expectedUrl },
          remote: null, differences: ['endpoint_missing_in_stripe'],
          message: 'The Stripe endpoint disappeared during reconciliation. The FlowPilot record was preserved.',
        })
      }

      const differences: string[] = []
      if (checkedRemote.status !== (localActive ? 'enabled' : 'disabled')) differences.push('status')
      if (!sameEvents(localEvents, checkedRemote.enabled_events)) differences.push('event_types')
      if (checkedRemote.url !== expectedUrl) differences.push('destination_url')
      await writeDomainAuditEvent(req, ctx, action === 'import'
        ? AUDIT_ACTIONS.STRIPE_WEBHOOK_RECONCILIATION_IMPORTED
        : action === 'restore'
          ? AUDIT_ACTIONS.STRIPE_WEBHOOK_RECONCILIATION_RESTORED
          : AUDIT_ACTIONS.STRIPE_WEBHOOK_RECONCILIATION_CHECKED,
        'webhook', params.id, {
          provider: 'stripe',
          action,
          drift: differences.length > 0,
          differences,
          remoteStatus: checkedRemote.status,
          remoteEventCount: checkedRemote.enabled_events.length,
        })
      return ok({
        action,
        remoteMissing: false,
        drift: differences.length > 0,
        local: { isActive: localActive, eventTypes: localEvents, destinationUrl: expectedUrl },
        remote: { id: checkedRemote.id, status: checkedRemote.status, eventTypes: checkedRemote.enabled_events, destinationUrl: checkedRemote.url },
        differences,
        checkedAt: new Date().toISOString(),
        message: action === 'import'
          ? 'Stripe status and event subscriptions were imported. Destination URL remains controlled by the FlowPilot endpoint path.'
          : action === 'restore'
            ? (differences.length ? 'Stripe was updated, but some differences remain. Review the endpoint in Stripe.' : 'FlowPilot configuration was restored in Stripe.')
            : undefined,
      })
    } catch (error) {
      logger.error({ error, webhookId: params.id, action }, 'Stripe endpoint reconciliation failed')
      return serverError(action === 'restore'
        ? 'Unable to restore the Stripe endpoint configuration. Verify its live state before retrying.'
        : 'Unable to reconcile the live Stripe endpoint. No unconfirmed settings were applied.')
    }
  },
})

export const { POST } = handlers
