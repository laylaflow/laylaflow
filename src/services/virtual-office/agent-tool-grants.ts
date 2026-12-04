// ===== Virtual Office — read and write which connected apps an agent may use as tools (server) =====

import { supabaseAdmin, TABLES } from '@/lib/db'
import type { ToolGrant } from './agent-tool-rules'

export class AgentToolGrantError extends Error {}

export async function readToolGrants(orgId: string, agentId: string): Promise<ToolGrant[]> {
  const { data, error } = await supabaseAdmin
    .from('office_agent_tool_grants')
    .select('credential_id,allow_proposals')
    .eq('org_id', orgId)
    .eq('agent_id', agentId)
  if (error) throw new Error(`Tool grants could not be read: ${error.message}`)
  return ((data ?? []) as Array<{ credential_id: string; allow_proposals: boolean }>).map(row => ({ credentialId: row.credential_id, allowProposals: row.allow_proposals === true }))
}

/** Replace an agent's grants. Every credential must be a valid connection in this organization. */
export async function writeToolGrants(orgId: string, agentId: string, grants: ToolGrant[], grantedBy: string): Promise<void> {
  const { data: agent } = await supabaseAdmin.from('virtual_office_agents').select('id').eq('id', agentId).eq('org_id', orgId).maybeSingle()
  if (!agent) throw new AgentToolGrantError('That AI Employee no longer exists.')
  if (grants.length > 0) {
    const { data: found, error } = await supabaseAdmin
      .from(TABLES.credentials)
      .select('id, project_id, projects!inner(org_id)')
      .in('id', grants.map(grant => grant.credentialId))
      .eq('projects.org_id', orgId)
      .eq('is_valid', true)
    if (error) throw new Error(`Connections could not be checked: ${error.message}`)
    if ((found ?? []).length !== grants.length) throw new AgentToolGrantError('One of the chosen connections is missing or no longer valid.')
    // The tool loop works inside one project, so one employee's apps must all come from the same project.
    if (new Set((found as Array<{ project_id: string }>).map(row => row.project_id)).size > 1) throw new AgentToolGrantError('Choose apps from one project only. This employee cannot mix connections from different projects.')
  }
  const { error: deleteError } = await supabaseAdmin.from('office_agent_tool_grants').delete().eq('org_id', orgId).eq('agent_id', agentId)
  if (deleteError) throw new Error(`Tool grants could not be saved: ${deleteError.message}`)
  if (grants.length === 0) return
  const { error: insertError } = await supabaseAdmin.from('office_agent_tool_grants').insert(
    grants.map(grant => ({ agent_id: agentId, org_id: orgId, credential_id: grant.credentialId, allow_proposals: grant.allowProposals, granted_by: grantedBy })),
  )
  if (insertError) throw new Error(`Tool grants could not be saved: ${insertError.message}`)
}
