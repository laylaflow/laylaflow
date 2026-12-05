import { NextResponse } from 'next/server'
import { badRequest, createHandlers, forbidden, ok, requireOrgRole, serverError } from '@/lib/api-handler'
import { OFFICE_DESK_ROLE_SLOTS, type OfficeDesk } from '@/lib/office-types'
import { addDesk, OfficeDeskError } from '@/services/virtual-office/desk-assignment'

const ROLE_SLOTS = new Set<string>(OFFICE_DESK_ROLE_SLOTS)
import type { OfficeAutonomyTier } from '@/lib/office-types'

const TIERS: ReadonlySet<string> = new Set(['AUTO', 'SUPERVISED'])

// POST /api/v1/virtual-office/desks — build an extra desk into a room
// (for departments that outgrow the five pre-built workstations).
export const { POST } = createHandlers({
  async POST(req, ctx) {
    const denied = requireOrgRole(ctx, ['owner', 'admin', 'member'])
    if (denied) return denied
    let body: Record<string, unknown>
    try {
      body = (await req.json()) as Record<string, unknown>
    } catch {
      return badRequest('Invalid JSON body')
    }
    const roleTitle = typeof body.roleTitle === 'string' ? body.roleTitle : ''
    const roomId = typeof body.roomId === 'string' ? body.roomId : ''
    const autonomyTier = typeof body.autonomyTier === 'string' && TIERS.has(body.autonomyTier)
      ? (body.autonomyTier as OfficeAutonomyTier)
      : 'AUTO'
    const roleSlot = typeof body.roleSlot === 'string' && ROLE_SLOTS.has(body.roleSlot)
      ? (body.roleSlot as OfficeDesk['roleSlot'])
      : undefined
    if (!roleTitle.trim()) return badRequest('roleTitle is required')
    if (!roomId) return badRequest('roomId is required')
    try {
      const desk = await addDesk(ctx.orgId, ctx.userId, { roleTitle, roleSlot, roomId, autonomyTier })
      return ok({ desk })
    } catch (error) {
      if (error instanceof OfficeDeskError) {
        if (error.code === 'conflict') return NextResponse.json({ success: false, error: error.message }, { status: 409 })
        return error.code === 'invalid' ? badRequest(error.message) : error.code === 'forbidden' ? forbidden(error.message) : serverError(error.message)
      }
      return serverError('Failed to add the desk')
    }
  },
})
