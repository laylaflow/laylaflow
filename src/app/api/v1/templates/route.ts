import crypto from 'node:crypto'
import { createHandlers, ok, created, serverError, parseValidatedPagination, badRequest, requireOrgRole } from '@/lib/api-handler'
import { supabaseAdmin, TABLES } from '@/lib/db'
import { validateInput, CreateTeamTemplateSchema } from '@/lib/validations'
import { readBoundedRequestJson } from '@/services/http-utils'
import { stripTemplateSecrets } from '@/lib/template-sanitize'

const TEAM_TEMPLATE_LIMIT = 100

export const { GET, POST } = createHandlers({
  async GET(req, ctx) {
    const pageInfo = parseValidatedPagination(req, ['created_at','updated_at','install_count','name'])
    if ('error' in pageInfo) return badRequest(pageInfo.error)
    const { page, limit, sort, sortBy, search } = pageInfo.data
    let query = supabaseAdmin.from(TABLES.workflow_templates)
      .select('id,name,description,category,tags,definition,is_public,is_featured,install_count,created_at,updated_at', { count: 'exact' })
      .or(`is_public.eq.true,org_id.eq.${ctx.orgId}`)
      .order(sortBy, { ascending: sort === 'asc' })
      .range((page-1)*limit, page*limit-1)
    if (search) query = query.ilike('name', `%${search}%`)
    // scope=org: only this organization's own saved templates (the gallery's "Your team" section)
    if (new URL(req.url).searchParams.get('scope') === 'org') query = query.eq('org_id', ctx.orgId)
    const { data, count, error } = await query
    if (error) return serverError('Failed to fetch templates')
    // Re-sanitize on read as well as write so legacy rows cannot expose project credential aliases.
    const safeData = (data || []).map(row => ({ ...row, definition: stripTemplateSecrets(row.definition as never).definition }))
    return ok({ data: safeData, pagination: { page, pageSize: limit, total: count || 0, totalPages: Math.ceil((count || 0)/limit), hasNext: page*limit < (count || 0), hasPrev: page>1 } })
  },

  async POST(req, ctx) {
    const denied = requireOrgRole(ctx, ['owner', 'admin'])
    if (denied) return denied
    let body: unknown
    try { body = await readBoundedRequestJson(req, 2 * 1024 * 1024) }
    catch { return badRequest('Invalid or oversized JSON body') }
    const parsed = validateInput(CreateTeamTemplateSchema, body)
    if ('error' in parsed) return badRequest(parsed.error)

    const { count, error: countError } = await supabaseAdmin.from(TABLES.workflow_templates).select('id', { count: 'exact', head: true }).eq('org_id', ctx.orgId)
    if (countError) return serverError('Failed to save template')
    if ((count || 0) >= TEAM_TEMPLATE_LIMIT) return badRequest(`Your team can save at most ${TEAM_TEMPLATE_LIMIT} templates. Delete one first.`)

    const { definition, cleared } = stripTemplateSecrets(parsed.data.definition as never)
    const { data, error } = await supabaseAdmin.from(TABLES.workflow_templates).insert({
      id: `tpl-${crypto.randomUUID().replace(/-/g, '')}`,
      org_id: ctx.orgId,
      name: parsed.data.name,
      description: parsed.data.description,
      category: parsed.data.category,
      definition,
      is_public: false,
      created_by: ctx.userId,
    }).select('id,name,description,category,definition,created_at').single()
    if (error || !data) return serverError('Failed to save template')
    return created({ ...data, cleared })
  },
})
