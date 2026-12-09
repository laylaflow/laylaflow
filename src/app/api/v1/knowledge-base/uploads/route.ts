import { createHandlers, ok, badRequest, forbidden, serverError, getOrgProjectIds, requireOrgRole } from '@/lib/api-handler'
import { requestLogger } from '@/lib/logger'
import { readBoundedRequestJson } from '@/services/http-utils'
import { createUpload, UploadError } from '@/services/knowledge-upload-jobs'
import { OCR_LANGUAGES } from '@/services/pdf-ocr'

const handlers = createHandlers({
  /**
   * Start a large PDF upload (up to 100 MB and 1,000 pages). Returns a short-lived link the browser uploads the file to
   * directly, so the file never passes through this server. Then call /uploads/{id}/complete.
   */
  async POST(req, ctx) {
    const denial = requireOrgRole(ctx, ['owner', 'admin']); if (denial) return denial
    const log = requestLogger(req, ctx)
    let body: Record<string, unknown>
    try { body = await readBoundedRequestJson(req, 20_000) } catch { return badRequest('Invalid or oversized JSON body') }

    const projectId = typeof body.projectId === 'string' ? body.projectId : ''
    const fileName = typeof body.fileName === 'string' ? body.fileName : ''
    const fileSize = Number(body.fileSize)
    if (!projectId || !fileName) return badRequest('projectId and fileName are required')
    const tags = Array.isArray(body.tags) ? body.tags.filter((t): t is string => typeof t === 'string').map(t => t.trim().slice(0, 50)).filter(Boolean).slice(0, 20) : []
    if (!(await getOrgProjectIds(ctx.orgId)).includes(projectId)) return forbidden('Project not found in your organization')

    try {
      const upload = await createUpload({ orgId: ctx.orgId, projectId, userId: ctx.userId, fileName, fileSize, languages: body.languages, tags })
      return ok({ id: upload.id, uploadUrl: upload.uploadUrl, token: upload.token, path: upload.path, languages: upload.languages, supportedLanguages: OCR_LANGUAGES })
    } catch (error) {
      if (error instanceof UploadError) return error.code === 'storage' ? serverError(error.message) : badRequest(error.message)
      log.error({ error }, 'Could not start a large upload')
      return serverError('Could not start the upload. Try again')
    }
  },
})

export const { POST } = handlers
