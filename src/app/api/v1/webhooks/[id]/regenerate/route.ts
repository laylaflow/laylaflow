import { createHandlers, serverError, ok, badRequest, notFound, verifyOrgAccess, requireOrgRole } from '@/lib/api-handler'
import { generateWebhookSecret } from '@/services/webhook-handler'
import { supabaseAdmin, TABLES } from '@/lib/db'
import { encryptCredential } from '@/services/credential-vault'

const handlers = createHandlers({
  async POST(_req, ctx, params) {
    const denial = requireOrgRole(ctx, ['owner', 'admin']); if (denial) return denial
    const id = params.id
    const webhook = await verifyOrgAccess(TABLES.webhooks, id, ctx.orgId)
    if (!webhook) return notFound('Webhook not found')
    if (['stripe', 'github', 'shopify', 'telegram', 'paypal', 'meta'].includes(String(webhook.signature_type || webhook.integration_id || ''))) {
      return badRequest('Provider signing secrets are managed by the provider. Rotate the secret in the provider dashboard and update this endpoint configuration.')
    }

    const secret = generateWebhookSecret()
    const { error } = await supabaseAdmin
      .from(TABLES.webhooks)
      .update({ secret: null, secret_encrypted: encryptCredential({ value: secret }) })
      .eq('id', id)
    if (error) return serverError('Failed to regenerate webhook secret')

    // The new secret is returned exactly once so the caller can store it securely.
    return ok({ regenerated: true, secret })
  },
})

export const { POST } = handlers
