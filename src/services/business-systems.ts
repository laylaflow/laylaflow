/**
 * Business Automation OS — system-level canvas service.
 *
 * Closes the audit's P4 "Business Automation OS" gap: instead of
 * showing only individual workflows, introduce a system-level canvas
 * that connects workflows, AI agents, forms, data stores, and
 * credentials into a visual business system organized by department.
 *
 * A business system is a visual container that maps the relationships
 * between its components. Each component has a type (workflow, agent
 * role, data store, credential, webhook, form, knowledge base, or
 * note), a reference to the underlying resource, a position on the
 * system canvas, and optional metadata (ownership, estimated hours
 * saved, cost of automation, health status).
 *
 * The system canvas is NOT a workflow definition — it does not
 * execute. It is a visual map of how the business system's
 * automation pieces connect, so a business manager can see the
 * entire operation at a glance.
 */

import { supabaseAdmin, TABLES } from '@/lib/db'
import logger from '@/lib/logger'

export type BusinessSystemStatus = 'active' | 'archived'
export type ComponentType = 'workflow' | 'agent_role' | 'data_store' | 'credential' | 'webhook' | 'form' | 'knowledge_base' | 'note'

export interface BusinessSystem {
  id: string
  orgId: string
  name: string
  description: string
  department: string
  canvas: { nodes: unknown[]; edges: unknown[] }
  status: BusinessSystemStatus
  estimatedHoursSaved: number
  monthlyCost: number
  createdBy: string | null
  createdAt: string
  updatedAt: string
}

export interface BusinessSystemComponent {
  id: string
  systemId: string
  orgId: string
  componentType: ComponentType
  componentRef: string
  label: string
  positionX: number
  positionY: number
  metadata: Record<string, unknown>
  createdAt: string
  updatedAt: string
}

const SYSTEM_SELECT = 'id, org_id, name, description, department, canvas, status, estimated_hours_saved, monthly_cost, created_by, created_at, updated_at'
const COMPONENT_SELECT = 'id, system_id, org_id, component_type, component_ref, label, position_x, position_y, metadata, created_at, updated_at'

/**
 * List all business systems for an org. Returns active systems by
 * default; pass includeArchived=true to include archived ones.
 */
export async function listBusinessSystems(orgId: string, includeArchived = false): Promise<BusinessSystem[]> {
  let query = supabaseAdmin
    .from(TABLES.business_systems)
    .select(SYSTEM_SELECT)
    .eq('org_id', orgId)
    .order('updated_at', { ascending: false })
  if (!includeArchived) query = query.eq('status', 'active')
  const { data, error } = await query
  if (error) {
    logger.error({ error, orgId }, 'Failed to list business systems')
    return []
  }
  return (data || []).map(rowToSystem)
}

/**
 * Get a single business system by id. Returns null when not found or
 * not in the caller's org.
 */
export async function getBusinessSystem(id: string, orgId: string): Promise<BusinessSystem | null> {
  const { data, error } = await supabaseAdmin
    .from(TABLES.business_systems)
    .select(SYSTEM_SELECT)
    .eq('id', id)
    .eq('org_id', orgId)
    .maybeSingle()
  if (error || !data) return null
  return rowToSystem(data as Record<string, unknown>)
}

/**
 * Create a new business system. Owner/admin only (enforced by route).
 */
export async function createBusinessSystem(params: {
  orgId: string
  userId: string
  name: string
  description?: string
  department?: string
}): Promise<BusinessSystem | null> {
  const { data, error } = await supabaseAdmin
    .from(TABLES.business_systems)
    .insert({
      org_id: params.orgId,
      name: params.name,
      description: params.description || '',
      department: params.department || 'General',
      created_by: params.userId,
    })
    .select(SYSTEM_SELECT)
    .single()
  if (error) {
    logger.error({ error, orgId: params.orgId, name: params.name }, 'Failed to create business system')
    return null
  }
  return rowToSystem(data as Record<string, unknown>)
}

/**
 * Update a business system. Owner/admin only.
 */
export async function updateBusinessSystem(params: {
  id: string
  orgId: string
  name?: string
  description?: string
  department?: string
  canvas?: { nodes: unknown[]; edges: unknown[] }
  status?: BusinessSystemStatus
  estimatedHoursSaved?: number
  monthlyCost?: number
}): Promise<BusinessSystem | null> {
  const updates: Record<string, unknown> = {}
  if (params.name !== undefined) updates.name = params.name
  if (params.description !== undefined) updates.description = params.description
  if (params.department !== undefined) updates.department = params.department
  if (params.canvas !== undefined) updates.canvas = params.canvas
  if (params.status !== undefined) updates.status = params.status
  if (params.estimatedHoursSaved !== undefined) updates.estimated_hours_saved = params.estimatedHoursSaved
  if (params.monthlyCost !== undefined) updates.monthly_cost = params.monthlyCost
  if (Object.keys(updates).length === 0) return null
  const { data, error } = await supabaseAdmin
    .from(TABLES.business_systems)
    .update(updates)
    .eq('id', params.id)
    .eq('org_id', params.orgId)
    .select(SYSTEM_SELECT)
    .single()
  if (error) {
    logger.error({ error, id: params.id }, 'Failed to update business system')
    return null
  }
  return rowToSystem(data as Record<string, unknown>)
}

