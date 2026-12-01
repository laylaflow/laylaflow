// ===== Virtual Office: the organization's own AI key for a desk agent =====
//
// A desk run has no canvas node and so no selected credential. Instead it uses an AI
// API-key connection that belongs to the organization (any of its projects), the same
// way an Office app step finds its connection. The platform's own key is never read
// here; the AI executor only falls back to it when ALLOW_PLATFORM_ENV_CREDENTIALS=true.

import { supabaseAdmin, TABLES } from '@/lib/db'
import { decryptCredentialAsync } from '@/services/credential-vault'

type Provider = 'openai' | 'anthropic' | 'gemini'

export type DeskAiCredential =
  | { found: true; vault: Record<string, unknown> }
  | { found: false }

const PROVIDER_LABEL: Record<Provider, string> = { openai: 'OpenAI', anthropic: 'Anthropic', gemini: 'Gemini' }

export function missingDeskAiKeyMessage(provider: Provider): string {
  return `This desk needs an ${PROVIDER_LABEL[provider]} API key. Connect an ${PROVIDER_LABEL[provider]} API-key credential in Integrations, then run the desk again. Nothing was run.`
}

/** The newest self-contained API-key connection for this provider inside the organization. */
export async function resolveDeskAiCredential(orgId: string, provider: Provider): Promise<DeskAiCredential> {
  const { data, error } = await supabaseAdmin
    .from(TABLES.credentials)
    .select('encrypted_data, integration_id, auth_type, projects!inner(org_id)')
    .eq('projects.org_id', orgId)
    .eq('integration_id', provider)
    .eq('auth_type', 'api_key')
    .not('encrypted_data', 'is', null)
    .order('created_at', { ascending: false })
    .limit(1)
  if (error) throw new Error('The organization\'s AI credentials could not be looked up')
  const row = (data ?? [])[0] as Record<string, unknown> | undefined
  if (!row?.encrypted_data) return { found: false }
  try {
    const decrypted = await decryptCredentialAsync(String(row.encrypted_data))
    const key = String((decrypted as Record<string, unknown>).api_key || (decrypted as Record<string, unknown>).apiKey || '')
    if (!key) return { found: false }
    return { found: true, vault: { ...decrypted, __integrationId: provider, __authType: 'api_key' } }
  } catch {
    return { found: false }
  }
}
