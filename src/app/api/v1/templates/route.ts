import { createHandlers, ok, serverError, parseValidatedPagination, badRequest } from '@/lib/api-handler'
import { supabaseAdmin, TABLES } from '@/lib/db'

export const { GET } = createHandlers({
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
    const { data, count, error } = await query
    if (error) return serverError('Failed to fetch templates')
    return ok({ data: data || [], pagination: { page, pageSize: limit, total: count || 0, totalPages: Math.ceil((count || 0)/limit), hasNext: page*limit < (count || 0), hasPrev: page>1 } })
  },
})
