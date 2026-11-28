/**
 * POST /api/v1/organizations/members/status — suspend or reactivate a member.
 *
 * The `suspended` status has existed in the schema since 0001 and both auth
 * paths (JWT and API tokens) require an active membership, so suspension
 * revokes access immediately. The transition itself is actor-bound at the
 * database boundary (migration 0115): owner/admin actors, never self, only an
 * owner touches another owner, idempotent.
 */
import { createHandlers, ok, badRequest, forbidden } from '@/lib/api-handler'
import { setMemberStatus } from '@/lib/supabase-service'
import { writeDomainAuditEvent, AUDIT_ACTIONS, AUDIT_RESOURCES } from '@/services/audit-domain-events'
import { validateInput, MemberStatusActionSchema } from '@/lib/validations'
import { requestLogger } from '@/lib/logger'

function publicStatusError(error: unknown, fallback: string): string {
  const message = error instanceof Error ? error.message : ''
  const safe = new Set([
    'Invalid member status',
    'Member not found',
    'Cannot change your own status',
    "Only the organization owner can change another owner's status",
  ])
  return safe.has(message) ? message : fallback
}

const handlers = createHandlers({
  async POST(req, ctx, _params) {
    const log = requestLogger(req, ctx)

    if (!['owner', 'admin'].includes(ctx.role)) {
      log.warn({ role: ctx.role }, 'Non-admin attempted to change member status')
      return forbidden('Only owners and admins can suspend or reactivate members')
    }

    let body: Record<string, unknown>
    try {
      body = await req.json()
    } catch {
      return badRequest('Invalid JSON body')
    }

    const result = validateInput(MemberStatusActionSchema, body)
    if ('error' in result) {
      log.warn({ issues: result.issues }, 'Member status validation failed')
      return badRequest(result.error)
    }

    if (result.data.userId === ctx.userId) {
      return badRequest('Cannot change your own status')
    }

    try {
      const updated = await setMemberStatus(ctx.orgId, ctx.userId, result.data.userId, result.data.action)
      await writeDomainAuditEvent(
        req,
        ctx,
        result.data.action === 'suspend' ? AUDIT_ACTIONS.MEMBER_SUSPENDED : AUDIT_ACTIONS.MEMBER_REACTIVATED,
        AUDIT_RESOURCES.MEMBER,
        result.data.userId,
      )
      log.info({ targetUserId: result.data.userId, action: result.data.action }, 'Member status changed')
      return ok(updated)
    } catch (err) {
      const msg = publicStatusError(err, 'Failed to change member status')
      log.error({ error: err, targetUserId: result.data.userId, action: result.data.action }, 'Failed to change member status')
      return badRequest(msg)
    }
  },
})

export const { POST } = handlers
