import { supabaseAdmin, TABLES } from '@/lib/db'
import { checkRateLimit } from '@/services/rate-limiter'
import { checkMemberLimit } from '@/lib/plan-limits'
import { inviteMember, removeMember, revokeInvite, setMemberStatus } from '@/lib/supabase-service'
import { writeAuditLog } from '@/services/audit-log'
import { SCIM_RATE_PER_MINUTE, type ScimMember, type ScimStore } from '@/services/scim'

const COLUMNS = 'id, user_id, email, role, status, created_at, updated_at'
type Row = { id: string; user_id: string | null; email: string; role: ScimMember['role']; status: ScimMember['status']; created_at: string; updated_at: string }

/** LIKE wildcards in an address must match literally. */
const escapeLike = (value: string) => value.replace(/[\\%_]/g, c => `\\${c}`)

async function withNames(rows: Row[]): Promise<ScimMember[]> {
  const ids = [...new Set(rows.map(r => r.user_id).filter((v): v is string => !!v))]
  const names = new Map<string, string | null>()
  if (ids.length) {
    const { data, error } = await supabaseAdmin.from(TABLES.profiles).select('id, display_name').in('id', ids)
    if (error) throw error
    for (const p of (data || []) as Array<{ id: string; display_name: string | null }>) names.set(p.id, p.display_name)
  }
  return rows.map(r => ({ id: r.id, userId: r.user_id, email: r.email, role: r.role, status: r.status, displayName: (r.user_id && names.get(r.user_id)) || null, createdAt: r.created_at, updatedAt: r.updated_at }))
}

export function createSupabaseScimStore(): ScimStore {
  return {
    async findToken(hash) {
      const { data, error } = await supabaseAdmin.from(TABLES.scim_tokens).select('id, org_id, created_by, revoked_at').eq('token_hash', hash).maybeSingle()
      if (error) throw error
      return data ? { id: data.id as string, orgId: data.org_id as string, createdBy: data.created_by as string, revokedAt: (data.revoked_at as string | null) ?? null } : null
    },
    async isManager(orgId, userId) {
      const { data, error } = await supabaseAdmin.from(TABLES.organization_members).select('role').eq('org_id', orgId).eq('user_id', userId).eq('status', 'active').maybeSingle()
      if (error) throw error
      return !!data && ['owner', 'admin'].includes(String(data.role))
    },
    async touchToken(id) {
      // At most one write a minute per token, so a busy provider does not hammer this row.
      const cutoff = new Date(Date.now() - 60_000).toISOString()
      await supabaseAdmin.from(TABLES.scim_tokens).update({ last_used_at: new Date().toISOString() }).eq('id', id).or(`last_used_at.is.null,last_used_at.lt.${cutoff}`)
    },
    async list(orgId, { email, offset, limit }) {
      let query = supabaseAdmin.from(TABLES.organization_members).select(COLUMNS, { count: 'exact' }).eq('org_id', orgId).order('created_at', { ascending: true }).order('id', { ascending: true })
      if (email !== undefined) query = query.ilike('email', escapeLike(email))
      const { data, count, error } = limit > 0 ? await query.range(offset, offset + limit - 1) : await query.limit(0)
      if (error) throw error
      return { members: await withNames((data || []) as Row[]), total: count ?? 0 }
    },
    async get(orgId, id) {
      const { data, error } = await supabaseAdmin.from(TABLES.organization_members).select(COLUMNS).eq('org_id', orgId).eq('id', id).maybeSingle()
      if (error) throw error
      return data ? (await withNames([data as Row]))[0] : null
    },
    async findByEmail(orgId, email) {
      const { data, error } = await supabaseAdmin.from(TABLES.organization_members).select(COLUMNS).eq('org_id', orgId).ilike('email', escapeLike(email)).maybeSingle()
      if (error) throw error
      return data ? (await withNames([data as Row]))[0] : null
    },
    async invite(orgId, actorId, email) {
      const limit = await checkMemberLimit(orgId)
      if (!limit.allowed) throw new Error('Member limit reached')
      const created = await inviteMember(orgId, email, 'member', actorId, limit.max)
      const { data, error } = await supabaseAdmin.from(TABLES.organization_members).select(COLUMNS).eq('org_id', orgId).eq('id', created.id).maybeSingle()
      if (error || !data) throw error ?? new Error('Failed to read the new member')
      return (await withNames([data as Row]))[0]
    },
    async setStatus(orgId, actorId, userId, action) { await setMemberStatus(orgId, actorId, userId, action) },
    async remove(orgId, actorId, member) {
      if (member.userId) await removeMember(orgId, actorId, member.userId)
      else await revokeInvite(orgId, member.id, actorId)
    },
    async audit(orgId, actorId, action, member) {
      try {
        await writeAuditLog({ orgId, userId: actorId, action: `member.scim_${action}`, resourceType: 'member', resourceId: member.id, metadata: { via: 'scim', email: member.email } })
      } catch { /* an audit-write failure never fails provisioning, matching the rest of the platform */ }
    },
    rateLimit: async key => (await checkRateLimit(key, SCIM_RATE_PER_MINUTE, 60_000)).allowed,
  }
}
