/**
 * GET  /api/v1/organizations/members  — list org members
 * POST /api/v1/organizations/members  — invite a new member
 * PATCH /api/v1/organizations/members  — update a member's role
 * DELETE /api/v1/organizations/members — remove a member
 *
 * All operations are scoped to the authenticated user's org (via JWT).
 */
import { createHandlers, ok, badRequest, notFound, forbidden, serviceUnavailable, parsePagination, paginatedResponse, safeSingle } from '@/lib/api-handler'
import { checkMemberLimit } from '@/lib/plan-limits'
import { getOrgMembersPage, inviteMember, updateUserRole, removeMember } from '@/lib/supabase-service'
import { writeDomainAuditEvent, AUDIT_ACTIONS, AUDIT_RESOURCES } from '@/services/audit-domain-events'
import { supabaseAdmin, TABLES } from '@/lib/db'
import { validateInput, InviteMemberSchema, UpdateMemberRoleSchema } from '@/lib/validations'
import { requestLogger } from '@/lib/logger'

function publicMembershipError(error: unknown, fallback: string): string {
  const message = error instanceof Error ? error.message : ''
  const safe = new Set([
    'Invalid member role',
    'User already belongs to another organization',
    'User is already an active member of this organization',
    'Member not found',
    'Member limit reached',
    'Cannot change your own role',
    'Cannot remove yourself',
    'Organization must retain at least one active owner',
    "Only the organization owner can change another owner's role",
    'Only the organization owner can grant the owner role',
    'Only the organization owner can remove another owner',
  ])
  return safe.has(message) ? message : fallback
}

