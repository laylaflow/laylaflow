import { createHandlers, ok, serverError } from '@/lib/api-handler'
import { supabaseAdmin } from '@/lib/db'
import logger from '@/lib/logger'

const handlers = createHandlers({
  async GET(_req, ctx) {
    try {
      const { data: inserted, error: officeInsertError } = await supabaseAdmin
        .from('virtual_offices')
        .upsert({ org_id: ctx.orgId, name: 'Virtual Office' }, { onConflict: 'org_id', ignoreDuplicates: true })
        .select('id, org_id, name, revision')
        .maybeSingle()
      if (officeInsertError) throw officeInsertError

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

      const { data: members, error: membersError } = await supabaseAdmin
        .from('organization_members')
        .select('id, user_id, email, role, status, profiles!organization_members_user_id_fkey(display_name, avatar_url)')
        .eq('org_id', ctx.orgId)
        .eq('status', 'active')
        .not('user_id', 'is', null)
        .order('created_at', { ascending: true })
      if (membersError) throw membersError

      const { data: existing, error: existingError } = await supabaseAdmin
        .from('virtual_office_desks')
        .select('member_id, position_x, position_y')
        .eq('office_id', office.id)
        .eq('org_id', ctx.orgId)
      if (existingError) throw existingError

      const existingMemberIds = new Set((existing || []).map(row => String(row.member_id)))
      const occupied = new Set((existing || []).map(row => `${row.position_x}:${row.position_y}`))
      let cursor = 0
      const missingDesks: Record<string, unknown>[] = []
      for (const member of members || []) {
        if (existingMemberIds.has(String(member.id))) continue
        let position: { x: number; y: number } | null = null
        while (cursor < 1200) {
          const candidate = { x: cursor % 12, y: Math.floor(cursor / 12) }
          cursor += 1
          if (!occupied.has(`${candidate.x}:${candidate.y}`)) {
            position = candidate
            occupied.add(`${candidate.x}:${candidate.y}`)
            break
          }
        }
        if (!position) throw new Error('Virtual office grid is full')
        missingDesks.push({
          office_id: office.id,
          org_id: ctx.orgId,
          member_id: String(member.id),
          position_x: position.x,
          position_y: position.y,
        })
      }

      if (missingDesks.length) {
        const { error } = await supabaseAdmin
          .from('virtual_office_desks')
          .upsert(missingDesks, { onConflict: 'office_id,member_id', ignoreDuplicates: true })
        if (error) throw error
      }

      const { data: rows, error: desksError } = await supabaseAdmin
        .from('virtual_office_desks')
        .select('id, member_id, position_x, position_y, revision, assigned_workflow_id, organization_members!inner(id, user_id, email, role, profiles!organization_members_user_id_fkey(display_name, avatar_url))')
        .eq('office_id', office.id)
        .eq('org_id', ctx.orgId)
        .order('position_y', { ascending: true })
        .order('position_x', { ascending: true })
      if (desksError) throw desksError

      const desks = (rows || []).map(row => {
        const member = row.organization_members as unknown as Record<string, unknown> | null
        const profile = member?.profiles as Record<string, unknown> | null
        return {
          id: String(row.id),
          memberId: String(row.member_id),
          userId: String(member?.user_id || ''),
          memberName: String(profile?.display_name || member?.email || 'Team member'),
          email: String(member?.email || ''),
          avatarUrl: String(profile?.avatar_url || ''),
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
