import { NextResponse } from 'next/server'
import { createHandlers, badRequest, forbidden, serverError } from '@/lib/api-handler'
import { supabaseAdmin } from '@/lib/db'
import { VirtualOfficeDeskUpdateSchema, mapDeskUpdateError } from '@/lib/virtual-office'
import logger from '@/lib/logger'

const handlers = createHandlers({
  async PATCH(req, ctx, params) {
    if (ctx.apiTokenId) return forbidden('Virtual office changes require an interactive user session')

    let body: unknown
    try {
      body = await req.json()
    } catch {
      return badRequest('Invalid JSON body')
    }

    const parsed = VirtualOfficeDeskUpdateSchema.safeParse(body)
    if (!parsed.success) return badRequest(parsed.error.issues[0]?.message || 'Invalid desk update')

    const { expectedRevision, positionX, positionY, assignedWorkflowId } = parsed.data
    const { data: desk, error: deskLookupError } = await supabaseAdmin
      .from('virtual_office_desks')
      .select('id, organization_members!inner(user_id)')
      .eq('id', params.deskId)
      .eq('org_id', ctx.orgId)
      .eq('organization_members.status', 'active')
      .maybeSingle()
    if (deskLookupError) {
      logger.error({ error: deskLookupError, deskId: params.deskId, orgId: ctx.orgId }, 'Failed to authorize virtual office desk update')
      return serverError('Failed to update desk')
    }
    if (!desk) return NextResponse.json({ success: false, error: 'Desk or office not found' }, { status: 404 })
    const member = desk.organization_members as unknown as { user_id: string | null }
    if (ctx.role !== 'owner' && ctx.role !== 'admin' && member.user_id !== ctx.userId) {
      return forbidden('You can only move your own desk')
    }

    const { data, error } = await supabaseAdmin.rpc('update_virtual_office_desk', {
      p_org_id: ctx.orgId,
      p_desk_id: params.deskId,
      p_expected_revision: expectedRevision,
      p_position_x: positionX,
      p_position_y: positionY,
      p_assigned_workflow_id: assignedWorkflowId,
    })

    if (error) {
      // A stale revision and a taken cell are different problems with
      // different fixes, so they get different messages and codes.
      const failure = mapDeskUpdateError(error.code)
      if (failure) {
        return NextResponse.json({ success: false, error: failure.error, code: failure.code }, { status: failure.status })
      }
      logger.error({ error, deskId: params.deskId, orgId: ctx.orgId }, 'Failed to update virtual office desk')
      return serverError('Failed to update desk')
    }

    return NextResponse.json({ success: true, data })
  },
})

export const { PATCH } = handlers
