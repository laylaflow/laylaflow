import { createHandlers, ok, badRequest, serverError } from '@/lib/api-handler'
import { requestLogger } from '@/lib/logger'
import { supabaseAdmin } from '@/lib/db'

const statuses = new Set(['pending', 'delivering', 'retrying', 'delivered', 'dead'])

export const { GET } = createHandlers({
  async GET(req, ctx) {
    const log = requestLogger(req, ctx)
    const url = new URL(req.url)
    const status = url.searchParams.get('status') || 'all'
    if (status !== 'all' && !statuses.has(status)) return badRequest('Invalid delivery status')
    const page = Math.max(1, Math.trunc(Number(url.searchParams.get('page') || 1)))
    const pageSize = Math.min(100, Math.max(1, Math.trunc(Number(url.searchParams.get('pageSize') || 50))))
    const offset = (page - 1) * pageSize
    try {
      let query = supabaseAdmin.from('workflow_trigger_deliveries')
        .select('id, trigger_event_id, workflow_id, project_id, status, attempt_count, max_attempts, replay_count, execution_id, last_failure, replayed_at, delivered_at, created_at, updated_at, workflow_trigger_events!inner(event_type, source_event_id, created_at)', { count: 'exact' })
        .eq('org_id', ctx.orgId)
      if (status !== 'all') query = query.eq('status', status)
      const { data, error, count } = await query.order('created_at', { ascending: false }).range(offset, offset + pageSize - 1)
      if (error) throw error
      const rows = (data ?? []) as Array<Record<string, unknown>>
      const ids = rows.map(row => String(row.id))
      const { data: attempts, error: attemptError } = ids.length
        ? await supabaseAdmin.from('workflow_trigger_delivery_attempts')
          .select('id, delivery_id, attempt_number, status, started_at, finished_at, execution_id, failure')
          .in('delivery_id', ids).order('attempt_number', { ascending: true })
        : { data: [], error: null }
      if (attemptError) throw attemptError
      const byDelivery = new Map<string, unknown[]>()
      for (const attempt of (attempts ?? []) as Array<Record<string, unknown>>) {
        const id = String(attempt.delivery_id)
        byDelivery.set(id, [...(byDelivery.get(id) ?? []), attempt])
      }
      const deliveries = rows.map(row => ({ ...row, attempts: byDelivery.get(String(row.id)) ?? [] }))
      log.info({ count: deliveries.length, status }, 'Listed internal workflow deliveries')
      const response = ok({ deliveries, page, pageSize, total: count ?? 0 })
      response.headers.set('Cache-Control', 'no-store, private')
      return response
    } catch (error) {
      log.error({ error }, 'Failed to load internal workflow deliveries')
      return serverError('Failed to load workflow delivery history')
    }
  },
})

