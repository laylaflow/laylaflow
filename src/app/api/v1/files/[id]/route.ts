import { createHandlers, notFound } from '@/lib/api-handler'
import { NextResponse } from 'next/server'
import { WorkflowFileError, getFile, isActiveContentType } from '@/services/workflow-files'

/**
 * GET /api/v1/files/[id]
 *
 * Downloads a file made by a workflow in the caller's organization.
 * Always sent as an attachment with nosniff, so an uploaded page or script
 * can never run in our origin. Other organizations' and expired files are 404.
 */
const handlers = createHandlers({
  async GET(_req, ctx, params) {
    if (!/^file-[0-9a-f-]{36}$/.test(params.id)) return notFound('File not found')
    try {
      const { ref, bytes } = await getFile(ctx.orgId, params.id)
      const type = isActiveContentType(ref.mimeType) ? 'application/octet-stream' : ref.mimeType
      const asciiName = ref.name.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_')
      return new NextResponse(bytes as unknown as BodyInit, {
        status: 200,
        headers: {
          'content-type': type,
          'content-length': String(bytes.byteLength),
          'content-disposition': `attachment; filename="${asciiName}"; filename*=UTF-8''${encodeURIComponent(ref.name)}`,
          'x-content-type-options': 'nosniff',
          'content-security-policy': "default-src 'none'; sandbox",
          'cache-control': 'private, no-store',
        },
      })
    } catch (error) {
      if (error instanceof WorkflowFileError && error.code === 'not_found') return notFound('File not found')
      throw error
    }
  },
})

export const { GET } = handlers
