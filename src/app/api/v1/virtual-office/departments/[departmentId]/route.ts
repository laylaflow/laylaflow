import { z } from 'zod'
import { NextResponse } from 'next/server'
import { createHandlers, ok, badRequest, forbidden, notFound, serverError, requireOrgRole } from '@/lib/api-handler'
import { supabaseAdmin } from '@/lib/db'
import { readBoundedRequestJson } from '@/services/http-utils'
import { requestLogger } from '@/lib/logger'

const UpdateDepartmentSchema = z.object({
  name: z.string().trim().min(1).max(80).optional(),
  description: z.string().max(500).optional(),
  color: z.string().regex(/^#[0-9A-Fa-f]{6}$/).optional(),
  sortOrder: z.number().int().min(0).max(10000).optional(),
  status: z.enum(['active', 'archived']).optional(),
}).strict().refine(value => Object.keys(value).length > 0, 'At least one department field is required')

const handlers = createHandlers({
  async PATCH(req, ctx, params) {
    const denied = requireOrgRole(ctx, ['owner', 'admin'])
    if (denied) return denied
    if (ctx.apiTokenId) return forbidden('Department changes require an interactive user session')
    const log = requestLogger(req, ctx)
    let body: unknown
    try { body = await readBoundedRequestJson(req, 8 * 1024) }
    catch { return badRequest('Invalid or oversized department update') }
    const parsed = UpdateDepartmentSchema.safeParse(body)
    if (!parsed.success) return badRequest(parsed.error.issues[0]?.message ?? 'Invalid department update')

    const patch: Record<string, unknown> = {}
    if (parsed.data.name !== undefined) patch.name = parsed.data.name
    if (parsed.data.description !== undefined) patch.description = parsed.data.description
    if (parsed.data.color !== undefined) patch.color = parsed.data.color
    if (parsed.data.sortOrder !== undefined) patch.sort_order = parsed.data.sortOrder
    if (parsed.data.status !== undefined) patch.status = parsed.data.status

    const { data, error } = await supabaseAdmin.from('virtual_office_departments').update(patch)
      .eq('id', params.departmentId).eq('org_id', ctx.orgId)
      .select('id,name,description,color,sort_order,status,created_at,updated_at').maybeSingle()
    if (error?.code === '23505') return NextResponse.json({ success: false, error: 'An active department with this name already exists' }, { status: 409 })
    if (error?.code === '23514') return NextResponse.json({ success: false, error: 'Reassign active AI employees before archiving this department' }, { status: 409 })
    if (error) {
      log.error({ error, departmentId: params.departmentId }, 'Virtual Office department update failed')
      return serverError('Could not update office department')
    }
    if (!data) return notFound('Office department not found')
    return ok({
      id: String(data.id), name: String(data.name), description: String(data.description || ''),
      color: String(data.color), sortOrder: Number(data.sort_order), status: String(data.status),
      createdAt: String(data.created_at), updatedAt: String(data.updated_at),
    })
  },
})
export const { PATCH } = handlers
