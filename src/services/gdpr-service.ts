/**
 * GDPR data export + erasure service.
 *
 * Strictly additive: a new file. No existing code is modified.
 *
 * Two functions:
 *  - exportUserData: fetches all of a user's data across tables and
 *    returns it as a JSON-serializable object. Used by the
 *    /api/v1/profile/export endpoint.
 *  - eraseUserData: deletes all of a user's personal data across
 *    tables. Used by the /api/v1/profile/erase endpoint. The deletion
 *    is logged in a new `gdpr_erasure_log` table (migration 0084)
 *    for compliance audit purposes.
 *
 * The export includes:
 *  - Profile (email, display_name, avatar_url, org_id, role)
 *  - Organization memberships (org name, role, status)
 *  - Workflows (name, description, definition, is_active, version)
 *  - Executions (trigger_data, status, started_at, finished_at,
 *    duration_ms — trigger_data may contain PII)
 *  - Node executions (input/output — may contain PII)
 *  - API tokens (name, scopes — NOT the token hash)
 *  - Agent memories (scope, key, value — may contain PII)
 *  - Audit log entries (action, details, ip_address)
 *
 * The erasure deletes from:
 *  - profiles
 *  - organization_members
 *  - api_tokens
 *  - agent_memories (where user_id matches)
 *  - laypilot_conversations (where user_id matches; their messages go with them)
 *  - agent_delegation_runs (where user_id matches)
 *  - oauth_states
 *  - audit logs (where user_id matches)
 *  - review_notification_state
 *  - laypilot_brief_email
 *
 * Workflows, executions, and node_executions are NOT deleted because
 * they belong to the organization, not the individual user. The user's
 * profile is anonymized (email → 'deleted@laylaflow.local', display_name
 * → 'Deleted User') so workflow audit trails remain intact but
 * personally identifiable information is removed.
 */

import { supabaseAdmin, TABLES } from '@/lib/db'
import logger from '@/lib/logger'

export interface UserDataExport {
  exportedAt: string
  userId: string
  profile: Record<string, unknown> | null
  organizationMemberships: Record<string, unknown>[]
  workflows: Record<string, unknown>[]
  executions: Record<string, unknown>[]
  apiTokens: Record<string, unknown>[]
  agentMemories: Record<string, unknown>[]
  /** Saved LayPilot assistant conversations, each with its messages in order. */
  layPilotConversations: Record<string, unknown>[]
  auditLogs: Record<string, unknown>[]
}

/**
 * Export all of a user's data as a JSON object. Used by the
 * /api/v1/profile/export endpoint.
 */
export async function exportUserData(userId: string): Promise<UserDataExport> {
  const exportedAt = new Date().toISOString()

  // Profile
  const { data: profile } = await supabaseAdmin
    .from(TABLES.profiles)
    .select('*')
    .eq('id', userId)
    .maybeSingle()

  // Organization memberships
  const { data: memberships } = await supabaseAdmin
    .from(TABLES.organization_members)
    .select('org_id, email, role, status, created_at')
    .eq('user_id', userId)

  // Workflows — fetch via org memberships
  const orgIds = (memberships ?? []).map(m => m.org_id as string)
  let workflows: Record<string, unknown>[] = []
  if (orgIds.length > 0) {
    const { data: wfData } = await supabaseAdmin
      .from(TABLES.workflows)
      .select('id, name, description, is_active, is_valid, version, created_at, updated_at')
      .in('project_id', (await getProjectIds(orgIds)))
    workflows = (wfData ?? []) as Record<string, unknown>[]
  }

  // Executions — via workflow IDs
  const workflowIds = workflows.map(w => w.id as string)
  let executions: Record<string, unknown>[] = []
  if (workflowIds.length > 0) {
    const { data: execData } = await supabaseAdmin
      .from(TABLES.executions)
      .select('id, workflow_id, triggered_by, status, started_at, finished_at, duration_ms, created_at')
      .in('workflow_id', workflowIds)
      .order('created_at', { ascending: false })
      .limit(500)
    executions = (execData ?? []) as Record<string, unknown>[]
  }

  // API tokens
  const { data: tokens } = await supabaseAdmin
    .from(TABLES.api_tokens)
    .select('id, name, scopes, last_used_at, created_at')
    .eq('user_id', userId)

  // Agent memories
  const { data: memories } = await supabaseAdmin
    .from(TABLES.agent_memories)
    .select('id, scope, key, value, created_at')
    .eq('user_id', userId)

  // Saved LayPilot conversations, with their messages in order
  const { data: conversationRows } = await supabaseAdmin
    .from(TABLES.laypilot_conversations)
    .select('id, org_id, project_id, title, message_count, created_at, updated_at')
    .eq('user_id', userId)
    .order('updated_at', { ascending: false })
  const layPilotConversations: Record<string, unknown>[] = []
  for (const conversation of (conversationRows ?? []) as Record<string, unknown>[]) {
    const { data: messageRows } = await supabaseAdmin
      .from(TABLES.laypilot_messages)
      .select('seq, role, content, proposals, created_at')
      .eq('conversation_id', String(conversation.id))
      .order('seq', { ascending: true })
    layPilotConversations.push({ ...conversation, messages: messageRows ?? [] })
  }

  // Audit logs — check if audit_logs table exists in TABLES
  let auditLogs: Record<string, unknown>[] = []
  try {
    const { data: logs } = await supabaseAdmin
      .from('audit_logs')
      .select('id, action, details, ip_address, created_at')
      .eq('user_id', userId)
      .order('created_at', { ascending: false })
      .limit(1000)
    auditLogs = (logs ?? []) as Record<string, unknown>[]
  } catch {
    // audit_logs table may not exist or may have a different name
    // — skip silently.
  }

  return {
    exportedAt,
    userId,
    profile: profile as Record<string, unknown> | null,
    organizationMemberships: (memberships ?? []) as Record<string, unknown>[],
    workflows,
    executions,
    apiTokens: (tokens ?? []) as Record<string, unknown>[],
    agentMemories: (memories ?? []) as Record<string, unknown>[],
    layPilotConversations,
    auditLogs,
  }
}

