import { createHandlers, ok, badRequest, notFound, verifyOrgAccess } from '@/lib/api-handler'
import { supabaseAdmin, TABLES } from '@/lib/db'

import { redactSensitive } from '@/lib/redaction'
import { decodeSensitiveField } from '@/services/data-encryption'

const handlers = createHandlers({
  async GET(_req, ctx, params) {
    const id = params.id
    // Verify org access via execution → workflow → project → org
    const resource = await verifyOrgAccess(TABLES.executions, id, ctx.orgId)
    if (!resource) return notFound('Execution not found')

    const url = new URL(_req.url)
    const rawLimit = Number(url.searchParams.get('limit') || 100)
    const rawOffset = Number(url.searchParams.get('offset') || 0)
    const status = url.searchParams.get('status')
    const allowedStatuses = new Set(['pending', 'running', 'waiting', 'success', 'error', 'skipped', 'timeout'])
    if (!Number.isInteger(rawLimit) || rawLimit < 1 || rawLimit > 200) {
      return badRequest('limit must be an integer between 1 and 200')
    }
    if (!Number.isInteger(rawOffset) || rawOffset < 0 || rawOffset > 100000) {
      return badRequest('offset must be a non-negative integer no greater than 100000')
    }
    if (status && !allowedStatuses.has(status)) {
      return badRequest('Unsupported node execution status')
    }

    let query = supabaseAdmin
      .from(TABLES.node_executions)
      .select('id,execution_id,node_id,node_type,integration_id,status,input,output,error,started_at,finished_at,duration_ms,retry_count,max_retries', { count: 'exact' })
      .eq('execution_id', id)
      .order('started_at', { ascending: true, nullsFirst: true })
      .range(rawOffset, rawOffset + rawLimit - 1)
    if (status) query = query.eq('status', status)

    const { data, count, error } = await query
    if (error) throw error
    return ok({
      data: (data || []).map((raw) => {
        // Sensitive node columns are sealed at rest; decode before redaction.
        const row = {
          ...raw,
          input: decodeSensitiveField('node_executions', 'input', raw.input),
          output: decodeSensitiveField('node_executions', 'output', raw.output),
          error: decodeSensitiveField('node_executions', 'error', raw.error),
        }
        return { ...row, input: redactSensitive(row.input), output: redactSensitive(row.output), error: redactSensitive(row.error) }
      }),
      pagination: { limit: rawLimit, offset: rawOffset, total: count ?? 0, hasMore: rawOffset + (data || []).length < (count ?? 0) },
    })
  },
})

export const { GET } = handlers
