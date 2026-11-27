import { z } from 'zod'
import { createHandlers, ok, badRequest, forbidden, serverError, requireOrgRole } from '@/lib/api-handler'
import { supabaseAdmin } from '@/lib/db'
import { readBoundedRequestJson } from '@/services/http-utils'
import { requestLogger } from '@/lib/logger'

const CreateDepartmentSchema = z.object({
  name: z.string().trim().min(1).max(80),
  description: z.string().max(500).default(''),
  color: z.string().regex(/^#[0-9A-Fa-f]{6}$/).default('#8b5cf6'),
  sortOrder: z.number().int().min(0).max(10000).default(0),
}).strict()

const handlers = createHandlers({
  async GET(req, ctx) {
    const denied = requireOrgRole(ctx, ['owner', 'admin', 'member'])
    if (denied) return denied
    const log = requestLogger(req, ctx)
    const { data, error } = await supabaseAdmin.from('virtual_office_departments')
      .select('id,name,description,color,sort_order,status,created_at,updated_at')
      .eq('org_id', ctx.orgId)
      .order('sort_order', { ascending: true })
      .order('name', { ascending: true })
      .limit(100)
    if (error) {
      log.error({ error, orgId: ctx.orgId }, 'Virtual Office department inventory lookup failed')
      return serverError('Could not load office departments')
    }
    return ok({ items: (data || []).map(row => ({
      id: String(row.id), name: String(row.name), description: String(row.description || ''),
      color: String(row.color), sortOrder: Number(row.sort_order), status: String(row.status),
      createdAt: String(row.created_at), updatedAt: String(row.updated_at),
    })) })
  },

  async POST(req, ctx) {
    const denied = requireOrgRole(ctx, ['owner', 'admin'])
    if (denied) return denied
    if (ctx.apiTokenId) return forbidden('Department changes require an interactive user session')
    const log = requestLogger(req, ctx)
    let body: unknown
    try { body = await readBoundedRequestJson(req, 8 * 1024) }
    catch { return badRequest('Invalid or oversized department payload') }
    const parsed = CreateDepartmentSchema.safeParse(body)
    if (!parsed.success) return badRequest(parsed.error.issues[0]?.message ?? 'Invalid department')

    const { data, error } = await supabaseAdmin.from('virtual_office_departments').insert({
      org_id: ctx.orgId,
      name: parsed.data.name,
      description: parsed.data.description,
      color: parsed.data.color,
      sort_order: parsed.data.sortOrder,
      status: 'active',
      created_by: ctx.userId,
    }).select('id,name,description,color,sort_order,status,created_at,updated_at').maybeSingle()

    if (error?.code === '23505') return new Response(JSON.stringify({ success: false, error: 'An active department with this name already exists' }), { status: 409, headers: { 'content-type': 'application/json' } })
    if (error || !data) {
      log.error({ error, orgId: ctx.orgId }, 'Virtual Office department creation failed')
      return serverError('Could not create office department')
    }
    return ok({
      id: String(data.id), name: String(data.name), description: String(data.description || ''),
      color: String(data.color), sortOrder: Number(data.sort_order), status: String(data.status),
      createdAt: String(data.created_at), updatedAt: String(data.updated_at),
    }, 201)
  },
})

export const { GET, POST } = handlers
