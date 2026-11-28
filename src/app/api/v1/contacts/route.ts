import crypto from 'node:crypto'
import { createHandlers, ok, created, badRequest, serverError } from '@/lib/api-handler'
import { supabaseAdmin, TABLES } from '@/lib/db'
import { validateInput, CreateContactSchema } from '@/lib/validations'
import { sanitizeSearchTerm } from '@/lib/postgrest-search'

export const { GET, POST } = createHandlers({
  async GET(req, ctx) {
    const search = sanitizeSearchTerm(new URL(req.url).searchParams.get('search'))
    let query = supabaseAdmin.from(TABLES.contacts).select('id,name,email,phone,metadata,updated_at').eq('org_id', ctx.orgId).order('updated_at',{ascending:false}).limit(100)
    if (search) query = query.or(`name.ilike.%${search}%,email.ilike.%${search}%,phone.ilike.%${search}%`)
    const { data, error } = await query
    if (error) return serverError('Failed to fetch contacts')
    return ok(data || [])
  },
  async POST(req, ctx) {
    let body: unknown
    try { body = await req.json() } catch { return badRequest('Invalid JSON body') }
    const parsed = validateInput(CreateContactSchema, body)
    if ('error' in parsed) return badRequest(parsed.error)
    const { data, error } = await supabaseAdmin.from(TABLES.contacts).insert({ id:`ct-${crypto.randomUUID()}`, org_id:ctx.orgId, ...parsed.data }).select('id,name,email,phone,metadata,updated_at').single()
    if (error || !data) return serverError('Failed to create contact')
    return created(data)
  },
})
