import { createHandlers, forbidden, ok, serverError } from '@/lib/api-handler'
import { supabaseAdmin } from '@/lib/db'
import logger from '@/lib/logger'
import { ensureVirtualOffice } from '@/lib/virtual-office'
import { listAgentDesks, type AgentDesk } from '@/services/virtual-office-agent-desks'

type OfficeDeskRow = {
  id: string
  member_id: string
  position_x: number
  position_y: number
  revision: number
  assigned_workflow_id: string | null
  organization_members: { id: string; user_id: string | null; email: string | null; role: string | null } | null
}

type OfficeProfileRow = { id: string; display_name: string | null; avatar_url: string | null }

const handlers = createHandlers({
  async GET(_req, ctx) {
    if (ctx.apiTokenId) return forbidden('Virtual office requires an interactive user session')
    try {
      const office = await ensureVirtualOffice(supabaseAdmin, ctx.orgId)

      // The database locks the office row while assigning free grid cells.
      const { error: provisionError } = await supabaseAdmin.rpc('ensure_virtual_office_desks', {
        p_org_id: ctx.orgId,
      })
      if (provisionError) throw provisionError

      const { data: rows, error: desksError } = await supabaseAdmin
        .from('virtual_office_desks')
        .select('id, member_id, position_x, position_y, revision, assigned_workflow_id, organization_members!inner(id, user_id, email, role)')
        .eq('office_id', office.id)
        .eq('org_id', ctx.orgId)
        .eq('organization_members.status', 'active')
        .order('position_y', { ascending: true })
        .order('position_x', { ascending: true })
      if (desksError) throw desksError

      const typedRows = (rows || []) as unknown as OfficeDeskRow[]
      const userIds = [...new Set(typedRows
        .map(row => row.organization_members?.user_id)
        .filter((id): id is string => typeof id === 'string' && id.length > 0))]
      const { data: rawProfiles, error: profilesError } = userIds.length
        ? await supabaseAdmin.from('profiles').select('id, display_name, avatar_url').in('id', userIds)
        : { data: [], error: null }
      if (profilesError) throw profilesError
      const profiles = (rawProfiles || []) as unknown as OfficeProfileRow[]
      const profilesByUser = new Map<string, OfficeProfileRow>()
      for (const profile of profiles) profilesByUser.set(profile.id, profile)

      const desks = typedRows.map(row => {
        const member = row.organization_members
        const profile = profilesByUser.get(String(member?.user_id || ''))
        return {
          id: String(row.id),
          memberId: String(row.member_id),
          userId: String(member?.user_id || ''),
          memberName: String(profile?.display_name || member?.email || 'Team member'),
          role: String(member?.role || 'member'),
          positionX: Number(row.position_x),
          positionY: Number(row.position_y),
          revision: Number(row.revision),
          assignedWorkflowId: row.assigned_workflow_id ? String(row.assigned_workflow_id) : null,
        }
      })

      // Load agent desks alongside human desks so the UI can render
      // active AI agent runs on the same grid.
      // A failed agent-desk read must not look like "no agents": flag it so the page can say so.
      let agentDesksUnavailable = false
      const agentDesks = await listAgentDesks(ctx.orgId, office.id, () => { agentDesksUnavailable = true })

      return ok({ office, desks, agentDesks, agentDesksUnavailable })
    } catch (error) {
      logger.error({ error, orgId: ctx.orgId }, 'Failed to load virtual office')
      return serverError('Failed to load virtual office')
    }
  },
})

export const { GET } = handlers
