import { createHandlers, ok, notFound, serverError, verifyOrgAccess } from '@/lib/api-handler'
import { supabaseAdmin } from '@/lib/db'

const handlers = createHandlers({
  async GET(_req, ctx, params) {
    const webhookId = params.id
    const webhook = await verifyOrgAccess('webhooks', webhookId, ctx.orgId)
    if (!webhook) return notFound('Webhook not found')

    const { data, count, error } = await supabaseAdmin
      .from('webhook_deliveries')
      .select('execution_id, status, created_at, updated_at', { count: 'exact' })
      .eq('webhook_id', webhookId)
      .order('created_at', { ascending: false })
      .limit(50)

    if (error) return serverError('Failed to load webhook delivery history')
    const response = ok({ data: data || [], total: count ?? 0, limit: 50 })
    response.headers.set('Cache-Control', 'no-store, private')
    return response
  },
})

export const { GET } = handlers
