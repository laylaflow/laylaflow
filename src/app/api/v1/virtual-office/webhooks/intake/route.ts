import { NextResponse } from 'next/server'
import { createHandlers, requireOrgRole } from '@/lib/api-handler'
import { handleOrgIntake } from '@/services/virtual-office/office-node-engine'

// POST /api/v1/virtual-office/webhooks/intake — the signed-in "Send sample" sender.
// It always lands in the caller's own office. The public webhook lives under
// /api/webhooks/office/intake/<private code>, where the address decides the office.
export const { POST } = createHandlers({
  async POST(req, ctx) {
    const denied = requireOrgRole(ctx, ['owner', 'admin', 'member'])
    if (denied) return denied
    const response = await handleOrgIntake(req, ctx.orgId)
    const result = NextResponse.json(await response.json(), { status: response.status })
    result.headers.set('Cache-Control', 'no-store, private')
    return result
  },
})
