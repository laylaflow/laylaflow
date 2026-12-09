import { createHandlers, ok, badRequest, notFound, serverError, requireOrgRole } from '@/lib/api-handler'
import { requestLogger } from '@/lib/logger'
import { completeUpload, UploadError } from '@/services/knowledge-upload-jobs'

const handlers = createHandlers({
  async POST(req, ctx, params) {
    const denial = requireOrgRole(ctx, ['owner', 'admin']); if (denial) return denial
    const log = requestLogger(req, ctx)
    try {
      await completeUpload(ctx.orgId, params.id)
      return ok({ queued: true })
    } catch (error) {
      if (error instanceof UploadError) return error.code === 'not_found' ? notFound(error.message) : error.code === 'storage' ? serverError(error.message) : badRequest(error.message)
      log.error({ error }, 'Large upload request failed')
      return serverError('Something went wrong. Try again')
    }
  },
})

export const { POST } = handlers
