import { z } from 'zod'
import { supabaseAdmin, TABLES } from '@/lib/db'
import logger from '@/lib/logger'

/** Organization switches for agent memory and delegation. No row means both are OFF. */
export interface AgentSettings { memoryEnabled: boolean; delegationEnabled: boolean }
export const DEFAULT_AGENT_SETTINGS: Readonly<AgentSettings> = Object.freeze({ memoryEnabled: false, delegationEnabled: false })

export class AgentSettingsUnavailableError extends Error {
  constructor() { super('Agent settings are unavailable'); this.name = 'AgentSettingsUnavailableError' }
}

export const AgentSettingsInputSchema = z.object({ memoryEnabled: z.boolean(), delegationEnabled: z.boolean() }).strict()

/** Fails CLOSED: if the setting cannot be read, the feature is not used for that run. */
export async function loadAgentSettings(orgId: string): Promise<AgentSettings> {
  const { data, error } = await supabaseAdmin.from(TABLES.ai_agent_settings).select('memory_enabled,delegation_enabled').eq('org_id', orgId).maybeSingle()
  if (error) {
    logger.error({ orgId, error }, 'Agent settings lookup failed')
    throw new AgentSettingsUnavailableError()
  }
  const row = data as Record<string, unknown> | null
  return { memoryEnabled: row?.memory_enabled === true, delegationEnabled: row?.delegation_enabled === true }
}

export async function saveAgentSettings(orgId: string, userId: string, settings: AgentSettings): Promise<void> {
  const { error } = await supabaseAdmin.from(TABLES.ai_agent_settings).upsert({
    org_id: orgId, memory_enabled: settings.memoryEnabled, delegation_enabled: settings.delegationEnabled, updated_by: userId,
  }, { onConflict: 'org_id' })
  if (error) {
    logger.error({ orgId, error }, 'Agent settings save failed')
    throw new Error('Failed to save agent settings')
  }
}
