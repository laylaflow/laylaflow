import { supabaseAdmin, TABLES } from '@/lib/db'
import { decryptCredentialAsync } from '@/services/credential-vault'
import { ROUTING_PROVIDERS } from '@/services/ai-routing'
import logger from '@/lib/logger'

/**
 * Cross-provider routing fallback uses API keys the organization has stored as
 * project credentials. A provider key is only offered when there is exactly one
 * valid api_key credential for that provider across the organization's
 * projects: with zero there is nothing to use, and with several there is no
 * safe way to choose which account to bill, so the provider is treated as
 * having no credential. Keys stay server side and are never logged.
 */
export type StoredProviderKeys = Map<string, string>

type CredentialRow = { integration_id: unknown; auth_type: unknown; encrypted_data: unknown; is_valid: unknown }

export function pickUniqueProviderKeys(
  rows: CredentialRow[],
  decrypt: (encrypted: string) => Record<string, unknown>,
  exclude: ReadonlySet<string> = new Set(),
): StoredProviderKeys {
  const byProvider = new Map<string, string[]>()
  for (const row of rows) {
    const provider = String(row.integration_id || '')
    if (!ROUTING_PROVIDERS.has(provider) || exclude.has(provider)) continue
    if (row.auth_type !== 'api_key' || row.is_valid !== true || typeof row.encrypted_data !== 'string') continue
    let key = ''
    try {
      const data = decrypt(row.encrypted_data)
      key = String(data.api_key || data.apiKey || '').trim()
    } catch {
      continue
    }
    if (!key) continue
    byProvider.set(provider, [...(byProvider.get(provider) || []), key])
  }
  const result: StoredProviderKeys = new Map()
  for (const [provider, keys] of byProvider) {
    if (new Set(keys).size === 1) result.set(provider, keys[0])
  }
  return result
}

export class StoredProviderCredentialError extends Error {
  constructor(public readonly code: 'NOT_FOUND' | 'UNAVAILABLE' | 'INVALID_KEY') {
    super(code)
    this.name = 'StoredProviderCredentialError'
  }
}

/**
 * Loads one explicitly selected provider credential for a durable run.
 * Unlike fallback discovery, this never guesses between multiple accounts.
 * The decrypted key exists only in this worker's memory and is never returned
 * to an API route, persisted in a snapshot, or logged.
 */
export async function loadStoredProviderCredential(input: {
  orgId: string
  credentialId: string
  provider: string
}): Promise<string> {
  if (!input.orgId || !input.credentialId || !ROUTING_PROVIDERS.has(input.provider)) {
    throw new StoredProviderCredentialError('NOT_FOUND')
  }
  const { data, error } = await supabaseAdmin
    .from(TABLES.credentials)
    .select('id,integration_id,auth_type,encrypted_data,is_valid,projects!inner(org_id)')
    .eq('id', input.credentialId)
    .eq('projects.org_id', input.orgId)
    .eq('integration_id', input.provider)
    .eq('auth_type', 'api_key')
    .eq('is_valid', true)
    .maybeSingle()
  if (error) throw new StoredProviderCredentialError('UNAVAILABLE')
  if (!data || typeof data.encrypted_data !== 'string') throw new StoredProviderCredentialError('NOT_FOUND')
  let decrypted: Record<string, unknown>
  try {
    decrypted = await decryptCredentialAsync(data.encrypted_data)
  } catch {
    throw new StoredProviderCredentialError('INVALID_KEY')
  }
  const key = String(decrypted.api_key || decrypted.apiKey || '').trim()
  if (!key || key.length > 5000) throw new StoredProviderCredentialError('INVALID_KEY')
  return key
}

export async function loadStoredProviderKeys(orgId: string, exclude: ReadonlySet<string> = new Set()): Promise<StoredProviderKeys> {
  const providers = [...ROUTING_PROVIDERS].filter((p) => !exclude.has(p))
  if (providers.length === 0) return new Map()
  const { data, error } = await supabaseAdmin
    .from(TABLES.credentials)
    .select('integration_id, auth_type, encrypted_data, is_valid, projects!inner(org_id)')
    .eq('projects.org_id', orgId)
    .eq('auth_type', 'api_key')
    .eq('is_valid', true)
    .in('integration_id', providers)
  if (error) {
    logger.warn({ orgId }, 'Could not load stored provider keys for AI fallback')
    return new Map()
  }
  // decryptCredentialAsync is async only by signature; do the work synchronously per row.
  const decrypted = await Promise.all(((data || []) as CredentialRow[]).map(async (row) => {
    try {
      return { row, plain: typeof row.encrypted_data === 'string' ? await decryptCredentialAsync(row.encrypted_data) : null }
    } catch {
      return { row, plain: null }
    }
  }))
  const cache = new Map<string, Record<string, unknown>>()
  const rows: CredentialRow[] = []
  for (const { row, plain } of decrypted) {
    if (!plain || typeof row.encrypted_data !== 'string') continue
    cache.set(row.encrypted_data, plain)
    rows.push(row)
  }
  return pickUniqueProviderKeys(rows, (e) => cache.get(e) || {}, exclude)
}
