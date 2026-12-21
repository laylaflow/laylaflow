import { NextResponse } from 'next/server'
import { badRequest, created, createHandlers, forbidden, notFound, ok, serverError } from '@/lib/api-handler'
import { DeskInboxError, deskCodeForDesk, listDeskInbox, sendDeskMessage } from '@/services/virtual-office/office-desk-inbox'
import { canMessageDesks, MAX_UNREAD_PER_DESK } from '@/services/virtual-office/office-desk-inbox-rules'

// GET /api/v1/virtual-office/desks/[deskId]/messages: the desk's inbox, newest first.
// POST: leave a note for the desk (owners and admins). The AI Employee seated there reads it at the start of its
// next step. A desk holds at most MAX_UNREAD_PER_DESK unread notes.
export const { GET, POST } = createHandlers({
  async GET(_req, ctx, params) {
    const deskId = String(params.deskId || '')
    if (!deskId) return badRequest('deskId is required')
    try {
      const deskCode = await deskCodeForDesk(ctx.orgId, deskId)
      if (!deskCode) return notFound('That desk no longer exists.')
      return ok({ deskCode, maxUnread: MAX_UNREAD_PER_DESK, messages: await listDeskInbox(ctx.orgId, deskCode) })
    } catch {
      return serverError('The desk inbox could not be loaded')
    }
  },

  async POST(req, ctx, params) {
    const deskId = String(params.deskId || '')
    if (!deskId) return badRequest('deskId is required')
    if (!canMessageDesks(ctx.role)) return forbidden('Only owners and admins can leave a note for a desk.')
    let body: Record<string, unknown>
    try {
      body = (await req.json()) as Record<string, unknown>
    } catch {
      return badRequest('Invalid JSON body')
    }
    try {
      const deskCode = await deskCodeForDesk(ctx.orgId, deskId)
      if (!deskCode) return notFound('That desk no longer exists.')
      const message = await sendDeskMessage(ctx.orgId, ctx.userId, deskCode, body.body)
      return created({ message })
    } catch (error) {
      if (error instanceof DeskInboxError) {
        return error.status === 409
          ? NextResponse.json({ success: false, error: error.message }, { status: 409 })
          : badRequest(error.message)
      }
      return serverError('The note could not be sent')
    }
  },
})