/**
 * Delete a business system and all its components. Owner/admin only.
 */
export async function deleteBusinessSystem(id: string, orgId: string): Promise<boolean> {
  const { error } = await supabaseAdmin
    .from(TABLES.business_systems)
    .delete()
    .eq('id', id)
    .eq('org_id', orgId)
  if (error) {
    logger.error({ error, id, orgId }, 'Failed to delete business system')
    return false
  }
  return true
}

/**
 * List all components for a business system.
 */
export async function listSystemComponents(systemId: string, orgId: string): Promise<BusinessSystemComponent[]> {
  const { data, error } = await supabaseAdmin
    .from(TABLES.business_system_components)
    .select(COMPONENT_SELECT)
    .eq('system_id', systemId)
    .eq('org_id', orgId)
    .order('created_at', { ascending: true })
  if (error) {
    logger.error({ error, systemId, orgId }, 'Failed to list system components')
    return []
  }
  return (data || []).map(rowToComponent)
}

/**
 * Add a component to a business system. Idempotent — if the component
 * already exists, updates its label and position.
 */
export async function addSystemComponent(params: {
  systemId: string
  orgId: string
  componentType: ComponentType
  componentRef: string
  label: string
  positionX?: number
  positionY?: number
  metadata?: Record<string, unknown>
}): Promise<BusinessSystemComponent | null> {
  const { data, error } = await supabaseAdmin
    .from(TABLES.business_system_components)
    .upsert({
      system_id: params.systemId,
      org_id: params.orgId,
      component_type: params.componentType,
      component_ref: params.componentRef,
      label: params.label,
      position_x: params.positionX ?? 0,
      position_y: params.positionY ?? 0,
      metadata: params.metadata || {},
    }, { onConflict: 'system_id,component_type,component_ref' })
    .select(COMPONENT_SELECT)
    .single()
  if (error) {
    logger.error({ error, systemId: params.systemId }, 'Failed to add system component')
    return null
  }
  return rowToComponent(data as Record<string, unknown>)
}

/**
 * Remove a component from a business system.
 */
export async function removeSystemComponent(systemId: string, orgId: string, componentType: string, componentRef: string): Promise<boolean> {
  const { error } = await supabaseAdmin
    .from(TABLES.business_system_components)
    .delete()
    .eq('system_id', systemId)
    .eq('org_id', orgId)
    .eq('component_type', componentType)
    .eq('component_ref', componentRef)
  if (error) {
    logger.error({ error, systemId, orgId }, 'Failed to remove system component')
    return false
  }
  return true
}

/**
 * Get a health summary for a business system — counts of healthy,
 * failed, and inactive workflows within the system.
 */
export async function getSystemHealthSummary(systemId: string, orgId: string): Promise<{
  totalComponents: number
  workflows: number
  agentRoles: number
  dataStores: number
  credentials: number
  webhooks: number
}> {
  const components = await listSystemComponents(systemId, orgId)
  const counts = {
    totalComponents: components.length,
    workflows: components.filter(c => c.componentType === 'workflow').length,
    agentRoles: components.filter(c => c.componentType === 'agent_role').length,
    dataStores: components.filter(c => c.componentType === 'data_store').length,
    credentials: components.filter(c => c.componentType === 'credential').length,
    webhooks: components.filter(c => c.componentType === 'webhook').length,
  }
  return counts
}

function rowToSystem(row: Record<string, unknown>): BusinessSystem {
  return {
    id: String(row.id),
    orgId: String(row.org_id),
    name: String(row.name),
    description: String(row.description || ''),
    department: String(row.department || 'General'),
    canvas: (row.canvas as { nodes: unknown[]; edges: unknown[] }) || { nodes: [], edges: [] },
    status: String(row.status || 'active') as BusinessSystemStatus,
    estimatedHoursSaved: Number(row.estimated_hours_saved || 0),
    monthlyCost: Number(row.monthly_cost || 0),
    createdBy: row.created_by ? String(row.created_by) : null,
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  }
}

function rowToComponent(row: Record<string, unknown>): BusinessSystemComponent {
  return {
    id: String(row.id),
    systemId: String(row.system_id),
    orgId: String(row.org_id),
    componentType: String(row.component_type) as ComponentType,
    componentRef: String(row.component_ref),
    label: String(row.label || ''),
    positionX: Number(row.position_x || 0),
    positionY: Number(row.position_y || 0),
    metadata: (row.metadata as Record<string, unknown>) || {},
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  }
}
