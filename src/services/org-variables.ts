import { supabaseAdmin, TABLES } from '@/lib/db'
import { VARIABLE_MAX_COUNT } from '@/lib/org-variables'

export interface OrgVariable { id: string; key: string; value: string; description: string; updated_at: string }

export async function listOrgVariables(orgId: string): Promise<OrgVariable[]> {
  const { data, error } = await supabaseAdmin
    .from(TABLES.org_variables).select('id, key, value, description, updated_at').eq('org_id', orgId).order('key').limit(VARIABLE_MAX_COUNT)
  if (error) throw error
  return (data ?? []) as OrgVariable[]
}

/** Name to value, for {{vars.NAME}} in a running workflow. */
export async function loadOrgVariables(orgId: string): Promise<Record<string, string>> {
  const rows = await listOrgVariables(orgId)
  const vars: Record<string, string> = Object.create(null)
  for (const row of rows) vars[row.key] = row.value
  return { ...vars }
}

export async function upsertOrgVariable(orgId: string, userId: string | null, input: { key: string; value: string; description: string }): Promise<{ ok: true } | { ok: false; reason: string }> {
  const { data: existing, error: lookupError } = await supabaseAdmin.from(TABLES.org_variables).select('id').eq('org_id', orgId).eq('key', input.key).maybeSingle()
  if (lookupError) throw lookupError
  if (!existing) {
    const { count, error: countError } = await supabaseAdmin.from(TABLES.org_variables).select('id', { count: 'exact', head: true }).eq('org_id', orgId)
    if (countError) throw countError
    if ((count ?? 0) >= VARIABLE_MAX_COUNT) return { ok: false, reason: `An organization can have at most ${VARIABLE_MAX_COUNT} variables` }
  }
  const { error } = await supabaseAdmin.from(TABLES.org_variables).upsert(
    { org_id: orgId, key: input.key, value: input.value, description: input.description, updated_by: userId, updated_at: new Date().toISOString() },
    { onConflict: 'org_id,key' },
  )
  if (error) throw error
  return { ok: true }
}

export async function deleteOrgVariable(orgId: string, key: string): Promise<void> {
  const { error } = await supabaseAdmin.from(TABLES.org_variables).delete().eq('org_id', orgId).eq('key', key)
  if (error) throw error
}
