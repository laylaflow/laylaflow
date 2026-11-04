import { createHandlers, ok, serverError } from '@/lib/api-handler'
import { supabaseAdmin } from '@/lib/db'
import logger from '@/lib/logger'

const handlers = createHandlers({
  async GET(_req, ctx) {
    try {
      const { data: inserted, error: insertError } = await supabaseAdmin
        .from('virtual_offices')
        .upsert({ org_id: ctx.orgId, name: 'Virtual Office' }, { onConflict: 'org_id', ignoreDuplicates: true })
        .select('id, org_id, name, revision')
        .maybeSingle()
      if (insertError) throw insertError

      let office = inserted
      if (!office) {
        const { data, error } = await supabaseAdmin
          .from('virtual_offices')
          .select('id, org_id, name, revision')
          .eq('org_id', ctx.orgId)
          .maybeSingle()
        if (error) throw error
        office = data
      }
      if (!office) throw new Error('Unable to initialize virtual office')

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

      const userIds = [...new Set((rows || [])
        .map(row => (row.organization_members as unknown as Record<string, unknown> | null)?.user_id)
        .filter((id): id is string => typeof id === 'string' && id.length > 0))]
      const { data: profiles, error: profilesError } = userIds.length
        ? await supabaseAdmin.from('profiles').select('id, display_name, avatar_url').in('id', userIds)
        : { data: [], error: null }
      if (profilesError) throw profilesError
      const profilesByUser = new Map((profiles || []).map(profile => [profile.id, profile]))

      const desks = (rows || []).map(row => {
        const member = row.organization_members as unknown as Record<string, unknown> | null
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

      return ok({ office, desks })
    } catch (error) {
      logger.error({ error, orgId: ctx.orgId }, 'Failed to load virtual office')
      return serverError('Failed to load virtual office')
    }
  },
})

export const { GET } = handlers
