import { createHandlers, ok, badRequest, serverError, requireOrgRole } from '@/lib/api-handler'
import { supabaseAdmin, TABLES } from '@/lib/db'
import { parseColumnDefinitions } from '@/lib/data-store-typed-columns'
import { validateStoreName } from '@/services/data-stores'
import { readBoundedRequestJson } from '@/services/http-utils'

const MAX_STRUCTURES = 100

/**
 * GET  /api/v1/data-structures — reusable column sets for this organization.
 * POST /api/v1/data-structures — save one: { name, description?, columns }. Apply it when creating a
 * data store with { structureId }.
 */
const handlers = createHandlers({
  async GET(_req, ctx) {
    const { data, error } = await supabaseAdmin
      .from(TABLES.data_structures).select('id, name, description, columns, created_at').eq('org_id', ctx.orgId).order('name').limit(MAX_STRUCTURES)
    if (error) return serverError('Failed to list data structures')
    return ok({ dataStructures: data ?? [] })
  },

  async POST(req, ctx) {
    const denial = requireOrgRole(ctx, ['owner', 'admin', 'member']); if (denial) return denial
    let body: Record<string, unknown>
    try { body = await readBoundedRequestJson(req, 16 * 1024) } catch { return badRequest('Invalid or oversized JSON body') }
    const name = validateStoreName(body.name)
    if (!name.ok) return badRequest(name.reason.replace('Store name', 'Name'))
    const columns = parseColumnDefinitions(body.columns)
    if (!columns.ok) return badRequest(columns.reason)
    if (columns.columns.length === 0) return badRequest('Add at least one column')
    const { count } = await supabaseAdmin.from(TABLES.data_structures).select('id', { count: 'exact', head: true }).eq('org_id', ctx.orgId)
    if ((count ?? 0) >= MAX_STRUCTURES) return badRequest(`An organization can have at most ${MAX_STRUCTURES} data structures`)
    const { data, error } = await supabaseAdmin
      .from(TABLES.data_structures)
      .insert({ org_id: ctx.orgId, name: name.name, description: typeof body.description === 'string' ? body.description.slice(0, 500) : '', columns: columns.columns, created_by: ctx.userId || null })
      .select('id, name, description, columns, created_at').single()
    if (error) {
      if (error.code === '23505') return badRequest('A data structure with this name already exists')
      return serverError('Failed to save the data structure')
    }
    return ok({ dataStructure: data })
  },
})

export const { GET, POST } = handlers
