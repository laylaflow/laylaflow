/**
 * Reading and saving an organization's model tiers.
 *
 * Reading fails CLOSED: if the settings cannot be read, a step that asked for a
 * tier must not quietly run a different model, because that could cost more or
 * behave differently than the organization chose.
 */
import { supabaseAdmin, TABLES } from '@/lib/db'
import logger from '@/lib/logger'
import { parseTierMapping, type AiTierMapping } from './ai-tiers'

export class AiTiersUnavailableError extends Error {
  constructor() {
    super('AI model tier settings are unavailable')
    this.name = 'AiTiersUnavailableError'
  }
}

interface TierDb {
  from: (table: string) => {
    select: (columns: string) => { eq: (column: string, value: string) => { maybeSingle: () => PromiseLike<{ data: unknown; error: unknown }> } }
    upsert: (row: Record<string, unknown>, options: { onConflict: string }) => PromiseLike<{ error: unknown }>
    delete: () => { eq: (column: string, value: string) => PromiseLike<{ error: unknown }> }
  }
}

const defaultDb = supabaseAdmin as unknown as TierDb

/** The organization's tiers, or null when it has set none. */
export async function loadTierMapping(orgId: string, db: TierDb = defaultDb): Promise<AiTierMapping | null> {
  const { data, error } = await db.from(TABLES.ai_model_tiers).select('mapping').eq('org_id', orgId).maybeSingle()
  if (error) {
    logger.error({ orgId, error }, 'AI model tiers lookup failed')
    throw new AiTiersUnavailableError()
  }
  if (!data) return null
  // A stored value that no longer validates (for example a model whose price was removed) is treated as unset, not trusted.
  const parsed = parseTierMapping((data as { mapping?: unknown }).mapping)
  if (!parsed.ok) {
    logger.warn({ orgId }, 'Stored AI model tiers failed validation and were ignored')
    return null
  }
  return parsed.mapping
}

export async function saveTierMapping(orgId: string, userId: string, mapping: AiTierMapping, db: TierDb = defaultDb): Promise<void> {
  const { error } = await db.from(TABLES.ai_model_tiers).upsert({ org_id: orgId, mapping, updated_by: userId }, { onConflict: 'org_id' })
  if (error) {
    logger.error({ orgId, error }, 'AI model tiers save failed')
    throw new Error('Failed to save AI model tiers')
  }
}

export async function deleteTierMapping(orgId: string, db: TierDb = defaultDb): Promise<void> {
  const { error } = await db.from(TABLES.ai_model_tiers).delete().eq('org_id', orgId)
  if (error) {
    logger.error({ orgId, error }, 'AI model tiers delete failed')
    throw new Error('Failed to remove AI model tiers')
  }
}
