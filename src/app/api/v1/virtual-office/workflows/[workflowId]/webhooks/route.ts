import crypto from 'node:crypto'
import { createHandlers, ok, created, badRequest, forbidden, notFound, serverError, requireOrgRole } from '@/lib/api-handler'
import { supabaseAdmin } from '@/lib/db'
import { requestLogger } from '@/lib/logger'

const handlers = createHandlers({
  async GET(_req, ctx, params) {
    const { data: workflow, error: workflowError } = await supabaseAdmin.from('virtual_office_workflows')
      .select('id').eq('id', params.workflowId).eq('org_id', ctx.orgId).maybeSingle()
    if (workflowError) return serverError('Could not load office workflow')
    if (!workflow) return notFound('Office workflow not found')
    const { data, error } = await supabaseAdmin.from('virtual_office_webhooks')
      .select('id,name,workflow_id,is_active,trigger_count,last_triggered_at,created_at')
      .eq('org_id', ctx.orgId).eq('workflow_id', params.workflowId)
      .order('created_at', { ascending: false }).limit(50)
    if (error) return serverError('Could not load office webhooks')
    return ok({ items: data ?? [] })
  },

  async POST(req, ctx, params) {
    const log = requestLogger(req, ctx)
    if (ctx.apiTokenId) return forbidden('Office webhook creation requires an interactive user session')
    const denied = requireOrgRole(ctx, ['owner', 'admin'])
    if (denied) return denied
    let body: unknown
    try { body = await req.json() } catch { return badRequest('Invalid JSON body') }
    const name = body && typeof body === 'object' ? (body as Record<string, unknown>).name : null
    if (typeof name !== 'string' || !name.trim() || name.trim().length > 120) return badRequest('Webhook name must be 1–120 characters')

    const { data: workflow, error: workflowError } = await supabaseAdmin.from('virtual_office_workflows')
      .select('id,status,definition').eq('id', params.workflowId).eq('org_id', ctx.orgId).maybeSingle()
    if (workflowError) {
      log.error({ error: workflowError, workflowId: params.workflowId }, 'Office webhook workflow lookup failed')
      return serverError('Could not load office workflow')
    }
    if (!workflow) return notFound('Office workflow not found')
    if (workflow.status !== 'active') return badRequest('Publish the office workflow before creating an inbound webhook')
    const hasWebhookTrigger = Array.isArray((workflow.definition as Record<string, unknown>)?.nodes)
      && ((workflow.definition as { nodes: Array<{ type?: string }> }).nodes).some(node => node.type === 'webhook_trigger')
    if (!hasWebhookTrigger) return badRequest('Add a Webhook Trigger node before creating an endpoint')

    const token = `vwh_${crypto.randomBytes(32).toString('base64url')}`
    const id = `ovh-${crypto.randomUUID()}`
    const tokenHash = crypto.createHash('sha256').update(token).digest('hex')
    const { data, error } = await supabaseAdmin.from('virtual_office_webhooks').insert({
      id, org_id: ctx.orgId, workflow_id: params.workflowId, name: name.trim(),
      token_hash: tokenHash, is_active: true, created_by: ctx.userId,
    }).select('id,name,workflow_id,is_active,created_at').single()
    if (error || !data) {
      log.error({ error, webhookId: id, workflowId: params.workflowId }, 'Office webhook creation failed')
      return serverError('Could not create office webhook')
    }
    return created({ ...data, ingressPath: `/api/office-hooks/${token}`, token })
  },
})
export const { GET, POST } = handlers
