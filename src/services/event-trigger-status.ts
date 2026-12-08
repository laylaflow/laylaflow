// Read-only status for event triggers (polling). Org-scoped: every query is
// filtered by the caller's org id first, so workflow/node filters can never
// widen the result across tenants. Deliberately excludes cursor and
// credential_id — cursor is internal engine state and credential references
// have no business on a status surface.

import logger from '@/lib/logger'
import { supabaseAdmin, TABLES } from '@/lib/db'

export interface EventTriggerStatusRow {
  id: string
  workflow_id: string
  node_id: string
  integration: string
  event: string
  enabled: boolean
  poll_interval_seconds: number
  next_poll_at: string | null
  last_polled_at: string | null
  last_error: string | null
  consecutive_failures: number
  updated_at: string
}

export async function listEventTriggerStatus(
  orgId: string,
  filters: { workflowId?: string; nodeId?: string } = {},
): Promise<{ rows: EventTriggerStatusRow[] } | { error: string }> {
  try {
    let query = supabaseAdmin
      .from(TABLES.workflow_event_triggers)
      .select('id,workflow_id,node_id,integration,event,enabled,poll_interval_seconds,next_poll_at,last_polled_at,last_error,consecutive_failures,updated_at')
      .eq('org_id', orgId)
      .order('created_at', { ascending: false })
    if (filters.workflowId) query = query.eq('workflow_id', filters.workflowId)
    if (filters.nodeId) query = query.eq('node_id', filters.nodeId)
    const { data, error } = await query
    if (error) {
      logger.error({ orgId, error }, 'Failed to list event trigger status')
      return { error: 'Failed to fetch event triggers' }
    }
    return { rows: (data || []) as EventTriggerStatusRow[] }
  } catch (listError) {
    logger.error({ orgId, error: listError }, 'Event trigger status listing failed')
    return { error: 'Failed to fetch event triggers' }
  }
}