const handlers = createHandlers({
  async GET(req, ctx, _params) {
    const log = requestLogger(req, ctx)
    const { page, pageSize } = parsePagination(req)

    const { data: members, total } = await getOrgMembersPage(ctx.orgId, page, pageSize)

    log.info({ page, pageSize, total }, 'Fetched organization members')
    return ok(paginatedResponse(members, page, pageSize, total))
  },

  async POST(req, ctx, _params) {
    const log = requestLogger(req, ctx)

    let body: Record<string, unknown>
    try {
      body = await req.json()
    } catch {
      return badRequest('Invalid JSON body')
    }

    const result = validateInput(InviteMemberSchema, body)
    if ('error' in result) {
      log.warn({ issues: result.issues }, 'Member invite validation failed')
      return badRequest(result.error)
    }

    const { email, role } = result.data

    // Only owners/admins can invite
    if (!['owner', 'admin'].includes(ctx.role)) {
      log.warn({ role: ctx.role }, 'Non-admin attempted to invite member')
      return forbidden('Only owners and admins can invite members')
    }

    const memberLimit = await checkMemberLimit(ctx.orgId)
    if (!memberLimit.allowed) return forbidden(memberLimit.reason ?? 'Your plan does not allow more members')

    try {
      const member = await inviteMember(ctx.orgId, email, role, ctx.userId, memberLimit.max)
      await writeDomainAuditEvent(req, ctx, AUDIT_ACTIONS.MEMBER_INVITED, AUDIT_RESOURCES.MEMBER, member.id, { role, email })
      log.info({ email, role }, 'Member invited')
      return ok(member, 201)
    } catch (err) {
      const rawMessage = err instanceof Error ? err.message : ''
      const msg = rawMessage === 'Member limit reached'
        ? 'Your plan does not allow more members. Remove someone, or upgrade to invite more.'
        : publicMembershipError(err, 'Failed to invite member')
      log.error({ error: err, email }, 'Failed to invite member')
      if (rawMessage === 'Invitation email could not be sent') {
        return serviceUnavailable(msg)
      }
      if (rawMessage === 'Member limit reached') return forbidden(msg)
      return badRequest(msg)
    }
  },

  async PATCH(req, ctx, _params) {
    const log = requestLogger(req, ctx)

    let body: Record<string, unknown>
    try {
      body = await req.json()
    } catch {
      return badRequest('Invalid JSON body')
    }

    const targetUserId = body.userId as string | undefined
    if (!targetUserId) {
      return badRequest('userId is required')
    }

    const result = validateInput(UpdateMemberRoleSchema, body)
    if ('error' in result) {
      log.warn({ issues: result.issues }, 'Member role update validation failed')
      return badRequest(result.error)
    }

    const { role } = result.data

    // Only owners/admins can change roles
    if (!['owner', 'admin'].includes(ctx.role)) {
      log.warn({ role: ctx.role }, 'Non-admin attempted to change role')
      return forbidden('Only owners and admins can change roles')
    }

    // Cannot change own role
    if (targetUserId === ctx.userId) {
      return badRequest('Cannot change your own role')
    }

    // Cannot change another owner's role unless you are the owner
    const { data: targetMember, error: tmeError } = await safeSingle(
      supabaseAdmin
        .from(TABLES.organization_members)
        .select('role')
        .eq('org_id', ctx.orgId)
        .eq('user_id', targetUserId),
    )

    if (tmeError || !targetMember) {
      log.warn({ targetUserId }, 'Target member not found')
      return notFound('Member not found in this organization')
    }
    if ((targetMember.role as string) === 'owner' && ctx.role !== 'owner') {
      log.warn({ targetUserId, actorRole: ctx.role }, 'Non-owner attempted to change owner role')
      return forbidden('Only the organization owner can change another owner\'s role')
    }

    if ((targetMember.role as string) === 'owner' && role !== 'owner') {
      const { count: ownerCount, error: ownerCountError } = await supabaseAdmin
        .from(TABLES.organization_members)
        .select('id', { count: 'exact', head: true })
        .eq('org_id', ctx.orgId)
        .eq('role', 'owner')
        .eq('status', 'active')
      if (ownerCountError) return badRequest('Unable to verify organization ownership state')
      if ((ownerCount ?? 0) <= 1) return badRequest('Organization must retain at least one active owner')
    }

    // AUDIT-FOLLOWUP fix: the check above only blocked touching an
    // *existing* owner's role — it did not stop a non-owner admin from
    // *promoting* an ordinary member straight to 'owner', which is its own
    // privilege-escalation path (an admin could mint themselves or a
    // colluding account a second owner seat). Only an existing owner may
    // grant the owner role to someone else.
    if (role === 'owner' && ctx.role !== 'owner') {
      log.warn({ targetUserId, actorRole: ctx.role }, 'Non-owner attempted to promote a member to owner')
      return forbidden('Only the organization owner can grant the owner role')
    }

    try {
      const updated = await updateUserRole(ctx.orgId, ctx.userId, targetUserId, role)
      await writeDomainAuditEvent(req, ctx, AUDIT_ACTIONS.MEMBER_ROLE_CHANGED, AUDIT_RESOURCES.MEMBER, targetUserId, {
        from: targetMember.role,
        to: role,
      })
      log.info({ targetUserId, role }, 'Member role updated')
      return ok(updated)
    } catch (err) {
      const msg = publicMembershipError(err, 'Failed to update role')
      log.error({ error: err, targetUserId }, 'Failed to update role')
      return badRequest(msg)
    }
  },

  async DELETE(req, ctx, _params) {
    const log = requestLogger(req, ctx)
    // Use query params or body for the target user ID
    const url = new URL(req.url)
    const targetUserId = url.searchParams.get('userId')

    if (!targetUserId) {
      return badRequest('userId query parameter is required')
    }

    // Only owners/admins can remove members
    if (!['owner', 'admin'].includes(ctx.role)) {
      log.warn({ role: ctx.role }, 'Non-admin attempted to remove member')
      return forbidden('Only owners and admins can remove members')
    }

    // Cannot remove yourself
    if (targetUserId === ctx.userId) {
      return badRequest('Cannot remove yourself from the organization')
    }

    // Cannot remove an owner unless you are the owner
    const { data: targetMember, error: tmdError } = await safeSingle(
      supabaseAdmin
        .from(TABLES.organization_members)
        .select('role')
        .eq('org_id', ctx.orgId)
        .eq('user_id', targetUserId),
    )

    if (tmdError || !targetMember) {
      log.warn({ targetUserId }, 'Target member not found for deletion')
      return notFound('Member not found in this organization')
    }
    if ((targetMember.role as string) === 'owner' && ctx.role !== 'owner') {
      log.warn({ targetUserId, actorRole: ctx.role }, 'Non-owner attempted to remove owner')
      return forbidden('Only the organization owner can remove another owner')
    }

    try {
      await removeMember(ctx.orgId, ctx.userId, targetUserId)
      await writeDomainAuditEvent(req, ctx, AUDIT_ACTIONS.MEMBER_REMOVED, AUDIT_RESOURCES.MEMBER, targetUserId)
      log.info({ targetUserId }, 'Member removed')
      return ok({ removed: true })
    } catch (err) {
      const msg = publicMembershipError(err, 'Failed to remove member')
      log.error({ error: err, targetUserId }, 'Failed to remove member')
      return badRequest(msg)
    }
  },
})

export const { GET, POST, PATCH, DELETE } = handlers
