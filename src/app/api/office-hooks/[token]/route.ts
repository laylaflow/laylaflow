import crypto from 'node:crypto'
import { NextRequest, NextResponse } from 'next/server'
import { supabaseAdmin } from '@/lib/db'
import { readBoundedRequestJson } from '@/services/http-utils'
import { checkRateLimit } from '@/services/rate-limiter'
import { enqueueOfficeWorkflowRun, type OfficeWorkflowSnapshot } from '@/services/virtual-office-runtime'
import logger from '@/lib/logger'

export async function POST(req: NextRequest, context: { params: Promise<{ token: string }> }) {
  const { token } = await context.params
  if (typeof token !== 'string' || !/^vwh_[A-Za-z0-9_-]{40,80}$/.test(token)) {
    return NextResponse.json({ success: false, error: 'Webhook not found' }, { status: 404 })
  }

  const tokenHash = crypto.createHash('sha256').update(token).digest('hex')
  try {
    const rate = await checkRateLimit(`office-webhook:${tokenHash.slice(0, 24)}`, 120, 60_000)
    if (!rate.allowed) return NextResponse.json({ success: false, error: 'Too many webhook requests' }, { status: 429 })
  } catch {
    return NextResponse.json({ success: false, error: 'Webhook service temporarily unavailable' }, { status: 503 })
  }

  let body: unknown
  try { body = await readBoundedRequestJson(req, 256 * 1024) }
  catch { return NextResponse.json({ success: false, error: 'Invalid or oversized JSON body' }, { status: 400 }) }
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return NextResponse.json({ success: false, error: 'Webhook payload must be a JSON object' }, { status: 400 })
  }

  const { data: endpoint, error: endpointError } = await supabaseAdmin.from('virtual_office_webhooks')
    .select('id,org_id,workflow_id,node_id,is_active')
    .eq('token_hash', tokenHash).eq('is_active', true).maybeSingle()
  if (endpointError) {
    logger.error({ error: endpointError }, 'Virtual Office webhook lookup failed')
    return NextResponse.json({ success: false, error: 'Webhook service temporarily unavailable' }, { status: 503 })
  }
  if (!endpoint) return NextResponse.json({ success: false, error: 'Webhook not found or disabled' }, { status: 404 })

  const { data: workflow, error: workflowError } = await supabaseAdmin.from('virtual_office_workflows')
    .select('id,org_id,name,description,definition,version,status')
    .eq('id', endpoint.workflow_id).eq('org_id', endpoint.org_id).eq('status', 'active').maybeSingle()
  if (workflowError) {
    logger.error({ error: workflowError, webhookId: endpoint.id }, 'Virtual Office webhook workflow lookup failed')
    return NextResponse.json({ success: false, error: 'Webhook service temporarily unavailable' }, { status: 503 })
  }
  if (!workflow) return NextResponse.json({ success: false, error: 'The office workflow is not active' }, { status: 409 })
  const nodes = (workflow.definition as { nodes?: Array<{ id?: string; type?: string }> } | null)?.nodes || []
  const triggerNode = nodes.find(node => node.id === endpoint.node_id && node.type === 'webhook_trigger')
  if (!triggerNode) {
    return NextResponse.json({ success: false, error: 'This webhook endpoint is no longer bound to a Webhook Trigger node in the published workflow' }, { status: 409 })
  }

  const payload = body as Record<string, unknown>
  const suppliedKey = req.headers.get('idempotency-key')
  const payloadId = typeof payload.id === 'string' && /^[A-Za-z0-9._:-]{1,128}$/.test(payload.id) ? payload.id : null
  const sourceKey = suppliedKey || payloadId
  if (sourceKey && sourceKey.length > 256) {
    return NextResponse.json({ success: false, error: 'Idempotency-Key must not exceed 256 characters' }, { status: 400 })
  }
  const namespacedKey = sourceKey
    ? `webhook:${crypto.createHash('sha256').update(String(endpoint.id) + '\\0' + sourceKey).digest('hex')}`
    : null
  try {
    const result = await enqueueOfficeWorkflowRun({
      workflow: workflow as unknown as OfficeWorkflowSnapshot,
      orgId: String(endpoint.org_id),
      userId: null,
      triggerType: 'webhook',
      triggerData: { ...payload, _officeTrigger: { nodeId: String(endpoint.node_id), webhookId: String(endpoint.id) } },
      idempotencyKey: namespacedKey,
    })
    if (!result.existing) {
      const { error: counterError } = await supabaseAdmin.rpc('increment_virtual_office_webhook_trigger', {
        p_webhook_id: endpoint.id, p_org_id: endpoint.org_id,
      })
      if (counterError) logger.error({ error: counterError, webhookId: endpoint.id }, 'Virtual Office webhook counter update failed')
    }
    return NextResponse.json({ success: true, data: { runId: result.runId, status: result.status, duplicate: result.existing } }, { status: 202 })
  } catch (error) {
    const code = error && typeof error === 'object' && 'code' in error ? String((error as { code: unknown }).code) : ''
    const message = error instanceof Error ? error.message : 'Could not queue office webhook'
    const status = code === 'IDEMPOTENCY_CONFLICT' ? 409
      : code === 'PAYLOAD_TOO_LARGE' ? 413
        : code === 'OFFICE_WORKFLOW_BUSY' ? 429
        : code.startsWith('INVALID_') ? 400 : 503
    logger.error({ error, code, webhookId: endpoint.id, orgId: endpoint.org_id }, 'Virtual Office webhook delivery could not be queued')
    return NextResponse.json({ success: false, error: message, code: code || 'OFFICE_WEBHOOK_UNAVAILABLE' }, { status })
  }
}
