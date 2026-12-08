import { badRequest, createHandlers, ok, requireOrgRole, serverError } from '@/lib/api-handler'
import { supabaseAdmin, TABLES } from '@/lib/db'
import { parseApprovalSettings } from '@/services/virtual-office/approval-alert-rules'
import { loadApprovers, readApprovalSettings } from '@/services/virtual-office/office-approval-alerts'

async function candidates(orgId: string) {
  const { data } = await supabaseAdmin.from(TABLES.organization_members).select('user_id,email,role').eq('org_id', orgId).eq('status', 'active').in('role', ['owner', 'admin'])
  return ((data ?? []) as Array<{ user_id: string | null; email: string | null; role: string }>)
    .filter(row => row.user_id)
    .map(row => ({ userId: String(row.user_id), email: row.email ?? '', role: row.role }))
}

// GET /api/v1/virtual-office/approval-settings: when waiting approvals are reminded about and escalated, and the
// named backup approver, with the owners and admins that can be chosen. PUT saves them. Owners and admins only.
export const { GET, PUT } = createHandlers({
  async GET(_req, ctx) {
    const denied = requireOrgRole(ctx, ['owner', 'admin'])
    if (denied) return denied
    try {
      return ok({ settings: await readApprovalSettings(ctx.orgId), candidates: await candidates(ctx.orgId) })
    } catch {
      return serverError('The approval settings could not be loaded')
    }
  },

  async PUT(req, ctx) {
    const denied = requireOrgRole(ctx, ['owner', 'admin'])
    if (denied) return denied
    let body: unknown
    try {
      body = await req.json()
    } catch {
      return badRequest('Invalid JSON body')
    }
    const parsed = parseApprovalSettings(body)
    if (!parsed.ok) return badRequest(parsed.message)
    try {
      // The backup has to be someone who can actually decide.
      if (parsed.settings.backupApproverId) {
        const approvers = await loadApprovers(ctx.orgId)
        const all = await candidates(ctx.orgId)
        if (!all.some(person => person.userId === parsed.settings.backupApproverId) && !approvers.some(person => person.userId === parsed.settings.backupApproverId)) return badRequest('The backup approver must be an active owner or admin of this organization.')
      }
      // Two approvers are needed, so there must be two people who can approve. Otherwise every approval would be stuck.
      if (parsed.settings.requireTwoApprovers && (await candidates(ctx.orgId)).length < 2) return badRequest('Two-person approval needs at least two active owners or admins. Add another one first, or every approval would be stuck.')
      const { error } = await supabaseAdmin.from('office_approval_settings').upsert({
        org_id: ctx.orgId,
        backup_approver_id: parsed.settings.backupApproverId,
        remind_after_minutes: parsed.settings.remindAfterMinutes,
        escalate_after_minutes: parsed.settings.escalateAfterMinutes,
        require_two_approvers: parsed.settings.requireTwoApprovers,
        updated_by: ctx.userId,
        updated_at: new Date().toISOString(),
      }, { onConflict: 'org_id' })
      if (error) throw error
      return ok({ settings: parsed.settings, candidates: await candidates(ctx.orgId) })
    } catch {
      return serverError('The approval settings could not be saved')
    }
  },
})
