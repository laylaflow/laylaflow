import { supabaseAdmin } from '@/lib/db'

// Read side of the tamper-evident audit log (write side: audit-log.ts +
// audit-log-chaining.ts). The audit table's `metadata` column is sealed with
// envelope encryption at rest; it is deliberately never selected here — the
// reader answers "who did what to whom, when, from where", and only owners
// and admins of the organization may ask.

export interface AuditReadFilters {
  /** Exact auth-user uuid (null-friendly: the route passes it verbatim). */
  userId?: string
  /** Case-insensitive action prefix, e.g. 'member.' or 'POST /api/v1/work'. */
  action?: string
  resourceType?: string
  resourceId?: string
  /** Inclusive ISO lower bound on created_at. */
  from?: string
  /** Inclusive ISO upper bound on created_at. */
  to?: string
  page: number
  pageSize: number
}

export interface AuditEventRow {
  id: string
  userId: string | null
  action: string
  resourceType: string
  resourceId: string | null
  createdAt: string
  ipAddress: string | null
}

export type AuditLogPage = { data: AuditEventRow[]; total: number }

function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, (char) => `\\${char}`)
}

export async function readAuditLogPage(orgId: string, filters: AuditReadFilters): Promise<AuditLogPage> {
  let query = supabaseAdmin
    .from('audit_logs')
    .select('id, user_id, action, resource_type, resource_id, created_at, ip_address', { count: 'exact' })
    .eq('org_id', orgId)

  if (filters.userId) query = query.eq('user_id', filters.userId)
  if (filters.action) query = query.ilike('action', `${escapeLike(filters.action)}%`)
  if (filters.resourceType) query = query.eq('resource_type', filters.resourceType)
  if (filters.resourceId) query = query.eq('resource_id', filters.resourceId)
  if (filters.from) query = query.gte('created_at', filters.from)
  if (filters.to) query = query.lte('created_at', filters.to)

  const { data, error, count } = await query
    .order('created_at', { ascending: false })
    .range((filters.page - 1) * filters.pageSize, filters.page * filters.pageSize - 1)

  if (error) throw error
  type Row = {
    id: string
    user_id: string | null
    action: string
    resource_type: string
    resource_id: string | null
    created_at: string
    ip_address: string | null
  }
  const rows = (data || []) as unknown as Row[]
  return {
    data: rows.map((row) => ({
      id: row.id,
      userId: row.user_id,
      action: row.action,
      resourceType: row.resource_type,
      resourceId: row.resource_id,
      createdAt: row.created_at,
      ipAddress: row.ip_address,
    })),
    total: count ?? 0,
  }
}
