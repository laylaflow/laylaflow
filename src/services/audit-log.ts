import { supabaseAdmin, TABLES } from '@/lib/db'

export async function writeAuditLog(params: {
  orgId: string
  userId?: string
  action: string
  resourceType: string
  resourceId?: string
  metadata?: Record<string, unknown>
  ipAddress?: string
  userAgent?: string
}) {
  const { error } = await supabaseAdmin.from('audit_logs').insert({
    org_id: params.orgId,
    user_id: params.userId || null,
    action: params.action,
    resource_type: params.resourceType,
    resource_id: params.resourceId || null,
    metadata: params.metadata || {},
    ip_address: params.ipAddress || null,
    user_agent: params.userAgent || null,
  })
  if (error) throw error
}
