import { createHandlers, notFound, ok, requireOrgRole, serverError } from '@/lib/api-handler'
import { NextResponse } from 'next/server'
import { requestLogger } from '@/lib/logger'
import { supabaseAdmin } from '@/lib/db'
import { incrementCounter } from '@/lib/metrics'

export const { POST } = createHandlers({
  async POST(req, ctx, params) {
    const log = requestLogger(req, ctx)
    const denied = requireOrgRole(ctx, ['owner', 'admin'])
    if (denied) return denied
    const { data: delivery, error: lookupError } = await supabaseAdmin.from('workflow_trigger_deliveries')
      .select('id, status').eq('id', params.id).eq('org_id', ctx.orgId).maybeSingle()
    if (lookupError) {
      log.error({ deliveryId: params.id, error: lookupError }, 'Could not verify delivery replay access')
      return serverError('Could not load delivery')
    }
    if (!delivery) return notFound('Delivery not found')
    if (delivery.status !== 'dead') return NextResponse.json({ success: false, error: 'Only dead-letter deliveries can be replayed', code: 'DELIVERY_NOT_REPLAYABLE' }, { status: 409 })
    const { data, error } = await supabaseAdmin.rpc('replay_workflow_trigger_delivery', {
      p_delivery_id: params.id,
      p_actor_id: ctx.userId,
    })
    if (error) {
      log.error({ deliveryId: params.id, error }, 'Could not replay workflow delivery')
      return serverError('Could not replay delivery')
    }
    const verdict = Array.isArray(data) ? data[0] : data
    if (verdict !== 'queued') return NextResponse.json({ success: false, error: 'Delivery is no longer eligible for replay', code: 'DELIVERY_NOT_REPLAYABLE' }, { status: 409 })
    log.warn({ deliveryId: params.id, actorId: ctx.userId }, 'Replayed dead-letter workflow delivery')
    incrementCounter('laylaflow_workflow_trigger_replays_total')
    return ok({ replayed: true })
  },
})

