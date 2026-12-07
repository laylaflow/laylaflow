import { createHandlers, ok, serverError } from '@/lib/api-handler'
import { requestLogger } from '@/lib/logger'
import { listIngestionRecords } from '@/services/knowledge-ingestion-log'

const handlers = createHandlers({
  /** Recent knowledge base upload attempts for the caller's organization, newest first. */
  async GET(req, ctx) {
    const log = requestLogger(req, ctx)
    const limit = Number(new URL(req.url).searchParams.get('limit') ?? 20)
    try {
      return ok(await listIngestionRecords(ctx.orgId, Number.isFinite(limit) ? limit : 20))
    } catch (error) {
      log.error({ error }, 'Failed to read knowledge base upload history')
      return serverError('Failed to read upload history')
    }
  },
})

export const { GET } = handlers