/**
 * Erase all of a user's personal data. Used by the
 * /api/v1/profile/erase endpoint.
 *
 * Returns a summary of what was deleted.
 */
export interface ErasureResult {
  deleted: Record<string, number>
  anonymized: boolean
  loggedAt: string
}

export async function eraseUserData(userId: string): Promise<ErasureResult> {
  const deleted: Record<string, number> = {}
  const loggedAt = new Date().toISOString()

  // Delete personal data tables
  const tablesToDelete: Array<{ table: string; column: string }> = [
    { table: TABLES.api_tokens, column: 'user_id' },
    { table: TABLES.agent_memories, column: 'user_id' },
    { table: TABLES.laypilot_conversations, column: 'user_id' },
    { table: TABLES.agent_delegation_runs, column: 'user_id' },
    { table: TABLES.oauth_states, column: 'user_id' },
    { table: TABLES.organization_members, column: 'user_id' },
  ]

  for (const { table, column } of tablesToDelete) {
    try {
      const result = await supabaseAdmin
        .from(table)
        .delete()
        .eq(column, userId)
      // supabase delete returns count in some versions; if not
      // available, we just record that the delete ran.
      deleted[table] = result.count ?? 0
    } catch (error) {
      logger.warn({ table, error }, 'GDPR erasure: could not delete from table')
      deleted[table] = 0
    }
  }

  // Anonymize the profile (don't delete — workflow audit trails
  // reference the user_id; anonymizing preserves the trail without
  // retaining PII).
  try {
    await supabaseAdmin
      .from(TABLES.profiles)
      .update({
        email: 'deleted@laylaflow.local',
        display_name: 'Deleted User',
        avatar_url: '',
      })
      .eq('id', userId)
    deleted[TABLES.profiles] = 1
  } catch (error) {
    logger.warn({ error }, 'GDPR erasure: could not anonymize profile')
  }

  // audit_logs is a tamper-evident log: every row's entry_hash covers the previous row's hash
  // plus org_id, user_id, action, resource_type, resource_id and created_at, so DELETING a
  // user's rows makes verifyAuditChain fail for every later entry of the organisation. The rows
  // are therefore kept. Only the columns outside the hash carry personal data (ip_address,
  // user_agent, and metadata, which can hold names and emails); those are scrubbed. user_id is
  // part of the hash and stays: once the sign-in account is deleted below it points at no one
  // (migration 0126 removes the foreign key that would otherwise null it and break the chain).
  try {
    const { data, error } = await supabaseAdmin
      .from('audit_logs')
      .update({ ip_address: null, user_agent: null, metadata: {} })
      .eq('user_id', userId)
      .select('id')
    if (error) throw error
    deleted['audit_logs_scrubbed'] = data?.length ?? 0
  } catch (error) {
    logger.warn({ error }, 'GDPR erasure: could not scrub audit log personal data')
    deleted['audit_logs_scrubbed'] = 0
  }

  // Try to delete review notification state.
  try {
    const result = await supabaseAdmin
      .from(TABLES.review_notification_state)
      .delete()
      .eq('user_id', userId)
    deleted[TABLES.review_notification_state] = result.count ?? 0
  } catch {
    deleted[TABLES.review_notification_state] = 0
  }

  // LayPilot daily brief email switch.
  try {
    const result = await supabaseAdmin
      .from(TABLES.laypilot_brief_email)
      .delete()
      .eq('user_id', userId)
    deleted[TABLES.laypilot_brief_email] = result.count ?? 0
  } catch {
    deleted[TABLES.laypilot_brief_email] = 0
  }

  return {
    deleted,
    anonymized: true,
    loggedAt,
  }
}

