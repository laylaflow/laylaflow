import { supabaseAdmin, TABLES } from '@/lib/db'
import { VARIABLE_MAX_COUNT, resolveVariables, type RunEnvironment, type VariableEnvironment, type VariableType } from '@/lib/org-variables'
import { decryptCredentialAsync, encryptCredential } from '@/services/credential-vault'

export interface OrgVariable { id: string; key: string; value: string; description: string; updated_at: string; environment: VariableEnvironment; type: VariableType; is_secret?: boolean }

/** Encryption context for secret values: bound to the organization, so a value cannot be moved to another one. */
function secretContext(orgId: string): string {
  return `org_variable:${orgId}`
}

export async function listOrgVariables(orgId: string): Promise<OrgVariable[]> {
  const { data, error } = await supabaseAdmin
    .from(TABLES.org_variables).select('id, key, value, description, updated_at, environment, type, is_secret').eq('org_id', orgId).order('key').limit(VARIABLE_MAX_COUNT * 3)
  if (error) throw error
  return (data ?? []) as OrgVariable[]
}

/** Name to value for the environment a run uses, for {{vars.NAME}} in a running workflow. */
export async function loadOrgVariables(orgId: string, environment: RunEnvironment = 'production'): Promise<Record<string, unknown>> {
  const rows = await listOrgVariables(orgId)
  const readable: OrgVariable[] = []
  for (const row of rows) {
    if (!row.is_secret) { readable.push(row); continue }
    // A secret that cannot be decrypted is left out of the run, never sent as an encrypted string.
    try {
      const opened = await decryptCredentialAsync(row.value, secretContext(orgId))
      readable.push({ ...row, value: typeof opened.value === 'string' ? opened.value : '' })
    } catch {
      continue
    }
  }
  return resolveVariables(readable, environment)
}

/** The variable list for people and apps: secret values are never returned, only that a value exists. */
export async function listOrgVariablesForClients(orgId: string): Promise<Array<Omit<OrgVariable, 'value'> & { value: string; hasValue?: boolean }>> {
  return (await listOrgVariables(orgId)).map(row => row.is_secret
    ? { ...row, value: '', hasValue: true }
    : row)
}

export async function upsertOrgVariable(orgId: string, userId: string | null, input: { key: string; value: string; description: string; environment?: VariableEnvironment; type?: VariableType; secret?: boolean }): Promise<{ ok: true } | { ok: false; reason: string }> {
  const environment = input.environment ?? 'all'
  const { data: existing, error: lookupError } = await supabaseAdmin.from(TABLES.org_variables).select('id, is_secret').eq('org_id', orgId).eq('key', input.key).eq('environment', environment).maybeSingle()
  if (lookupError) throw lookupError
  if (!existing) {
    // The limit counts names, not per-environment values, so a name may carry a value for every environment.
    const { data: names, error: countError } = await supabaseAdmin.from(TABLES.org_variables).select('key').eq('org_id', orgId).limit(VARIABLE_MAX_COUNT * 3)
    if (countError) throw countError
    const distinct = new Set((names ?? []).map((row: { key: string }) => row.key))
    if (!distinct.has(input.key) && distinct.size >= VARIABLE_MAX_COUNT) return { ok: false, reason: `An organization can have at most ${VARIABLE_MAX_COUNT} variables` }
  }
  const now = new Date().toISOString()
  const existingSecret = Boolean((existing as { is_secret?: boolean } | null)?.is_secret)
  if (input.secret) {
    // A secret saved with a blank value keeps the value it already has; only the description or type changes.
    if (input.value === '' && existing && existingSecret) {
      const { error } = await supabaseAdmin.from(TABLES.org_variables).update({ description: input.description, type: 'text', updated_by: userId, updated_at: now }).eq('id', (existing as { id: string }).id)
      if (error) throw error
      return { ok: true }
    }
    if (input.value === '') return { ok: false, reason: 'A secret needs a value' }
    const sealed = encryptCredential({ value: input.value }, secretContext(orgId))
    const { error } = await supabaseAdmin.from(TABLES.org_variables).upsert(
      { org_id: orgId, key: input.key, environment, type: 'text', value: sealed, is_secret: true, description: input.description, updated_by: userId, updated_at: now },
      { onConflict: 'org_id,key,environment' },
    )
    if (error) throw error
    return { ok: true }
  }
  const { error } = await supabaseAdmin.from(TABLES.org_variables).upsert(
    { org_id: orgId, key: input.key, environment, type: input.type ?? 'text', value: input.value, is_secret: false, description: input.description, updated_by: userId, updated_at: now },
    { onConflict: 'org_id,key,environment' },
  )
  if (error) throw error
  return { ok: true }
}

/** Remove one environment's value; with no environment, remove the name and every value it has. */
export async function deleteOrgVariable(orgId: string, key: string, environment?: VariableEnvironment): Promise<void> {
  let query = supabaseAdmin.from(TABLES.org_variables).delete().eq('org_id', orgId).eq('key', key)
  if (environment) query = query.eq('environment', environment)
  const { error } = await query
  if (error) throw error
}
