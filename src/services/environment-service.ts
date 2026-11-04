import { supabaseAdmin, TABLES } from '@/lib/db'
import { safeSingle } from '@/lib/safe-single'
import { encryptCredential, decryptCredentialAsync } from './credential-vault'

interface Environment {
  id: string
  project_id: string
  name: string
  key: string
  value: string
  is_secret: boolean
}

/**
 * Detect if a value looks like it's already encrypted (iv:authTag:ciphertext format)
 */
function isEncrypted(value: string): boolean {
  const parts = value.split(':')
  return parts.length === 3 && parts[0].length === 24 && parts[1].length === 32
}

export async function getEnvironments(projectId: string): Promise<Environment[]> {
  const { data, error } = await supabaseAdmin
    .from(TABLES.environments)
    .select('id, project_id, name, key, is_secret, created_at, updated_at')
    .eq('project_id', projectId)
    .order('key')
  if (error) throw error
  return (data || []).map((row) => ({
    ...(row as Record<string, unknown>),
    value: '',
  })) as Environment[]
}

export async function upsertEnvironment(params: {
  projectId: string
  name: string
  key: string
  value: string
  isSecret?: boolean
}): Promise<Environment> {
  // Encrypt secret values before storing
  const value = params.isSecret
    ? encryptCredential({ __raw: params.value })
    : params.value

  const { data, error } = await safeSingle<Environment>(
    supabaseAdmin
      .from(TABLES.environments)
      .upsert(
        {
          project_id: params.projectId,
          name: params.name,
          key: params.key,
          value,
          is_secret: params.isSecret ?? false,
        },
        { onConflict: 'project_id,key' },
      )
      .select('id, project_id, name, key, is_secret, created_at, updated_at'),
  )
  if (error || !data) throw new Error('Failed to upsert environment variable')
  const { value: _storedValue, ...safeEnvironment } = data
  return { ...safeEnvironment, value: '' } as Environment
}

export async function deleteEnvironment(id: string): Promise<void> {
  const { error } = await supabaseAdmin.from(TABLES.environments).delete().eq('id', id)
  if (error) throw error
}