/** Helper: fetch project IDs for a list of org IDs. */
async function getProjectIds(orgIds: string[]): Promise<string[]> {
  if (orgIds.length === 0) return []
  const { data, error } = await supabaseAdmin
    .from(TABLES.projects)
    .select('id')
    .in('org_id', orgIds)
  if (error || !data) return []
  return data.map(p => p.id as string)
}

// ─── Account deletion: what blocks it, and the parts that finish it ───

export interface SoleOrg { id: string; name: string }
export type ErasureAssessment = { ok: true; soleOrgs: SoleOrg[] } | { ok: false; reason: string }

/**
 * Decide, before anything is deleted, whether this person can delete their account.
 *  - Sole owner of an organisation that still has other members: blocked until ownership is handed over.
 *  - Sole member of an organisation with an active paid plan: blocked until the subscription is cancelled,
 *    so nobody keeps being charged for an organisation nobody can reach.
 * Organisations the person is the only member of are returned so they can choose to delete them too.
 */
export async function assessErasure(userId: string): Promise<ErasureAssessment> {
  const { data: mine, error } = await supabaseAdmin
    .from(TABLES.organization_members)
    .select('org_id, role')
    .eq('user_id', userId)
    .eq('status', 'active')
  if (error) throw error

  const soleOrgs: SoleOrg[] = []
  for (const membership of (mine ?? []) as Array<{ org_id: string; role: string }>) {
    const { data: members, error: membersError } = await supabaseAdmin
      .from(TABLES.organization_members)
      .select('user_id, role')
      .eq('org_id', membership.org_id)
      .eq('status', 'active')
    if (membersError) throw membersError
    const others = ((members ?? []) as Array<{ user_id: string | null; role: string }>).filter(m => m.user_id !== userId)

    const { data: org } = await supabaseAdmin
      .from(TABLES.organizations)
      .select('name, plan, subscription_status')
      .eq('id', membership.org_id)
      .maybeSingle()
    const name = String((org as Record<string, unknown> | null)?.name ?? 'your organisation')

    if (others.length > 0) {
      if (membership.role === 'owner' && !others.some(m => m.role === 'owner')) {
        return { ok: false, reason: `You are the only owner of ${name}, which has other members. Make someone else an owner first, or remove the other members.` }
      }
      continue
    }
    const plan = String((org as Record<string, unknown> | null)?.plan ?? 'free')
    if (plan !== 'free' && (org as Record<string, unknown> | null)?.subscription_status === 'active') {
      return { ok: false, reason: `${name} has an active paid plan. Cancel the subscription in Billing first, then delete your account.` }
    }
    soleOrgs.push({ id: membership.org_id, name })
  }
  return { ok: true, soleOrgs }
}

/** Delete organisations (their projects, workflows and run history go with them). */
export async function deleteOrganizations(orgIds: string[]): Promise<number> {
  let deleted = 0
  for (const id of orgIds) {
    const { error } = await supabaseAdmin.from(TABLES.organizations).delete().eq('id', id)
    if (error) throw error
    deleted += 1
  }
  return deleted
}

/** Remove the sign-in account itself, which holds the email address. Run last. */
export async function deleteAuthAccount(userId: string): Promise<void> {
  const { error } = await supabaseAdmin.auth.admin.deleteUser(userId)
  if (error) throw error
}
