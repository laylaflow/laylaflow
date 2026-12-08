import { createHandlers, badRequest, ok } from '@/lib/api-handler'
import { checkWorkflowFiles, FILE_CHECK_MAX_FILES, FILE_CHECK_MAX_FILE_BYTES } from '@/services/git-sync'
import { readBoundedRequestJson } from '@/services/http-utils'

/**
 * POST /api/v1/workflows/validate-files
 *
 * Body: { files: [{ path, content }] } with up to 100 workflow export files.
 * Returns a result per file using the same rules as a Git Sync import. Reads nothing
 * from the organization and writes nothing, so a token with workflows:read is enough:
 * this is what a pull request check calls.
 */
const handlers = createHandlers({
  maxBodyBytes: 8 * 1024 * 1024,
  async POST(req) {
    let body: Record<string, unknown>
    try {
      body = await readBoundedRequestJson(req, 8 * 1024 * 1024)
    } catch {
      return badRequest('Invalid or oversized JSON body')
    }
    if (!body || typeof body !== 'object' || Array.isArray(body)) return badRequest('The body must be a JSON object')
    const files = body.files
    if (!Array.isArray(files) || files.length === 0) return badRequest('files must be a non-empty array of { path, content }')
    if (files.length > FILE_CHECK_MAX_FILES) return badRequest(`At most ${FILE_CHECK_MAX_FILES} files per request`)
    const clean: Array<{ path: string; content: string }> = []
    for (const file of files) {
      const f = file as { path?: unknown; content?: unknown }
      if (typeof f?.path !== 'string' || !f.path || f.path.length > 300 || typeof f.content !== 'string') return badRequest('Each file needs a path and text content')
      if (Buffer.byteLength(f.content, 'utf8') > FILE_CHECK_MAX_FILE_BYTES * 2) return badRequest(`${f.path.slice(0, 80)} is too large`)
      clean.push({ path: f.path, content: f.content })
    }
    const results = checkWorkflowFiles(clean)
    return ok({ ok: results.every(r => r.ok), results })
  },
})

export const { POST } = handlers
