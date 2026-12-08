/**
 * POST   /api/v1/organizations/members/invites  — resend a pending invitation
 * DELETE /api/v1/organizations/members/invites  — revoke a pending invitation
 *
 * Pending invitations are organization_members rows with status 'invited' and
 * no user yet; the member routes cannot address them (they match on user_id).
 * Both operations are owner/admin only, org-scoped, and re-check every rule at
 * the database boundary (migration 0114).
 */
import { createHandlers, ok, badRequest, forbidden, serviceUnavailable } from '@/lib/api-handler'
import { resendInvite, revokeInvite } from '@/lib/supabase-service'
import { writeDomainAuditEvent, AUDIT_ACTIONS, AUDIT_RESOURCES } from '@/services/audit-domain-events'
import { validateInput, InviteActionSchema } from '@/lib/validations'
import { requestLogger } from '@/lib/logger'
import { NextResponse } from 'next/server'

function publicInviteError(error: unknown, fallback: string): string {
  const message = error instanceof Error ? error.message : ''
  const safe = new Set([
    'Invitation not found',
    'Organization invitation has expired',
    'Only the organization owner can revoke an owner invitation',
    'Only the organization owner can resend an owner invitation',
  ])
  return safe.has(message) ? message : fallback
}

function inviteFailureResponse(err: unknown, fallback: string): NextResponse {
  const message = err instanceof Error ? err.message : ''
  if (message === 'Invitation not found') return NextResponse.json({ success: false, error: message }, { status: 404 })
  // The database raises lowercase; the service layer raises capitalized.
  if (message.toLowerCase().startsWith('only the organization owner can')) {
    return NextResponse.json({ success: false, error: message.charAt(0).toUpperCase() + message.slice(1) }, { status: 403 })
  }
  if (message === 'Invitation email could not be sent') {
    return serviceUnavailable(fallback)
  }
  return badRequest(publicInviteError(err, fallback))
}

const handlers = createHandlers({
  async POST(req, ctx, _params) {
    const log = requestLogger(req, ctx)

    if (!['owner', 'admin'].includes(ctx.role)) {
      log.warn({ role: ctx.role }, 'Non-admin attempted to resend invitation')
      return forbidden('Only owners and admins can resend invitations')
    }

    let body: Record<string, unknown>
    try {
      body = await req.json()
    } catch {
      return badRequest('Invalid JSON body')
    }

    const result = validateInput(InviteActionSchema, body)
    if ('error' in result) {
      log.warn({ issues: result.issues }, 'Invitation resend validation failed')
      return badRequest(result.error)
    }

    try {
      const outcome = await resendInvite(ctx.orgId, result.data.inviteId, ctx.userId)
      await writeDomainAuditEvent(req, ctx, AUDIT_ACTIONS.INVITE_RESENT, AUDIT_RESOURCES.INVITATION, result.data.inviteId)
      log.info({ inviteId: result.data.inviteId, handDelivered: Boolean(outcome.inviteLink) }, 'Invitation resent')
      return ok(outcome)
    } catch (err) {
      log.error({ error: err, inviteId: result.data.inviteId }, 'Failed to resend invitation')
      return inviteFailureResponse(err, 'Failed to resend invitation')
    }
  },

  async DELETE(req, ctx, _params) {
    const log = requestLogger(req, ctx)
    const url = new URL(req.url)
    const inviteId = url.searchParams.get('inviteId')

    if (!inviteId) {
      return badRequest('inviteId query parameter is required')
    }

    if (!['owner', 'admin'].includes(ctx.role)) {
      log.warn({ role: ctx.role }, 'Non-admin attempted to revoke invitation')
      return forbidden('Only owners and admins can revoke invitations')
    }

    try {
      await revokeInvite(ctx.orgId, inviteId, ctx.userId)
      await writeDomainAuditEvent(req, ctx, AUDIT_ACTIONS.INVITE_REVOKED, AUDIT_RESOURCES.INVITATION, inviteId)
      log.info({ inviteId }, 'Invitation revoked')
      return ok({ revoked: true })
    } catch (err) {
      log.error({ error: err, inviteId }, 'Failed to revoke invitation')
      return inviteFailureResponse(err, 'Failed to revoke invitation')
    }
  },
})

export const { POST, DELETE } = handlers
