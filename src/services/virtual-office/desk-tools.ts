// ===== Virtual Office — the apps a desk may use during a run (server) =====
//
// An AI Employee has no tools unless its owner granted connected apps. The grants become the same governed tool
// loop a canvas AI step uses: read tools run directly, writes only become proposals that a person approves.
// The tools act as the person who granted them, and only while that person is still an active owner or admin.

import { supabaseAdmin } from '@/lib/db'
import { toolsUnavailableReason } from './agent-tool-rules'

export interface DeskToolBinding { credentialId: string; proposals: boolean }

export type DeskToolsPlan =
  | { kind: 'none' }
  | { kind: 'ready'; projectId: string; bindings: DeskToolBinding[]; actorUserId: string }
  | { kind: 'refused'; code: string; message: string }

const refused = (code: string, message: string): DeskToolsPlan => ({ kind: 'refused', code, message })

export async function prepareDeskTools(orgId: string, agentId: string | undefined, modelName: string): Promise<DeskToolsPlan> {
  if (!agentId) return { kind: 'none' }
  const { data, error } = await supabaseAdmin
    .from('office_agent_tool_grants')
    .select('credential_id,allow_proposals,granted_by')
    .eq('org_id', orgId)
    .eq('agent_id', agentId)
  if (error) return refused('TOOLS_UNAVAILABLE', 'The desk could not check which apps it may use, so it did not run. Try again.')
  const rows = (data ?? []) as Array<{ credential_id: string; allow_proposals: boolean; granted_by: string | null }>
  if (rows.length === 0) return { kind: 'none' }
  // An employee that was given apps but can no longer use them must say so, not answer as if it had looked.
  const unavailable = toolsUnavailableReason(modelName)
  if (unavailable) return refused('TOOLS_PROVIDER_UNSUPPORTED', unavailable)
  const actorUserId = rows.find(row => row.granted_by)?.granted_by
  if (!actorUserId) return refused('TOOLS_ACTOR_REQUIRED', 'This employee has app access but no one is recorded as having given it. An owner or admin must save its app access again.')
  const { data: credentials, error: credentialError } = await supabaseAdmin
    .from('credentials')
    .select('id,project_id,is_valid')
    .in('id', rows.map(row => row.credential_id))
  if (credentialError) return refused('TOOLS_UNAVAILABLE', 'The desk could not check its connected apps, so it did not run. Try again.')
  const valid = (credentials ?? []) as Array<{ id: string; project_id: string; is_valid: boolean }>
  if (valid.length !== rows.length || valid.some(credential => !credential.is_valid)) return refused('TOOLS_SCOPE_INVALID', 'One of this employee\'s connected apps was removed or needs to be reconnected. Update its app access in the desk settings.')
  const projects = new Set(valid.map(credential => credential.project_id))
  if (projects.size !== 1) return refused('TOOLS_SCOPE_INVALID', 'This employee\'s apps come from different projects. Choose apps from one project in the desk settings.')
  // A grant can only point at this organization's own projects, whatever the stored credential id says.
  const { data: owned, error: ownedError } = await supabaseAdmin.from('projects').select('id').eq('org_id', orgId).in('id', [...projects])
  if (ownedError) return refused('TOOLS_UNAVAILABLE', 'The desk could not check its connected apps, so it did not run. Try again.')
  if ((owned ?? []).length !== projects.size) return refused('TOOLS_SCOPE_INVALID', 'One of this employee\'s connected apps does not belong to this organization. Update its app access in the desk settings.')
  return {
    kind: 'ready',
    projectId: [...projects][0],
    bindings: rows.map(row => ({ credentialId: row.credential_id, proposals: row.allow_proposals === true })),
    actorUserId,
  }
}
